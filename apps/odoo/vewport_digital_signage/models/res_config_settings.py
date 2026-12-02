# -*- coding: utf-8 -*-
"""General Settings integration for the Vewport module.

Exposes three system-wide parameters stored via
``ir.config_parameter``:

* ``vewport.api_key``     — secret API key used in the
  ``X-API-Key`` header when calling the Vewport API.
* ``vewport.api_url``     — base URL of the Vewport API
  (default ``https://api.vewport.com/v1``).
* ``vewport.portal_url``  — URL of the Vewport web app used
  to open the embedded designer (default ``https://app.vewport.com``).
"""
import logging
from typing import Any, Dict

from odoo import _, fields, models
from odoo.exceptions import UserError

from .api_client import VewportApiClient

_logger = logging.getLogger(__name__)


class ResConfigSettings(models.TransientModel):
    """Inherit ``res.config.settings`` to expose Vewport fields."""

    _inherit = "res.config.settings"

    vewport_api_key = fields.Char(
        string="Vewport API Key",
        config_parameter="vewport.api_key",
        help=(
            "Secret API key used to authenticate Odoo with the "
            "Vewport API. Create one from your Vewport "
            "account under Settings / API Keys."
        ),
    )
    vewport_api_url = fields.Char(
        string="Vewport API URL",
        config_parameter="vewport.api_url",
        default="https://api.vewport.com/v1",
        help=(
            "Base URL of the Vewport REST API. Override this only "
            "for self-hosted deployments or staging environments."
        ),
    )
    vewport_portal_url = fields.Char(
        string="Vewport Portal URL",
        config_parameter="vewport.portal_url",
        default="https://app.vewport.com",
        help=(
            "Base URL of the Vewport web application. Used when "
            "opening the embedded designer from a screen record."
        ),
    )

    # ------------------------------------------------------------------
    # Connection test
    # ------------------------------------------------------------------
    @staticmethod
    def _vewport_notification(
        title: str,
        message: str,
        notification_type: str,
    ) -> Dict[str, Any]:
        """Build the client-side toast action used by the test button.

        Mirrors the shape ``vewport.screen.action_sync_screens`` returns so
        both surfaces give the operator the same kind of feedback.
        """
        return {
            "type": "ir.actions.client",
            "tag": "display_notification",
            "params": {
                "title": title,
                "message": message,
                "type": notification_type,
                "sticky": notification_type == "danger",
            },
        }

    def action_test_connection(self) -> Dict[str, Any]:
        """Call the Vewport API with the credentials shown on this form.

        Bound to the "Test connection" button in
        ``views/res_config_settings_views.xml``. Without it nothing
        validates an API key at save time and the first feedback on a
        wrong key is a failed Sync over on the Screens list.

        The button can be pressed BEFORE Save, so the values held on this
        transient record — not the ones already persisted in
        ``ir.config_parameter`` — are what the operator is asking us to
        test. The client is therefore built as usual (it reads the stored
        parameters, which is the right fallback for a field left empty)
        and then pointed at whatever the form currently shows. Nothing is
        written: a test must never persist a key the operator may still
        discard.
        """
        self.ensure_one()

        client = VewportApiClient(self.env)
        api_key = (self.vewport_api_key or "").strip()
        api_url = (self.vewport_api_url or "").strip()
        portal_url = (self.vewport_portal_url or "").strip()
        if api_key:
            client.api_key = api_key
        if api_url:
            client.api_url = api_url
        if portal_url:
            client.portal_url = portal_url

        try:
            listing = client.list_screens()
        except UserError as exc:
            # The client already logged the underlying HTTP / transport
            # cause. Re-surfacing it as a toast rather than letting the
            # exception raise keeps the operator on the settings form with
            # the offending field still in front of them.
            message = str(exc)
            _logger.warning("Vewport connection test failed: %s", message)
            return self._vewport_notification(
                _("Vewport connection failed"),
                message,
                "danger",
            )
        except Exception:  # pylint: disable=broad-except
            # Never let an unexpected client bug turn "test my key" into a
            # traceback dialog. Logged with the stack, surfaced as a toast.
            _logger.exception("Unexpected error during Vewport connection test")
            return self._vewport_notification(
                _("Vewport connection failed"),
                _(
                    "Unexpected error while contacting the Vewport API. "
                    "See the Odoo server log for the full traceback."
                ),
                "danger",
            )

        count = len(listing.screens)
        _logger.info(
            "Vewport connection test succeeded against %s (%s screen(s), "
            "complete listing=%s)",
            client.api_url,
            count,
            listing.complete,
        )
        if count == 0:
            return self._vewport_notification(
                _("Vewport connected"),
                _(
                    "The API key is valid, but its organization has no "
                    "registered screens yet. Pair a screen in Vewport, then "
                    "press Sync from Vewport."
                ),
                "warning",
            )
        if not listing.complete:
            return self._vewport_notification(
                _("Vewport connected"),
                _(
                    "The API key is valid and returned %(count)s screen(s), "
                    "but Vewport did not confirm a complete listing. Syncing "
                    "will update screens without removing any."
                )
                % {"count": count},
                "warning",
            )
        return self._vewport_notification(
            _("Vewport connected"),
            _(
                "Connection successful. Vewport returned %(count)s screen(s) "
                "for this API key."
            )
            % {"count": count},
            "success",
        )
