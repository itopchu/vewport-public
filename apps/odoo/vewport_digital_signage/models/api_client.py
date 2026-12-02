# -*- coding: utf-8 -*-
"""Thin HTTP client around the Vewport REST API.

This is a plain Python helper — not an Odoo model — so it can be
instantiated from any model, action, or test with a live ``env``.

All calls authenticate with the ``X-API-Key`` header defined by the
M0 API-key primitive. Non-2xx responses are translated into
``UserError`` exceptions with human-friendly messages so the Odoo UI
can surface them directly.
"""
import json
import logging
from typing import Any, Dict, List, NamedTuple, Optional

import requests

from odoo import _
from odoo.exceptions import UserError

_logger = logging.getLogger(__name__)

# Hard-coded client timeout. Odoo request handlers are synchronous,
# so we want to fail fast rather than block the worker if the API is
# unreachable. 15 seconds is generous for a JSON call.
_DEFAULT_TIMEOUT_SECONDS = 15

# Default base URLs used when the corresponding ``ir.config_parameter``
# record is missing. Kept in sync with ``ResConfigSettings`` defaults.
_DEFAULT_API_URL = "https://api.vewport.com/v1"
_DEFAULT_PORTAL_URL = "https://app.vewport.com"

# ``GET /screens`` is paginated (``PaginationDto``: ``page`` 1-based,
# ``pageSize`` defaulting to 20 and capped at 100 server-side). A single
# unparameterised request therefore returns AT MOST the first 20 screens,
# which is not a list of "every screen" — callers that reconcile deletions
# would drop every screen past the first page. We always walk the pages.
_MAX_PAGE_SIZE = 100

# Safety valve: a broken / hostile ``meta`` block must never spin the Odoo
# worker forever. 100 pages x 100 rows is far beyond any real tenant.
_MAX_PAGES = 100


class ScreenListResult(NamedTuple):
    """Result of a screen listing, with an explicit completeness flag.

    ``complete`` is the *authoritative snapshot* signal: it is ``True``
    only when the API positively confirmed that ``screens`` holds every
    screen visible to the key (every page walked, and the row count
    matched the server's own ``meta.total``). Callers MUST NOT delete
    local rows on the strength of a listing whose ``complete`` is
    ``False`` — an incomplete listing is indistinguishable from an
    emptier tenant.
    """

    screens: List[Dict[str, Any]]
    complete: bool


class VewportApiClient:
    """Lightweight wrapper around the Vewport REST API.

    Usage::

        client = VewportApiClient(self.env)
        screens = client.list_screens()
    """

    def __init__(self, env: Any) -> None:
        """Store the Odoo env and read configuration parameters.

        The three parameters are loaded lazily via ``ir.config_parameter``
        so they always reflect the latest value saved in General Settings.
        """
        self.env = env
        config = env["ir.config_parameter"].sudo()
        self.api_key: str = (config.get_param("vewport.api_key") or "").strip()
        self.api_url: str = (
            config.get_param("vewport.api_url") or _DEFAULT_API_URL
        ).strip()
        self.portal_url: str = (
            config.get_param("vewport.portal_url") or _DEFAULT_PORTAL_URL
        ).strip()

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------
    def _headers(self) -> Dict[str, str]:
        """Return the HTTP headers used on every outbound request.

        Raises ``UserError`` if the API key has not been configured yet.
        """
        if not self.api_key:
            raise UserError(
                _(
                    "Configure your Vewport API key in Settings -> "
                    "Digital Signage before syncing screens."
                )
            )
        return {
            "X-API-Key": self.api_key,
            "Accept": "application/json",
            "User-Agent": "vewport-odoo/19.0",
        }

    def _build_url(self, path: str) -> str:
        """Join the configured base URL with a relative path safely."""
        base = self.api_url.rstrip("/")
        if not path.startswith("/"):
            path = "/" + path
        return base + path

    def _parse_error_body(self, response: requests.Response) -> str:
        """Extract a human-readable error message from an API response.

        The Vewport API returns errors as
        ``{"success": false, "error": {"code": "...", "message": "..."}}``.
        Falls back to the HTTP reason phrase if the body is not JSON or
        does not match the documented envelope.
        """
        try:
            payload = response.json()
        except (ValueError, json.JSONDecodeError):
            return response.reason or "Unknown error"
        if isinstance(payload, dict):
            error = payload.get("error")
            if isinstance(error, dict):
                message = error.get("message")
                if isinstance(message, str) and message:
                    return message
            message = payload.get("message")
            if isinstance(message, str) and message:
                return message
        return response.reason or "Unknown error"

    # ------------------------------------------------------------------
    # Generic request
    # ------------------------------------------------------------------
    def get(
        self,
        path: str,
        params: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Issue an authenticated GET request and return the JSON body.

        Translates the most common failure modes into ``UserError`` so
        that callers never have to reason about raw ``requests``
        exceptions or HTTP status codes.
        """
        url = self._build_url(path)
        headers = self._headers()
        try:
            response = requests.get(
                url,
                headers=headers,
                params=params or {},
                timeout=_DEFAULT_TIMEOUT_SECONDS,
            )
        except requests.exceptions.ConnectionError as exc:
            _logger.warning("Vewport connection error: %s", exc)
            raise UserError(
                _(
                    "Could not reach the Vewport API at %(url)s. "
                    "Check your network and try again."
                )
                % {"url": self.api_url}
            ) from exc
        except requests.exceptions.Timeout as exc:
            _logger.warning("Vewport request timed out: %s", exc)
            raise UserError(
                _(
                    "The Vewport API did not respond within "
                    "%(seconds)s seconds. Try again later."
                )
                % {"seconds": _DEFAULT_TIMEOUT_SECONDS}
            ) from exc
        except requests.exceptions.RequestException as exc:
            _logger.exception("Vewport request failed: %s", exc)
            raise UserError(
                _("Unexpected error while calling the Vewport API: %s")
                % str(exc)
            ) from exc

        # Every failure below is logged before it is raised. The transport
        # branches above already did; without the same treatment here a
        # 401 / 5xx storm would leave nothing at all in the Odoo log and
        # the only evidence of the outage would be a toast the operator
        # already dismissed.
        if response.status_code == 401:
            _logger.warning(
                "Vewport API rejected the configured key (401) for %s", url
            )
            raise UserError(
                _(
                    "Your Vewport API key is invalid or revoked. "
                    "Generate a new key at %(portal)s/settings/api-keys "
                    "and paste it into Settings -> Digital Signage."
                )
                % {"portal": self.portal_url.rstrip("/")}
            )
        if response.status_code == 403:
            _logger.warning(
                "Vewport API denied access (403) to %s - the key is valid "
                "but lacks the required scope",
                url,
            )
            raise UserError(
                _(
                    "Your Vewport API key does not have permission "
                    "to access %(path)s. Ask a Vewport admin to "
                    "grant the required scope."
                )
                % {"path": path}
            )
        if response.status_code == 404:
            _logger.warning("Vewport API returned 404 for %s", url)
            raise UserError(
                _(
                    "The requested Vewport resource was not found: "
                    "%(path)s."
                )
                % {"path": path}
            )
        if response.status_code >= 400:
            detail = self._parse_error_body(response)
            _logger.warning(
                "Vewport API returned %s for %s: %s",
                response.status_code,
                url,
                detail,
            )
            raise UserError(
                _(
                    "Vewport API returned %(status)s: %(detail)s"
                )
                % {"status": response.status_code, "detail": detail}
            )

        try:
            body = response.json()
        except (ValueError, json.JSONDecodeError) as exc:
            _logger.warning(
                "Vewport API returned a non-JSON body for %s: %s", url, exc
            )
            raise UserError(
                _("Vewport API returned a non-JSON response.")
            ) from exc
        if not isinstance(body, dict):
            _logger.warning(
                "Vewport API returned a %s body for %s, expected an object",
                type(body).__name__,
                url,
            )
            raise UserError(
                _("Vewport API returned an unexpected payload shape.")
            )
        return body

    # ------------------------------------------------------------------
    # Typed endpoints
    # ------------------------------------------------------------------
    def list_screens(self) -> ScreenListResult:
        """Fetch every screen visible to the current API key.

        Walks the paginated ``GET /screens`` endpoint until the server
        says there are no further pages, and reports whether the walk
        produced an authoritative snapshot (see ``ScreenListResult``).

        Transport / auth / HTTP failures still raise ``UserError`` from
        :meth:`get`, so a failed call never reaches a caller as an empty
        list. The soft failure modes handled here — a response with no
        usable ``meta`` block, a row count that disagrees with
        ``meta.total``, or a page walk that hits the safety valve —
        return whatever was collected with ``complete=False`` so callers
        can degrade to a non-destructive update-only pass.
        """
        collected: List[Dict[str, Any]] = []
        page = 1
        while page <= _MAX_PAGES:
            body = self.get(
                "/screens",
                {"page": page, "pageSize": _MAX_PAGE_SIZE},
            )

            data = body.get("data")
            if not isinstance(data, list):
                # The documented envelope is
                # ``{"success": true, "data": [...], "meta": {...}}``.
                # A missing / non-list ``data`` is a protocol violation,
                # not an empty tenant: surface it instead of letting it
                # masquerade as "this org has no screens".
                raise UserError(
                    _("Vewport API returned an unexpected payload shape.")
                )
            collected.extend(item for item in data if isinstance(item, dict))

            meta = body.get("meta")
            if not isinstance(meta, dict):
                _logger.warning(
                    "Vewport /screens page %s carried no pagination meta; "
                    "treating the listing as incomplete.",
                    page,
                )
                return ScreenListResult(collected, False)

            total_pages = meta.get("totalPages")
            total = meta.get("total")
            if (
                not isinstance(total_pages, int)
                or isinstance(total_pages, bool)
                or total_pages < 0
                or not isinstance(total, int)
                or isinstance(total, bool)
                or total < 0
            ):
                _logger.warning(
                    "Vewport /screens returned unusable pagination meta: %s",
                    meta,
                )
                return ScreenListResult(collected, False)

            if page >= total_pages:
                # Cross-check the walk against the server's own count. A
                # mismatch means rows changed underneath us (or a page was
                # dropped), so the snapshot is not provably complete.
                if len(collected) != total:
                    _logger.warning(
                        "Vewport /screens returned %s row(s) but reports "
                        "total=%s; treating the listing as incomplete.",
                        len(collected),
                        total,
                    )
                    return ScreenListResult(collected, False)
                return ScreenListResult(collected, True)

            page += 1

        _logger.warning(
            "Vewport /screens pagination exceeded %s pages; "
            "treating the listing as incomplete.",
            _MAX_PAGES,
        )
        return ScreenListResult(collected, False)

    def get_screen(self, screen_id: str) -> Dict[str, Any]:
        """Fetch a single screen by its Vewport UUID."""
        if not screen_id:
            raise UserError(_("Screen ID is required."))
        body = self.get("/screens/" + screen_id)
        data = body.get("data")
        if not isinstance(data, dict):
            raise UserError(
                _("Vewport API returned an empty screen payload.")
            )
        return data

    def list_designs(self) -> List[Dict[str, Any]]:
        """Fetch every design visible to the current API key.

        Reserved for the Phase 6.1 design picker; exposed now so that
        follow-up work does not require re-shipping the Odoo module.
        """
        body = self.get("/designs")
        data = body.get("data")
        if not isinstance(data, list):
            return []
        return [item for item in data if isinstance(item, dict)]
