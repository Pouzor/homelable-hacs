"""Tests for the UniFi Network import (client + coordinator + WS + options).

Port of homelable #433 / #554 / #611 / #623; the client tests drive a mocked
controller through HA's ``aioclient_mock``.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import aiohttp
import pytest
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.homelable import unifi
from custom_components.homelable.const import (
    CONF_SCAN_RANGES,
    CONF_STATUS_INTERVAL,
    CONF_UNIFI_API_KEY,
    CONF_UNIFI_HOST,
    CONF_UNIFI_IMPORT_ACTIVE_CLIENTS,
    CONF_UNIFI_PASSWORD,
    CONF_UNIFI_PORT,
    CONF_UNIFI_SYNC_ENABLED,
    CONF_UNIFI_USERNAME,
    CONF_UNIFI_VERIFY_TLS,
    DOMAIN,
)
from custom_components.homelable.coordinator import HomelableCoordinator
from custom_components.homelable.websocket import async_register_websocket_commands

BASE = "https://10.0.0.1:443"
PROXY = f"{BASE}/proxy/network/api/s/default"
LEGACY = f"{BASE}/api/s/default"

_GATEWAY = {
    "type": "udm",
    "mac": "AA:BB:CC:00:00:01",
    "ip": "10.0.0.1",
    "name": "Gateway",
    "model": "UDMPRO",
    "version": "4.0.6",
    "uptime": 3600,
}
_SWITCH = {"type": "usw", "mac": "aa:bb:cc:00:00:02", "ip": "10.0.0.2", "name": "Core switch"}
_PHONE_KNOWN = {"mac": "11:22:33:44:55:66", "name": "Phone", "oui": "Apple"}
_PHONE_LIVE = {
    "mac": "11:22:33:44:55:66",
    "hostname": "iphone",
    "ip": "10.0.0.50",
    "is_wired": False,
    "ap_mac": "AA:BB:CC:00:00:03",
    "essid": "home",
}


def _login_ok(aioclient_mock, path: str = "/api/auth/login") -> None:  # noqa: ANN001
    aioclient_mock.post(f"{BASE}{path}", json={}, cookies={"TOKEN": "abc"})


def _list(aioclient_mock, endpoint: str, data: list) -> None:  # noqa: ANN001
    aioclient_mock.get(f"{PROXY}/{endpoint}", json={"data": data})


# ─── Pure helpers ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("raw", "host", "port"),
    [
        ("10.0.0.1", "10.0.0.1", None),
        ("10.0.0.1:443", "10.0.0.1", 443),
        ("unifi.lan:8443", "unifi.lan", 8443),
        ("https://10.0.0.1", "10.0.0.1", None),
        ("https://10.0.0.1:8443/", "10.0.0.1", 8443),
        (" 10.0.0.1 ", "10.0.0.1", None),
        ("fe80::1", "fe80::1", None),  # bare IPv6 stays whole
        ("unifi.lan:abc", "unifi.lan:abc", None),
        ("", "", None),
        (None, "", None),
    ],
)
def test_split_target(raw, host, port) -> None:  # noqa: ANN001
    """homelable #611: a port written in the host field is split off."""
    assert unifi.split_target(raw) == (host, port)


def test_normalize_device_maps_type_and_hides_properties() -> None:
    dev = unifi.normalize_device(_GATEWAY)
    assert dev["ieee_address"] == "unifi-aa:bb:cc:00:00:01"
    assert dev["type"] == "router"
    assert dev["vendor"] == "Ubiquiti"
    assert dev["source"] == "unifi"
    props = {p["key"]: p for p in dev["properties"]}
    assert props["Firmware"]["value"] == "4.0.6"
    assert props["Uptime (s)"]["value"] == "3600"
    assert all(p["visible"] is False for p in dev["properties"])
    assert unifi.normalize_device({"type": "xyz", "name": "odd"})["type"] == "device"


def test_normalize_client() -> None:
    assert unifi.normalize_client({"name": "no mac"}) is None
    dev = unifi.normalize_client(_PHONE_LIVE)
    assert dev["ieee_address"] == "unifi-11:22:33:44:55:66"
    assert dev["source"] == "unifi-client"
    assert dev["type"] == "computer"
    props = {p["key"]: p["value"] for p in dev["properties"]}
    assert props["Connection"] == "wifi"
    assert props["Access point"] == "aa:bb:cc:00:00:03"
    assert props["SSID"] == "home"
    # list/user only knows a reservation.
    assert unifi.normalize_client({"mac": "aa:aa:aa:aa:aa:aa", "fixed_ip": "10.0.0.9"})[
        "ip"
    ] == "10.0.0.9"


@pytest.mark.parametrize(
    ("record", "expected"),
    [
        # Network 10.x: no `ip` on either client endpoint, only `last_ip`.
        ({"last_ip": "192.168.1.60", "fixed_ip": None}, "192.168.1.60"),
        ({"ip": "192.168.1.61", "last_ip": "192.168.1.50"}, "192.168.1.61"),
        # A reservation left behind must not pin the client to an old address.
        ({"last_ip": "192.168.1.62", "fixed_ip": "192.168.1.20"}, "192.168.1.62"),
        ({"fixed_ip": "192.168.1.20"}, "192.168.1.20"),
        ({}, None),
    ],
)
def test_client_ip_prefers_ip_then_last_ip_then_fixed_ip(record: dict, expected: str | None) -> None:
    dev = unifi.normalize_client({"mac": "aa:bb:cc:dd:ee:10", **record})
    assert dev is not None
    assert dev["ip"] == expected


# ─── Client against a mocked controller ───────────────────────────────────────


async def test_fetch_merges_sources_live_over_known(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    _login_ok(aioclient_mock)
    _list(aioclient_mock, "list/user", [_PHONE_KNOWN])
    _list(aioclient_mock, "stat/sta", [_PHONE_LIVE])
    _list(aioclient_mock, "stat/device", [_GATEWAY, _SWITCH])

    devices = await unifi.fetch_unifi_inventory(
        hass, "10.0.0.1", 443, "default", "admin", "pw",
        known_clients=True, active_clients=True,
    )
    by_ieee = {d["ieee_address"]: d for d in devices}
    assert len(devices) == 3
    phone = by_ieee["unifi-11:22:33:44:55:66"]
    # Live session wins the fields it knows, the known record keeps the rest.
    assert phone["ip"] == "10.0.0.50"
    assert phone["hostname"] == "iphone"  # the live session wins its name too
    keys = {p["key"] for p in phone["properties"]}
    assert {"SSID", "OUI", "Connection"} <= keys


async def test_fetch_falls_back_to_legacy_paths(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    aioclient_mock.post(f"{BASE}/api/auth/login", status=404)
    _login_ok(aioclient_mock, "/api/login")
    aioclient_mock.get(f"{PROXY}/stat/device", status=404)
    aioclient_mock.get(f"{LEGACY}/stat/device", json={"data": [_SWITCH]})

    devices = await unifi.fetch_unifi_inventory(hass, "10.0.0.1", 443, "default", "a", "b")
    assert [d["type"] for d in devices] == ["switch"]


async def test_wrong_site_is_an_error_not_an_empty_controller(
    hass: HomeAssistant, aioclient_mock  # noqa: ANN001
) -> None:
    _login_ok(aioclient_mock)
    no_site = {"meta": {"rc": "error", "msg": "api.err.NoSiteContext"}}
    aioclient_mock.get(f"{PROXY}/stat/device", status=401, json=no_site)
    aioclient_mock.get(f"{LEGACY}/stat/device", status=401, json=no_site)

    with pytest.raises(unifi.UnifiApiError, match="device endpoint unavailable"):
        await unifi.fetch_unifi_inventory(hass, "10.0.0.1", 443, "default", "a", "b")


@pytest.mark.parametrize(
    ("status", "body", "match"),
    [
        (499, {"code": "MFA_AUTH_REQUIRED"}, "MFA enabled"),
        (400, {"code": "MFA_AUTH_REQUIRED"}, "MFA enabled"),
        (429, {}, "rate-limiting"),
        (401, {"meta": {"msg": "api.err.Invalid"}}, "credentials rejected"),
        (404, {}, "no UniFi login endpoint answered"),
    ],
)
async def test_login_says_why_it_failed(
    hass: HomeAssistant, aioclient_mock, status, body, match  # noqa: ANN001
) -> None:
    """homelable #554: one catch-all error hid why a login failed."""
    aioclient_mock.post(f"{BASE}/api/auth/login", status=status, json=body)
    aioclient_mock.post(f"{BASE}/api/login", status=status, json=body)
    with pytest.raises(unifi.UnifiLoginError, match=match):
        await unifi.fetch_unifi_inventory(hass, "10.0.0.1", 443, "default", "a", "b")


async def test_login_200_without_cookie_is_a_failure(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    aioclient_mock.post(f"{BASE}/api/auth/login", json={})
    aioclient_mock.post(f"{BASE}/api/login", json={})
    with pytest.raises(unifi.UnifiLoginError, match="without a session cookie"):
        await unifi.fetch_unifi_inventory(hass, "10.0.0.1", 443, "default", "a", "b")


async def test_unreachable_controller_names_the_ports(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    refused = aiohttp.ClientConnectorError(MagicMock(), OSError(111, "refused"))
    aioclient_mock.post(f"{BASE}/api/auth/login", exc=refused)
    with pytest.raises(unifi.UnifiLoginError, match="Cannot reach 10.0.0.1:443.*8443"):
        await unifi.fetch_unifi_inventory(hass, "10.0.0.1", 443, "default", "a", "b")
    # Same host, same port: the legacy path is not tried.
    assert aioclient_mock.call_count == 1


async def test_cloud_portal_is_refused_without_a_request(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    for kwargs in ({"username": "a", "password": "b"}, {"api_key": "k"}):
        with pytest.raises(unifi.UnifiLoginError, match="cloud portal"):
            await unifi.fetch_unifi_inventory(hass, "unifi.ui.com", 443, "default", **kwargs)
    assert aioclient_mock.call_count == 0


async def test_api_key_skips_login_and_sends_header(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    """homelable #623: an API key, no login at all."""
    _list(aioclient_mock, "stat/device", [_GATEWAY])
    devices = await unifi.fetch_unifi_inventory(
        hass, "10.0.0.1", 443, "default", api_key="secret-key"
    )
    assert len(devices) == 1
    assert aioclient_mock.call_count == 1
    method, _url, _data, headers = aioclient_mock.mock_calls[0]
    assert method.lower() == "get"
    assert headers["X-API-KEY"] == "secret-key"


async def test_api_key_never_follows_a_redirect(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    aioclient_mock.get(f"{PROXY}/stat/device", status=302, headers={"Location": "https://x"})
    aioclient_mock.get(f"{LEGACY}/stat/device", status=401, json={})
    with pytest.raises(unifi.UnifiApiError) as err:
        await unifi.fetch_unifi_inventory(hass, "10.0.0.1", 443, "default", api_key="k")
    assert "redirect, not followed" in str(err.value)
    # An unexplained 401 on a key request blames the key.
    assert "check the API key" in str(err.value)


async def test_test_connection_counts_selected_sources(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    _login_ok(aioclient_mock)
    _list(aioclient_mock, "stat/device", [_GATEWAY, _SWITCH])
    _list(aioclient_mock, "stat/sta", [_PHONE_LIVE])

    ok, message, counts = await unifi.test_unifi_connection(
        hass, "10.0.0.1", 443, "default", "a", "b", active_clients=True
    )
    assert ok is True
    assert "2 device(s)" in message
    assert counts == {"infrastructure": 2, "active_clients": 1}


async def test_test_connection_reports_failure(hass: HomeAssistant, aioclient_mock) -> None:  # noqa: ANN001
    aioclient_mock.post(f"{BASE}/api/auth/login", status=429)
    ok, message, counts = await unifi.test_unifi_connection(
        hass, "10.0.0.1", 443, "default", "a", "b"
    )
    assert ok is False
    assert "rate-limiting" in message
    assert counts == {}


# ─── Coordinator ──────────────────────────────────────────────────────────────


def _mock_entry(options: dict | None = None) -> MagicMock:
    entry = MagicMock()
    entry.entry_id = "unifi_entry"
    entry.data = {"scan_ranges": "192.168.1.0/24", "status_interval": 60}
    entry.options = options or {}
    return entry


_CONFIGURED = {
    CONF_UNIFI_HOST: "10.0.0.1",
    CONF_UNIFI_USERNAME: "admin",
    CONF_UNIFI_PASSWORD: "pw",
}


@pytest.fixture
def coord(hass):  # noqa: ANN001
    return HomelableCoordinator(hass, _mock_entry(_CONFIGURED))


def _norm(raw: list[dict]) -> list[dict]:
    out = []
    for r in raw:
        out.append(unifi.normalize_device(r) if "type" in r else unifi.normalize_client(r))
    return out


async def test_import_creates_pending_rows(coord) -> None:  # noqa: ANN001
    res = await coord.import_unifi_pending(_norm([_GATEWAY, _PHONE_LIVE]))
    assert res == {
        "created": 2, "updated": 0, "device_count": 2, "infra_count": 1, "client_count": 1,
    }
    pending = {p["ieee_address"]: p for p in await coord.list_pending()}
    gw = pending["unifi-aa:bb:cc:00:00:01"]
    assert gw["status"] == "pending"
    assert gw["discovery_sources"] == ["unifi"]
    assert gw["suggested_type"] == "router"
    assert gw["mac"] == "aa:bb:cc:00:00:01"
    assert pending["unifi-11:22:33:44:55:66"]["discovery_sources"] == ["unifi-client"]


async def test_import_merges_onto_scanned_row_by_mac_keeping_its_description(coord) -> None:  # noqa: ANN001
    store = await coord._get_pending()
    store["devices"].append(
        {
            "id": "pd-scan",
            "ip": "10.0.0.40",
            "mac": "11:22:33:44:55:66",
            "hostname": "nas.lan",
            "suggested_type": "nas",
            "status": "approved",
            "properties": [{"key": "Note", "value": "mine", "icon": None, "visible": True}],
            "discovery_source": "arp",
            "discovery_sources": ["arp"],
        }
    )
    res = await coord.import_unifi_pending(_norm([_PHONE_LIVE]))
    assert (res["created"], res["updated"]) == (0, 1)

    row = store["devices"][0]
    assert row["discovery_sources"] == ["arp", "unifi-client"]
    # Another source owns the row: UniFi only fills blanks.
    assert row["hostname"] == "nas.lan"
    assert row["suggested_type"] == "nas"
    assert row["status"] == "approved"  # an approved device stays approved
    assert row["ip"] == "10.0.0.50"  # the live lease is fresher
    keys = {p["key"] for p in row["properties"]}
    assert {"Note", "SSID"} <= keys
    assert row["data_extras"]["ieee_address"] == "unifi-11:22:33:44:55:66"


async def test_import_does_not_match_by_ip(coord) -> None:  # noqa: ANN001
    """A DHCP client moves address: same IP, other MAC is another machine."""
    store = await coord._get_pending()
    store["devices"].append(
        {"id": "pd-old", "ip": "10.0.0.50", "mac": "de:ad:be:ef:00:00", "status": "pending"}
    )
    res = await coord.import_unifi_pending(_norm([_PHONE_LIVE]))
    assert res["created"] == 1
    assert len(store["devices"]) == 2


async def test_resync_refreshes_owned_row_and_revives_hidden(coord) -> None:  # noqa: ANN001
    await coord.import_unifi_pending(_norm([_SWITCH]))
    store = await coord._get_pending()
    row = store["devices"][0]
    row["status"] = "hidden"
    row["properties"][0]["visible"] = True

    renamed = {**_SWITCH, "name": "Rack switch", "model": "USW-24"}
    res = await coord.import_unifi_pending(_norm([renamed]))
    assert (res["created"], res["updated"]) == (0, 1)
    assert row["hostname"] == "Rack switch"
    assert row["data_extras"]["model"] == "USW-24"
    assert row["status"] == "pending"
    assert row["properties"][0]["visible"] is True  # the user's choice survives


async def test_import_merges_unpadded_arp_mac(coord) -> None:  # noqa: ANN001
    """homelable #558 padding: a macOS ARP MAC matches the controller's."""
    store = await coord._get_pending()
    store["devices"].append(
        {
            "id": "pd-scan",
            "mac": "0a:bb:cc:00:00:02",  # stored normalized from `a:bb:cc:0:0:2`
            "status": "pending",
            "discovery_sources": ["arp"],
        }
    )
    res = await coord.import_unifi_pending(_norm([{**_SWITCH, "mac": "A:BB:CC:0:0:2"}]))
    assert res["created"] == 0


def test_config_never_exposes_secrets(hass: HomeAssistant) -> None:
    c = HomelableCoordinator(
        hass, _mock_entry({**_CONFIGURED, CONF_UNIFI_API_KEY: "sekret-key"})
    )
    cfg = c.get_unifi_config()
    assert cfg["credentials_configured"] is True
    assert cfg["api_key_configured"] is True
    assert cfg["port"] == 443
    assert "sekret-key" not in str(cfg)
    assert "'pw'" not in str(cfg)
    assert not {"password", "api_key", "username"} & set(cfg)


def test_config_host_may_carry_port(hass: HomeAssistant) -> None:
    c = HomelableCoordinator(
        hass, _mock_entry({CONF_UNIFI_HOST: "10.0.0.1:8443", CONF_UNIFI_PORT: 443})
    )
    cfg = c.get_unifi_config()
    assert (cfg["host"], cfg["port"]) == ("10.0.0.1", 8443)
    assert cfg["credentials_configured"] is False


def test_resolve_uses_stored_credentials_for_stored_controller(coord) -> None:  # noqa: ANN001
    req = coord.resolve_unifi_request()
    assert (req["host"], req["port"], req["site"]) == ("10.0.0.1", 443, "default")
    assert (req["username"], req["password"], req["api_key"]) == ("admin", "pw", "")
    assert req["modes"] == {
        "infrastructure": True, "known_clients": False, "active_clients": False,
    }
    # Same controller spelled with its port: still the stored one.
    assert coord.resolve_unifi_request(host="10.0.0.1:443")["password"] == "pw"


def test_resolve_never_sends_stored_credentials_elsewhere(coord) -> None:  # noqa: ANN001
    with pytest.raises(ValueError, match="only sent to the configured controller"):
        coord.resolve_unifi_request(host="10.6.6.6")
    with pytest.raises(ValueError, match="only sent to the configured controller"):
        coord.resolve_unifi_request(port=8443)
    # Typed credentials may go anywhere; a key wins over a login.
    req = coord.resolve_unifi_request(host="10.6.6.6", username="u", password="p", api_key="k")
    assert (req["username"], req["api_key"]) == ("", "k")


def test_resolve_merges_modes_and_needs_host_and_credentials(hass: HomeAssistant) -> None:
    c = HomelableCoordinator(
        hass, _mock_entry({**_CONFIGURED, CONF_UNIFI_IMPORT_ACTIVE_CLIENTS: True})
    )
    req = c.resolve_unifi_request(modes={"known_clients": True, "infrastructure": False})
    assert req["modes"] == {
        "infrastructure": False, "known_clients": True, "active_clients": True,
    }
    empty = HomelableCoordinator(hass, _mock_entry())
    with pytest.raises(ValueError, match="host"):
        empty.resolve_unifi_request()
    bare = HomelableCoordinator(hass, _mock_entry({CONF_UNIFI_HOST: "10.0.0.1"}))
    with pytest.raises(ValueError, match="credentials"):
        bare.resolve_unifi_request()
    # Nothing stored: another controller must not hear about stored credentials.
    with pytest.raises(ValueError, match="No UniFi credentials"):
        bare.resolve_unifi_request(host="10.6.6.6")


async def test_trigger_import_records_done_run(hass: HomeAssistant, coord) -> None:  # noqa: ANN001
    fetch = AsyncMock(return_value=_norm([_GATEWAY]))
    with patch.object(unifi, "fetch_unifi_inventory", fetch):
        res = await coord.trigger_unifi_import()
        assert res["status"] == "running"
        await hass.async_block_till_done()

    [run] = await coord.list_runs()
    assert run["kind"] == "unifi"
    assert run["status"] == "done"
    assert run["devices_found"] == 1
    assert run["ranges"] == ["10.0.0.1:443"]
    assert fetch.await_args.kwargs["password"] == "pw"
    assert len(await coord.list_pending()) == 1


async def test_trigger_import_records_error_run(hass: HomeAssistant, coord) -> None:  # noqa: ANN001
    fetch = AsyncMock(side_effect=unifi.UnifiLoginError("Login failed: nope"))
    with patch.object(unifi, "fetch_unifi_inventory", fetch):
        await coord.trigger_unifi_import()
        await hass.async_block_till_done()

    [run] = await coord.list_runs()
    assert run["status"] == "error"
    assert run["error"] == "Login failed: nope"
    assert run["finished_at"] is not None


def test_sync_scheduled_only_when_enabled_and_configured(hass: HomeAssistant) -> None:
    on = HomelableCoordinator(hass, _mock_entry({**_CONFIGURED, CONF_UNIFI_SYNC_ENABLED: True}))
    on.async_start_unifi_sync()
    assert on._unifi_sync_unsub is not None
    on.async_stop_unifi_sync()
    assert on._unifi_sync_unsub is None

    off = HomelableCoordinator(hass, _mock_entry(_CONFIGURED))
    off.async_start_unifi_sync()
    assert off._unifi_sync_unsub is None

    no_creds = HomelableCoordinator(
        hass, _mock_entry({CONF_UNIFI_HOST: "10.0.0.1", CONF_UNIFI_SYNC_ENABLED: True})
    )
    no_creds.async_start_unifi_sync()
    assert no_creds._unifi_sync_unsub is None


# ─── WebSocket ────────────────────────────────────────────────────────────────


@pytest.fixture
async def setup_ws(hass: HomeAssistant, hass_storage):  # noqa: ANN001
    coord = HomelableCoordinator(hass, _mock_entry(_CONFIGURED))
    hass.data.setdefault(DOMAIN, {})[coord.entry.entry_id] = coord
    async_register_websocket_commands(hass)
    return coord


async def test_ws_get_config(hass, hass_ws_client, setup_ws) -> None:  # noqa: ANN001
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "homelable/unifi/get_config"})
    msg = await client.receive_json()
    assert msg["success"] is True
    assert msg["result"]["credentials_configured"] is True
    assert "password" not in msg["result"]


async def test_ws_test_connection(hass, hass_ws_client, setup_ws) -> None:  # noqa: ANN001
    probe = AsyncMock(return_value=(True, "Connected", {"infrastructure": 3}))
    client = await hass_ws_client(hass)
    with patch.object(unifi, "test_unifi_connection", probe):
        await client.send_json(
            {"id": 1, "type": "homelable/unifi/test_connection", "modes": {"known_clients": True}}
        )
        msg = await client.receive_json()
    assert msg["success"] is True
    assert msg["result"] == {
        "connected": True, "message": "Connected", "counts": {"infrastructure": 3},
    }
    assert probe.await_args.kwargs["known_clients"] is True


async def test_ws_test_connection_refuses_stored_creds_for_other_host(
    hass, hass_ws_client, setup_ws  # noqa: ANN001
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json(
        {"id": 1, "type": "homelable/unifi/test_connection", "host": "10.6.6.6"}
    )
    msg = await client.receive_json()
    assert msg["success"] is False
    assert msg["error"]["code"] == "not_configured"


async def test_ws_import_pending_starts_a_run(hass, hass_ws_client, setup_ws) -> None:  # noqa: ANN001
    client = await hass_ws_client(hass)
    with patch.object(unifi, "fetch_unifi_inventory", AsyncMock(return_value=[])):
        await client.send_json({"id": 1, "type": "homelable/unifi/import_pending"})
        msg = await client.receive_json()
        await hass.async_block_till_done()
    assert msg["success"] is True
    assert msg["result"]["status"] == "running"


# ─── Options flow ─────────────────────────────────────────────────────────────


async def test_options_flow_blank_secrets_keep_stored_ones(hass: HomeAssistant) -> None:
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Homelable",
        data={CONF_SCAN_RANGES: "192.168.1.0/24", CONF_STATUS_INTERVAL: 60},
        options={
            CONF_SCAN_RANGES: "192.168.1.0/24",
            CONF_STATUS_INTERVAL: 60,
            CONF_UNIFI_PASSWORD: "stored-pw",
            CONF_UNIFI_API_KEY: "stored-key",
        },
    )
    entry.add_to_hass(hass)
    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {
            CONF_SCAN_RANGES: "192.168.1.0/24",
            CONF_STATUS_INTERVAL: 60,
            CONF_UNIFI_HOST: "10.0.0.1",
            CONF_UNIFI_USERNAME: "admin",
        },
    )
    assert result["type"] == FlowResultType.CREATE_ENTRY
    assert result["data"][CONF_UNIFI_PASSWORD] == "stored-pw"
    assert result["data"][CONF_UNIFI_API_KEY] == "stored-key"
    assert result["data"][CONF_UNIFI_PORT] == 443


def test_resolve_keeps_tls_on_for_stored_credentials(hass: HomeAssistant) -> None:
    """Stored credentials never go to an unverified peer the options would verify (#513)."""
    strict = HomelableCoordinator(
        hass, _mock_entry({**_CONFIGURED, CONF_UNIFI_VERIFY_TLS: True})
    )
    with pytest.raises(ValueError, match="require TLS verification"):
        strict.resolve_unifi_request(verify_tls=False)
    assert strict.resolve_unifi_request()["verify_tls"] is True
    typed = strict.resolve_unifi_request(verify_tls=False, api_key="k")
    assert (typed["verify_tls"], typed["api_key"]) == (False, "k")
    # Options with verification off: the panel may still turn it on.
    lax = HomelableCoordinator(hass, _mock_entry(_CONFIGURED))
    assert lax.resolve_unifi_request(verify_tls=True)["verify_tls"] is True
