# -*- coding: utf-8 -*-
"""Local mirror of Vewport screens.

The ``vewport.screen`` model caches the subset of screen
metadata Odoo users need to see at a glance: name, status,
orientation, resolution, the currently assigned design, and when
the screen last phoned home. Full state still lives in Vewport;
this model is strictly a read-through cache kept fresh by the Sync
button.
"""
import logging
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from odoo import _, api, fields, models
from odoo.exceptions import UserError

from .api_client import VewportApiClient

_logger = logging.getLogger(__name__)

# Status strings coming from the Vewport API. Anything not
# recognised falls back to ``error`` so the row still renders.
_KNOWN_STATUSES = {"online", "offline", "pairing", "error"}

# Orientation strings coming from the Vewport API.
_KNOWN_ORIENTATIONS = {"landscape", "portrait"}


def _parse_iso_datetime(value: Optional[str]) -> Optional[datetime]:
    """Parse an ISO-8601 string into a naive UTC ``datetime``.

    Odoo stores ``Datetime`` fields as naive UTC, so any timezone
    offset in the input has to be normalised before assignment.
    Returns ``None`` for empty / malformed values rather than raising,
    because a bad timestamp from the API should not break a sync.
    """
    if not value or not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    # ``fromisoformat`` in 3.10 does not accept the trailing ``Z`` so
    # we normalise it to ``+00:00`` before parsing.
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        _logger.debug("Could not parse Vewport timestamp: %s", value)
        return None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


class SignageScreen(models.Model):
    """Odoo-side cache of a Vewport screen."""

    _name = "vewport.screen"
    _description = "Vewport Screen"
    _order = "name asc"
    _rec_name = "name"

    sc_id = fields.Char(
        string="Vewport ID",
        required=True,
        index=True,
        copy=False,
        help="UUID of the screen as stored in Vewport.",
    )
    name = fields.Char(required=True)
    status = fields.Selection(
        selection=[
            ("online", "Online"),
            ("offline", "Offline"),
            ("pairing", "Pairing"),
            ("error", "Error"),
        ],
        default="offline",
    )
    orientation = fields.Selection(
        selection=[
            ("landscape", "Landscape"),
            ("portrait", "Portrait"),
        ],
        default="landscape",
    )
    resolution_w = fields.Integer(string="Width (px)")
    resolution_h = fields.Integer(string="Height (px)")
    last_seen_at = fields.Datetime(string="Last seen")
    current_design_id = fields.Char(string="Current design ID")
    current_design_name = fields.Char(string="Current design name")
    synced_at = fields.Datetime(string="Last synced")

    _sql_constraints = [
        (
            "sc_id_unique",
            "UNIQUE(sc_id)",
            "Vewport screen ID must be unique.",
        ),
    ]

    # ------------------------------------------------------------------
    # Mapping helpers
    # ------------------------------------------------------------------
    @api.model
    def _values_from_remote(self, remote: Dict[str, Any]) -> Dict[str, Any]:
        """Convert a raw API screen payload into ORM-friendly values.

        Unknown selection values are coerced to a safe default rather
        than raising, so a schema extension on the API side never
        bricks the sync button.
        """
        status = remote.get("status")
        if not isinstance(status, str) or status not in _KNOWN_STATUSES:
            status = "error"

        orientation = remote.get("orientation")
        if (
            not isinstance(orientation, str)
            or orientation not in _KNOWN_ORIENTATIONS
        ):
            orientation = "landscape"

        resolution_w = remote.get("resolutionW")
        if not isinstance(resolution_w, int) or resolution_w < 0:
            resolution_w = 0
        resolution_h = remote.get("resolutionH")
        if not isinstance(resolution_h, int) or resolution_h < 0:
            resolution_h = 0

        name = remote.get("name")
        if not isinstance(name, str) or not name.strip():
            name = "Untitled screen"

        current_design_id = remote.get("currentDesignId")
        if not isinstance(current_design_id, str):
            current_design_id = False

        # The API returns ``currentDesignName`` directly on the screen
        # payload (joined server-side from the design table). Anything
        # else (None, missing, wrong type) becomes ``False`` so the
        # column simply renders empty.
        current_design_name_raw = remote.get("currentDesignName")
        if isinstance(current_design_name_raw, str) and current_design_name_raw.strip():
            current_design_name: Any = current_design_name_raw
        else:
            current_design_name = False

        last_seen = _parse_iso_datetime(remote.get("lastSeenAt"))

        return {
            "name": name,
            "status": status,
            "orientation": orientation,
            "resolution_w": resolution_w,
            "resolution_h": resolution_h,
            "last_seen_at": last_seen,
            "current_design_id": current_design_id or False,
            "current_design_name": current_design_name or False,
            "synced_at": fields.Datetime.now(),
        }

    # ------------------------------------------------------------------
    # Sync
    # ------------------------------------------------------------------
    def action_sync_screens(self) -> Dict[str, Any]:
        """Pull every screen from the Vewport API and reconcile locally.

        Creates new rows, updates changed rows, and — only when the API
        returned an authoritative snapshot of the whole tenant — removes
        rows whose ``sc_id`` no longer appears in it.

        Pruning is deliberately conditional. Deleting local rows is only
        sound if "this id was absent" provably means "this screen no
        longer exists", which requires the listing to be COMPLETE. Three
        situations look identical to a naive reader of the response but
        must never delete anything: a paginated listing whose later pages
        were not walked, a response whose pagination metadata could not be
        trusted, and a page containing rows we could not identify. In all
        of those the sync degrades to an update-only pass and says so in
        the toast. Outright failures (no key, network, 4xx/5xx, non-JSON)
        raise ``UserError`` from the client and never reach this code.

        Returns a client-side notification action the web client renders
        as a toast.
        """
        # The Sync button is exposed to ``base.group_user`` (read-only on
        # this model per ir.model.access.csv) so any non-admin pressing
        # it would otherwise hit AccessError on create / write / unlink.
        # Elevate to superuser for the duration of the reconcile pass:
        # the API key is the real authorization boundary, and the
        # records are a read-through cache, not user-editable data.
        screen_model = self.sudo()

        client = VewportApiClient(self.env)
        listing = client.list_screens()
        remote_screens = listing.screens

        created = 0
        updated = 0
        skipped = 0
        seen_ids: set = set()
        for remote in remote_screens:
            sc_id = remote.get("id")
            if not isinstance(sc_id, str) or not sc_id:
                # An unidentifiable row still occupies the tenant: its
                # local counterpart (whichever row that is) must not be
                # treated as deleted, so this also disables pruning.
                skipped += 1
                _logger.warning(
                    "Skipping Vewport screen with missing id: %s",
                    remote,
                )
                continue
            seen_ids.add(sc_id)
            values = screen_model._values_from_remote(remote)
            existing = screen_model.search([("sc_id", "=", sc_id)], limit=1)
            if existing:
                existing.write(values)
                updated += 1
            else:
                create_values = dict(values)
                create_values["sc_id"] = sc_id
                screen_model.create(create_values)
                created += 1

        # Reconcile deletions: any local row whose sc_id is absent from an
        # AUTHORITATIVE listing represents a screen that was removed in
        # Vewport and should disappear from the Odoo cache too. Hard delete
        # because the model has no ``active`` field.
        #
        # ``listing.complete`` is the trusted signal (every page walked and
        # the row count agreed with the server's own ``meta.total``); a row
        # we could not identify (``skipped``) invalidates it locally. Without
        # both, prune NOTHING: an empty or truncated response must cost the
        # user nothing more than a stale row until the next successful sync.
        prunable = listing.complete and skipped == 0
        removed = 0
        if prunable:
            if seen_ids:
                stale = screen_model.search(
                    [("sc_id", "not in", list(seen_ids))]
                )
            else:
                # The server positively reported an empty tenant
                # (``meta.total == 0``), which is the one case where
                # clearing the whole cache is the correct answer.
                stale = screen_model.search([])
            removed = len(stale)
            if removed:
                _logger.info(
                    "Vewport sync: unlinking %s cached screen(s) absent "
                    "from an authoritative listing of %s screen(s).",
                    removed,
                    len(seen_ids),
                )
                stale.unlink()
        else:
            _logger.warning(
                "Vewport sync: listing not authoritative "
                "(complete=%s, unidentifiable rows=%s) - "
                "skipping deletion reconciliation entirely.",
                listing.complete,
                skipped,
            )

        total = created + updated
        _logger.info(
            "Vewport sync: %s screens (created=%s, updated=%s, removed=%s)",
            total,
            created,
            updated,
            removed,
        )
        if not prunable:
            message = _(
                "Synced %(total)s screen(s) from Vewport "
                "(%(created)s new, %(updated)s updated). Vewport did not "
                "return a complete screen list, so no cached rows were "
                "removed. Press Sync again once the connection is healthy."
            ) % {
                "total": total,
                "created": created,
                "updated": updated,
            }
            notification_type = "warning"
        elif total == 0 and removed == 0:
            message = _(
                "No screens returned by Vewport. Check that your "
                "API key belongs to an organization that has at least "
                "one registered screen."
            )
            notification_type = "warning"
        else:
            message = _(
                "Synced %(total)s screen(s) from Vewport "
                "(%(created)s new, %(updated)s updated, %(removed)s removed)."
            ) % {
                "total": total,
                "created": created,
                "updated": updated,
                "removed": removed,
            }
            notification_type = "success"

        return {
            "type": "ir.actions.client",
            "tag": "display_notification",
            "params": {
                "title": _("Vewport"),
                "message": message,
                "type": notification_type,
                "sticky": False,
            },
        }

    # ------------------------------------------------------------------
    # Embedded designer launcher
    # ------------------------------------------------------------------
    def action_open_designer(self) -> Dict[str, Any]:
        """Open the Vewport designer in a new browser tab.

        If the screen already has a design assigned, the designer deep
        links into it. Otherwise we open the design list so the user
        can pick one. The ``embed=1`` query flag signals the portal to
        hide its own chrome (sidebar / top nav) when the page supports
        it; the fallback is a normal designer load.
        """
        self.ensure_one()

        if not self.sc_id:
            raise UserError(
                _("This screen has no Vewport ID and cannot be opened.")
            )

        config = self.env["ir.config_parameter"].sudo()
        portal_url = (
            config.get_param("vewport.portal_url")
            or "https://app.vewport.com"
        ).rstrip("/")

        if self.current_design_id:
            target = "%s/designs/%s?embed=1&screenId=%s" % (
                portal_url,
                self.current_design_id,
                self.sc_id,
            )
        else:
            target = "%s/designs?embed=1&screenId=%s" % (
                portal_url,
                self.sc_id,
            )

        _logger.info(
            "Opening Vewport designer for screen %s at %s",
            self.sc_id,
            target,
        )
        return {
            "type": "ir.actions.act_url",
            "url": target,
            "target": "new",
        }
