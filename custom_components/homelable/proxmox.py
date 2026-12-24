"""Proxmox VE inventory service: fetch hosts + VMs + LXC via the PVE REST API.

Mirrors the Zigbee/Z-Wave mesh importers, but talks to the Proxmox VE REST API
(``/api2/json``) over HTTPS with an API token instead of MQTT. It returns plain
homelable node dicts + parent→child edge hints; pending-store persistence lives
in the coordinator (``HomelableCoordinator.import_proxmox_pending``).

Auth uses a Proxmox **API token** (never a password):
``Authorization: PVEAPIToken=<token_id>=<secret>`` where ``token_id`` looks like
``user@realm!tokenname``. A read-only ``PVEAuditor`` role is all that is needed.

Ported from the standalone ``homelable`` repo
(``backend/app/services/proxmox_service.py``); httpx is swapped for the HA-shared
``aiohttp`` client session so the integration adds no new Python dependency.
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
from typing import Any

import aiohttp
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

_LOGGER = logging.getLogger(__name__)

_MAC_OCTET = re.compile(r"[0-9a-f]{1,2}")

_CONNECT_TIMEOUT = 8.0
_TOTAL_TIMEOUT = 20.0
_BYTES_PER_GB = 1024**3

# net0 config line: "name=eth0,bridge=vmbr0,ip=192.168.1.5/24,gw=..."
_LXC_IP_RE = re.compile(r"(?:^|,)ip=([0-9]{1,3}(?:\.[0-9]{1,3}){3})(?:/\d+)?")
# NIC MAC inside a net0 string — qemu "virtio=BC:24:11:..,bridge=.." or lxc
# "..,hwaddr=BC:24:11:..,..". A bare 6-octet MAC match works for both forms.
_NET_MAC_RE = re.compile(r"([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})")
_IPV4_RE = re.compile(r"[0-9]{1,3}(?:\.[0-9]{1,3}){3}")
# Container-internal bridges / virtual links whose addresses are not the
# container's LAN address and repeat across guests (docker0 is 172.17.0.1 on
# every Docker host). Skipped by the no-MAC fallback only.
_VIRTUAL_IFACE_RE = re.compile(
    r"^(?:docker\d*|br-|veth|cni|flannel|cali|vxlan|virbr|lxcbr|lxdbr|podman|tun|tap|wg|tailscale|zt)",
    re.IGNORECASE,
)


def normalize_mac(mac: str | None) -> str | None:
    """Canonical MAC: lowercase, ``-`` → ``:``, stripped. Blank/None → None.

    Different discovery sources emit MACs in different casing/separators (ARP is
    lowercase ``bc:24:11:..``, Proxmox config is often uppercase ``BC:24:11:..``).
    Canonicalizing on write *and* on compare lets cross-source dedup match a
    device by MAC with a plain ``==`` — the join key for merging an IP-scanned
    row with a Proxmox-imported one.

    Octets are zero-padded too (homelable #558): macOS ``arp -a`` drops leading
    zeros (``2:c4:b5:83:1a:71``) where Proxmox and UniFi report
    ``02:c4:b5:83:1a:71``, and left as they were the two never compared equal.
    Anything that is not six colon-separated hex octets is returned lowercased
    but otherwise as given, rather than guessed at.
    """
    if not mac:
        return None
    normalized = mac.strip().lower().replace("-", ":")
    octets = normalized.split(":")
    if len(octets) == 6 and all(_MAC_OCTET.fullmatch(o) for o in octets):
        return ":".join(o.zfill(2) for o in octets)
    return normalized or None


class ProxmoxError(Exception):
    """Sanitized, credential-free Proxmox failure surfaced to the client."""


def _sanitize_proxmox_error(exc: BaseException) -> str:
    """Return a generic, credential-free message for a Proxmox/HTTP error.

    Raw client errors can echo the request URL and, worse, an
    ``Authorization: PVEAPIToken=...=<secret>`` header. Map known patterns to
    coarse categories so the token never reaches an API client; the original
    exception is logged at WARNING for operators.
    """
    _LOGGER.warning("Proxmox error (sanitized for client): %r", exc)
    if isinstance(exc, aiohttp.ClientResponseError):
        code = exc.status
        if code in (401, 403):
            return "Authentication failed — check the API token and its permissions"
        if code == 404:
            return "Proxmox API path not found — is this a Proxmox VE host?"
        return f"Proxmox API returned HTTP {code}"
    raw = str(exc).lower()
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)) or "timed out" in raw or "timeout" in raw:
        return "Connection to Proxmox host timed out"
    if "name or service not known" in raw or "getaddrinfo" in raw or "nodename nor servname" in raw:
        return "Proxmox host could not be resolved"
    if "refused" in raw:
        return "Connection refused by Proxmox host"
    if "certificate" in raw or "ssl" in raw or "tls" in raw:
        return "TLS verification failed — enable 'skip TLS verify' for self-signed certs"
    return "Proxmox connection failed"


def _auth_header(token_id: str, token_secret: str) -> dict[str, str]:
    return {"Authorization": f"PVEAPIToken={token_id}={token_secret}"}


def _gb(value: Any) -> float | None:
    """Convert a byte count to GB (1 decimal). None/0 → None."""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if num <= 0:
        return None
    return round(num / _BYTES_PER_GB, 1)


def _int_or_none(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _guest_type_to_homelable(kind: str) -> str:
    """qemu → vm, lxc → lxc (both existing homelable node types)."""
    return "vm" if kind == "qemu" else "lxc"


def _extract_qemu_ip(agent_payload: dict[str, Any] | None) -> str | None:
    """Pull the first non-loopback IPv4 from a qemu guest-agent interfaces reply."""
    if not agent_payload:
        return None
    result = agent_payload.get("result")
    if not isinstance(result, list):
        return None
    for iface in result:
        if not isinstance(iface, dict):
            continue
        for addr in iface.get("ip-addresses") or []:
            if not isinstance(addr, dict):
                continue
            if addr.get("ip-address-type") != "ipv4":
                continue
            ip = addr.get("ip-address")
            if isinstance(ip, str) and ip and not ip.startswith("127."):
                return ip
    return None


def _extract_lxc_ip(config_payload: dict[str, Any] | None) -> str | None:
    """Parse a static IPv4 from an LXC ``net0`` config string (skip dhcp)."""
    if not config_payload:
        return None
    net0 = config_payload.get("net0")
    if not isinstance(net0, str):
        return None
    match = _LXC_IP_RE.search(net0)
    return match.group(1) if match else None


def _lxc_iface_ipv4(iface: Any) -> str | None:
    """Non-loopback IPv4 of one ``/lxc/{vmid}/interfaces`` entry (``inet`` is
    ``"a.b.c.d/nn"``), prefix stripped."""
    if not isinstance(iface, dict):
        return None
    inet = iface.get("inet")
    if not isinstance(inet, str):
        return None
    ip = inet.split("/", 1)[0].strip()
    if not _IPV4_RE.fullmatch(ip) or ip.startswith(("127.", "169.254.")):
        return None
    return ip


def _extract_lxc_live_net(
    payload: Any, mac: str | None = None
) -> tuple[str | None, str | None]:
    """Live ``(ip, mac)`` of a running container from ``/lxc/{vmid}/interfaces``.

    Covers ``ip=dhcp`` containers, whose config holds no address — e.g. a fixed
    address handed out by a router's static DHCP mapping. Prefer the interface
    whose ``hwaddr`` is the ``net0`` MAC: a container running Docker lists
    ``docker0`` / ``br-*`` bridges whose addresses repeat across guests. If that
    interface is listed but has no IPv4 yet (link still coming up), return no IP
    so the caller keeps the static config address rather than a bridge's.

    With no ``net0`` MAC, or none listed, fall back to the first usable IPv4 on
    an interface that is not a known bridge / virtual link
    (``_VIRTUAL_IFACE_RE``); loopback and link-local are never used. The
    returned MAC is the one of the interface the IP came from, so a ``net0``
    without ``hwaddr`` still yields one.
    """
    if not isinstance(payload, list):
        return None, None
    wanted = normalize_mac(mac)
    if wanted:
        for iface in payload:
            if isinstance(iface, dict) and normalize_mac(iface.get("hwaddr")) == wanted:
                return _lxc_iface_ipv4(iface), wanted
    for iface in payload:
        if not isinstance(iface, dict):
            continue
        name = iface.get("name")
        if isinstance(name, str) and _VIRTUAL_IFACE_RE.match(name):
            continue
        ip = _lxc_iface_ipv4(iface)
        if ip:
            return ip, normalize_mac(iface.get("hwaddr"))
    return None, None


def _extract_net_mac(config_payload: dict[str, Any] | None) -> str | None:
    """Parse the NIC MAC from a qemu/lxc ``net0`` config string (normalized).

    Works agent-free for both guest kinds and for stopped guests — the sole
    identity we can reliably cross-match against an ARP-scanned device.
    """
    if not config_payload:
        return None
    net0 = config_payload.get("net0")
    if not isinstance(net0, str):
        return None
    match = _NET_MAC_RE.search(net0)
    return normalize_mac(match.group(1)) if match else None


def _host_node(
    raw: dict[str, Any], ip: str | None = None
) -> dict[str, Any] | None:
    """Build a homelable ``proxmox`` host node from a ``/nodes`` entry.

    ``/nodes`` carries no address, so ``ip`` is resolved by the caller from
    ``/cluster/status`` — without it a host imports with no join key at all and
    can never merge with its ARP-scanned twin. The host MAC is not exposed by
    any PVE endpoint; the IP is the only cross-source key, and a later scan
    fills the MAC in on merge.
    """
    name = raw.get("node")
    if not name:
        return None
    ieee = f"pve-node-{name}"
    return {
        "id": ieee,
        "label": name,
        "type": "proxmox",
        "ieee_address": ieee,
        "hostname": name,
        "ip": ip or raw.get("ip") or None,
        "mac": None,
        "status": "online" if raw.get("status") == "online" else "offline",
        "cpu_count": _int_or_none(raw.get("maxcpu")),
        "ram_gb": _gb(raw.get("maxmem")),
        "disk_gb": _gb(raw.get("maxdisk")),
        "vendor": "Proxmox VE",
        "model": None,
        "parent_ieee": None,
    }


def _guest_node(
    raw: dict[str, Any], host_name: str, kind: str, ip: str | None, mac: str | None = None
) -> dict[str, Any] | None:
    """Build a homelable vm/lxc node from a ``/qemu`` or ``/lxc`` list entry."""
    vmid = raw.get("vmid")
    if vmid is None:
        return None
    ieee = f"pve-{host_name}-{vmid}"
    node_type = _guest_type_to_homelable(kind)
    name = raw.get("name") or f"{node_type}-{vmid}"
    return {
        "id": ieee,
        "label": name,
        "type": node_type,
        "ieee_address": ieee,
        "hostname": name,
        "ip": ip,
        "mac": mac,
        "status": "online" if raw.get("status") == "running" else "offline",
        "cpu_count": _int_or_none(raw.get("maxcpu") or raw.get("cpus")),
        "ram_gb": _gb(raw.get("maxmem")),
        "disk_gb": _gb(raw.get("maxdisk")),
        "vendor": "Proxmox VE",
        "model": kind.upper(),
        "vmid": vmid,
        "parent_ieee": f"pve-node-{host_name}",
    }


def build_proxmox_properties(node: dict[str, Any]) -> list[dict[str, Any]]:
    """Build a NodeProperty list for a Proxmox device (specs + identity).

    Icons match the existing hardware-property convention (``Cpu`` /
    ``MemoryStick`` / ``HardDrive``). All rows default ``visible=False`` — the
    user opts in from the right panel, same as the mesh importers.
    """
    props: list[dict[str, Any]] = []
    vmid = node.get("vmid")
    if vmid is not None:
        props.append({"key": "VMID", "value": str(vmid), "icon": None, "visible": False})
    if node.get("model"):
        props.append({"key": "Kind", "value": node["model"], "icon": None, "visible": False})
    if node.get("cpu_count") is not None:
        props.append({"key": "CPU Cores", "value": str(node["cpu_count"]), "icon": "Cpu", "visible": False})
    if node.get("ram_gb") is not None:
        props.append({"key": "RAM", "value": f"{node['ram_gb']} GB", "icon": "MemoryStick", "visible": False})
    if node.get("disk_gb") is not None:
        props.append({"key": "Disk", "value": f"{node['disk_gb']} GB", "icon": "HardDrive", "visible": False})
    props.append({"key": "Source", "value": "Proxmox VE", "icon": None, "visible": False})
    return props


def build_proxmox_cluster_links(nodes: list[dict[str, Any]]) -> list[tuple[str, str]]:
    """Chain host nodes (``type == 'proxmox'``) into cluster links.

    Hosts from one import belong to the same cluster, so they are linked
    host↔host (rendered as ``cluster`` edges via left/right handles, distinct
    from the vertical host→guest ``virtual`` edges). Returns consecutive
    ``(source_ieee, target_ieee)`` pairs, or ``[]`` for a single host. Mirrors
    the frontend ``buildProxmoxClusterEdges``.
    """
    hosts = [n["ieee_address"] for n in nodes if n.get("type") == "proxmox" and n.get("ieee_address")]
    if len(hosts) < 2:
        return []
    return [(hosts[i], hosts[i + 1]) for i in range(len(hosts) - 1)]


def guest_visibility_advisory(nodes: list[dict[str, Any]]) -> str | None:
    """Non-fatal advisory when hosts import but no VMs/LXC were visible.

    A Proxmox API token that lacks ``VM.Audit`` sees empty ``qemu``/``lxc`` lists
    (HTTP 200, no error), so only host nodes come through. The usual cause is a
    privilege-separated token whose effective rights are the *intersection* with
    the user's rights. Surface that instead of a silent success.
    """
    hosts = sum(1 for n in nodes if n.get("type") == "proxmox")
    guests = len(nodes) - hosts
    if hosts and not guests:
        return (
            f"Imported {hosts} host(s) but no VMs or LXC were visible to the API "
            "token. Grant the PVEAuditor role at path '/' to BOTH the token and "
            "the user (privilege-separated tokens get the intersection of token "
            "and user rights), then re-import."
        )
    return None


def _parse_inventory(
    hosts_raw: list[dict[str, Any]],
    guests_by_host: dict[str, list[dict[str, Any]]],
    host_ips: dict[str, str] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Assemble (nodes, edges) from fetched host + guest data.

    ``guests_by_host`` maps host name → list of already-normalized guest node
    dicts. ``host_ips`` maps host name → management IP (from
    ``/cluster/status``). Edges are one host→guest link per guest (materialized
    as canvas edges on approval, mirroring the mesh link mechanism).
    """
    host_ips = host_ips or {}
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    seen: set[str] = set()

    for raw in hosts_raw:
        host = _host_node(raw, host_ips.get(raw.get("node")))
        if host is None or host["id"] in seen:
            continue
        seen.add(host["id"])
        nodes.append(host)

    for host_name, guests in guests_by_host.items():
        host_ieee = f"pve-node-{host_name}"
        for guest in guests:
            if guest["id"] in seen:
                continue
            seen.add(guest["id"])
            nodes.append(guest)
            edges.append({"source": host_ieee, "target": guest["id"]})

    return nodes, edges


def _base_url(host: str, port: int) -> str:
    return f"https://{host}:{port}/api2/json"


async def _get_json(
    session: aiohttp.ClientSession, url: str, headers: dict[str, str], verify_tls: bool
) -> Any:
    timeout = aiohttp.ClientTimeout(total=_TOTAL_TIMEOUT, connect=_CONNECT_TIMEOUT)
    async with session.get(
        url, headers=headers, ssl=verify_tls, timeout=timeout, raise_for_status=True
    ) as resp:
        payload = await resp.json()
    return payload.get("data") if isinstance(payload, dict) else None


async def _token_has_permissions(
    session: aiohttp.ClientSession, base: str, headers: dict[str, str], verify_tls: bool
) -> bool:
    """True if the API token holds *any* ACL.

    Proxmox list endpoints (``/qemu``, ``/lxc``) silently return an empty ``200``
    when the token lacks ``VM.Audit`` — indistinguishable from a host that
    genuinely has no guests. ``GET /access/permissions`` returns ``{}`` for a
    token with no ACL at all, the common misconfiguration. Best-effort: on any
    error assume permissions exist so we never block a valid import.
    """
    try:
        perms = await _get_json(session, f"{base}/access/permissions", headers, verify_tls)
    except (aiohttp.ClientError, TimeoutError):
        return True
    return bool(perms) if isinstance(perms, dict) else True


async def fetch_proxmox_inventory(
    hass: HomeAssistant,
    host: str,
    port: int,
    token_id: str,
    token_secret: str,
    verify_tls: bool = True,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Fetch hosts + VMs + LXC from a Proxmox VE host, return (nodes, edges).

    Raises:
        ProxmoxError: transport/DNS/TLS/HTTP failures (sanitized message).
        ValueError: malformed API response.
    """
    session = async_get_clientsession(hass, verify_ssl=verify_tls)
    base = _base_url(host, port)
    headers = _auth_header(token_id, token_secret)
    guests_by_host: dict[str, list[dict[str, Any]]] = {}

    try:
        hosts_raw = await _get_json(session, f"{base}/nodes", headers, verify_tls)
        if not isinstance(hosts_raw, list):
            raise ValueError("Malformed /nodes response")

        host_ips = await _fetch_host_ips(session, base, headers, verify_tls)
        _fill_local_host_ip(hosts_raw, host_ips, host)

        for host_entry in hosts_raw:
            name = host_entry.get("node")
            if not name or host_entry.get("status") != "online":
                # Offline nodes can't be queried for guests; still shown as host.
                continue
            guests_by_host[name] = await _fetch_host_guests(
                session, base, headers, verify_tls, name
            )
    except (aiohttp.ClientError, TimeoutError) as exc:
        raise ProxmoxError(_sanitize_proxmox_error(exc)) from exc

    return _parse_inventory(hosts_raw, guests_by_host, host_ips)


async def _fetch_host_ips(
    session: aiohttp.ClientSession,
    base: str,
    headers: dict[str, str],
    verify_tls: bool,
) -> dict[str, str]:
    """Map host name → management IP from ``/cluster/status``. Never raises.

    ``/nodes`` has no address field, so this is the only API source for a host's
    IP — the sole key that lets an imported host merge with the same machine
    found by the IP scan. Answered by standalone installs too (one ``type=node``
    entry). Best-effort: a token without ``Sys.Audit`` just yields no IPs, and
    the import still returns hosts.
    """
    try:
        entries = await _get_json(session, f"{base}/cluster/status", headers, verify_tls)
    except (aiohttp.ClientError, TimeoutError) as exc:
        _LOGGER.warning("Proxmox /cluster/status failed, host IPs unresolved: %s", exc)
        return {}
    if not isinstance(entries, list):
        return {}
    return {
        entry["name"]: entry["ip"]
        for entry in entries
        if isinstance(entry, dict)
        and entry.get("type") == "node"
        and entry.get("name")
        and entry.get("ip")
    }


def _fill_local_host_ip(
    hosts_raw: list[dict[str, Any]], host_ips: dict[str, str], host: str
) -> None:
    """Fall back to the configured host address for the node we're talking to.

    Covers a token that can list ``/nodes`` but not ``/cluster/status``: if
    exactly one host is unresolved and the configured ``host`` is an IP literal,
    that address is by definition this node's. Mutates ``host_ips`` in place.
    """
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return
    unresolved = [
        name
        for raw in hosts_raw
        if (name := raw.get("node")) and name not in host_ips
    ]
    if len(unresolved) == 1:
        host_ips[unresolved[0]] = host


async def _fetch_host_guests(
    session: aiohttp.ClientSession,
    base: str,
    headers: dict[str, str],
    verify_tls: bool,
    host_name: str,
) -> list[dict[str, Any]]:
    """Fetch qemu + lxc guests for one host, resolving guest IPs best-effort."""
    guests: list[dict[str, Any]] = []

    for kind in ("qemu", "lxc"):
        try:
            entries = await _get_json(
                session, f"{base}/nodes/{host_name}/{kind}", headers, verify_tls
            )
        except (aiohttp.ClientError, TimeoutError) as exc:
            _LOGGER.warning("Proxmox %s list failed for %s: %s", kind, host_name, exc)
            continue
        if not isinstance(entries, list):
            continue
        for raw in entries:
            ip, mac = await _resolve_guest_net(
                session, base, headers, verify_tls, host_name, kind, raw
            )
            node = _guest_node(raw, host_name, kind, ip, mac)
            if node:
                guests.append(node)

    return guests


async def _resolve_guest_net(
    session: aiohttp.ClientSession,
    base: str,
    headers: dict[str, str],
    verify_tls: bool,
    host_name: str,
    kind: str,
    raw: dict[str, Any],
) -> tuple[str | None, str | None]:
    """Best-effort (ip, mac) for a guest. Never raises.

    - MAC comes from the guest ``/config`` net0 line for both kinds (agent-free,
      works for stopped guests) — the cross-source dedup key.
    - IP: qemu → guest agent (running only); lxc → live ``/interfaces`` when
      running (covers ``ip=dhcp``), else the static net0 config.
    Partial results are returned even if a later call fails.
    """
    vmid = raw.get("vmid")
    if vmid is None:
        return None, None
    ip: str | None = None
    mac: str | None = None
    try:
        if kind == "qemu":
            config = await _get_json(
                session, f"{base}/nodes/{host_name}/qemu/{vmid}/config", headers, verify_tls
            )
            mac = _extract_net_mac(config)
            if raw.get("status") == "running":
                data = await _get_json(
                    session,
                    f"{base}/nodes/{host_name}/qemu/{vmid}/agent/network-get-interfaces",
                    headers,
                    verify_tls,
                )
                ip = _extract_qemu_ip(data)
        else:
            config = await _get_json(
                session, f"{base}/nodes/{host_name}/lxc/{vmid}/config", headers, verify_tls
            )
            ip = _extract_lxc_ip(config)
            mac = _extract_net_mac(config)
            if raw.get("status") == "running":
                data = await _get_json(
                    session,
                    f"{base}/nodes/{host_name}/lxc/{vmid}/interfaces",
                    headers,
                    verify_tls,
                )
                live_ip, live_mac = _extract_lxc_live_net(data, mac)
                ip = live_ip or ip
                mac = mac or live_mac
    except (aiohttp.ClientError, TimeoutError):
        # Guest agent not installed / container stopped / no perms / PVE too old
        # for /interfaces. Keep whatever was resolved before the failure.
        pass
    return ip, mac


async def test_proxmox_connection(
    hass: HomeAssistant,
    host: str,
    port: int,
    token_id: str,
    token_secret: str,
    verify_tls: bool = True,
) -> tuple[bool, str]:
    """Quick reachability + auth check via ``GET /version``.

    Returns (connected, message). Never raises credentials outward.
    """
    session = async_get_clientsession(hass, verify_ssl=verify_tls)
    base = _base_url(host, port)
    headers = _auth_header(token_id, token_secret)
    try:
        data = await _get_json(session, f"{base}/version", headers, verify_tls)
        has_perms = await _token_has_permissions(session, base, headers, verify_tls)
        version = (data or {}).get("version", "?") if isinstance(data, dict) else "?"
        message = f"Connected to Proxmox VE {version}"
        if not has_perms:
            message += (
                " — warning: this API token has no permissions, so VMs and LXC "
                "will not be visible. Assign the PVEAuditor role at path '/' to the "
                "token in Proxmox (Datacenter → Permissions → API Token Permission)."
            )
        return True, message
    except (aiohttp.ClientError, TimeoutError) as exc:
        return False, _sanitize_proxmox_error(exc)
    except Exception as exc:  # noqa: BLE001 — surface a safe message, log the rest
        _LOGGER.exception("Unexpected error during Proxmox connection test")
        return False, _sanitize_proxmox_error(exc)
