# No custom HTTP controllers are required for Vewport 6.0.
# The designer is opened via `ir.actions.act_url`, which bypasses
# the need for an Odoo-side proxy controller. This file exists so
# that `from . import controllers` at the module root succeeds and
# stays stable if future releases need to add real controllers.
