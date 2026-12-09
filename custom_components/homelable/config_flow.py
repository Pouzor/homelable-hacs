"""Config flow for Homelable."""
from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers.selector import (
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
)

from .const import (
    CONF_MQTT_RESPONSE_TIMEOUT,
    CONF_PANEL_ADMIN_ONLY,
    CONF_PROXMOX_HOST,
    CONF_PROXMOX_PORT,
    CONF_PROXMOX_SYNC_ENABLED,
    CONF_PROXMOX_SYNC_INTERVAL,
    CONF_PROXMOX_TOKEN_ID,
    CONF_PROXMOX_TOKEN_SECRET,
    CONF_PROXMOX_VERIFY_TLS,
    CONF_SCAN_AUTO_ENABLED,
    CONF_SCAN_INTERVAL,
    CONF_SCAN_RANGES,
    CONF_SERVICE_CHECK_ENABLED,
    CONF_SERVICE_CHECK_INTERVAL,
    CONF_STATUS_INTERVAL,
    CONF_UNIFI_API_KEY,
    CONF_UNIFI_HOST,
    CONF_UNIFI_IMPORT_ACTIVE_CLIENTS,
    CONF_UNIFI_IMPORT_INFRASTRUCTURE,
    CONF_UNIFI_IMPORT_KNOWN_CLIENTS,
    CONF_UNIFI_PASSWORD,
    CONF_UNIFI_PORT,
    CONF_UNIFI_SITE,
    CONF_UNIFI_SYNC_ENABLED,
    CONF_UNIFI_SYNC_INTERVAL,
    CONF_UNIFI_USERNAME,
    CONF_UNIFI_VERIFY_TLS,
    CONF_ZIGBEE_BASE_TOPIC,
    CONF_ZIGBEE_SOURCE,
    CONF_ZWAVE_GATEWAY,
    CONF_ZWAVE_PREFIX,
    DEFAULT_MQTT_RESPONSE_TIMEOUT,
    DEFAULT_PANEL_ADMIN_ONLY,
    DEFAULT_PROXMOX_PORT,
    DEFAULT_PROXMOX_SYNC_ENABLED,
    DEFAULT_PROXMOX_SYNC_INTERVAL,
    DEFAULT_PROXMOX_VERIFY_TLS,
    DEFAULT_SCAN_AUTO_ENABLED,
    DEFAULT_SCAN_INTERVAL,
    DEFAULT_SCAN_RANGES,
    DEFAULT_SERVICE_CHECK_ENABLED,
    DEFAULT_SERVICE_CHECK_INTERVAL,
    DEFAULT_STATUS_INTERVAL,
    DEFAULT_UNIFI_PORT,
    DEFAULT_UNIFI_SITE,
    DEFAULT_UNIFI_SYNC_ENABLED,
    DEFAULT_UNIFI_SYNC_INTERVAL,
    DEFAULT_UNIFI_VERIFY_TLS,
    DEFAULT_ZIGBEE_BASE_TOPIC,
    DEFAULT_ZIGBEE_SOURCE,
    DEFAULT_ZWAVE_GATEWAY,
    DEFAULT_ZWAVE_PREFIX,
    DOMAIN,
    MIN_MQTT_RESPONSE_TIMEOUT,
    MIN_PROXMOX_SYNC_INTERVAL,
    MIN_SCAN_INTERVAL,
    MIN_SERVICE_CHECK_INTERVAL,
    MIN_UNIFI_SYNC_INTERVAL,
    ZIGBEE_SOURCES,
)


def _zigbee_source_selector() -> SelectSelector:
    """Dropdown for the Zigbee gateway, labels translated via `selector.*`."""
    return SelectSelector(
        SelectSelectorConfig(
            options=list(ZIGBEE_SOURCES),
            mode=SelectSelectorMode.DROPDOWN,
            translation_key=CONF_ZIGBEE_SOURCE,
        )
    )


class HomelableConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle a config flow for Homelable."""

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Handle the initial step."""
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")

        if user_input is not None:
            return self.async_create_entry(title="Homelable", data=user_input)

        schema = vol.Schema(
            {
                vol.Required(
                    CONF_SCAN_RANGES, default=",".join(DEFAULT_SCAN_RANGES)
                ): str,
                vol.Required(
                    CONF_SCAN_AUTO_ENABLED, default=DEFAULT_SCAN_AUTO_ENABLED
                ): bool,
                vol.Required(
                    CONF_SCAN_INTERVAL, default=DEFAULT_SCAN_INTERVAL
                ): vol.All(int, vol.Range(min=MIN_SCAN_INTERVAL)),
                vol.Required(
                    CONF_STATUS_INTERVAL, default=DEFAULT_STATUS_INTERVAL
                ): int,
                vol.Required(
                    CONF_ZIGBEE_SOURCE, default=DEFAULT_ZIGBEE_SOURCE
                ): _zigbee_source_selector(),
                vol.Optional(
                    CONF_ZIGBEE_BASE_TOPIC, default=DEFAULT_ZIGBEE_BASE_TOPIC
                ): str,
                vol.Optional(
                    CONF_ZWAVE_PREFIX, default=DEFAULT_ZWAVE_PREFIX
                ): str,
                vol.Optional(
                    CONF_ZWAVE_GATEWAY, default=DEFAULT_ZWAVE_GATEWAY
                ): str,
            }
        )
        return self.async_show_form(step_id="user", data_schema=schema)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry) -> OptionsFlow:
        """Get the options flow."""
        return HomelableOptionsFlow(config_entry)


class HomelableOptionsFlow(OptionsFlow):
    """Options flow for Homelable."""

    # `self.config_entry` is auto-populated by the base class on modern HA.
    # Don't assign it in __init__ — it's a read-only property in HA ≥ 2024.12.

    def __init__(self, config_entry) -> None:  # noqa: ARG002
        pass

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Manage options."""
        data = {**self.config_entry.data, **self.config_entry.options}

        if user_input is not None:
            # A blank secret means "keep the one already stored" — the form
            # never echoes a secret back, so an empty submit must not wipe it.
            for secret in (
                CONF_PROXMOX_TOKEN_SECRET,
                CONF_UNIFI_PASSWORD,
                CONF_UNIFI_API_KEY,
            ):
                if not user_input.get(secret):
                    user_input[secret] = data.get(secret, "")
            return self.async_create_entry(title="", data=user_input)
        schema = vol.Schema(
            {
                vol.Required(
                    CONF_SCAN_RANGES,
                    default=data.get(CONF_SCAN_RANGES, ",".join(DEFAULT_SCAN_RANGES)),
                ): str,
                vol.Required(
                    CONF_SCAN_AUTO_ENABLED,
                    default=data.get(
                        CONF_SCAN_AUTO_ENABLED, DEFAULT_SCAN_AUTO_ENABLED
                    ),
                ): bool,
                vol.Required(
                    CONF_SCAN_INTERVAL,
                    default=data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL),
                ): vol.All(int, vol.Range(min=MIN_SCAN_INTERVAL)),
                vol.Required(
                    CONF_STATUS_INTERVAL,
                    default=data.get(CONF_STATUS_INTERVAL, DEFAULT_STATUS_INTERVAL),
                ): int,
                vol.Required(
                    CONF_ZIGBEE_SOURCE,
                    default=data.get(CONF_ZIGBEE_SOURCE, DEFAULT_ZIGBEE_SOURCE),
                ): _zigbee_source_selector(),
                vol.Optional(
                    CONF_ZIGBEE_BASE_TOPIC,
                    default=data.get(
                        CONF_ZIGBEE_BASE_TOPIC, DEFAULT_ZIGBEE_BASE_TOPIC
                    ),
                ): str,
                vol.Optional(
                    CONF_ZWAVE_PREFIX,
                    default=data.get(CONF_ZWAVE_PREFIX, DEFAULT_ZWAVE_PREFIX),
                ): str,
                vol.Optional(
                    CONF_ZWAVE_GATEWAY,
                    default=data.get(CONF_ZWAVE_GATEWAY, DEFAULT_ZWAVE_GATEWAY),
                ): str,
                # Wait for the Zigbee2MQTT / Z-Wave JS UI answer. A 200+ device
                # mesh can take minutes to build its map; raise this if imports
                # time out.
                vol.Required(
                    CONF_MQTT_RESPONSE_TIMEOUT,
                    default=data.get(
                        CONF_MQTT_RESPONSE_TIMEOUT, DEFAULT_MQTT_RESPONSE_TIMEOUT
                    ),
                ): vol.All(int, vol.Range(min=MIN_MQTT_RESPONSE_TIMEOUT)),
                vol.Required(
                    CONF_SERVICE_CHECK_ENABLED,
                    default=data.get(
                        CONF_SERVICE_CHECK_ENABLED, DEFAULT_SERVICE_CHECK_ENABLED
                    ),
                ): bool,
                vol.Required(
                    CONF_SERVICE_CHECK_INTERVAL,
                    default=data.get(
                        CONF_SERVICE_CHECK_INTERVAL, DEFAULT_SERVICE_CHECK_INTERVAL
                    ),
                ): vol.All(int, vol.Range(min=MIN_SERVICE_CHECK_INTERVAL)),
                # Proxmox VE import. Token is a real credential; leave the secret
                # blank to keep the one already stored. Auto-sync re-imports the
                # inventory into pending on the given interval when enabled.
                vol.Optional(
                    CONF_PROXMOX_HOST,
                    default=data.get(CONF_PROXMOX_HOST, ""),
                ): str,
                vol.Optional(
                    CONF_PROXMOX_PORT,
                    default=data.get(CONF_PROXMOX_PORT, DEFAULT_PROXMOX_PORT),
                ): vol.All(int, vol.Range(min=1, max=65535)),
                vol.Optional(
                    CONF_PROXMOX_TOKEN_ID,
                    default=data.get(CONF_PROXMOX_TOKEN_ID, ""),
                ): str,
                vol.Optional(
                    CONF_PROXMOX_TOKEN_SECRET,
                    default="",
                ): str,
                vol.Required(
                    CONF_PROXMOX_VERIFY_TLS,
                    default=data.get(
                        CONF_PROXMOX_VERIFY_TLS, DEFAULT_PROXMOX_VERIFY_TLS
                    ),
                ): bool,
                vol.Required(
                    CONF_PROXMOX_SYNC_ENABLED,
                    default=data.get(
                        CONF_PROXMOX_SYNC_ENABLED, DEFAULT_PROXMOX_SYNC_ENABLED
                    ),
                ): bool,
                vol.Required(
                    CONF_PROXMOX_SYNC_INTERVAL,
                    default=data.get(
                        CONF_PROXMOX_SYNC_INTERVAL, DEFAULT_PROXMOX_SYNC_INTERVAL
                    ),
                ): vol.All(int, vol.Range(min=MIN_PROXMOX_SYNC_INTERVAL)),
                # UniFi Network import. Password and API key are credentials;
                # leave them blank to keep the stored ones. The API key wins
                # over the login. The import toggles are what auto-sync pulls.
                vol.Optional(
                    CONF_UNIFI_HOST,
                    default=data.get(CONF_UNIFI_HOST, ""),
                ): str,
                vol.Optional(
                    CONF_UNIFI_PORT,
                    default=data.get(CONF_UNIFI_PORT, DEFAULT_UNIFI_PORT),
                ): vol.All(int, vol.Range(min=1, max=65535)),
                vol.Optional(
                    CONF_UNIFI_SITE,
                    default=data.get(CONF_UNIFI_SITE, DEFAULT_UNIFI_SITE),
                ): str,
                vol.Optional(
                    CONF_UNIFI_USERNAME,
                    default=data.get(CONF_UNIFI_USERNAME, ""),
                ): str,
                vol.Optional(CONF_UNIFI_PASSWORD, default=""): str,
                vol.Optional(CONF_UNIFI_API_KEY, default=""): str,
                vol.Required(
                    CONF_UNIFI_VERIFY_TLS,
                    default=data.get(CONF_UNIFI_VERIFY_TLS, DEFAULT_UNIFI_VERIFY_TLS),
                ): bool,
                vol.Required(
                    CONF_UNIFI_IMPORT_INFRASTRUCTURE,
                    default=data.get(CONF_UNIFI_IMPORT_INFRASTRUCTURE, True),
                ): bool,
                vol.Required(
                    CONF_UNIFI_IMPORT_KNOWN_CLIENTS,
                    default=data.get(CONF_UNIFI_IMPORT_KNOWN_CLIENTS, False),
                ): bool,
                vol.Required(
                    CONF_UNIFI_IMPORT_ACTIVE_CLIENTS,
                    default=data.get(CONF_UNIFI_IMPORT_ACTIVE_CLIENTS, False),
                ): bool,
                vol.Required(
                    CONF_UNIFI_SYNC_ENABLED,
                    default=data.get(
                        CONF_UNIFI_SYNC_ENABLED, DEFAULT_UNIFI_SYNC_ENABLED
                    ),
                ): bool,
                vol.Required(
                    CONF_UNIFI_SYNC_INTERVAL,
                    default=data.get(
                        CONF_UNIFI_SYNC_INTERVAL, DEFAULT_UNIFI_SYNC_INTERVAL
                    ),
                ): vol.All(int, vol.Range(min=MIN_UNIFI_SYNC_INTERVAL)),
                vol.Required(
                    CONF_PANEL_ADMIN_ONLY,
                    default=data.get(
                        CONF_PANEL_ADMIN_ONLY, DEFAULT_PANEL_ADMIN_ONLY
                    ),
                ): bool,
            }
        )
        return self.async_show_form(step_id="init", data_schema=schema)
