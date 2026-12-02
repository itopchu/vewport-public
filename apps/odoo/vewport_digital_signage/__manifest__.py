{
    "name": "Vewport Digital Signage",
    "version": "19.0.1.0.0",
    "category": "Marketing",
    "summary": "Integrate Odoo with the Vewport digital signage platform.",
    "description": (
        "Connect your Odoo instance to Vewport so operations teams can "
        "browse, sync, and launch the Vewport designer for the screens "
        "registered in their organization without leaving the Odoo backend. "
        "Authenticate with an API key generated from your Vewport "
        "account, pull the live list of screens, see their online / offline "
        "status, and open the embedded designer in a single click."
    ),
    "author": "Vewport",
    "website": "https://vewport.com",
    "license": "LGPL-3",
    "depends": ["base", "base_setup", "web", "mail"],
    "data": [
        "security/ir.model.access.csv",
        "views/res_config_settings_views.xml",
        "views/signage_screen_views.xml",
        "views/signage_menu.xml",
    ],
    "assets": {
        "web.assets_backend": [
            # Single stylesheet on purpose. A second file (static/src/css/
            # signage.css) used to load AFTER this one and re-defined the
            # same `.o_vewport_status_*` selectors in raw Material hex,
            # overriding the on-brand OKLCH values. Both were dead: Odoo's
            # `decoration-success` renders Bootstrap's `text-success`
            # (web/static/src/views/utils.js: getClassNameFromDecoration),
            # never `.o_vewport_status_*`, and the kanban uses
            # `.sc-status-pill`. The file and the selectors are gone.
            "vewport_digital_signage/static/src/scss/vewport-backend.scss",
        ],
    },
    "application": True,
    "installable": True,
    "auto_install": False,
}
