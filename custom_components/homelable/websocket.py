"""WebSocket API commands for Homelable."""
from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from . import proxmox, racks, scanner
from .const import DESIGN_TYPES, DOMAIN, SCAN_SIGNAL, SERVICE_STATUS_SIGNAL
from .coordinator import DeviceScanError
from .media import delete_media
from .websocket_documents import async_register_document_commands
from .zha import ZhaNotReadyError
from .zigbee import ZigbeeMqttNotReadyError
from .zwave import ZwaveMqttNotReadyError


@callback
def async_register_websocket_commands(hass: HomeAssistant) -> None:
    """Register all Homelable WS commands."""
    websocket_api.async_register_command(hass, ws_get_canvas)
    websocket_api.async_register_command(hass, ws_save_canvas)
    websocket_api.async_register_command(hass, ws_designs_list)
    websocket_api.async_register_command(hass, ws_designs_create)
    websocket_api.async_register_command(hass, ws_designs_copy)
    websocket_api.async_register_command(hass, ws_designs_update)
    websocket_api.async_register_command(hass, ws_designs_reorder)
    websocket_api.async_register_command(hass, ws_designs_delete)
    websocket_api.async_register_command(hass, ws_media_delete)
    websocket_api.async_register_command(hass, ws_scan_start)
    websocket_api.async_register_command(hass, ws_scan_cancel)
    websocket_api.async_register_command(hass, ws_scan_pending)
    websocket_api.async_register_command(hass, ws_scan_approve)
    websocket_api.async_register_command(hass, ws_scan_hide)
    websocket_api.async_register_command(hass, ws_scan_runs)
    websocket_api.async_register_command(hass, ws_scan_run)
    websocket_api.async_register_command(hass, ws_scan_rescan)
    websocket_api.async_register_command(hass, ws_scan_get_config)
    websocket_api.async_register_command(hass, ws_scan_clear)
    websocket_api.async_register_command(hass, ws_status_get)
    websocket_api.async_register_command(hass, ws_status_check)
    websocket_api.async_register_command(hass, ws_status_subscribe)
    websocket_api.async_register_command(hass, ws_service_status_subscribe)
    websocket_api.async_register_command(hass, ws_scan_subscribe)
    websocket_api.async_register_command(hass, ws_scan_approve_batch)
    websocket_api.async_register_command(hass, ws_scan_hide_batch)
    websocket_api.async_register_command(hass, ws_scan_ignore)
    websocket_api.async_register_command(hass, ws_scan_restore)
    websocket_api.async_register_command(hass, ws_scan_restore_batch)
    websocket_api.async_register_command(hass, ws_zigbee_gateway)
    websocket_api.async_register_command(hass, ws_zigbee_devices)
    websocket_api.async_register_command(hass, ws_zigbee_import)
    websocket_api.async_register_command(hass, ws_zwave_devices)
    websocket_api.async_register_command(hass, ws_zwave_import)
    websocket_api.async_register_command(hass, ws_proxmox_get_config)
    websocket_api.async_register_command(hass, ws_proxmox_test_connection)
    websocket_api.async_register_command(hass, ws_proxmox_import)
    websocket_api.async_register_command(hass, ws_proxmox_import_pending)
    websocket_api.async_register_command(hass, ws_unifi_get_config)
    websocket_api.async_register_command(hass, ws_unifi_test_connection)
    websocket_api.async_register_command(hass, ws_unifi_import_pending)
    websocket_api.async_register_command(hass, ws_racks_get)
    websocket_api.async_register_command(hass, ws_racks_save)
    websocket_api.async_register_command(hass, ws_racks_inventory)
    websocket_api.async_register_command(hass, ws_scan_add_pending)
    websocket_api.async_register_command(hass, ws_scan_duplicate)
    websocket_api.async_register_command(hass, ws_scan_update_pending)
    async_register_document_commands(hass)


def _coordinator(hass: HomeAssistant):
    """Return the first (and only) coordinator instance."""
    entries = hass.data.get(DOMAIN, {})
    if not entries:
        return None
    return next(iter(entries.values()))


def _send_not_setup(connection, msg_id: int) -> None:
    connection.send_error(msg_id, "not_setup", "Homelable not configured")


def _overrides_with_design(msg: dict[str, Any]) -> dict[str, Any]:
    """Merge a top-level `design_id` into the approve `overrides` dict so the
    coordinator approves the node onto the active design. Returns a copy."""
    overrides = dict(msg.get("overrides") or {})
    if msg.get("design_id") and "design_id" not in overrides:
        overrides["design_id"] = msg["design_id"]
    return overrides


# ─── Canvas ──────────────────────────────────────────────────────────────────

@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/get_canvas",
        vol.Optional("design_id"): vol.Any(str, None),
    }
)
@websocket_api.async_response
async def ws_get_canvas(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    canvas = await coord.get_canvas(msg.get("design_id"))
    connection.send_result(msg["id"], canvas)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/save_canvas",
        vol.Required("canvas"): dict,
        vol.Optional("design_id"): vol.Any(str, None),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_save_canvas(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    await coord.save_canvas(msg["canvas"], msg.get("design_id"))
    connection.send_result(msg["id"], {"ok": True})


# ─── Designs (multiple canvases) ──────────────────────────────────────────────

@websocket_api.websocket_command({vol.Required("type"): "homelable/designs/list"})
@websocket_api.async_response
async def ws_designs_list(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    connection.send_result(msg["id"], {"designs": await coord.list_designs()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/designs/create",
        vol.Required("name"): str,
        vol.Optional("icon", default="dashboard"): str,
        vol.Optional("design_type", default="network"): vol.In(DESIGN_TYPES),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_designs_create(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    design = await coord.create_design(
        msg["name"], msg["icon"], msg["design_type"]
    )
    connection.send_result(msg["id"], design)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/designs/copy",
        vol.Required("source_id"): str,
        vol.Required("name"): str,
        vol.Optional("icon", default="dashboard"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_designs_copy(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    design = await coord.copy_design(msg["source_id"], msg["name"], msg["icon"])
    if design is None:
        connection.send_error(msg["id"], "not_found", "Source design not found")
        return
    connection.send_result(msg["id"], design)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/designs/update",
        vol.Required("design_id"): str,
        vol.Optional("name"): str,
        vol.Optional("icon"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_designs_update(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    design = await coord.update_design(
        msg["design_id"], name=msg.get("name"), icon=msg.get("icon")
    )
    if design is None:
        connection.send_error(msg["id"], "not_found", "Design not found")
        return
    connection.send_result(msg["id"], design)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/designs/reorder",
        vol.Required("ids"): [str],
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_designs_reorder(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Set the canvas list order."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    if not await coord.reorder_designs(msg["ids"]):
        connection.send_error(
            msg["id"], "invalid_order", "Order must list every design exactly once"
        )
        return
    connection.send_result(msg["id"], {"ok": True})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/designs/delete",
        vol.Required("design_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_designs_delete(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    result = await coord.delete_design(msg["design_id"])
    if result == "not_found":
        connection.send_error(msg["id"], "not_found", "Design not found")
        return
    if result == "last":
        connection.send_error(
            msg["id"], "last_design", "Cannot delete the only canvas"
        )
        return
    connection.send_result(msg["id"], {"ok": True})


# ─── Media ────────────────────────────────────────────────────────────────────

@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/media/delete",
        vol.Required("filename"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_media_delete(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Delete an uploaded media file (e.g. a replaced floor plan)."""
    removed = await hass.async_add_executor_job(delete_media, hass, msg["filename"])
    connection.send_result(msg["id"], {"ok": removed})


# ─── Scan ────────────────────────────────────────────────────────────────────

@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/start",
        # Deep-scan overrides (per-scan only; not persisted).
        vol.Optional("http_ranges"): [str],
        vol.Optional("http_probe_enabled"): bool,
        vol.Optional("verify_tls"): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_start(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    http_ranges = msg.get("http_ranges")
    if http_ranges:
        invalid = [r for r in http_ranges if not scanner._valid_port_range(r.strip())]
        if invalid:
            connection.send_error(
                msg["id"], "invalid_port_range", f"Invalid port range(s): {invalid}"
            )
            return
    result = await coord.trigger_scan(
        http_ranges=http_ranges,
        http_probe_enabled=bool(msg.get("http_probe_enabled", False)),
        verify_tls=bool(msg.get("verify_tls", False)),
    )
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command({vol.Required("type"): "homelable/scan/cancel"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_cancel(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    cancelled = coord.cancel_scan()
    connection.send_result(msg["id"], {"cancelled": cancelled})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/pending",
        vol.Optional("status", default="pending"): vol.In(["pending", "hidden"]),
        vol.Optional("source"): vol.In(["scan", "zigbee", "zwave"]),
    }
)
@websocket_api.async_response
async def ws_scan_pending(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    devices = await coord.list_pending(status=msg["status"], source=msg.get("source"))
    connection.send_result(msg["id"], {"devices": devices})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/approve",
        vol.Required("device_id"): str,
        vol.Optional("overrides", default={}): dict,
        vol.Optional("design_id"): vol.Any(str, None),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_approve(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    overrides = _overrides_with_design(msg)
    node = await coord.approve_pending(msg["device_id"], overrides)
    if node is None:
        connection.send_error(msg["id"], "not_found", "Device not found")
        return
    if node.get("rack_only"):
        connection.send_error(
            msg["id"],
            "rack_device",
            "Rack devices cannot be placed on a logical canvas",
        )
        return
    # A same-design duplicate isn't placed automatically: return the conflict so
    # the panel can ask (go to existing / add duplicate anyway). WS send_error
    # can't carry a structured body, so this rides a normal result instead.
    if "duplicate" in node:
        connection.send_result(msg["id"], {"duplicate": node["duplicate"]})
        return
    auto_edge = await coord._create_wireless_parent_edge(
        node, overrides.get("design_id")
    )
    edges = [auto_edge] if auto_edge else []
    edges.extend(await coord._create_proxmox_edges(node, overrides.get("design_id")))
    connection.send_result(
        msg["id"],
        {
            "node": node,
            "node_id": node["id"],
            "edges": edges,
            "edges_created": len(edges),
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/hide",
        vol.Required("device_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_hide(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    ok = await coord.hide_pending(msg["device_id"])
    if not ok:
        connection.send_error(msg["id"], "not_found", "Device not found")
        return
    connection.send_result(msg["id"], {"ok": True})


@websocket_api.websocket_command({vol.Required("type"): "homelable/scan/get_config"})
@websocket_api.async_response
async def ws_scan_get_config(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    connection.send_result(msg["id"], {"ranges": coord.get_scan_ranges()})


@websocket_api.websocket_command({vol.Required("type"): "homelable/scan/clear"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_clear(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    removed = await coord.clear_pending()
    connection.send_result(msg["id"], {"removed": removed})


@websocket_api.websocket_command({vol.Required("type"): "homelable/scan/runs"})
@websocket_api.async_response
async def ws_scan_runs(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    runs = await coord.list_runs()
    connection.send_result(msg["id"], {"runs": runs})


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/scan/run", vol.Required("run_id"): str}
)
@websocket_api.async_response
async def ws_scan_run(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """One run, for a caller polling the scan it started (the device scan)."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    run = await coord.get_run(msg["run_id"])
    if run is None:
        connection.send_error(msg["id"], "not_found", "Scan run not found")
        return
    connection.send_result(msg["id"], {"run": run})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/rescan",
        vol.Required("device_id"): str,
        # Port spec (`80`, `1-1024`, `80,443,8000-9000`); every TCP port if omitted.
        vol.Optional("ports"): str,
        vol.Optional("http_probe_enabled", default=False): bool,
        vol.Optional("verify_tls", default=False): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_rescan(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Deep-scan one inventory device to refresh its services (homelable #350)."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    try:
        result = await coord.trigger_device_scan(
            msg["device_id"],
            ports=(msg.get("ports") or "").strip() or scanner.FULL_PORTS,
            http_probe_enabled=msg["http_probe_enabled"],
            verify_tls=msg["verify_tls"],
        )
    except DeviceScanError as exc:
        connection.send_error(msg["id"], exc.code, str(exc))
        return
    connection.send_result(msg["id"], result)


# ─── Status ──────────────────────────────────────────────────────────────────

@websocket_api.websocket_command({vol.Required("type"): "homelable/status/get"})
@websocket_api.async_response
async def ws_status_get(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Return latest status map (keyed by node id) from the coordinator."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    connection.send_result(msg["id"], coord.data or {})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/status/check",
        vol.Required("node_id"): str,
    }
)
@websocket_api.async_response
async def ws_status_check(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Check one node now, with its configured check method.

    Returns ``{status, response_time_ms, check_method}`` and pushes the updated map to every
    ``homelable/status/subscribe`` client. Not admin-gated, like status/get:
    the probe only ever targets what is already saved on the node, the same
    host the periodic check hits. The coordinator bounds it: probes share the
    periodic refresh's concurrency cap, and repeat requests for a device wait
    on the probe already in flight.
    """
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    result = await coord.async_check_node(msg["node_id"])
    if result is None:
        connection.send_error(
            msg["id"], "not_found", "Node not found or has no status check"
        )
        return
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/status/subscribe"}
)
@callback
def ws_status_subscribe(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Push the coordinator's status map on every refresh until unsubscribed."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return

    @callback
    def _push() -> None:
        connection.send_message(
            websocket_api.event_message(msg["id"], coord.data or {})
        )

    unsub = coord.async_add_listener(_push)
    connection.subscriptions[msg["id"]] = unsub
    connection.send_result(msg["id"])
    # Send the current snapshot so the client doesn't have to wait for the
    # next coordinator tick to populate.
    _push()


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/scan/subscribe"}
)
@callback
def ws_scan_subscribe(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Stream live scan events (device_discovered / device_enriched / phase / finished)."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return

    @callback
    def _forward(payload: dict[str, Any]) -> None:
        connection.send_message(websocket_api.event_message(msg["id"], payload))

    unsub = async_dispatcher_connect(hass, SCAN_SIGNAL, _forward)
    connection.subscriptions[msg["id"]] = unsub
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/service_status/subscribe"}
)
@callback
def ws_service_status_subscribe(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Push per-service status results as the coordinator computes them.

    Each event is {node_id, services: [{port, protocol, status}], checked_at}.
    Independent of the node-status subscription; only fires when per-service
    checks are enabled in the options flow.
    """
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return

    @callback
    def _forward(payload: dict[str, Any]) -> None:
        connection.send_message(websocket_api.event_message(msg["id"], payload))

    unsub = async_dispatcher_connect(hass, SERVICE_STATUS_SIGNAL, _forward)
    connection.subscriptions[msg["id"]] = unsub
    connection.send_result(msg["id"])


# ─── Pending devices: batch ops ──────────────────────────────────────────────

@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/approve_batch",
        vol.Required("device_ids"): [str],
        vol.Optional("overrides", default={}): dict,
        vol.Optional("design_id"): vol.Any(str, None),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_approve_batch(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    overrides = _overrides_with_design(msg)
    result = await coord.approve_batch(msg["device_ids"], overrides)
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/hide_batch",
        vol.Required("device_ids"): [str],
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_hide_batch(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    hidden = 0
    for device_id in msg["device_ids"]:
        if await coord.hide_pending(device_id):
            hidden += 1
    connection.send_result(msg["id"], {"hidden": hidden})


# ─── Pending devices: single ignore + restore ────────────────────────────────

@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/ignore",
        vol.Required("device_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_ignore(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Remove a pending or hidden device from the store (permanently drop).

    Refused while a canvas node draws the device: the row holds that node's
    facts (ip, services, notes…), so dropping it would blank the node. Hide it,
    or delete the node first.
    """
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    await coord._ensure_loaded()  # is_drawn reads every canvas
    if coord.is_drawn(msg["device_id"]):
        connection.send_error(
            msg["id"],
            "in_use",
            "This device is drawn on a canvas; delete its node or hide it instead",
        )
        return
    ok = await coord.remove_pending(msg["device_id"])
    if not ok:
        connection.send_error(msg["id"], "not_found", "Device not found")
        return
    connection.send_result(msg["id"], {"ok": True})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/restore",
        vol.Required("device_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_restore(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Flip a hidden device back to pending."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    ok = await coord.restore_pending(msg["device_id"])
    if not ok:
        connection.send_error(msg["id"], "not_found", "Device not found or not hidden")
        return
    connection.send_result(msg["id"], {"ok": True})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/restore_batch",
        vol.Required("device_ids"): [str],
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_restore_batch(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    restored = 0
    for device_id in msg["device_ids"]:
        if await coord.restore_pending(device_id):
            restored += 1
    connection.send_result(msg["id"], {"restored": restored})


# ─── Zigbee (Zigbee2MQTT / ZHA) ──────────────────────────────────────────────

# The `backend` param below is a per-call override of the gateway configured in
# the integration options (CONF_ZIGBEE_SOURCE). Omitted / "auto" defers to that
# setting, whose own "auto" prefers ZHA when it is set up (no broker needed,
# real neighbour tables) and falls back to Zigbee2MQTT.


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/zigbee/gateway"}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_zigbee_gateway(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Report the configured Zigbee gateway and what an import would use, so
    the panel can name it instead of describing the wrong one."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    connection.send_result(msg["id"], coord.zigbee_gateway())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/zigbee/devices",
        vol.Optional("backend"): vol.In(["auto", "zha", "z2m"]),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_zigbee_devices(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Fetch the Zigbee mesh (ZHA or Z2M) and return parsed nodes + edges."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    backend = coord.resolve_zigbee_backend(msg.get("backend"))
    try:
        nodes, edges, failures = await coord.fetch_zigbee_networkmap(backend)
    except ZhaNotReadyError as exc:
        connection.send_error(msg["id"], "zha_not_configured", str(exc))
        return
    except ZigbeeMqttNotReadyError as exc:
        connection.send_error(msg["id"], "mqtt_not_configured", str(exc))
        return
    except TimeoutError as exc:
        connection.send_error(msg["id"], "timeout", str(exc))
        return
    except ValueError as exc:
        connection.send_error(msg["id"], "bad_response", str(exc))
        return
    connection.send_result(
        msg["id"],
        {
            "nodes": nodes,
            "edges": edges,
            "backend": backend,
            # `base_topic` keeps its old single-string shape for existing
            # clients; `base_topics` / `failed_topics` carry the per-instance view.
            "base_topic": ", ".join(coord.get_zigbee_base_topics()),
            "base_topics": coord.get_zigbee_base_topics(),
            "failed_topics": failures,
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/zigbee/import",
        vol.Optional("backend"): vol.In(["auto", "zha", "z2m"]),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_zigbee_import(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Kick off a background Zigbee import (fetch + import); surfaces under
    Scan History with a running → done transition."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    result = await coord.trigger_zigbee_import(msg.get("backend"))
    connection.send_result(msg["id"], result)


# ─── Z-Wave JS UI ─────────────────────────────────────────────────────────────

@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/zwave/devices"}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_zwave_devices(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Fetch the Z-Wave node list and return parsed nodes + edges."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    try:
        nodes, edges = await coord.fetch_zwave_network()
    except ZwaveMqttNotReadyError as exc:
        connection.send_error(msg["id"], "mqtt_not_configured", str(exc))
        return
    except TimeoutError as exc:
        connection.send_error(msg["id"], "timeout", str(exc))
        return
    except ValueError as exc:
        connection.send_error(msg["id"], "bad_response", str(exc))
        return
    prefix, gateway = coord.get_zwave_config()
    connection.send_result(
        msg["id"],
        {"nodes": nodes, "edges": edges, "prefix": prefix, "gateway": gateway},
    )


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/zwave/import"}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_zwave_import(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Kick off a background Z-Wave import (fetch + import); surfaces under
    Scan History with a running → done transition."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    result = await coord.trigger_zwave_import()
    connection.send_result(msg["id"], result)


# ─── Proxmox VE ───────────────────────────────────────────────────────────────

# Connection params are all optional on the wire: a blank value falls back to
# the integration-stored config (host/port/tls) and credential (token), so the
# panel never has to hold the token to run an import.
_PROXMOX_CONN_SCHEMA = {
    vol.Optional("host"): vol.Any(str, None),
    vol.Optional("port"): vol.Any(int, None),
    vol.Optional("token_id"): vol.Any(str, None),
    vol.Optional("token_secret"): vol.Any(str, None),
    vol.Optional("verify_tls"): vol.Any(bool, None),
}


def _proxmox_request(coord, msg: dict[str, Any]) -> dict[str, Any]:
    """Resolve request connection params over the stored config."""
    return coord.resolve_proxmox_request(
        host=msg.get("host"),
        port=msg.get("port"),
        token_id=msg.get("token_id"),
        token_secret=msg.get("token_secret"),
        verify_tls=msg.get("verify_tls"),
    )


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/proxmox/get_config"}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_proxmox_get_config(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Return non-secret Proxmox config (host/port/tls/sync + token_configured)."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    connection.send_result(msg["id"], coord.get_proxmox_config())


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/proxmox/test_connection", **_PROXMOX_CONN_SCHEMA}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_proxmox_test_connection(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Validate host reachability + token before importing."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    try:
        req = _proxmox_request(coord, msg)
    except ValueError as exc:
        connection.send_error(msg["id"], "not_configured", str(exc))
        return
    connected, message = await proxmox.test_proxmox_connection(
        hass,
        req["host"],
        req["port"],
        req["token_id"],
        req["token_secret"],
        req["verify_tls"],
    )
    connection.send_result(
        msg["id"], {"connected": connected, "message": message}
    )


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/proxmox/import", **_PROXMOX_CONN_SCHEMA}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_proxmox_import(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Fetch the inventory, land it in the Device Inventory, and return nodes +
    edges + cluster pairs for a direct canvas drop (the panel injects them
    client-side). Each node carries the ``device_id`` of the row it draws."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    try:
        req = _proxmox_request(coord, msg)
    except ValueError as exc:
        connection.send_error(msg["id"], "not_configured", str(exc))
        return
    try:
        nodes, edges = await proxmox.fetch_proxmox_inventory(
            hass,
            req["host"],
            req["port"],
            req["token_id"],
            req["token_secret"],
            req["verify_tls"],
        )
    except proxmox.ProxmoxError as exc:
        connection.send_error(msg["id"], "proxmox_error", str(exc))
        return
    except ValueError as exc:
        connection.send_error(msg["id"], "bad_response", str(exc))
        return
    cluster_pairs = proxmox.build_proxmox_cluster_links(nodes)
    nodes = await coord.import_proxmox_canvas(nodes, edges, cluster_pairs)
    connection.send_result(
        msg["id"],
        {
            "nodes": nodes,
            "edges": edges,
            "cluster_pairs": [list(p) for p in cluster_pairs],
            "device_count": len(nodes),
            "advisory": proxmox.guest_visibility_advisory(nodes),
        },
    )


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/proxmox/import_pending", **_PROXMOX_CONN_SCHEMA}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_proxmox_import_pending(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Kick off a background Proxmox import into pending (kind="proxmox");
    surfaces under Scan History with a running → done transition."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    try:
        result = await coord.trigger_proxmox_import(
            host=msg.get("host"),
            port=msg.get("port"),
            token_id=msg.get("token_id"),
            token_secret=msg.get("token_secret"),
            verify_tls=msg.get("verify_tls"),
        )
    except ValueError as exc:
        connection.send_error(msg["id"], "not_configured", str(exc))
        return
    connection.send_result(msg["id"], result)


# ─── UniFi Network ────────────────────────────────────────────────────────────

# Connection params are all optional on the wire: blank ones fall back to the
# integration-stored config and credentials, so the panel never holds them.
_UNIFI_CONN_SCHEMA = {
    vol.Optional("host"): vol.Any(str, None),
    vol.Optional("port"): vol.Any(vol.All(int, vol.Range(min=1, max=65535)), None),
    vol.Optional("site"): vol.Any(str, None),
    vol.Optional("username"): vol.Any(str, None),
    vol.Optional("password"): vol.Any(str, None),
    vol.Optional("api_key"): vol.Any(str, None),
    vol.Optional("verify_tls"): vol.Any(bool, None),
    vol.Optional("modes"): vol.Any(
        {
            vol.Optional("infrastructure"): bool,
            vol.Optional("known_clients"): bool,
            vol.Optional("active_clients"): bool,
        },
        None,
    ),
}


def _unifi_params(msg: dict[str, Any]) -> dict[str, Any]:
    return {
        key: msg.get(key)
        for key in (
            "host", "port", "site", "username", "password", "api_key", "verify_tls", "modes",
        )
    }


@websocket_api.websocket_command({vol.Required("type"): "homelable/unifi/get_config"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_unifi_get_config(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Return the non-secret UniFi config (+ credentials_configured)."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    connection.send_result(msg["id"], coord.get_unifi_config())


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/unifi/test_connection", **_UNIFI_CONN_SCHEMA}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_unifi_test_connection(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Log in and count what each selected source holds, before importing."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    try:
        req = coord.resolve_unifi_request(**_unifi_params(msg))
    except ValueError as exc:
        connection.send_error(msg["id"], "not_configured", str(exc))
        return
    connection.send_result(msg["id"], await coord.test_unifi_connection(req))


@websocket_api.websocket_command(
    {vol.Required("type"): "homelable/unifi/import_pending", **_UNIFI_CONN_SCHEMA}
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_unifi_import_pending(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Kick off a background UniFi import into pending (kind="unifi"); with no
    params it is the "sync now" of the stored config."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    try:
        result = await coord.trigger_unifi_import(**_unifi_params(msg))
    except ValueError as exc:
        connection.send_error(msg["id"], "not_configured", str(exc))
        return
    connection.send_result(msg["id"], result)


# ─── Rack canvases ───────────────────────────────────────────────────────────


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/racks/get",
        vol.Required("design_id"): str,
    }
)
@websocket_api.async_response
async def ws_racks_get(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Full rack state of a design: racks, mounted devices, cables, viewport."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    state = await coord.get_racks(msg["design_id"])
    if state is None:
        connection.send_error(msg["id"], "not_found", "Design not found")
        return
    connection.send_result(msg["id"], state)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/racks/save",
        vol.Required("design_id"): str,
        vol.Optional("racks", default=[]): [dict],
        vol.Optional("devices", default=[]): [dict],
        vol.Optional("cables", default=[]): [dict],
        vol.Optional("viewport", default={}): dict,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_racks_save(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Persist the full rack state of one design: what is sent replaces the rest."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    try:
        saved = await coord.save_racks(msg["design_id"], msg)
    except ValueError as err:
        connection.send_error(msg["id"], "invalid_format", str(err))
        return
    if not saved:
        connection.send_error(msg["id"], "not_found", "Design not found")
        return
    connection.send_result(msg["id"], {"saved": True})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/racks/inventory",
        vol.Required("design_id"): str,
    }
)
@websocket_api.async_response
async def ws_racks_inventory(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Rackable Device Inventory entries, flagged racked and resolved to a node."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    items = await coord.rack_inventory(msg["design_id"])
    if items is None:
        connection.send_error(msg["id"], "not_found", "Design not found")
        return
    connection.send_result(msg["id"], {"items": items})


# Curated device facts a client may send on add / update. Types are loose on
# purpose (a cleared field arrives as null); the coordinator whitelists keys.
# The curated node type travels as `node_type`: `type` is the WS command name.
_DEVICE_FIELDS_SCHEMA: dict[Any, Any] = {
    vol.Optional(key): vol.Any(str, None)
    for key in (
        "os", "label", "node_type", "friendly_name", "device_subtype", "model",
        "vendor", "notes", "cpu_model", "check_method", "check_target",
    )
}
_DEVICE_FIELDS_SCHEMA.update(
    {
        vol.Optional("cpu_count"): vol.Any(int, None),
        vol.Optional("ram_gb"): vol.Any(int, float, None),
        vol.Optional("disk_gb"): vol.Any(int, float, None),
        vol.Optional("show_hardware"): vol.Any(bool, None),
        vol.Optional("services"): vol.Any([dict], None),
        vol.Optional("properties"): vol.Any([dict], None),
    }
)
_DEVICE_FIELDS_SCHEMA_KEYS = tuple(str(k) for k in _DEVICE_FIELDS_SCHEMA)


def _device_fields(msg: dict[str, Any], extra: tuple[str, ...] = ()) -> dict[str, Any]:
    """The device facts in a WS message, keyed as the inventory row stores them."""
    fields = {k: msg[k] for k in (*_DEVICE_FIELDS_SCHEMA_KEYS, *extra) if k in msg}
    if "node_type" in fields:
        fields["type"] = fields.pop("node_type")
    return fields


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/add_pending",
        vol.Required("hostname"): vol.All(str, vol.Length(min=1)),
        vol.Optional("ip"): vol.Any(str, None),
        vol.Optional("mac"): vol.Any(str, None),
        vol.Optional("suggested_type"): vol.Any(str, None),
        vol.Optional("discovery_source", default="manual"): vol.In(
            ("manual", racks.RACK_SOURCE)
        ),
        **_DEVICE_FIELDS_SCHEMA,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_add_pending(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Add a Device Inventory entry by hand, for hardware no scan can find.

    Carries the curated facts the edit modal shows, so a hand-made entry needs
    no create-then-update round trip. A host already known by ip or mac is
    filled in rather than split into a second row.
    """
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    device = await coord.add_manual_pending(
        hostname=msg["hostname"],
        ip=msg.get("ip"),
        mac=msg.get("mac"),
        suggested_type=msg.get("suggested_type"),
        discovery_source=msg["discovery_source"],
        fields=_device_fields(msg),
    )
    connection.send_result(msg["id"], device)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/duplicate",
        vol.Required("device_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_duplicate(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Copy an inventory row: specs and front panel, never its addresses."""
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    device = await coord.duplicate_pending(msg["device_id"])
    if device is None:
        connection.send_error(msg["id"], "not_found", "Device not found")
        return
    connection.send_result(msg["id"], device)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homelable/scan/update_pending",
        vol.Required("device_id"): str,
        vol.Optional("ip"): vol.Any(str, None),
        vol.Optional("mac"): vol.Any(str, None),
        vol.Optional("hostname"): vol.Any(str, None),
        vol.Optional("suggested_type"): vol.Any(str, None),
        **_DEVICE_FIELDS_SCHEMA,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scan_update_pending(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Edit a Device Inventory row — the write half of the device detail modal.

    Partial: only the keys sent are applied, so editing one field never clears
    the rest. Lifecycle and discovery bookkeeping are not editable here. Every
    canvas drawing the device reads the new facts. Returns the updated row.
    """
    coord = _coordinator(hass)
    if coord is None:
        _send_not_setup(connection, msg["id"])
        return
    fields = _device_fields(msg, ("ip", "mac", "hostname", "suggested_type"))
    device = await coord.update_pending(msg["device_id"], fields)
    if device is None:
        connection.send_error(msg["id"], "not_found", "Device not found")
        return
    connection.send_result(msg["id"], device)
