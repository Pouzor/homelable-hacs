"""Tests for the scanner module."""
from unittest.mock import AsyncMock, patch

import pytest

from custom_components.homelable import scanner, tcp_scanner


@pytest.fixture(autouse=True)
def drain_scan_executor():
    """Join the scanner's own thread pool so HA's leak check stays meaningful.

    Production drops it with `wait=False` — never block the event loop on
    unload — but a test must not hand its worker threads to the next one.
    """
    yield
    executor = scanner._executor
    scanner.shutdown_executor()
    if executor is not None:
        executor.shutdown(wait=True)


@pytest.mark.asyncio
async def test_run_scan_invalid_cidr_raises() -> None:
    """An invalid CIDR range surfaces as ValueError."""
    with pytest.raises(ValueError, match="Invalid CIDR range"):
        await scanner.run_scan(["not-a-cidr"])


@pytest.mark.asyncio
async def test_run_scan_rejects_oversized_range() -> None:
    """A mistyped prefix (/8 instead of /24) must fail fast, not exhaust memory."""
    # Both network entry points are mocked: without the guard this fails, it never scans.
    with (
        patch.object(scanner, "_scan_target", AsyncMock(return_value=[])) as scan,
        patch.object(scanner, "_mdns_discover", AsyncMock(return_value=[])) as mdns,
        pytest.raises(ValueError, match="too large"),
    ):
        await scanner.run_scan(["192.168.50.0/8"])
    scan.assert_not_called()
    mdns.assert_not_called()


@pytest.mark.asyncio
async def test_run_scan_returns_enriched_devices() -> None:
    """Scan output carries services + suggested_type + discovery_source."""

    async def _fake_scan(target: str, **_kwargs) -> list[dict]:
        return [
            {
                "ip": "10.0.0.5",
                "hostname": "dev.local",
                "mac": "AA:BB:CC:DD:EE:FF",
                "os": None,
                "open_ports": [{"port": 22, "protocol": "tcp", "banner": "OpenSSH"}],
            }
        ]

    async def _no_mdns(*_args, **_kwargs) -> list[dict]:
        return []

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _no_mdns),
    ):
        devices = await scanner.run_scan(["10.0.0.0/24"])

    assert len(devices) == 1
    dev = devices[0]
    assert dev["ip"] == "10.0.0.5"
    assert dev["discovery_source"] == "tcp"
    assert "services" in dev
    assert "suggested_type" in dev


@pytest.mark.asyncio
async def test_run_scan_excludes_ips() -> None:
    """IPs in exclude_ips are skipped."""

    async def _fake_scan(target: str, **_kwargs) -> list[dict]:
        return [
            {"ip": "10.0.0.5", "hostname": None, "mac": None, "os": None, "open_ports": []},
            {"ip": "10.0.0.6", "hostname": None, "mac": None, "os": None, "open_ports": []},
        ]

    async def _no_mdns(*_args, **_kwargs) -> list[dict]:
        return []

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _no_mdns),
    ):
        devices = await scanner.run_scan(
            ["10.0.0.0/24"], exclude_ips={"10.0.0.5"}
        )

    assert [d["ip"] for d in devices] == ["10.0.0.6"]


@pytest.mark.asyncio
async def test_run_scan_dedups_across_sources() -> None:
    """Same IP from TCP scan + mdns surfaces once (TCP wins)."""

    async def _fake_scan(target: str, **_kwargs) -> list[dict]:
        return [
            {
                "ip": "10.0.0.7",
                "hostname": "from-tcp",
                "mac": "AA:BB:CC:00:00:01",
                "os": None,
                "open_ports": [],
            }
        ]

    async def _fake_mdns(*_args, **_kwargs) -> list[dict]:
        return [
            {
                "ip": "10.0.0.7",
                "hostname": "from-mdns",
                "mac": None,
                "os": None,
                "open_ports": [],
            }
        ]

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _fake_mdns),
    ):
        devices = await scanner.run_scan(["10.0.0.0/24"])

    assert len(devices) == 1
    assert devices[0]["discovery_source"] == "tcp"
    assert devices[0]["hostname"] == "from-tcp"


@pytest.mark.asyncio
async def test_run_scan_cancel_short_circuits() -> None:
    """Cancelling a run_id prevents further hosts from being processed."""

    async def _fake_scan(target: str, **_kwargs) -> list[dict]:
        scanner.request_cancel("test-run")
        return [
            {"ip": "10.0.0.5", "hostname": None, "mac": None, "os": None, "open_ports": []}
        ]

    async def _no_mdns(*_args, **_kwargs) -> list[dict]:
        return []

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _no_mdns),
    ):
        devices = await scanner.run_scan(["10.0.0.0/24"], run_id="test-run")

    assert devices == []


@pytest.mark.asyncio
async def test_phase2_dispatches_to_tcp_connect_scan() -> None:
    """_phase2_port_scan delegates per-host work to tcp_connect_scan."""
    alive = {
        "10.0.0.5": {"ip": "10.0.0.5", "hostname": None, "mac": None, "os": None, "open_ports": []},
    }

    async def _fake_tcp(host: dict, ports: tuple[int, ...], **_kw) -> dict:
        host["open_ports"] = [{"port": 80, "protocol": "tcp", "banner": "nginx"}]
        return host

    with patch.object(scanner, "tcp_connect_scan", _fake_tcp):
        results = await scanner._phase2_port_scan(alive)

    assert len(results) == 1
    assert results[0]["open_ports"] == [{"port": 80, "protocol": "tcp", "banner": "nginx"}]


@pytest.mark.asyncio
async def test_phase2_invokes_on_host_done_callback() -> None:
    """Per-host callback fires once tcp_connect_scan returns."""
    alive = {
        "10.0.0.5": {"ip": "10.0.0.5", "hostname": None, "mac": None, "os": None, "open_ports": []},
    }
    seen: list[dict] = []

    async def _fake_tcp(host: dict, ports: tuple[int, ...], **_kw) -> dict:
        host["open_ports"] = [{"port": 22, "protocol": "tcp", "banner": ""}]
        return host

    async def _on_done(host: dict) -> None:
        seen.append(host)

    with patch.object(scanner, "tcp_connect_scan", _fake_tcp):
        await scanner._phase2_port_scan(alive, on_host_done=_on_done)

    assert len(seen) == 1
    assert seen[0]["ip"] == "10.0.0.5"
    assert seen[0]["open_ports"][0]["port"] == 22


# ── Deep scan (extra port ranges + HTTP probe) ────────────────────────────────

def test_valid_port_range_accepts_single_and_range() -> None:
    assert scanner._valid_port_range("8080")
    assert scanner._valid_port_range("8000-8100")
    assert not scanner._valid_port_range("0")
    assert not scanner._valid_port_range("70000")
    assert not scanner._valid_port_range("8100-8000")  # inverted
    assert not scanner._valid_port_range("abc")


def test_build_port_list_appends_extra_ranges_without_dupes() -> None:
    """Extra ranges expand and append; ports already in the base list are skipped."""
    result = scanner._build_port_list(["8000-8002", "80"])
    # 80 is already in the base list → not duplicated; 8000 too. 8001/8002 are new.
    assert result[: len(scanner._PORT_LIST)] == scanner._PORT_LIST
    extra = result[len(scanner._PORT_LIST):]
    assert 80 not in extra
    assert set(extra) == {8001, 8002}


def test_build_port_list_empty_is_base() -> None:
    assert scanner._build_port_list(None) == scanner._PORT_LIST
    assert scanner._build_port_list([]) == scanner._PORT_LIST


@pytest.mark.asyncio
async def test_run_scan_deep_scan_passes_extended_port_list() -> None:
    """Deep-scan extra ranges reach _scan_target as an extended port_list."""
    seen_ports: dict[str, tuple[int, ...]] = {}

    async def _fake_scan(target: str, *, port_list=scanner._PORT_LIST, **_kwargs) -> list[dict]:
        seen_ports["ports"] = port_list
        return []

    async def _no_mdns(*_args, **_kwargs) -> list[dict]:
        return []

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _no_mdns),
    ):
        await scanner.run_scan(
            ["10.0.0.0/24"],
            deep_scan=scanner.DeepScanOptions(http_ranges=["9000-9001"]),
        )

    assert 9000 in seen_ports["ports"]
    assert 9001 in seen_ports["ports"]


@pytest.mark.asyncio
async def test_run_scan_http_probe_identifies_custom_port_service() -> None:
    """With the probe on, a port:null http_regex signature matches a custom port."""

    async def _fake_scan(target: str, **_kwargs) -> list[dict]:
        return [
            {
                "ip": "10.0.0.5",
                "hostname": None,
                "mac": None,
                "os": None,
                "open_ports": [{"port": 39000, "protocol": "tcp", "banner": ""}],
            }
        ]

    async def _no_mdns(*_args, **_kwargs) -> list[dict]:
        return []

    async def _fake_probe(ip, open_ports, verify_tls=False):  # noqa: ANN001, ANN201
        return [{**p, "http_signals": {"title": "Jellyfin", "headers": {}}} for p in open_ports]

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _no_mdns),
        patch.object(scanner, "probe_open_ports", _fake_probe),
    ):
        devices = await scanner.run_scan(
            ["10.0.0.0/24"],
            deep_scan=scanner.DeepScanOptions(http_probe_enabled=True),
        )

    names = [s["service_name"] for s in devices[0]["services"]]
    assert "Jellyfin" in names


@pytest.mark.asyncio
async def test_run_scan_probe_not_called_when_disabled() -> None:
    """No probe runs on a standard scan — behaviour is unchanged."""
    called = {"n": 0}

    async def _fake_scan(target: str, **_kwargs) -> list[dict]:
        return [
            {
                "ip": "10.0.0.5",
                "hostname": None,
                "mac": None,
                "os": None,
                "open_ports": [{"port": 39000, "protocol": "tcp", "banner": ""}],
            }
        ]

    async def _no_mdns(*_args, **_kwargs) -> list[dict]:
        return []

    async def _spy_probe(ip, open_ports, verify_tls=False):  # noqa: ANN001, ANN201
        called["n"] += 1
        return open_ports

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _no_mdns),
        patch.object(scanner, "probe_open_ports", _spy_probe),
    ):
        await scanner.run_scan(["10.0.0.0/24"])

    assert called["n"] == 0


def test_request_cancel_records_run_id() -> None:
    """request_cancel marks the run_id; _is_cancelled reflects it."""
    scanner.request_cancel("my-run")
    assert scanner._is_cancelled("my-run") is True
    # cleanup
    with scanner._cancelled_lock:
        scanner._cancelled_runs.discard("my-run")


# ── Fan-out caps (issue #73) ─────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_phase2_caps_total_open_sockets() -> None:
    """Every host shares one socket budget, so hosts x ports can't multiply.

    Per-host budgets let 10 parallel hosts hold 10 x 50 sockets at once, which
    is the fan-out that starves small hosts and gets HA watchdog-restarted.
    """
    import asyncio

    alive = {
        f"10.0.0.{i}": {
            "ip": f"10.0.0.{i}", "hostname": None, "mac": None,
            "os": None, "open_ports": [],
        }
        for i in range(1, 41)
    }
    ports = tuple(range(1, 61))

    in_flight = 0
    peak = 0

    async def _fake_connect(ip, port, **_kw):
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        await asyncio.sleep(0)
        in_flight -= 1
        return None

    with patch.object(tcp_scanner, "_scan_port", _fake_connect):
        results = await scanner._phase2_port_scan(alive, port_list=ports)

    assert len(results) == len(alive)
    assert peak <= scanner._SOCKET_CONCURRENCY
    assert peak > 1  # still concurrent, not serialised


@pytest.mark.asyncio
async def test_phase2_host_concurrency_is_capped() -> None:
    """No more than _HOST_CONCURRENCY hosts are scanned at once."""
    import asyncio

    alive = {
        f"10.0.0.{i}": {
            "ip": f"10.0.0.{i}", "hostname": None, "mac": None,
            "os": None, "open_ports": [],
        }
        for i in range(1, 26)
    }

    active = 0
    peak = 0

    async def _fake_tcp(host: dict, ports, **_kw) -> dict:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0)
        active -= 1
        return host

    with patch.object(scanner, "tcp_connect_scan", _fake_tcp):
        await scanner._phase2_port_scan(alive)

    assert peak <= scanner._HOST_CONCURRENCY


@pytest.mark.asyncio
async def test_ping_sweep_concurrency_is_capped() -> None:
    """The ping sweep forks a process per address; cap how many run at once."""
    import asyncio

    active = 0
    peak = 0

    class _FakeProc:
        returncode = 0

        async def wait(self) -> None:
            await asyncio.sleep(0)

    async def _fake_exec(*_args, **_kw):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0)
        active -= 1
        return _FakeProc()

    with (
        patch.object(asyncio, "create_subprocess_exec", _fake_exec),
        patch.object(scanner, "_arp_table_hosts", lambda _t: {}),
        patch.object(scanner, "_resolve_hostname", lambda _ip: None),
    ):
        alive = await scanner._ping_sweep("10.0.0.0/24")

    assert len(alive) == 254
    assert peak <= scanner._PING_CONCURRENCY


@pytest.mark.asyncio
async def test_tcp_sweep_fallback_probes_before_full_port_list() -> None:
    """With ping/ARP blind, the sweep probes a small port set across the range
    and only spends the full port list on addresses that answered."""
    calls: list[tuple[str, tuple[int, ...]]] = []

    async def _fake_tcp(host: dict, ports, **_kw) -> dict:
        calls.append((host["ip"], tuple(ports)))
        # Exactly one address in the range is up.
        host["open_ports"] = (
            [{"port": 80, "protocol": "tcp", "banner": ""}]
            if host["ip"] == "10.0.0.7"
            else []
        )
        return host

    with (
        patch.object(scanner, "_ping_sweep", AsyncMock(return_value={})),
        patch.object(scanner, "tcp_connect_scan", _fake_tcp),
        patch.object(scanner, "_resolve_hostname", lambda _ip: "host.lan"),
    ):
        results = await scanner._scan_target("10.0.0.0/28")

    probe_calls = [c for c in calls if c[1] == scanner._FALLBACK_PROBE_PORTS]
    full_calls = [c for c in calls if c[1] == scanner._PORT_LIST]
    # Every address gets the cheap probe...
    assert len(probe_calls) == 14
    # ...only the responder gets the full port list.
    assert [c[0] for c in full_calls] == ["10.0.0.7"]
    assert [r["ip"] for r in results] == ["10.0.0.7"]


@pytest.mark.asyncio
async def test_tcp_sweep_fallback_returns_early_when_range_is_empty() -> None:
    """Nothing answers the probe → no second pass at all."""
    calls: list[tuple[int, ...]] = []

    async def _fake_tcp(host: dict, ports, **_kw) -> dict:
        calls.append(tuple(ports))
        host["open_ports"] = []
        return host

    with (
        patch.object(scanner, "_ping_sweep", AsyncMock(return_value={})),
        patch.object(scanner, "tcp_connect_scan", _fake_tcp),
    ):
        results = await scanner._scan_target("10.0.0.0/29")

    assert results == []
    assert all(c == scanner._FALLBACK_PROBE_PORTS for c in calls)


@pytest.mark.asyncio
async def test_tcp_sweep_fallback_keeps_probe_only_ports() -> None:
    """The probe set is not a subset of the full port list (139 is probe-only).

    A host whose only open port is probe-only was found in stage A and then
    dropped, because stage B rescans with the full list and the sweep filters
    on the result. Stage A's ports are merged back instead.
    """
    async def _fake_tcp(host: dict, ports, **_kw) -> dict:
        if tuple(ports) == scanner._FALLBACK_PROBE_PORTS:
            host["open_ports"] = (
                [{"port": 139, "protocol": "tcp", "banner": ""}]
                if host["ip"] == "10.0.0.3"
                else []
            )
        else:
            # Full port list has no 139, so this host looks closed on stage B.
            host["open_ports"] = []
        return host

    with (
        patch.object(scanner, "_ping_sweep", AsyncMock(return_value={})),
        patch.object(scanner, "tcp_connect_scan", _fake_tcp),
        patch.object(scanner, "_resolve_hostname", lambda _ip: "smb.lan"),
    ):
        results = await scanner._scan_target("10.0.0.0/28")

    assert [r["ip"] for r in results] == ["10.0.0.3"]
    assert [p["port"] for p in results[0]["open_ports"]] == [139]


@pytest.mark.asyncio
async def test_tcp_sweep_fallback_prefers_full_scan_port_entry() -> None:
    """A port found by both passes keeps the full scan's richer banner."""
    async def _fake_tcp(host: dict, ports, **_kw) -> dict:
        if tuple(ports) == scanner._FALLBACK_PROBE_PORTS:
            host["open_ports"] = [{"port": 80, "protocol": "tcp", "banner": ""}]
        else:
            host["open_ports"] = [
                {"port": 80, "protocol": "tcp", "banner": "nginx"},
                {"port": 8080, "protocol": "tcp", "banner": ""},
            ]
        return host

    with (
        patch.object(scanner, "_ping_sweep", AsyncMock(return_value={})),
        patch.object(scanner, "tcp_connect_scan", _fake_tcp),
        patch.object(scanner, "_resolve_hostname", lambda _ip: "web.lan"),
    ):
        results = await scanner._scan_target("10.0.0.0/30")

    ports = results[0]["open_ports"]
    assert [p["port"] for p in ports] == [80, 8080]
    assert ports[0]["banner"] == "nginx"


def test_merge_ports_is_a_noop_without_extras() -> None:
    host = {"ip": "10.0.0.1", "open_ports": [{"port": 22, "protocol": "tcp"}]}
    scanner._merge_ports(host, [])
    assert host["open_ports"] == [{"port": 22, "protocol": "tcp"}]


# ─── Off-loop work (issue #88) ───────────────────────────────────────────────


@pytest.mark.asyncio
async def test_offloop_work_runs_on_our_own_pool() -> None:
    """Blocking scan work must not ride HA's shared default executor."""
    import threading

    name = await scanner._run_offloop(lambda: threading.current_thread().name)
    assert name.startswith("homelable_scan")


@pytest.mark.asyncio
async def test_resolve_hostname_gives_up_on_a_slow_resolver() -> None:
    """`gethostbyaddr` takes no timeout — a hung resolver must not stall a sweep."""
    import time

    def _hang(_ip: str) -> str:
        time.sleep(0.3)
        return "never.returned"

    with (
        patch.object(scanner, "_resolve_hostname", _hang),
        patch.object(scanner, "_DNS_TIMEOUT", 0.05),
    ):
        started = time.monotonic()
        hostname = await scanner._resolve_hostname_async("10.0.0.1")
        elapsed = time.monotonic() - started

    assert hostname is None
    assert elapsed < 1.0


@pytest.mark.asyncio
async def test_resolve_hostname_returns_the_name_when_the_resolver_answers() -> None:
    with patch.object(scanner, "_resolve_hostname", lambda _ip: "nas.lan"):
        assert await scanner._resolve_hostname_async("10.0.0.1") == "nas.lan"


@pytest.mark.asyncio
async def test_shutdown_executor_is_idempotent_and_the_pool_comes_back() -> None:
    """Unloading the last config entry drops the pool; a later scan rebuilds it."""
    await scanner._run_offloop(lambda: None)
    first = scanner._executor
    assert first is not None

    scanner.shutdown_executor()
    assert scanner._executor is None
    scanner.shutdown_executor()  # no second entry to unload — must not raise

    await scanner._run_offloop(lambda: None)
    assert scanner._executor is not None
    assert scanner._executor is not first


# ─── Per-device deep scan (homelable #363) ───────────────────────────────────


@pytest.mark.parametrize(
    ("spec", "expected"),
    [
        ("80", [(80, 80)]),
        ("1-1024", [(1, 1024)]),
        ("443, 80,8000-9000", [(80, 80), (443, 443), (8000, 9000)]),
        ("1-100,50-200,201", [(1, 201)]),
        ("", []),
        ("80,", []),
        ("0-10", []),
        ("1-70000", []),
        ("500-100", []),
        ("http", []),
    ],
)
def test_parse_port_spec(spec: str, expected: list[tuple[int, int]]) -> None:
    assert scanner.parse_port_spec(spec) == expected


def test_port_chunks_cover_the_full_range_exactly_once() -> None:
    chunks = scanner._port_chunks(scanner.FULL_PORTS)
    assert len(chunks) == 8
    flat = [p for c in chunks for p in c]
    assert flat == list(range(1, 65536))


def test_port_chunks_pack_small_ranges_into_one_slice() -> None:
    assert scanner._port_chunks("443,80") == [(80, 443)]


def _fake_tcp_by_chunk(open_by_port: set[int], seen: list[tuple[int, ...]]):
    async def _fake(host: dict, ports: tuple[int, ...], **_kw) -> dict:
        seen.append(ports)
        host["open_ports"] = [
            {"port": p, "protocol": "tcp", "banner": ""} for p in ports if p in open_by_port
        ]
        return host

    return _fake


async def test_run_device_scan_unions_ports_across_slices() -> None:
    seen: list[tuple[int, ...]] = []
    with patch.object(scanner, "tcp_connect_scan", _fake_tcp_by_chunk({22, 9000, 40000}, seen)):
        result = await scanner.run_device_scan(
            "10.0.0.5", budget=3600, discovery_source="proxmox"
        )

    assert len(seen) == 8
    assert (result["scanned"], result["total"], result["cancelled"]) == (8, 8, False)
    device = result["device"]
    assert [p["port"] for p in device["open_ports"]] == [22, 9000, 40000]
    assert any(s["port"] == 22 for s in device["services"])
    # A rescan re-observes the device through the source it already has.
    assert device["discovery_source"] == "proxmox"


async def test_run_device_scan_honours_the_requested_ports() -> None:
    seen: list[tuple[int, ...]] = []
    with patch.object(scanner, "tcp_connect_scan", _fake_tcp_by_chunk({443}, seen)):
        result = await scanner.run_device_scan(
            "10.0.0.5", ports="80,443", budget=3600, discovery_source="tcp"
        )

    assert seen == [(80, 443)]
    assert [p["port"] for p in result["device"]["open_ports"]] == [443]


async def test_run_device_scan_keeps_what_it_found_when_the_budget_is_spent() -> None:
    """The first slice always runs; the rest is skipped and reported, not lost."""
    seen: list[tuple[int, ...]] = []
    with patch.object(scanner, "tcp_connect_scan", _fake_tcp_by_chunk({22, 40000}, seen)):
        result = await scanner.run_device_scan("10.0.0.5", budget=-1, discovery_source="tcp")

    assert len(seen) == 1
    assert (result["scanned"], result["total"]) == (1, 8)
    assert [p["port"] for p in result["device"]["open_ports"]] == [22]


async def test_run_device_scan_stops_between_slices_when_cancelled() -> None:
    seen: list[tuple[int, ...]] = []
    inner = _fake_tcp_by_chunk({22}, seen)

    async def _cancel_after_first(host: dict, ports: tuple[int, ...], **kw) -> dict:
        scanner.request_cancel("dev-run")
        return await inner(host, ports, **kw)

    with patch.object(scanner, "tcp_connect_scan", _cancel_after_first):
        result = await scanner.run_device_scan(
            "10.0.0.5", run_id="dev-run", budget=3600, discovery_source="tcp"
        )

    assert len(seen) == 1
    assert result["cancelled"] is True
    assert not scanner._is_cancelled("dev-run")  # the token is released


async def test_run_device_scan_rejects_a_bad_port_spec() -> None:
    with pytest.raises(ValueError, match="Invalid port range"):
        await scanner.run_device_scan("10.0.0.5", ports="1-99999", budget=10, discovery_source="tcp")


# ─── device_tracker name fallback (issue #40) ────────────────────────────────


async def _no_mdns(*_args, **_kwargs) -> list[dict]:
    return []


def _bare_host(ip: str, mac: str | None = None, hostname: str | None = None) -> dict:
    return {"ip": ip, "mac": mac, "hostname": hostname, "os": None, "open_ports": []}


async def _scan_with(hass, hosts: list[dict], **kwargs) -> list[dict]:
    async def _fake_scan(target: str, **_kw) -> list[dict]:
        return hosts

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _no_mdns),
    ):
        return await scanner.run_scan(["192.168.178.0/24"], hass=hass, **kwargs)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("AA:BB:CC:DD:EE:FF", "aa:bb:cc:dd:ee:ff"),
        ("aa-bb-cc-dd-ee-ff", "aa:bb:cc:dd:ee:ff"),
        ("a:b:c:d:e:f", "0a:0b:0c:0d:0e:0f"),  # macOS `arp -a` drops zeros
        ("not-a-mac", None),
        ("aa:bb:cc", None),
        (None, None),
        ("", None),
    ],
)
def test_normalize_mac(raw: str | None, expected: str | None) -> None:
    assert scanner._normalize_mac(raw) == expected


async def test_scan_names_a_host_from_its_tracker_by_mac(hass) -> None:
    """A router-named device shows its name when reverse DNS found none."""
    hass.states.async_set(
        "device_tracker.nas",
        "not_home",  # a MAC is stable: it matches whatever the state
        {"mac": "AA:BB:CC:00:00:01", "ip": "192.168.178.99", "host_name": "nas-wohnzimmer"},
    )

    devices = await _scan_with(hass, [_bare_host("192.168.178.20", mac="aa:bb:cc:0:0:1")])

    assert devices[0]["hostname"] == "nas-wohnzimmer"


async def test_scan_names_a_host_from_its_tracker_by_ip(hass) -> None:
    """No MAC (routed subnet): a tracker at home on that IP names it."""
    hass.states.async_set(
        "device_tracker.printer",
        "home",
        {"ip": "192.168.178.30", "friendly_name": "Drucker Büro"},
    )

    devices = await _scan_with(hass, [_bare_host("192.168.178.30")])

    assert devices[0]["hostname"] == "Drucker Büro"


async def test_scan_ignores_an_away_tracker_ip(hass) -> None:
    """An away tracker's last IP may belong to another device by now."""
    hass.states.async_set(
        "device_tracker.old_phone",
        "not_home",
        {"ip": "192.168.178.40", "host_name": "old-phone"},
    )

    devices = await _scan_with(hass, [_bare_host("192.168.178.40")])

    assert devices[0]["hostname"] is None


async def test_scan_prefers_the_mac_match_over_the_ip_match(hass) -> None:
    hass.states.async_set(
        "device_tracker.by_ip", "home", {"ip": "192.168.178.50", "host_name": "wrong"}
    )
    hass.states.async_set(
        "device_tracker.by_mac", "home", {"mac": "aa:bb:cc:00:00:05", "host_name": "right"}
    )

    devices = await _scan_with(
        hass, [_bare_host("192.168.178.50", mac="AA:BB:CC:00:00:05")]
    )

    assert devices[0]["hostname"] == "right"


async def test_scan_keeps_a_resolved_hostname_over_the_tracker(hass) -> None:
    """Reverse DNS / mDNS answered: the tracker never overrides it."""
    hass.states.async_set(
        "device_tracker.nas",
        "home",
        {"ip": "192.168.178.20", "mac": "aa:bb:cc:00:00:01", "host_name": "tracker-name"},
    )

    devices = await _scan_with(
        hass,
        [_bare_host("192.168.178.20", mac="aa:bb:cc:00:00:01", hostname="nas.fritz.box")],
    )

    assert devices[0]["hostname"] == "nas.fritz.box"


async def test_scan_leaves_a_host_unnamed_without_a_match(hass) -> None:
    hass.states.async_set(
        "device_tracker.other", "home", {"ip": "192.168.178.77", "host_name": "other"}
    )

    devices = await _scan_with(hass, [_bare_host("192.168.178.20")])

    assert devices[0]["hostname"] is None


async def test_scan_streams_the_tracker_name_in_device_discovered(hass) -> None:
    """The live pending list gets the name too, not only the final result."""
    hass.states.async_set(
        "device_tracker.tv", "home", {"ip": "192.168.178.60", "host_name": "fernseher"}
    )
    host = _bare_host("192.168.178.60")
    events: list[dict] = []

    async def _on_event(payload: dict) -> None:
        events.append(payload)

    async def _fake_scan(target: str, *, on_phase1_host, **_kw) -> list[dict]:
        await on_phase1_host(host)
        return [host]

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _no_mdns),
    ):
        await scanner.run_scan(["192.168.178.0/24"], hass=hass, on_event=_on_event)

    discovered = [e for e in events if e["event"] == "device_discovered"]
    assert discovered[0]["device"]["hostname"] == "fernseher"


async def test_scan_names_an_mdns_only_host_from_its_tracker(hass) -> None:
    hass.states.async_set(
        "device_tracker.speaker", "home", {"ip": "192.168.178.70", "host_name": "kueche"}
    )

    async def _empty_scan(target: str, **_kw) -> list[dict]:
        return []

    async def _mdns(*_args, **_kwargs) -> list[dict]:
        return [_bare_host("192.168.178.70")]

    with (
        patch.object(scanner, "_scan_target", _empty_scan),
        patch.object(scanner, "_mdns_discover", _mdns),
    ):
        devices = await scanner.run_scan(["192.168.178.0/24"], hass=hass)

    assert devices[0]["hostname"] == "kueche"


def test_tracker_names_skips_trackers_without_a_name() -> None:
    class _State:
        def __init__(self, state: str, attributes: dict) -> None:
            self.state, self.attributes = state, attributes

    class _States:
        def async_all(self, _domain: str) -> list[_State]:
            return [
                _State("home", {"ip": "10.0.0.1", "host_name": "  "}),
                _State("home", {"ip": "10.0.0.2"}),
                _State("home", {"ip": "10.0.0.3", "host_name": "ok"}),
            ]

    class _Hass:
        states = _States()

    by_mac, by_ip = scanner._tracker_names(_Hass())

    assert by_mac == {}
    assert by_ip == {"10.0.0.3": "ok"}


def test_tracker_names_without_hass_is_empty() -> None:
    assert scanner._tracker_names(None) == ({}, {})


# ─── mDNS names (port of homelable #658) ─────────────────────────────────────


async def _scan_with_mdns(hass, tcp_hosts: list[dict], mdns_hosts: list[dict]) -> list[dict]:
    async def _fake_scan(target: str, **_kw) -> list[dict]:
        return tcp_hosts

    async def _mdns(*_args, **_kwargs) -> list[dict]:
        return mdns_hosts

    with (
        patch.object(scanner, "_scan_target", _fake_scan),
        patch.object(scanner, "_mdns_discover", _mdns),
    ):
        return await scanner.run_scan(["192.168.178.0/24"], hass=hass)


async def test_scan_offers_the_mdns_name_of_a_nameless_tcp_host(hass) -> None:
    devices = await _scan_with_mdns(
        hass,
        [_bare_host("192.168.178.20")],
        [_bare_host("192.168.178.20", hostname="shelly1.local")],
    )
    assert len(devices) == 1
    assert devices[0]["discovery_source"] == "tcp"
    # Kept apart from `hostname`: it may only fill an inventory row with none.
    assert devices[0]["hostname"] is None
    assert devices[0]["mdns_hostname"] == "shelly1.local"


async def test_scan_offers_no_mdns_name_when_the_tcp_host_is_named(hass) -> None:
    devices = await _scan_with_mdns(
        hass,
        [_bare_host("192.168.178.20", hostname="nas.lan")],
        [_bare_host("192.168.178.20", hostname="shelly1.local")],
    )
    assert devices[0]["hostname"] == "nas.lan"
    assert "mdns_hostname" not in devices[0]


async def test_scan_prefers_the_tracker_name_over_the_mdns_name(hass) -> None:
    """Name order: reverse DNS > device_tracker > mDNS, mDNS-only hosts included."""
    hass.states.async_set(
        "device_tracker.speaker", "home", {"ip": "192.168.178.70", "host_name": "kueche"}
    )
    devices = await _scan_with_mdns(
        hass, [], [_bare_host("192.168.178.70", hostname="sonos-1234.local")]
    )
    assert devices[0]["hostname"] == "kueche"


async def test_scan_keeps_the_mdns_name_without_a_tracker(hass) -> None:
    devices = await _scan_with_mdns(
        hass, [], [_bare_host("192.168.178.70", hostname="sonos-1234.local")]
    )
    assert devices[0]["hostname"] == "sonos-1234.local"
