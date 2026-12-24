"""Constants for the Homelable integration."""

DOMAIN = "homelable"
PLATFORMS: list[str] = []  # Phase 2: ["sensor", "binary_sensor"]

# Storage
STORAGE_KEY_CANVAS = f"{DOMAIN}_canvas"
STORAGE_VERSION_CANVAS = 1

STORAGE_KEY_DESIGNS = f"{DOMAIN}_designs"
STORAGE_VERSION_DESIGNS = 1

# Default design seeded on first run / legacy migration. Existing single-canvas
# data is migrated into a design with this name so HA users lose nothing.
DEFAULT_DESIGN_NAME = "Network Topology"
DEFAULT_DESIGN_ICON = "network"
DEFAULT_DESIGN_TYPE = "network"
# "network" and "electrical" render the same React Flow canvas and differ only
# by palette and node set. "rack" is a different renderer (racks, mounted gear,
# port-to-port patching) persisted in its own Store. Kept in sync with
# DesignType in frontend-src/src/types/index.ts.
DESIGN_TYPES = ("network", "electrical", "rack")
RACK_DESIGN_TYPE = "rack"

STORAGE_KEY_PENDING = f"{DOMAIN}_pending_devices"
STORAGE_VERSION_PENDING = 1

# Rack canvases: {"designs": {design_id: {racks, devices, cables, viewport}}}.
# Kept apart from the canvas Store — racks are not React Flow nodes.
STORAGE_KEY_RACKS = f"{DOMAIN}_racks"
STORAGE_VERSION_RACKS = 1

# The documentation space: {"documents": {id: doc}, "revisions": {doc_id:
# [revision, newest first]}, "notes_migrated": bool}. See documents.py.
STORAGE_KEY_DOCUMENTS = f"{DOMAIN}_documents"
STORAGE_VERSION_DOCUMENTS = 1

STORAGE_KEY_RUNS = f"{DOMAIN}_scan_runs"
STORAGE_VERSION_RUNS = 1
MAX_SCAN_RUNS = 50

# Config flow
CONF_SCAN_RANGES = "scan_ranges"
CONF_SCAN_INTERVAL = "scan_interval"
CONF_SCAN_AUTO_ENABLED = "scan_auto_enabled"
CONF_STATUS_INTERVAL = "status_interval"
CONF_ZIGBEE_SOURCE = "zigbee_source"
CONF_ZIGBEE_BASE_TOPIC = "zigbee_base_topic"
CONF_ZWAVE_PREFIX = "zwave_prefix"
CONF_ZWAVE_GATEWAY = "zwave_gateway"
CONF_SERVICE_CHECK_ENABLED = "service_check_enabled"
CONF_SERVICE_CHECK_INTERVAL = "service_check_interval"

# Proxmox VE import. Token is a real credential, stored in the config entry
# options like any HA integration credential; it is never returned by any WS
# command (only `token_configured` is surfaced). Non-secret connection + auto-
# sync config lives alongside it in options.
CONF_PROXMOX_HOST = "proxmox_host"
CONF_PROXMOX_PORT = "proxmox_port"
CONF_PROXMOX_TOKEN_ID = "proxmox_token_id"
CONF_PROXMOX_TOKEN_SECRET = "proxmox_token_secret"
CONF_PROXMOX_VERIFY_TLS = "proxmox_verify_tls"
CONF_PROXMOX_SYNC_ENABLED = "proxmox_sync_enabled"
CONF_PROXMOX_SYNC_INTERVAL = "proxmox_sync_interval"

DEFAULT_PROXMOX_PORT = 8006
DEFAULT_PROXMOX_VERIFY_TLS = True
DEFAULT_PROXMOX_SYNC_ENABLED = False
DEFAULT_PROXMOX_SYNC_INTERVAL = 3600  # seconds (1h)
MIN_PROXMOX_SYNC_INTERVAL = 300  # seconds (5 min)

# Discovery-source tags for the two Proxmox link shapes. Host→guest links render
# as 'virtual' edges; host↔host cluster links render as 'cluster' edges.
PROXMOX_SOURCE = "proxmox"
PROXMOX_CLUSTER_SOURCE = "proxmox_cluster"

# UniFi Network import (port of homelable #433 / #554 / #611 / #623). Password
# and API key are credentials, kept in the config entry options like the
# Proxmox token and never returned by a WS command (only
# `credentials_configured` is surfaced). The API key wins over a login.
CONF_UNIFI_HOST = "unifi_host"
CONF_UNIFI_PORT = "unifi_port"
CONF_UNIFI_SITE = "unifi_site"
CONF_UNIFI_USERNAME = "unifi_username"
CONF_UNIFI_PASSWORD = "unifi_password"
CONF_UNIFI_API_KEY = "unifi_api_key"
CONF_UNIFI_VERIFY_TLS = "unifi_verify_tls"
CONF_UNIFI_IMPORT_INFRASTRUCTURE = "unifi_import_infrastructure"
CONF_UNIFI_IMPORT_KNOWN_CLIENTS = "unifi_import_known_clients"
CONF_UNIFI_IMPORT_ACTIVE_CLIENTS = "unifi_import_active_clients"
CONF_UNIFI_SYNC_ENABLED = "unifi_sync_enabled"
CONF_UNIFI_SYNC_INTERVAL = "unifi_sync_interval"

# 443 is UniFi OS (UDM, UCG, Cloud Gateway); a self-hosted Network application
# listens on 8443 (homelable #611).
DEFAULT_UNIFI_PORT = 443
DEFAULT_UNIFI_SITE = "default"
# Controllers ship a self-signed certificate.
DEFAULT_UNIFI_VERIFY_TLS = False
DEFAULT_UNIFI_SYNC_ENABLED = False
DEFAULT_UNIFI_SYNC_INTERVAL = 3600  # seconds (1h)
MIN_UNIFI_SYNC_INTERVAL = 300  # seconds (5 min)

# discovery_source values. Infrastructure and clients are told apart in the
# data; the panel buckets both under one UniFi filter.
UNIFI_SOURCE = "unifi"
UNIFI_CLIENT_SOURCE = "unifi-client"

DEFAULT_SCAN_RANGES = ["192.168.1.0/24"]
# Periodic scans are opt-in. A sweep is by far the heaviest thing this
# integration does, so it never runs on a timer unless the user says so; the
# interval below only applies once CONF_SCAN_AUTO_ENABLED is on.
DEFAULT_SCAN_AUTO_ENABLED = False
DEFAULT_SCAN_INTERVAL = 3600  # seconds (1h)
MIN_SCAN_INTERVAL = 300  # seconds (5 min)
DEFAULT_STATUS_INTERVAL = 60   # seconds
# Per-device deep scan: total time budget, checked between port slices. All
# 65535 ports against a host that drops packets run ~16 min at the scanner's
# socket cap; a partial sweep is reported as such, never passed off as whole.
DEEP_SCAN_BUDGET = 2700  # seconds (45 min)

# Node status checks fan out one subprocess per node (ping). Unbounded, a large
# canvas forks dozens of processes at once every poll, which starves low-memory
# hosts (RPi / HA Green) and trips the Supervisor watchdog. Cap the fan-out.
STATUS_CHECK_CONCURRENCY = 10

# `last_seen` is refreshed in memory on every poll, but the canvas Store is only
# rewritten when the stored value is older than this. Without it a canvas with
# one online node rewrites the whole Store every DEFAULT_STATUS_INTERVAL,
# hammering SD cards for a timestamp nobody reads at that resolution.
LAST_SEEN_PERSIST_INTERVAL = 300  # seconds (5 min)

# Delay (seconds) for the debounced canvas write that carries `last_seen`.
# Store flushes pending delayed saves on HA shutdown, so nothing is lost.
LAST_SEEN_SAVE_DELAY = 30
# Which gateway the Zigbee import reads from. The user picks this explicitly
# rather than the integration sniffing for it: HA's MQTT integration being
# loaded says nothing about Zigbee2MQTT actually running (Tasmota, ESPHome and
# plenty else share the same broker), so a detected `mqtt` component must never
# be taken as a Z2M gateway. "auto" only falls back to detecting ZHA, which is
# a loaded HA component and therefore unambiguous.
ZIGBEE_SOURCE_AUTO = "auto"
ZIGBEE_SOURCE_ZHA = "zha"
ZIGBEE_SOURCE_Z2M = "z2m"
ZIGBEE_SOURCES = (ZIGBEE_SOURCE_AUTO, ZIGBEE_SOURCE_ZHA, ZIGBEE_SOURCE_Z2M)
DEFAULT_ZIGBEE_SOURCE = ZIGBEE_SOURCE_AUTO

DEFAULT_ZIGBEE_BASE_TOPIC = "zigbee2mqtt"
DEFAULT_ZWAVE_PREFIX = "zwave"
DEFAULT_ZWAVE_GATEWAY = "zwavejs2mqtt"
# Per-service status checks are independent of node checks and off by default.
DEFAULT_SERVICE_CHECK_ENABLED = False
DEFAULT_SERVICE_CHECK_INTERVAL = 300  # seconds (5 min)
MIN_SERVICE_CHECK_INTERVAL = 30   # seconds

# Hide the sidebar panel from non-admin users (issue #118). Off by default: a
# non-admin gets a read-only canvas. This is visibility only — the read WS
# commands stay open to every user because the Lovelace card relies on them.
CONF_PANEL_ADMIN_ONLY = "panel_admin_only"
DEFAULT_PANEL_ADMIN_ONLY = False

# How long to wait (seconds) for a gateway to answer over MQTT — the Zigbee2MQTT
# networkmap and the Z-Wave JS UI getNodes dump. Both poll every device before
# answering, and a 200+ device mesh can take several minutes, so this is an
# option rather than a constant. A non-positive stored value falls back to the
# default instead of meaning "give up immediately".
CONF_MQTT_RESPONSE_TIMEOUT = "mqtt_response_timeout"
DEFAULT_MQTT_RESPONSE_TIMEOUT = 300  # seconds (5 min)
MIN_MQTT_RESPONSE_TIMEOUT = 30  # seconds
# Appended to a gateway timeout error so the user knows which knob to turn.
MQTT_TIMEOUT_HINT = (
    "raise the MQTT gateway response timeout in the Homelable integration "
    "options if your mesh is large"
)
# getNodes answers with every node and all of its values, so the reply grows with
# the mesh. Mosquitto 2.1+ drops a client publishing more than 2,000,000 bytes by
# default, which Homelable only ever sees as a timeout.
ZWAVE_PACKET_SIZE_HINT = (
    "If Z-Wave JS UI logs 'MQTT: Mqtt client error read ECONNRESET' and the broker "
    "logs 'disconnected: oversize packet', the reply is larger than the broker's "
    "max_packet_size (Mosquitto 2.1+ defaults to 2000000 bytes); raise it in the "
    "broker configuration"
)

# Dispatcher signal for live scan events (device_discovered / device_enriched
# / scan_phase / scan_finished / scan_cancelled). Subscribers receive a single
# dict payload; see websocket.ws_scan_subscribe.
SCAN_SIGNAL = f"{DOMAIN}_scan_event"

# Dispatcher signal for live per-service status results. Subscribers receive a
# dict payload {node_id, services: [{port, protocol, status}], checked_at}; see
# websocket.ws_service_status_subscribe.
SERVICE_STATUS_SIGNAL = f"{DOMAIN}_service_status"

# Frontend panel
PANEL_URL = "/homelable_files"
PANEL_TITLE = "Homelable"
PANEL_ICON = "mdi:lan"
PANEL_NAME = "homelable-panel"

# The frontend directory is served once per process, whether the panel bundle,
# the card bundle or both are present. Guards against a duplicate static route.
FRONTEND_STATIC_KEY = f"{DOMAIN}_frontend_static_registered"

# Lovelace card. Its bundle ships beside the panel one and is added to the HA
# frontend's extra module URLs, so a dashboard can hold a <homelable-canvas-card>.
# The stored value is the registered URL, needed to remove it again on unload.
CARD_REGISTERED_KEY = f"{DOMAIN}_card_registered"

# Media (floor-plan images and future raw image uploads) live on disk under the
# HA config dir, served via a public static path. Filenames are server-generated
# UUIDs (unguessable), so GET is public like the panel bundle; upload/delete
# require an authenticated request. Guards against re-registering the view.
MEDIA_URL = "/homelable_media"
MEDIA_DIR = f"{DOMAIN}/media"  # relative to hass.config.path(...)
MEDIA_MAX_BYTES = 10 * 1024 * 1024  # 10 MB
MEDIA_REGISTERED_KEY = f"{DOMAIN}_media_registered"
