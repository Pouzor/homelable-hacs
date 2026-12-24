"""UniFi Network controller client: adopted gear and clients for the inventory.

Port of homelable #433 (``backend/app/services/unifi_service.py``) with #554
(say why a login failed), #611 (443 default, ``host:port``) and #623 (API key)
folded in. ``httpx`` is swapped for an HA-managed aiohttp session; the rest
follows the standalone.

Two ways in, same classic endpoints (``/api/s/<site>/stat/device`` & co.):

- a session cookie from ``POST /api/auth/login`` (UniFi OS) or ``/api/login``
  (legacy controller);
- an API key sent as ``X-API-KEY``, no login at all — the only way into a
  Fabric console, which holds no local users (standalone #612).

Each call runs in its own session with its own cookie jar: the UniFi login
cookie must neither land in HA's shared jar nor be dropped by it, and aiohttp's
default jar refuses cookies from a bare IP — which is how most controllers are
reached.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import aiohttp
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_create_clientsession

from .const import UNIFI_CLIENT_SOURCE, UNIFI_SOURCE

_LOGGER = logging.getLogger(__name__)

_LOGIN_TIMEOUT = 10
_FETCH_TIMEOUT = 15


class UnifiApiError(ConnectionError):
    """No UniFi API path answered 200 for a request.

    Distinct from "the controller answered with an empty list": a wrong site
    name returns 401 ``api.err.NoSiteContext``, which must not read as a healthy
    controller with nothing in it.
    """


class UnifiLoginError(ConnectionError):
    """The controller refused or never answered the login, with the reason.

    One catch-all "invalid credentials or unreachable host" made a closed port,
    a UI.com account with MFA and a wrong password indistinguishable
    (standalone #551).
    """


# UniFi OS answers a cloud (UI.com) account with MFA enabled with this
# non-standard status and code; only a local admin can log in over the API.
_MFA_STATUS = 499
_MFA_CODE = "MFA_AUTH_REQUIRED"
_PORT_HINT = "UniFi OS gateways (UDM, UCG) listen on 443, a self-hosted controller on 8443"
_ACCOUNT_HINT = (
    "use a local admin account of the controller — a UI.com cloud account is not accepted"
)
_API_KEY_HINT = (
    "check the API key (Network → Settings → Control Plane → Integrations); "
    "a console that refuses keys on the classic API needs a local admin account instead"
)
_REDIRECTS = frozenset({301, 302, 303, 307, 308})

# Map UniFi device type codes to homelable node types.
_TYPE_MAP: dict[str, str] = {
    "ugw": "router",  # UniFi Security Gateway
    "udm": "router",  # UniFi Dream Machine / Dream Router
    "usg": "router",
    "usw": "switch",  # UniFi Switch
    "uap": "ap",  # UniFi Access Point
    "uxg": "router",  # UniFi Express Gateway
}


@dataclass(frozen=True)
class _Auth:
    """What every API request carries: a session cookie, or an API key header."""

    headers: dict[str, str]

    @property
    def api_key(self) -> bool:
        return "X-API-KEY" in self.headers


def split_target(raw: str | None) -> tuple[str, int | None]:
    """(host, port) from what a user typed in the host field; port None if unset.

    The field may carry a port (``10.0.0.1:443``) or be a pasted URL — joining
    it with the port field as-is built ``10.0.0.1:443:8443`` (standalone #551).
    A bare IPv6 address (several colons) is left whole.
    """
    raw = (raw or "").strip()
    if "://" in raw:
        parsed = urlsplit(raw)
        try:
            port = parsed.port
        except ValueError:
            port = None
        return parsed.hostname or raw, port
    host, sep, port_str = raw.rpartition(":")
    if sep and ":" not in host and port_str.isdigit():
        return host, int(port_str)
    return raw, None


def _base(host: str, port: int) -> str:
    # An IPv6 literal needs brackets in a URL.
    return f"https://[{host}]:{port}" if ":" in host else f"https://{host}:{port}"


def _session(hass: HomeAssistant, verify_tls: bool) -> aiohttp.ClientSession:
    """A private session on HA's connector; ``detach()`` it when done."""
    return async_create_clientsession(
        hass,
        verify_ssl=verify_tls,
        auto_cleanup=False,
        cookie_jar=aiohttp.CookieJar(unsafe=True),
    )


async def test_unifi_connection(
    hass: HomeAssistant,
    host: str,
    port: int,
    site: str,
    username: str = "",
    password: str = "",
    verify_tls: bool = False,
    known_clients: bool = False,
    active_clients: bool = False,
    api_key: str = "",
) -> tuple[bool, str, dict[str, int]]:
    """Test the controller and count what each selected source holds.

    Infrastructure is always counted — it doubles as the reachability check.
    The client sources are counted only when asked, so the panel can show how
    many rows a box would import before the user ticks it.
    """
    counts: dict[str, int] = {}
    session = _session(hass, verify_tls)
    try:
        auth = await _authenticate(session, host, port, username, password, api_key)
        counts["infrastructure"] = len(await _fetch_devices(session, host, port, site, auth))
        if known_clients:
            counts["known_clients"] = len(
                await _fetch_known_clients(session, host, port, site, auth)
            )
        if active_clients:
            counts["active_clients"] = len(await _fetch_clients(session, host, port, site, auth))
        return (
            True,
            f"Connected — {counts['infrastructure']} device(s) found in site '{site}'",
            counts,
        )
    except ConnectionError as exc:
        return False, str(exc), counts
    except Exception as exc:  # noqa: BLE001 — a test reports, it never raises
        _LOGGER.exception("Unexpected error during UniFi connection test")
        return False, str(exc), counts
    finally:
        session.detach()


async def fetch_unifi_inventory(
    hass: HomeAssistant,
    host: str,
    port: int,
    site: str,
    username: str = "",
    password: str = "",
    verify_tls: bool = False,
    infrastructure: bool = True,
    known_clients: bool = False,
    active_clients: bool = False,
    api_key: str = "",
) -> list[dict[str, Any]]:
    """Fetch the selected UniFi sources and return normalized dicts.

    - ``infrastructure`` — ``stat/device``, the adopted gear (AP, switch,
      gateway). Carries IP, model and firmware.
    - ``known_clients`` — ``list/user``, every client the controller has ever
      recorded. Persistent but thin: no IP, no point of attachment.
    - ``active_clients`` — ``stat/sta``, the sessions live right now. Carries
      the IP and the AP or switch port the client hangs off.

    A MAC seen by more than one source is merged once, live data winning over
    the persistent record. Raises ``ConnectionError`` (``UnifiLoginError`` /
    ``UnifiApiError``) when the controller cannot be read.
    """
    session = _session(hass, verify_tls)
    try:
        auth = await _authenticate(session, host, port, username, password, api_key)
        # Weakest source first: later sources overwrite the fields they know
        # better, and `list/user` knows the least.
        merged: dict[str, dict[str, Any]] = {}
        if known_clients:
            for raw in await _fetch_known_clients(session, host, port, site, auth):
                _merge(merged, normalize_client(raw))
        if active_clients:
            for raw in await _fetch_clients(session, host, port, site, auth):
                _merge(merged, normalize_client(raw))
        if infrastructure:
            for raw in await _fetch_devices(session, host, port, site, auth):
                _merge(merged, normalize_device(raw))
        return list(merged.values())
    finally:
        session.detach()


def _merge(acc: dict[str, dict[str, Any]], dev: dict[str, Any] | None) -> None:
    """Add ``dev`` to ``acc``, keyed by ieee, filling blanks on a known key."""
    if dev is None:
        return
    key = dev["ieee_address"]
    prev = acc.get(key)
    if prev is None:
        acc[key] = dev
        return
    # Same device from a richer source: take its values, keep what it lacks.
    for field, value in dev.items():
        if field == "properties":
            keys = {p["key"] for p in value}
            value = value + [p for p in prev["properties"] if p["key"] not in keys]
        if value:
            prev[field] = value


def _refuse_cloud_portal(host: str) -> None:
    hostname = host.lower().rstrip(".")
    if hostname == "ui.com" or hostname.endswith(".ui.com"):
        raise UnifiLoginError(
            f"Login failed: {host} is Ubiquiti's cloud portal, not a controller — "
            "enter the LAN IP of your gateway or controller"
        )


async def _authenticate(
    session: aiohttp.ClientSession,
    host: str,
    port: int,
    username: str,
    password: str,
    api_key: str,
) -> _Auth:
    """An API key when given — no login request — else a session login.

    The login cookie stays in the session's own jar and rides on every later
    request of this session.
    """
    _refuse_cloud_portal(host)
    if api_key:
        return _Auth(headers={"X-API-KEY": api_key})
    await _login(session, host, port, username, password)
    headers: dict[str, str] = {}
    # UniFi OS wants the CSRF token back on requests made with its cookie.
    for cookie in session.cookie_jar:
        if cookie.key == "csrf_token":
            headers["X-CSRF-Token"] = cookie.value
    return _Auth(headers=headers)


async def _login(
    session: aiohttp.ClientSession,
    host: str,
    port: int,
    username: str,
    password: str,
) -> None:
    """Try both UniFi OS and legacy controller login paths.

    Returns once a path answered with a session cookie, or raises
    UnifiLoginError naming why it failed: unreachable host, timeout, MFA, rate
    limit or rejected credentials.
    """
    base = _base(host, port)
    payload = {"username": username, "password": password}
    failures: list[str] = []
    rejected = False
    timeout = aiohttp.ClientTimeout(total=_LOGIN_TIMEOUT)

    # UniFi OS (Dream Machine series) uses /api/auth/login.
    for path in ("/api/auth/login", "/api/login"):
        try:
            async with session.post(
                f"{base}{path}", json=payload, timeout=timeout
            ) as resp:
                status = resp.status
                detail = await _error_detail(resp)
                has_cookie = bool(resp.cookies)
        except aiohttp.ClientConnectorError as exc:
            # Same host and port for both paths: the next one cannot do better.
            raise UnifiLoginError(
                f"Cannot reach {host}:{port} ({exc}) — {_PORT_HINT}"
            ) from exc
        except TimeoutError as exc:
            raise UnifiLoginError(
                f"Login failed: {host}:{port} did not answer in time — {_PORT_HINT}"
            ) from exc
        except aiohttp.ClientError as exc:
            failures.append(f"{path} → {exc}")
            continue

        if status in (200, 201):
            if has_cookie:
                return
            failures.append(f"{path} → HTTP {status} without a session cookie")
        elif status == _MFA_STATUS or _MFA_CODE in detail:
            raise UnifiLoginError(f"Login failed: this account has MFA enabled — {_ACCOUNT_HINT}")
        elif status == 429:
            raise UnifiLoginError(
                "Login failed: the controller is rate-limiting logins after too many "
                "attempts — wait a few minutes before retrying"
            )
        else:
            rejected = rejected or status in (400, 401, 403)
            failures.append(f"{path} → HTTP {status}" + (f" {detail}" if detail else ""))

    tried = "; ".join(failures)
    if rejected:
        raise UnifiLoginError(f"Login failed: credentials rejected ({tried}) — {_ACCOUNT_HINT}")
    raise UnifiLoginError(
        f"Login failed: no UniFi login endpoint answered ({tried}) — {_PORT_HINT}"
    )


async def _error_detail(resp: aiohttp.ClientResponse) -> str:
    """The controller's own error code, from either API dialect, or ''."""
    try:
        body = await resp.json(content_type=None)
    except (ValueError, aiohttp.ClientError):
        return ""
    if not isinstance(body, dict):
        return ""
    meta = body.get("meta")
    legacy = meta.get("msg") if isinstance(meta, dict) else None
    return str(body.get("code") or body.get("message") or legacy or "")


async def _get_list(
    session: aiohttp.ClientSession,
    host: str,
    port: int,
    auth: _Auth,
    paths: list[str],
    what: str,
) -> list[dict[str, Any]]:
    """GET the first of ``paths`` that answers 200 and return its ``data`` list.

    Raises UnifiApiError when none does, so a wrong site (401
    ``api.err.NoSiteContext``) or a missing endpoint is reported instead of
    passing for an empty result.
    """
    base = _base(host, port)
    timeout = aiohttp.ClientTimeout(total=_FETCH_TIMEOUT)
    failures: list[str] = []
    key_refused = False
    # UniFi OS proxy path first, then the legacy one.
    for path in paths:
        try:
            async with session.get(
                f"{base}{path}",
                headers=auth.headers,
                # A key must never follow a redirect to another host.
                allow_redirects=not auth.api_key,
                timeout=timeout,
            ) as resp:
                if resp.status == 200:
                    body = await resp.json(content_type=None)
                    data = body.get("data", []) if isinstance(body, dict) else []
                    return data if isinstance(data, list) else []
                if auth.api_key and resp.status in _REDIRECTS:
                    failures.append(
                        f"{path} → HTTP {resp.status} redirect, not followed with an API key"
                    )
                    continue
                failures.append(f"{path} → HTTP {resp.status}")
                # A wrong site is a 401 too; only an unexplained one blames the key.
                if resp.status in (401, 403) and "NoSiteContext" not in await _error_detail(
                    resp
                ):
                    key_refused = True
        except (aiohttp.ClientError, TimeoutError, ValueError) as exc:
            failures.append(f"{path} → {exc or type(exc).__name__}")
    message = f"UniFi {what} endpoint unavailable ({'; '.join(failures)})"
    if auth.api_key and key_refused:
        message += f" — {_API_KEY_HINT}"
    raise UnifiApiError(message)


async def _fetch_devices(
    session: aiohttp.ClientSession, host: str, port: int, site: str, auth: _Auth
) -> list[dict[str, Any]]:
    """Adopted gear (``stat/device``)."""
    return await _get_list(
        session,
        host,
        port,
        auth,
        [f"/proxy/network/api/s/{site}/stat/device", f"/api/s/{site}/stat/device"],
        "device",
    )


async def _fetch_clients(
    session: aiohttp.ClientSession, host: str, port: int, site: str, auth: _Auth
) -> list[dict[str, Any]]:
    """Connected client stations (``stat/sta``)."""
    return await _get_list(
        session,
        host,
        port,
        auth,
        [f"/proxy/network/api/s/{site}/stat/sta", f"/api/s/{site}/stat/sta"],
        "active client",
    )


async def _fetch_known_clients(
    session: aiohttp.ClientSession, host: str, port: int, site: str, auth: _Auth
) -> list[dict[str, Any]]:
    """Every client the controller knows of (``list/user``).

    Persistent records, kept after the client disconnects — and thin: a manual
    entry carries little more than a MAC, a name and an OUI.
    """
    return await _get_list(
        session,
        host,
        port,
        auth,
        [f"/proxy/network/api/s/{site}/list/user", f"/api/s/{site}/list/user"],
        "known client",
    )


def _prop(key: str, value: str, icon: str | None = None) -> dict[str, Any]:
    """One NodeProperty row, hidden until the user opts in from the panel."""
    return {"key": key, "value": value, "icon": icon, "visible": False}


def normalize_device(d: dict[str, Any]) -> dict[str, Any]:
    """A raw UniFi device record (``stat/device``) as an inventory dict."""
    raw_type = (d.get("type") or "").lower()
    node_type = _TYPE_MAP.get(raw_type, "device")

    mac = (d.get("mac") or "").lower()
    ip = d.get("ip") or None
    name = d.get("name") or d.get("hostname") or mac or "unknown"
    model = d.get("model") or None
    version = d.get("version") or None

    props: list[dict[str, Any]] = []
    if raw_type:
        props.append(_prop("UniFi type", raw_type, "Tag"))
    if model:
        props.append(_prop("Model", model, "Box"))
    if version:
        props.append(_prop("Firmware", version, "CircuitBoard"))
    uptime = d.get("uptime")
    if uptime is not None:
        props.append(_prop("Uptime (s)", str(uptime), "Clock"))

    return {
        "ieee_address": f"unifi-{mac}" if mac else f"unifi-{name}",
        "mac": mac,
        "ip": ip,
        "hostname": name,
        "label": name,
        "type": node_type,
        "vendor": "Ubiquiti",
        "model": model,
        "properties": props,
        "raw_type": raw_type,
        "source": UNIFI_SOURCE,
    }


def normalize_client(d: dict[str, Any]) -> dict[str, Any] | None:
    """A UniFi client record (``list/user`` or ``stat/sta``) as an inventory dict.

    None for a record with no MAC — the only key both endpoints guarantee, and
    the one the inventory dedupes on.
    """
    mac = (d.get("mac") or "").lower()
    if not mac:
        return None

    name = d.get("name") or d.get("hostname") or d.get("display_name") or mac
    # stat/sta carries the live lease; list/user only ever a reservation.
    # Network 10.x drops `ip` from both client endpoints and reports the lease in
    # `last_ip` only. `fixed_ip` comes last: UniFi keeps it after the reservation
    # is switched off, so it can name an address the client left.
    ip = d.get("ip") or d.get("last_ip") or d.get("fixed_ip") or None
    wired = d.get("is_wired")

    props: list[dict[str, Any]] = []
    if wired is not None:
        props.append(
            _prop(
                "Connection",
                "wired" if wired else "wifi",
                "EthernetPort" if wired else "Wifi",
            )
        )
    uplink = d.get("sw_mac") or d.get("ap_mac")
    if uplink:
        label = "Switch" if d.get("sw_mac") else "Access point"
        props.append(_prop(label, str(uplink).lower(), "Network"))
    port = d.get("sw_port")
    if port is not None:
        props.append(_prop("Switch port", str(port), "EthernetPort"))
    for field, label, icon in (
        ("essid", "SSID", "Wifi"),
        ("network", "Network", "Globe"),
        ("oui", "OUI", "Tag"),
    ):
        value = d.get(field)
        if value:
            props.append(_prop(label, str(value), icon))

    return {
        "ieee_address": f"unifi-{mac}",
        "mac": mac,
        "ip": ip,
        "hostname": name,
        "label": name,
        # UniFi says nothing reliable about what a client *is*; the user retypes
        # it on approve, like any other discovery.
        "type": "computer",
        "vendor": d.get("oui") or None,
        "model": None,
        "properties": props,
        "raw_type": "client",
        "source": UNIFI_CLIENT_SOURCE,
    }
