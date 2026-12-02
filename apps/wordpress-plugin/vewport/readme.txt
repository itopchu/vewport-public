=== Vewport ===
Contributors: vewport
Tags: digital signage, signage, iframe, embed, dashboard
Requires at least: 6.0
Tested up to: 6.5
Requires PHP: 8.0
Stable tag: 1.1.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Embed Vewport digital signage screens into your WordPress site and monitor screen health from the admin dashboard.

== Description ==

Vewport connects your WordPress site to your Vewport tenant so editors can drop a live signage screen onto any page and administrators can keep an eye on every player from the WP dashboard.

Features:

* Settings page under Settings > Vewport to paste your API key, with a **Test connection** button that checks the key before you save it.
* Dashboard widget with per-screen online / offline / pairing status and a one-click refresh.
* `[vewport_player screen_id="..."]` shortcode for Classic editor and theme templates.
* Gutenberg block "Vewport Player" for the block editor.
* Fully translatable, including the block editor's own strings.

== Installation ==

1. Upload the ZIP in *Plugins > Add New > Upload Plugin*, or unpack the archive into `wp-content/plugins/vewport/`.
2. Activate the plugin from the *Plugins* screen.
3. Visit *Settings > Vewport* and paste the API key generated in the Vewport portal.

== Configuration ==

* **API key** — Paste the `sc_live_...` token generated in the Vewport portal under Settings > API Keys.
* **API base URL** — Only change this if you are pointing at a self-hosted Vewport deployment.
* **Portal URL** — Used to build iframe URLs for the shortcode and block. Defaults to `https://app.vewport.com`. Both are resolved when the page is rendered, so changing this value updates every existing post immediately.

== Usage ==

Shortcode (Classic editor, theme templates, text widgets):

    [vewport_player screen_id="00000000-0000-4000-8000-000000000000" width="100%" height="480px"]

Gutenberg block: add the *Vewport Player* block from the Embed category, then paste the screen ID in the sidebar.

== Frequently Asked Questions ==

= Where do I get an API key? =

Log into the Vewport portal, go to Settings > API Keys, click Create, copy the `sc_live_...` value, and paste it into the plugin settings.

= Why does my screen say "API key invalid or revoked"? =

The key was rotated or deleted in the portal. Generate a new one and paste it in Settings > Vewport. The message includes a direct link to the API Keys page of the portal you have configured.

= I get "does not have permission to access /screens" instead. What is the difference? =

That one is a scope problem, not a credential problem — the key itself is fine, so regenerating it will not help. Ask a Vewport admin to grant the key the `screens:read` scope.

= Does the dashboard widget auto-refresh? =

It fetches fresh data every five minutes. Click *Refresh* in the widget to force a live call.

= My page shows a dashed box saying "Vewport player not shown". Can visitors see it? =

No. That notice is only rendered for logged-in users who can edit posts; everyone else gets nothing at all. It means the block or shortcode has a screen ID that is not a valid Vewport UUID — fix the ID and the box is replaced by the player.

= Where do I look when the widget reports an API error? =

Failures are written to the PHP error log with a `[vewport]` prefix, and every failure also fires the `vewport_api_error` action so you can route them into your own monitoring. Add `add_filter( 'vewport_log_errors', '__return_false' );` to stop the log lines.

= The dashboard got slow while Vewport was down. Is that fixed? =

Yes, as of 1.1.0. A failed API call is remembered for 60 seconds, so at most one dashboard render per minute waits on the network instead of every single one.

== Changelog ==

= 1.1.0 =
* Fixed: a Vewport outage made wp-admin slow. Only successful API responses were cached, so every dashboard render re-attempted the call and blocked on it for the full 15-second timeout — a Vewport problem looked like a WordPress problem. Failures are now cached for 60 seconds.
* Added: a **Test connection** button on the settings page. It validates the key against the live API — including a key you have typed but not saved yet — instead of leaving the first feedback to a failed dashboard widget.
* Added: a one-time notice after activation pointing at the settings page.
* Fixed: HTTP 403 was reported with the HTTP 401 message, sending a permissions problem down the credential-rotation path. The two are now separate, and the 401 message links to the API Keys page of your configured portal.
* Added: API failures are written to the PHP error log and broadcast through a new `vewport_api_error` action. The plugin previously failed silently everywhere.
* Fixed: cache invalidation did nothing on sites with a persistent object cache (Redis, Memcached). It cleared the cache by deleting rows from `wp_options`, where object-cached transients are never stored — so the dashboard widget's Refresh button had no effect on those sites. It now clears through the Transients API as well.
* Added: a block or shortcode with an invalid screen ID now explains itself to logged-in editors instead of rendering an invisible HTML comment. Public visitors still see nothing.
* Fixed: the plugin declared a translations folder but never loaded it, so nothing was translatable. PHP and block-editor strings are both wired up now, and a `languages/vewport.pot` template ships with the plugin.

= 1.0.1 =
* Fixed: the Vewport Player block ignored the Portal URL setting. The block wrote `https://app.vewport.com` into the post content when the post was saved, so self-hosted deployments kept embedding the wrong host — permanently, because the URL was stored in the database. The block is now server-rendered and reads the Portal URL on every request, which also repairs posts saved by 1.0.0 without re-editing them.

= 1.0.0 =
* Initial release — settings page, API client, dashboard widget, shortcode, Gutenberg block.
