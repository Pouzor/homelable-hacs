"""Tests for multi-design canvas support (PR #177 port)."""
from unittest.mock import MagicMock

import pytest
from homeassistant.core import HomeAssistant

from custom_components.homelable.const import DOMAIN
from custom_components.homelable.coordinator import HomelableCoordinator
from custom_components.homelable.websocket import async_register_websocket_commands


def _mock_entry() -> MagicMock:
    entry = MagicMock()
    entry.entry_id = "designs_test_entry"
    entry.data = {"scan_ranges": "192.168.1.0/24", "status_interval": 60}
    entry.options = {}
    return entry


@pytest.fixture
def coord(hass):  # noqa: ANN001
    return HomelableCoordinator(hass, _mock_entry())


@pytest.fixture
async def setup_ws(hass: HomeAssistant, hass_storage):  # noqa: ANN001
    coord = HomelableCoordinator(hass, _mock_entry())
    hass.data.setdefault(DOMAIN, {})[coord.entry.entry_id] = coord
    async_register_websocket_commands(hass)
    return coord


# ─── Coordinator: designs lifecycle ──────────────────────────────────────────


async def test_default_design_seeded_on_first_use(coord) -> None:  # noqa: ANN001
    designs = await coord.list_designs()
    assert len(designs) == 1
    assert designs[0]["name"] == "Network Topology"
    assert designs[0]["design_type"] == "network"
    assert designs[0]["icon"] == "network"
    assert "id" in designs[0]


async def test_legacy_single_canvas_migrated_into_default_design(coord) -> None:  # noqa: ANN001
    # Simulate a pre-multi-design install: a bare {nodes,edges,viewport} blob
    # stored under the canvas key, with no designs store yet.
    legacy = {
        "nodes": [{"id": "old-node", "ip": "192.168.1.5"}],
        "edges": [],
        "viewport": {"x": 0, "y": 0, "zoom": 1},
    }
    await coord.canvas_store.async_save(legacy)

    designs = await coord.list_designs()
    assert len(designs) == 1
    canvas = await coord.get_canvas(designs[0]["id"])
    assert [n["id"] for n in canvas["nodes"]] == ["old-node"]
    assert canvas["nodes"][0]["ip"] == "192.168.1.5"
    # Its facts moved onto a Device Inventory row; the stored node only links it.
    stored = coord._canvases[designs[0]["id"]]["nodes"][0]
    assert stored == {
        "id": "old-node",
        "device_id": stored["device_id"],
        "display_view": {"services": [], "properties": []},
    }


async def test_create_design_starts_with_empty_canvas(coord) -> None:  # noqa: ANN001
    design = await coord.create_design("Rack Power", icon="zap")
    assert design["name"] == "Rack Power"
    assert design["icon"] == "zap"
    designs = await coord.list_designs()
    assert len(designs) == 2
    assert (await coord.get_canvas(design["id"]))["nodes"] == []


async def test_seeded_default_canvas_is_not_initialized(coord) -> None:  # noqa: ANN001
    # A brand-new install: the panel shows the demo only for this case.
    default = (await coord.list_designs())[0]
    canvas = await coord.get_canvas(default["id"])
    assert canvas["nodes"] == []
    assert canvas["initialized"] is False


async def test_saving_an_empty_canvas_marks_it_initialized(coord) -> None:  # noqa: ANN001
    # The user deleted every node and saved: a reload must keep it empty, not
    # bring the demo back (homelable discussion #650).
    default = (await coord.list_designs())[0]
    await coord.save_canvas({"nodes": [], "edges": [], "viewport": {}}, default["id"])
    canvas = await coord.get_canvas(default["id"])
    assert canvas["nodes"] == []
    assert canvas["initialized"] is True


async def test_initialized_survives_a_reload_from_the_store(
    hass: HomeAssistant, coord  # noqa: ANN001
) -> None:
    default = (await coord.list_designs())[0]
    await coord.save_canvas({"nodes": [], "edges": [], "viewport": {}}, default["id"])
    await hass.async_block_till_done()

    reloaded = HomelableCoordinator(hass, _mock_entry())
    assert (await reloaded.get_canvas(default["id"]))["initialized"] is True


async def test_created_and_copied_designs_are_initialized(coord) -> None:  # noqa: ANN001
    # Made on purpose, so they open empty instead of on the demo.
    created = await coord.create_design("Second")
    assert (await coord.get_canvas(created["id"]))["initialized"] is True
    default = (await coord.list_designs())[0]
    copied = await coord.copy_design(default["id"], "Copy")
    assert (await coord.get_canvas(copied["id"]))["initialized"] is True


async def test_legacy_canvas_migrates_as_initialized(coord) -> None:  # noqa: ANN001
    await coord.canvas_store.async_save({"nodes": [], "edges": [], "viewport": {}})
    default = (await coord.list_designs())[0]
    assert (await coord.get_canvas(default["id"]))["initialized"] is True


async def test_canvases_are_isolated_per_design(coord) -> None:  # noqa: ANN001
    default = (await coord.list_designs())[0]
    second = await coord.create_design("Second")

    await coord.save_canvas(
        {"nodes": [{"id": "a"}], "edges": [], "viewport": {}}, default["id"]
    )
    await coord.save_canvas(
        {"nodes": [{"id": "b"}], "edges": [], "viewport": {}}, second["id"]
    )

    assert [n["id"] for n in (await coord.get_canvas(default["id"]))["nodes"]] == ["a"]
    assert [n["id"] for n in (await coord.get_canvas(second["id"]))["nodes"]] == ["b"]


async def test_get_canvas_without_id_uses_default_design(coord) -> None:  # noqa: ANN001
    default = (await coord.list_designs())[0]
    await coord.save_canvas(
        {"nodes": [{"id": "z"}], "edges": [], "viewport": {}}, default["id"]
    )
    assert [n["id"] for n in (await coord.get_canvas())["nodes"]] == ["z"]


async def test_update_design_renames_and_reicons(coord) -> None:  # noqa: ANN001
    design = (await coord.list_designs())[0]
    updated = await coord.update_design(design["id"], name="Renamed", icon="home")
    assert updated["name"] == "Renamed"
    assert updated["icon"] == "home"
    assert (await coord.list_designs())[0]["name"] == "Renamed"


async def test_update_unknown_design_returns_none(coord) -> None:  # noqa: ANN001
    assert await coord.update_design("nope", name="x") is None


async def test_reorder_designs_survives_a_reload(hass, coord) -> None:  # noqa: ANN001
    first = (await coord.list_designs())[0]["id"]
    second = (await coord.create_design("B"))["id"]
    third = (await coord.create_design("C"))["id"]

    assert await coord.reorder_designs([third, first, second])

    assert [d["id"] for d in await coord.list_designs()] == [third, first, second]
    reloaded = HomelableCoordinator(hass, _mock_entry())
    assert [d["id"] for d in await reloaded.list_designs()] == [third, first, second]


async def test_reorder_refuses_a_partial_or_duplicated_order(coord) -> None:  # noqa: ANN001
    first = (await coord.list_designs())[0]["id"]
    second = (await coord.create_design("B"))["id"]
    for bad in ([first], [first, first], [first, second, "ghost"], [first, second, second]):
        assert not await coord.reorder_designs(bad)
    assert [d["id"] for d in await coord.list_designs()] == [first, second]


async def test_reordering_keeps_the_default_canvas(coord) -> None:  # noqa: ANN001
    """A request naming no canvas still lands on the oldest one."""
    first = (await coord.list_designs())[0]["id"]
    second = (await coord.create_design("B"))["id"]
    # Same-second creations would tie; make the ages explicit.
    coord._designs[0]["created_at"] = "2026-01-01T00:00:00+00:00"
    coord._designs[1]["created_at"] = "2026-02-01T00:00:00+00:00"
    await coord.reorder_designs([second, first])
    await coord.save_canvas({"nodes": [{"id": "n1", "type": "server", "label": "x"}], "edges": []})
    assert [n["id"] for n in (await coord.get_canvas(first))["nodes"]] == ["n1"]


async def test_delete_design_removes_its_canvas(coord) -> None:  # noqa: ANN001
    default = (await coord.list_designs())[0]
    second = await coord.create_design("Second")
    await coord.save_canvas(
        {"nodes": [{"id": "b"}], "edges": [], "viewport": {}}, second["id"]
    )

    assert await coord.delete_design(second["id"]) == "ok"
    designs = await coord.list_designs()
    assert [d["id"] for d in designs] == [default["id"]]
    assert second["id"] not in coord._canvases


async def test_cannot_delete_only_design(coord) -> None:  # noqa: ANN001
    only = (await coord.list_designs())[0]
    assert await coord.delete_design(only["id"]) == "last"
    assert len(await coord.list_designs()) == 1


async def test_delete_unknown_design(coord) -> None:  # noqa: ANN001
    assert await coord.delete_design("missing") == "not_found"


# ─── Coordinator: list counts ─────────────────────────────────────────────────


async def test_list_designs_includes_node_group_text_counts(coord) -> None:  # noqa: ANN001
    design = await coord.create_design("Counted")
    await coord.save_canvas(
        {
            "nodes": [
                {"id": "s1", "type": "server"},
                {"id": "g1", "type": "groupRect"},
                {"id": "t1", "type": "text"},
            ],
            "edges": [],
            "viewport": {},
        },
        design["id"],
    )
    listed = await coord.list_designs()
    d = next(x for x in listed if x["id"] == design["id"])
    assert d["node_count"] == 1
    assert d["group_count"] == 1
    assert d["text_count"] == 1


async def test_list_counts_zero_for_empty_design(coord) -> None:  # noqa: ANN001
    design = await coord.create_design("Empty")
    d = next(x for x in await coord.list_designs() if x["id"] == design["id"])
    assert d["node_count"] == 0
    assert d["group_count"] == 0
    assert d["text_count"] == 0


# ─── Coordinator: copy ────────────────────────────────────────────────────────


async def test_copy_missing_source_returns_none(coord) -> None:  # noqa: ANN001
    assert await coord.copy_design("nope", "Copy") is None


async def test_copy_duplicates_nodes_edges_and_remaps_ids(coord) -> None:  # noqa: ANN001
    source = await coord.create_design("Source", icon="server")
    await coord.save_canvas(
        {
            "nodes": [
                {"id": "a", "type": "server", "data": {"label": "A"}},
                {"id": "b", "type": "server", "data": {"label": "B"}},
            ],
            "edges": [{"id": "e1", "source": "a", "target": "b", "data": {"label": "link"}}],
            "viewport": {"x": 5, "y": 6, "zoom": 2},
        },
        source["id"],
    )

    copy_design = await coord.copy_design(source["id"], "Copy", icon="network")
    assert copy_design is not None
    assert copy_design["name"] == "Copy"
    assert copy_design["icon"] == "network"
    assert copy_design["design_type"] == "network"
    assert copy_design["id"] != source["id"]

    canvas = await coord.get_canvas(copy_design["id"])
    # Same shape, fresh node ids, edge re-pointed at the copies.
    assert {n["data"]["label"] for n in canvas["nodes"]} == {"A", "B"}
    copied_ids = {n["id"] for n in canvas["nodes"]}
    assert copied_ids.isdisjoint({"a", "b"})
    assert len(canvas["edges"]) == 1
    edge = canvas["edges"][0]
    assert edge["source"] in copied_ids
    assert edge["target"] in copied_ids
    assert edge["id"] != "e1"
    assert edge["data"]["label"] == "link"
    assert canvas["viewport"] == {"x": 5, "y": 6, "zoom": 2}


async def test_copy_remaps_parent_child_nesting(coord) -> None:  # noqa: ANN001
    source = await coord.create_design("Nested")
    # Stored nodes are flat: nesting lives in a top-level ``parent_id`` (the shape
    # serializeNode writes), not a React Flow ``parentId``/nested ``data``.
    await coord.save_canvas(
        {
            "nodes": [
                {"id": "g", "type": "groupRect", "label": "G"},
                {"id": "c", "type": "server", "label": "C", "parent_id": "g"},
            ],
            "edges": [],
            "viewport": {},
        },
        source["id"],
    )

    copy_design = await coord.copy_design(source["id"], "Copy")
    assert copy_design is not None
    canvas = await coord.get_canvas(copy_design["id"])
    by_label = {n["label"]: n for n in canvas["nodes"]}
    # Child nesting points at the COPIED group, not the original one.
    assert by_label["C"]["parent_id"] == by_label["G"]["id"]
    assert by_label["C"]["parent_id"] != "g"


async def test_copy_drops_dangling_parent_id(coord) -> None:  # noqa: ANN001
    source = await coord.create_design("Dangling")
    # parent_id references a node that isn't in this canvas — must not survive the
    # copy as a stale pointer (it would render the child at an unresolved spot).
    await coord.save_canvas(
        {
            "nodes": [{"id": "c", "type": "server", "label": "C", "parent_id": "ghost"}],
            "edges": [],
            "viewport": {},
        },
        source["id"],
    )
    copy_design = await coord.copy_design(source["id"], "Copy")
    assert copy_design is not None
    canvas = await coord.get_canvas(copy_design["id"])
    assert canvas["nodes"][0]["parent_id"] is None


async def test_copy_leaves_source_untouched(coord) -> None:  # noqa: ANN001
    source = await coord.create_design("Source")
    await coord.save_canvas(
        {"nodes": [{"id": "a", "type": "server"}], "edges": [], "viewport": {}},
        source["id"],
    )
    await coord.copy_design(source["id"], "Copy")
    assert [n["id"] for n in (await coord.get_canvas(source["id"]))["nodes"]] == ["a"]


async def test_approve_targets_requested_design(coord) -> None:  # noqa: ANN001
    second = await coord.create_design("Second")
    # Seed a pending device.
    pending = await coord._get_pending()
    pending["devices"].append(
        {
            "id": "pd-1",
            "ip": "192.168.1.77",
            "mac": None,
            "hostname": "host.lan",
            "status": "pending",
        }
    )
    await coord._save_pending()

    node = await coord.approve_pending("pd-1", {"design_id": second["id"]})
    assert node is not None
    # The node lands on the requested design, not the default one.
    default = (await coord.list_designs())[0]
    assert node["id"] in [n["id"] for n in (await coord.get_canvas(second["id"]))["nodes"]]
    assert (await coord.get_canvas(default["id"]))["nodes"] == []
    # And design_id never leaks onto the node payload.
    assert "design_id" not in node


# ─── WebSocket: designs commands ─────────────────────────────────────────────


async def test_ws_designs_list(
    hass: HomeAssistant, hass_ws_client, setup_ws  # noqa: ANN001
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "homelable/designs/list"})
    msg = await client.receive_json()
    assert msg["success"] is True
    assert len(msg["result"]["designs"]) == 1


async def test_ws_designs_create_update_delete(
    hass: HomeAssistant, hass_ws_client, setup_ws  # noqa: ANN001
) -> None:
    client = await hass_ws_client(hass)

    await client.send_json(
        {"id": 1, "type": "homelable/designs/create", "name": "Power", "icon": "zap"}
    )
    created = (await client.receive_json())["result"]
    assert created["name"] == "Power"
    design_id = created["id"]

    await client.send_json(
        {"id": 2, "type": "homelable/designs/update", "design_id": design_id, "name": "Power 2"}
    )
    updated = (await client.receive_json())["result"]
    assert updated["name"] == "Power 2"

    await client.send_json(
        {"id": 3, "type": "homelable/designs/delete", "design_id": design_id}
    )
    deleted = await client.receive_json()
    assert deleted["success"] is True
    assert len(await setup_ws.list_designs()) == 1


async def test_ws_designs_reorder(hass, hass_ws_client, setup_ws) -> None:  # noqa: ANN001
    first = (await setup_ws.list_designs())[0]["id"]
    second = (await setup_ws.create_design("B"))["id"]
    client = await hass_ws_client(hass)

    await client.send_json(
        {"id": 1, "type": "homelable/designs/reorder", "ids": [second, first]}
    )
    assert (await client.receive_json())["success"]
    assert [d["id"] for d in await setup_ws.list_designs()] == [second, first]

    await client.send_json({"id": 2, "type": "homelable/designs/reorder", "ids": [first]})
    msg = await client.receive_json()
    assert not msg["success"]
    assert msg["error"]["code"] == "invalid_order"


async def test_ws_designs_copy(
    hass: HomeAssistant, hass_ws_client, setup_ws  # noqa: ANN001
) -> None:
    source = await setup_ws.create_design("Source")
    await setup_ws.save_canvas(
        {"nodes": [{"id": "a", "type": "server"}], "edges": [], "viewport": {}},
        source["id"],
    )
    client = await hass_ws_client(hass)

    await client.send_json(
        {"id": 1, "type": "homelable/designs/copy", "source_id": source["id"], "name": "Clone"}
    )
    msg = await client.receive_json()
    assert msg["success"] is True
    assert msg["result"]["name"] == "Clone"
    assert msg["result"]["id"] != source["id"]
    canvas = await setup_ws.get_canvas(msg["result"]["id"])
    assert len(canvas["nodes"]) == 1
    assert canvas["nodes"][0]["id"] != "a"


async def test_ws_designs_copy_missing_source_errors(
    hass: HomeAssistant, hass_ws_client, setup_ws  # noqa: ANN001
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json(
        {"id": 1, "type": "homelable/designs/copy", "source_id": "nope", "name": "X"}
    )
    msg = await client.receive_json()
    assert msg["success"] is False
    assert msg["error"]["code"] == "not_found"


async def test_ws_delete_only_design_errors(
    hass: HomeAssistant, hass_ws_client, setup_ws  # noqa: ANN001
) -> None:
    only = (await setup_ws.list_designs())[0]
    client = await hass_ws_client(hass)
    await client.send_json(
        {"id": 1, "type": "homelable/designs/delete", "design_id": only["id"]}
    )
    msg = await client.receive_json()
    assert msg["success"] is False
    assert msg["error"]["code"] == "last_design"


async def test_ws_save_and_get_canvas_with_design_id(
    hass: HomeAssistant, hass_ws_client, setup_ws  # noqa: ANN001
) -> None:
    design = await setup_ws.create_design("Second")
    client = await hass_ws_client(hass)

    canvas = {"nodes": [{"id": "n9"}], "edges": [], "viewport": {"x": 0, "y": 0, "zoom": 1}}
    await client.send_json(
        {"id": 1, "type": "homelable/save_canvas", "canvas": canvas, "design_id": design["id"]}
    )
    assert (await client.receive_json())["success"] is True

    await client.send_json(
        {"id": 2, "type": "homelable/get_canvas", "design_id": design["id"]}
    )
    msg = await client.receive_json()
    assert [n["id"] for n in msg["result"]["nodes"]] == ["n9"]
    # The panel reads this flag to tell a cleared canvas from a brand-new one.
    assert msg["result"]["initialized"] is True
