# -*- coding: utf-8 -*-
"""Unit tests for the Vewport Odoo module.

Run with::

    odoo-bin -d test --test-enable -i vewport_digital_signage --stop-after-init

All tests use ``TransactionCase`` so any rows created are rolled back
at the end of each test. Network calls are patched at the
``requests.get`` level so the tests stay fully offline.
"""
from unittest.mock import MagicMock, patch

from odoo.exceptions import UserError
from odoo.tests.common import TransactionCase


def _json_response(status_code: int, payload: dict) -> MagicMock:
    """Build a ``requests.Response`` stand-in with the given JSON body."""
    response = MagicMock()
    response.status_code = status_code
    response.reason = "OK" if status_code < 400 else "Error"
    response.json.return_value = payload
    return response


def _meta(total: int, page: int = 1, total_pages: int = 1) -> dict:
    """Build the pagination block ``GET /screens`` really returns.

    The endpoint is paginated (``ApiSuccessResponse`` + ``PaginationMeta``);
    the sync only reconciles deletions when this block proves the listing
    was complete, so every success fixture must carry it.
    """
    return {
        "page": page,
        "pageSize": 100,
        "total": total,
        "totalPages": total_pages,
    }


class TestVewportApiClient(TransactionCase):
    """Behavioural coverage for ``VewportApiClient`` and sync."""

    def setUp(self) -> None:
        super().setUp()
        # Lazy import so a missing module during collection surfaces
        # as a clean test failure rather than a collection error.
        from odoo.addons.vewport_digital_signage.models.api_client import (
            VewportApiClient,
        )

        self.api_client_cls = VewportApiClient
        self.Screen = self.env["vewport.screen"]
        self.Config = self.env["ir.config_parameter"].sudo()

        # Ensure no stray key leaks between tests.
        self.Config.set_param("vewport.api_key", "")
        self.Config.set_param(
            "vewport.api_url", "https://api.vewport.com/v1"
        )
        self.Config.set_param(
            "vewport.portal_url", "https://app.vewport.com"
        )

    # ------------------------------------------------------------------
    # Case 1: missing API key raises a friendly UserError
    # ------------------------------------------------------------------
    def test_missing_api_key_raises_user_error(self) -> None:
        client = self.api_client_cls(self.env)
        with self.assertRaises(UserError) as ctx:
            client.list_screens()
        self.assertIn("API key", str(ctx.exception))

    # ------------------------------------------------------------------
    # Case 2: sync upserts screens without creating duplicates
    # ------------------------------------------------------------------
    def test_sync_upserts_screens(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")

        initial_payload = {
            "success": True,
            "data": [
                {
                    "id": "scr_001",
                    "name": "Lobby West",
                    "status": "online",
                    "orientation": "landscape",
                    "resolutionW": 1920,
                    "resolutionH": 1080,
                    "lastSeenAt": "2026-04-23T12:00:00Z",
                    "currentDesignId": "des_100",
                    "currentDesignName": "Welcome A",
                },
                {
                    "id": "scr_002",
                    "name": "Lobby East",
                    "status": "offline",
                    "orientation": "portrait",
                    "resolutionW": 1080,
                    "resolutionH": 1920,
                    "lastSeenAt": None,
                    "currentDesignId": None,
                    "currentDesignName": None,
                },
            ],
            "meta": _meta(2),
        }

        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, initial_payload),
        ):
            self.Screen.action_sync_screens()

        screens = self.Screen.search([("sc_id", "in", ["scr_001", "scr_002"])])
        self.assertEqual(
            len(screens),
            2,
            "First sync should create both screens once",
        )
        lobby_west = self.Screen.search([("sc_id", "=", "scr_001")])
        self.assertEqual(lobby_west.name, "Lobby West")
        self.assertEqual(lobby_west.status, "online")
        self.assertEqual(lobby_west.current_design_id, "des_100")
        self.assertEqual(lobby_west.current_design_name, "Welcome A")

        # Second payload: one screen is renamed / status changed, and
        # the other disappears from the payload. Sync now reconciles
        # deletions, so scr_002 must be unlinked from the local cache.
        updated_payload = {
            "success": True,
            "data": [
                {
                    "id": "scr_001",
                    "name": "Lobby West - Renamed",
                    "status": "pairing",
                    "orientation": "landscape",
                    "resolutionW": 1920,
                    "resolutionH": 1080,
                    "lastSeenAt": "2026-04-23T13:30:00+00:00",
                    "currentDesignId": "des_100",
                    "currentDesignName": "Welcome A",
                },
            ],
            "meta": _meta(1),
        }

        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, updated_payload),
        ):
            self.Screen.action_sync_screens()

        screens_after = self.Screen.search(
            [("sc_id", "in", ["scr_001", "scr_002"])]
        )
        self.assertEqual(
            len(screens_after),
            1,
            "Second sync must update the kept row and remove the missing one",
        )
        lobby_west_after = self.Screen.search([("sc_id", "=", "scr_001")])
        self.assertEqual(lobby_west_after.name, "Lobby West - Renamed")
        self.assertEqual(lobby_west_after.status, "pairing")
        self.assertFalse(
            self.Screen.search([("sc_id", "=", "scr_002")]),
            "scr_002 was absent from the second payload and should be removed",
        )

    # ------------------------------------------------------------------
    # Case 3: HTTP 401 surfaces a "key invalid or revoked" UserError
    # ------------------------------------------------------------------
    def test_auth_401_raises_friendly_error(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_invalid")
        response = _json_response(
            401,
            {
                "success": False,
                "error": {
                    "code": "UNAUTHORIZED",
                    "message": "Invalid API key",
                },
            },
        )
        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=response,
        ):
            client = self.api_client_cls(self.env)
            with self.assertRaises(UserError) as ctx:
                client.list_screens()
        message = str(ctx.exception)
        self.assertIn("invalid or revoked", message)

    # ------------------------------------------------------------------
    # Case 4: sync reconciles deletions - rows missing from the payload
    # are unlinked locally, and the toast count reflects the removal.
    # ------------------------------------------------------------------
    def test_sync_removes_screens_missing_from_payload(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")

        first_payload = {
            "success": True,
            "data": [
                {
                    "id": "scr_keep",
                    "name": "Keep Me",
                    "status": "online",
                    "orientation": "landscape",
                    "resolutionW": 1920,
                    "resolutionH": 1080,
                    "lastSeenAt": "2026-04-23T12:00:00Z",
                    "currentDesignId": None,
                    "currentDesignName": None,
                },
                {
                    "id": "scr_drop",
                    "name": "Drop Me",
                    "status": "offline",
                    "orientation": "portrait",
                    "resolutionW": 1080,
                    "resolutionH": 1920,
                    "lastSeenAt": None,
                    "currentDesignId": None,
                    "currentDesignName": None,
                },
            ],
            "meta": _meta(2),
        }
        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, first_payload),
        ):
            self.Screen.action_sync_screens()
        self.assertEqual(
            len(self.Screen.search([("sc_id", "in", ["scr_keep", "scr_drop"])])),
            2,
        )

        second_payload = {
            "success": True,
            "data": [
                {
                    "id": "scr_keep",
                    "name": "Keep Me",
                    "status": "online",
                    "orientation": "landscape",
                    "resolutionW": 1920,
                    "resolutionH": 1080,
                    "lastSeenAt": "2026-04-23T12:30:00Z",
                    "currentDesignId": None,
                    "currentDesignName": None,
                },
            ],
            "meta": _meta(1),
        }
        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, second_payload),
        ):
            action = self.Screen.action_sync_screens()

        self.assertTrue(self.Screen.search([("sc_id", "=", "scr_keep")]))
        self.assertFalse(
            self.Screen.search([("sc_id", "=", "scr_drop")]),
            "scr_drop must be unlinked once the API stops returning it",
        )
        message = action["params"]["message"]
        self.assertIn("removed", message)
        self.assertIn("1", message)

    # ------------------------------------------------------------------
    # Case 5: currentDesignName comes straight off the screen payload
    # (Issue #1 regression - the old fallback chain left this blank).
    # ------------------------------------------------------------------
    def test_sync_reads_current_design_name_from_top_level_field(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")
        payload = {
            "success": True,
            "data": [
                {
                    "id": "scr_named",
                    "name": "Cafe",
                    "status": "online",
                    "orientation": "landscape",
                    "resolutionW": 1920,
                    "resolutionH": 1080,
                    "lastSeenAt": None,
                    "currentDesignId": "des_42",
                    "currentDesignName": "Lunch Special",
                },
            ],
            "meta": _meta(1),
        }
        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, payload),
        ):
            self.Screen.action_sync_screens()
        screen = self.Screen.search([("sc_id", "=", "scr_named")])
        self.assertEqual(screen.current_design_name, "Lunch Special")
        self.assertEqual(screen.current_design_id, "des_42")

    # ------------------------------------------------------------------
    # Case 6: an empty response with NO pagination metadata proves
    # nothing and must never prune the cache (T0-2 data-loss regression).
    # ------------------------------------------------------------------
    def test_empty_response_without_meta_keeps_cache(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")
        self.Screen.create({"sc_id": "scr_cached", "name": "Cached"})

        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, {"success": True, "data": []}),
        ):
            action = self.Screen.action_sync_screens()

        self.assertTrue(
            self.Screen.search([("sc_id", "=", "scr_cached")]),
            "An empty, non-authoritative response must delete nothing",
        )
        self.assertEqual(action["params"]["type"], "warning")

    # ------------------------------------------------------------------
    # Case 7: a truncated (paginated) listing must not prune the rows
    # that live on the pages we did walk - and must walk them all.
    # ------------------------------------------------------------------
    def test_sync_walks_every_page_before_pruning(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")
        self.Screen.create({"sc_id": "scr_gone", "name": "Removed remotely"})

        def _screen(sc_id: str, name: str) -> dict:
            return {
                "id": sc_id,
                "name": name,
                "status": "online",
                "orientation": "landscape",
                "resolutionW": 1920,
                "resolutionH": 1080,
                "lastSeenAt": None,
                "currentDesignId": None,
                "currentDesignName": None,
            }

        page_one = {
            "success": True,
            "data": [_screen("scr_p1", "Page one")],
            "meta": _meta(2, page=1, total_pages=2),
        }
        page_two = {
            "success": True,
            "data": [_screen("scr_p2", "Page two")],
            "meta": _meta(2, page=2, total_pages=2),
        }

        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            side_effect=[
                _json_response(200, page_one),
                _json_response(200, page_two),
            ],
        ):
            self.Screen.action_sync_screens()

        self.assertTrue(
            self.Screen.search([("sc_id", "=", "scr_p1")]),
            "Page-one screens must be cached",
        )
        self.assertTrue(
            self.Screen.search([("sc_id", "=", "scr_p2")]),
            "Page-two screens must be cached, not treated as deleted",
        )
        self.assertFalse(
            self.Screen.search([("sc_id", "=", "scr_gone")]),
            "A row absent from the FULL walk is genuinely gone",
        )

    # ------------------------------------------------------------------
    # Case 8: a malformed envelope is a protocol violation, not an empty
    # tenant - it raises and leaves the cache untouched.
    # ------------------------------------------------------------------
    def test_malformed_payload_raises_and_keeps_cache(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")
        self.Screen.create({"sc_id": "scr_safe", "name": "Safe"})

        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(
                200, {"success": True, "data": "not-a-list"}
            ),
        ):
            with self.assertRaises(UserError):
                self.Screen.action_sync_screens()

        self.assertTrue(
            self.Screen.search([("sc_id", "=", "scr_safe")]),
            "A malformed response must not delete cached rows",
        )

    # ------------------------------------------------------------------
    # Case 9: a row we cannot identify means our seen-set is incomplete,
    # so deletion reconciliation is skipped for that run.
    # ------------------------------------------------------------------
    def test_unidentifiable_row_disables_pruning(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")
        self.Screen.create({"sc_id": "scr_other", "name": "Other"})

        payload = {
            "success": True,
            "data": [
                {
                    "id": "scr_known",
                    "name": "Known",
                    "status": "online",
                    "orientation": "landscape",
                    "resolutionW": 1920,
                    "resolutionH": 1080,
                    "lastSeenAt": None,
                    "currentDesignId": None,
                    "currentDesignName": None,
                },
                {"name": "No id at all"},
            ],
            "meta": _meta(2),
        }

        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, payload),
        ):
            action = self.Screen.action_sync_screens()

        self.assertTrue(self.Screen.search([("sc_id", "=", "scr_known")]))
        self.assertTrue(
            self.Screen.search([("sc_id", "=", "scr_other")]),
            "Pruning must be skipped when a remote row could not be identified",
        )
        self.assertEqual(action["params"]["type"], "warning")

    # ------------------------------------------------------------------
    # Case 10: the ONE destructive case that stays - the server
    # authoritatively reports zero screens for this key.
    # ------------------------------------------------------------------
    def test_authoritative_empty_listing_clears_cache(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")
        self.Screen.create({"sc_id": "scr_stale", "name": "Stale"})

        payload = {
            "success": True,
            "data": [],
            "meta": _meta(0, page=1, total_pages=0),
        }
        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, payload),
        ):
            self.Screen.action_sync_screens()

        self.assertFalse(
            self.Screen.search([("sc_id", "=", "scr_stale")]),
            "An authoritative total=0 listing does empty the cache",
        )

    # ------------------------------------------------------------------
    # Case 11: the General Settings "Test connection" button reports a
    # healthy connection as a success toast instead of staying silent
    # until the operator's first failed Sync.
    # ------------------------------------------------------------------
    def test_settings_connection_test_success(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_valid")
        settings = self.env["res.config.settings"].create({})

        payload = {
            "success": True,
            "data": [
                {
                    "id": "scr_a",
                    "name": "A",
                    "status": "online",
                    "orientation": "landscape",
                    "resolutionW": 1920,
                    "resolutionH": 1080,
                },
                {
                    "id": "scr_b",
                    "name": "B",
                    "status": "offline",
                    "orientation": "portrait",
                    "resolutionW": 1080,
                    "resolutionH": 1920,
                },
            ],
            "meta": _meta(2),
        }
        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=_json_response(200, payload),
        ):
            action = settings.action_test_connection()

        self.assertEqual(action["tag"], "display_notification")
        self.assertEqual(action["params"]["type"], "success")
        self.assertIn("2", action["params"]["message"])

    # ------------------------------------------------------------------
    # Case 12: a rejected key is reported in the same toast, NOT raised -
    # the operator has to stay on the form with the bad field in reach.
    # ------------------------------------------------------------------
    def test_settings_connection_test_reports_bad_key(self) -> None:
        self.Config.set_param("vewport.api_key", "sk_test_invalid")
        settings = self.env["res.config.settings"].create({})

        response = _json_response(
            401,
            {
                "success": False,
                "error": {"code": "UNAUTHORIZED", "message": "Invalid API key"},
            },
        )
        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            return_value=response,
        ):
            action = settings.action_test_connection()

        self.assertEqual(action["params"]["type"], "danger")
        self.assertIn("invalid or revoked", action["params"]["message"])

    # ------------------------------------------------------------------
    # Case 13: the button tests what is ON SCREEN. A key typed but not yet
    # saved must be the one validated, otherwise "test before save" tests
    # the previous key and reports the wrong answer.
    # ------------------------------------------------------------------
    def test_settings_connection_test_uses_unsaved_key(self) -> None:
        # Nothing saved: the client alone would raise "configure your key".
        self.Config.set_param("vewport.api_key", "")
        settings = self.env["res.config.settings"].create(
            {"vewport_api_key": "sk_test_typed_but_not_saved"}
        )

        captured = {}

        def _capture(url, headers=None, params=None, timeout=None):
            captured["key"] = (headers or {}).get("X-API-Key")
            return _json_response(
                200, {"success": True, "data": [], "meta": _meta(0, 1, 0)}
            )

        with patch(
            "odoo.addons.vewport_digital_signage.models.api_client.requests.get",
            side_effect=_capture,
        ):
            action = settings.action_test_connection()

        self.assertEqual(captured.get("key"), "sk_test_typed_but_not_saved")
        # Key authenticated but the org has no screens: a caveat, not an error.
        self.assertEqual(action["params"]["type"], "warning")
        # And testing must never persist the value being tested.
        self.assertEqual(
            self.Config.get_param("vewport.api_key", ""),
            "",
            "Testing a key must not save it",
        )

    # ------------------------------------------------------------------
    # Case 14: with nothing configured at all the button still explains
    # itself instead of throwing a traceback dialog.
    # ------------------------------------------------------------------
    def test_settings_connection_test_without_key(self) -> None:
        self.Config.set_param("vewport.api_key", "")
        settings = self.env["res.config.settings"].create({})

        action = settings.action_test_connection()

        self.assertEqual(action["params"]["type"], "danger")
        self.assertIn("API key", action["params"]["message"])

    # ------------------------------------------------------------------
    # Extra sanity: action_open_designer builds the expected URL
    # ------------------------------------------------------------------
    def test_action_open_designer_with_assigned_design(self) -> None:
        screen = self.Screen.create(
            {
                "sc_id": "scr_abc",
                "name": "Kiosk 1",
                "status": "online",
                "orientation": "landscape",
                "current_design_id": "des_xyz",
                "current_design_name": "Welcome",
            }
        )
        action = screen.action_open_designer()
        self.assertEqual(action["type"], "ir.actions.act_url")
        self.assertEqual(action["target"], "new")
        self.assertIn("/designs/des_xyz", action["url"])
        self.assertIn("embed=1", action["url"])
        self.assertIn("screenId=scr_abc", action["url"])

    def test_action_open_designer_without_assigned_design(self) -> None:
        screen = self.Screen.create(
            {
                "sc_id": "scr_def",
                "name": "Kiosk 2",
                "status": "offline",
                "orientation": "portrait",
            }
        )
        action = screen.action_open_designer()
        self.assertEqual(action["type"], "ir.actions.act_url")
        self.assertIn("/designs?embed=1", action["url"])
        self.assertNotIn("/designs/", action["url"].split("?")[0] + "?")
