<?php
/**
 * Vewport uninstall routine.
 *
 * Fires when the operator deletes the plugin from the Plugins screen.
 * Removes every `vewport_*` option the plugin created so nothing is
 * left behind in `wp_options`.
 *
 * @package Vewport
 */

// If this file is called directly, abort.
defined( 'ABSPATH' ) || exit;

// WordPress only defines this constant when the request is a real uninstall;
// bail if the file is loaded any other way.
if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

delete_option( 'vewport_api_key' );
delete_option( 'vewport_api_url' );
delete_option( 'vewport_portal_url' );
// Index of live API-cache transient keys (see Vewport_Api_Client).
delete_option( 'vewport_api_cache_keys' );

// Sweep any leftover API-cache transients.
global $wpdb;

$like_value   = $wpdb->esc_like( '_transient_vewport_' ) . '%';
$like_timeout = $wpdb->esc_like( '_transient_timeout_vewport_' ) . '%';

// phpcs:disable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching -- uninstall cleanup.
$wpdb->query(
	$wpdb->prepare(
		"DELETE FROM {$wpdb->options} WHERE option_name LIKE %s OR option_name LIKE %s",
		$like_value,
		$like_timeout
	)
);
// phpcs:enable
