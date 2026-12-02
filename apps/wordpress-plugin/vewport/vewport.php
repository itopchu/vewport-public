<?php
/**
 * Plugin Name:       Vewport
 * Plugin URI:        https://vewport.com/
 * Description:       Embed Vewport digital signage screens into your WordPress site and monitor screen health from the dashboard.
 * Version:           1.1.0
 * Requires at least: 6.0
 * Requires PHP:      8.0
 * Author:            Vewport
 * Author URI:        https://vewport.com/
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       vewport
 * Domain Path:       /languages
 *
 * @package Vewport
 */

// If this file is called directly, abort.
defined( 'ABSPATH' ) || exit;

/**
 * Plugin version. Bumped on every release; used for asset cache busting.
 */
define( 'VEWPORT_VERSION', '1.1.0' );

/**
 * Absolute filesystem path to the plugin directory, with trailing slash.
 */
define( 'VEWPORT_PLUGIN_DIR', plugin_dir_path( __FILE__ ) );

/**
 * Public URL to the plugin directory, with trailing slash.
 */
define( 'VEWPORT_PLUGIN_URL', plugin_dir_url( __FILE__ ) );

/**
 * Plugin file reference, useful for activation / deactivation hooks.
 */
define( 'VEWPORT_PLUGIN_FILE', __FILE__ );

require_once VEWPORT_PLUGIN_DIR . 'includes/class-vewport-api-client.php';
require_once VEWPORT_PLUGIN_DIR . 'includes/class-vewport-settings.php';
require_once VEWPORT_PLUGIN_DIR . 'includes/class-vewport-dashboard-widget.php';
// Shared embed builder — required before the two consumers below.
require_once VEWPORT_PLUGIN_DIR . 'includes/class-vewport-embed.php';
require_once VEWPORT_PLUGIN_DIR . 'includes/class-vewport-shortcode.php';
require_once VEWPORT_PLUGIN_DIR . 'includes/class-vewport-block.php';

/**
 * Main plugin bootstrap.
 *
 * Owns the activation / deactivation lifecycle hooks and wires every feature
 * class onto `plugins_loaded` so the entire plugin surface is registered in
 * one place.
 */
final class Vewport_Plugin {

	/**
	 * Fire up every feature class on `plugins_loaded`.
	 *
	 * Each feature class owns its own WordPress hook registration in its
	 * constructor, so instantiation is enough to wire it in.
	 */
	public static function boot(): void {
		// Translations load on `init`, not here: `plugins_loaded` runs before
		// WordPress has settled the locale, and loading a text domain early
		// is what triggers the "translation loading triggered too early"
		// notice in WP 6.7+.
		add_action( 'init', [ self::class, 'load_textdomain' ] );

		new Vewport_Settings();
		new Vewport_Dashboard_Widget();
		new Vewport_Shortcode();
		new Vewport_Block();
	}

	/**
	 * Load the plugin's PHP translations from `/languages`.
	 *
	 * The header has declared `Domain Path: /languages` since 1.0.0, but
	 * nothing ever loaded it, so every `__()` in the plugin fell through to
	 * English no matter what the site's locale was. The block editor's own
	 * strings are wired separately, in `Vewport_Block::register()`, because
	 * JavaScript translations travel through a different mechanism.
	 */
	public static function load_textdomain(): void {
		load_plugin_textdomain(
			'vewport',
			false,
			dirname( plugin_basename( VEWPORT_PLUGIN_FILE ) ) . '/languages'
		);
	}

	/**
	 * Activation hook — runs once when the plugin is enabled.
	 *
	 * No database tables are required; the plugin is stateless aside from
	 * a handful of options and transient API caches.
	 */
	public static function activate(): void {
		// Touch the API-key option so the settings page lands on an empty
		// field instead of an undefined option (nicer UX on first install).
		if ( false === get_option( 'vewport_api_key', false ) ) {
			add_option( 'vewport_api_key', '' );
		}
		if ( false === get_option( 'vewport_api_url', false ) ) {
			add_option( 'vewport_api_url', 'https://api.vewport.com/v1' );
		}
		if ( false === get_option( 'vewport_portal_url', false ) ) {
			add_option( 'vewport_portal_url', 'https://app.vewport.com' );
		}

		// Queue the one-time "finish setting this up" admin notice. Seeding
		// empty options is invisible; without this, activation ends with no
		// signal at all that the plugin needs an API key before it does
		// anything. Rendered (and cleared) by Vewport_Settings.
		set_transient( Vewport_Settings::ACTIVATION_NOTICE_TRANSIENT, 1, WEEK_IN_SECONDS );
	}

	/**
	 * Deactivation hook — clears any `vewport_*` transient caches so
	 * stale API responses do not linger once the plugin is re-enabled.
	 */
	public static function deactivate(): void {
		global $wpdb;

		// Drop the transient key index too, so it cannot outlive the
		// transients it points at.
		delete_option( 'vewport_api_cache_keys' );

		// Transients live in wp_options with these two row prefixes.
		$like_value   = $wpdb->esc_like( '_transient_vewport_' ) . '%';
		$like_timeout = $wpdb->esc_like( '_transient_timeout_vewport_' ) . '%';

		// phpcs:disable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching -- bulk transient cleanup is unavoidable here.
		$wpdb->query(
			$wpdb->prepare(
				"DELETE FROM {$wpdb->options} WHERE option_name LIKE %s OR option_name LIKE %s",
				$like_value,
				$like_timeout
			)
		);
		// phpcs:enable
	}
}

add_action( 'plugins_loaded', [ Vewport_Plugin::class, 'boot' ] );

register_activation_hook( __FILE__, [ Vewport_Plugin::class, 'activate' ] );
register_deactivation_hook( __FILE__, [ Vewport_Plugin::class, 'deactivate' ] );
