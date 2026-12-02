<?php
/**
 * Vewport REST API client.
 *
 * Thin wrapper around `wp_remote_get` that adds the `X-API-Key` header,
 * decodes the Vewport response envelope, and caches successful
 * responses for five minutes via the Transients API.
 *
 * @package Vewport
 */

// If this file is called directly, abort.
defined( 'ABSPATH' ) || exit;

/**
 * Singleton HTTP client for the Vewport REST API.
 *
 * Every request attaches the operator's API key as `X-API-Key` and expects
 * the Vewport envelope shape: `{ success: bool, data: ..., meta: ... }`.
 * On success the `data` field is returned directly; on failure a `WP_Error`
 * with a stable code is returned so callers can branch on it.
 */
class Vewport_Api_Client {

	/**
	 * Singleton instance handle.
	 *
	 * @var Vewport_Api_Client|null
	 */
	private static ?Vewport_Api_Client $instance = null;

	/**
	 * Transient TTL for cached responses, in seconds.
	 */
	private const CACHE_TTL = 5 * MINUTE_IN_SECONDS;

	/**
	 * Prefix for every cache transient, so `flush_cache()` can scan for them.
	 */
	private const CACHE_PREFIX = 'vewport_api_cache_';

	/**
	 * Suffix that turns a cache key into its NEGATIVE (failure) counterpart.
	 *
	 * It keeps the `CACHE_PREFIX`, so `flush_cache()` — and therefore the
	 * dashboard widget's Refresh button — clears remembered failures too.
	 */
	private const ERROR_CACHE_SUFFIX = '_err';

	/**
	 * Transient TTL for cached FAILURES, in seconds.
	 *
	 * Short on purpose. Long enough that a Vewport outage cannot make every
	 * single wp-admin page load sit through the 15-second HTTP timeout, short
	 * enough that a recovered API is picked up within a minute with nobody
	 * having to clear anything.
	 */
	private const ERROR_CACHE_TTL = MINUTE_IN_SECONDS;

	/**
	 * Option holding every cache key this client has written.
	 *
	 * `flush_cache()` used to invalidate purely by scanning `wp_options` for
	 * the transient rows. That silently does nothing on any site running a
	 * persistent object cache (Redis / Memcached), because transients never
	 * touch `wp_options` there — so Refresh, and the settings page's
	 * connection test, would replay a cached answer instead of re-querying.
	 * Keeping the keys lets the flush go through the Transients API, which
	 * is correct against both storage backends.
	 */
	private const CACHE_INDEX_OPTION = 'vewport_api_cache_keys';

	/**
	 * Private constructor: clients call `get_instance()` instead.
	 */
	private function __construct() {}

	/**
	 * Return (and lazily create) the singleton client.
	 */
	public static function get_instance(): Vewport_Api_Client {
		if ( null === self::$instance ) {
			self::$instance = new self();
		}
		return self::$instance;
	}

	/**
	 * Perform a GET against the Vewport API.
	 *
	 * @param string              $path  Path starting with `/`, for example `/screens`.
	 * @param array<string,mixed> $query Optional query-string arguments.
	 *
	 * @return array<int|string,mixed>|WP_Error `data` field on success, `WP_Error` on failure.
	 */
	public function get( string $path, array $query = [] ): array|WP_Error {
		$api_key = (string) get_option( 'vewport_api_key', '' );
		if ( '' === $api_key ) {
			return new WP_Error(
				'sc_api_key_missing',
				__( 'Vewport API key is not configured. Set it under Settings > Vewport.', 'vewport' )
			);
		}

		$base = rtrim( (string) get_option( 'vewport_api_url', 'https://api.vewport.com/v1' ), '/' );
		$url  = $base . $path;
		if ( ! empty( $query ) ) {
			$url = add_query_arg( array_map( 'rawurlencode', array_map( 'strval', $query ) ), $url );
		}

		$cache_key = self::CACHE_PREFIX . sha1( $url );
		$cached    = get_transient( $cache_key );
		if ( false !== $cached && is_array( $cached ) ) {
			return $cached;
		}

		// Negative cache. Only successes were remembered before, so while
		// Vewport was down EVERY admin page render re-attempted the call and
		// blocked on it for the full 15-second timeout — a Vewport outage
		// presented to the site owner as a WordPress that had become
		// unusably slow. Serving the remembered failure caps the damage at
		// one blocking request per minute per endpoint.
		$cached_error = get_transient( $cache_key . self::ERROR_CACHE_SUFFIX );
		if ( is_array( $cached_error ) && isset( $cached_error['code'], $cached_error['message'] ) ) {
			return new WP_Error( (string) $cached_error['code'], (string) $cached_error['message'] );
		}

		$response = wp_remote_get(
			$url,
			[
				'timeout' => 15,
				'headers' => [
					'X-API-Key' => $api_key,
					'Accept'    => 'application/json',
				],
			]
		);

		if ( is_wp_error( $response ) ) {
			return $this->fail(
				'sc_api_unavailable',
				sprintf(
					/* translators: %s: underlying transport error message. */
					__( 'Could not reach the Vewport API: %s', 'vewport' ),
					$response->get_error_message()
				),
				$cache_key,
				[
					'url'       => $url,
					'transport' => $response->get_error_code(),
				]
			);
		}

		$status = (int) wp_remote_retrieve_response_code( $response );
		$body   = (string) wp_remote_retrieve_body( $response );

		// 401 and 403 are different problems with different fixes and must
		// not share a message: 401 means the credential is wrong (rotate the
		// key), 403 means the credential is fine but lacks the scope (ask an
		// admin). Folding them together sent every scope problem down the
		// credential-rotation path.
		if ( 401 === $status ) {
			return $this->fail(
				'sc_api_key_invalid',
				sprintf(
					/* translators: %s: URL of the API-keys page in the Vewport portal. */
					__( 'Your Vewport API key is invalid or revoked. Generate a new key at %s and paste it into Settings > Vewport.', 'vewport' ),
					Vewport_Embed::portal_url() . '/settings/api-keys'
				),
				$cache_key,
				[
					'url'    => $url,
					'status' => $status,
				]
			);
		}

		if ( 403 === $status ) {
			return $this->fail(
				'sc_api_forbidden',
				sprintf(
					/* translators: %s: requested API path, for example /screens. */
					__( 'Your Vewport API key does not have permission to access %s. Ask a Vewport admin to grant the required scope — regenerating the key will not help.', 'vewport' ),
					$path
				),
				$cache_key,
				[
					'url'    => $url,
					'status' => $status,
				]
			);
		}

		if ( $status >= 500 || 0 === $status ) {
			return $this->fail(
				'sc_api_unavailable',
				__( 'Vewport API is temporarily unavailable. Please try again in a moment.', 'vewport' ),
				$cache_key,
				[
					'url'    => $url,
					'status' => $status,
				]
			);
		}

		if ( $status >= 400 ) {
			return $this->fail(
				'sc_api_error',
				sprintf(
					/* translators: %d: HTTP status code. */
					__( 'Vewport API returned HTTP %d.', 'vewport' ),
					$status
				),
				$cache_key,
				[
					'url'    => $url,
					'status' => $status,
				]
			);
		}

		$decoded = json_decode( $body, true );
		if ( ! is_array( $decoded ) ) {
			return $this->fail(
				'sc_api_bad_response',
				__( 'Vewport API returned a response that could not be parsed as JSON.', 'vewport' ),
				$cache_key,
				[
					'url'    => $url,
					'status' => $status,
				]
			);
		}

		// Envelope is `{ success, data, meta? }`; unwrap to `data` if present,
		// otherwise assume the response is already the payload (defensive).
		$data = array_key_exists( 'data', $decoded ) && is_array( $decoded['data'] ) ? $decoded['data'] : $decoded;

		set_transient( $cache_key, $data, self::CACHE_TTL );
		$this->remember_cache_key( $cache_key );
		// A success supersedes any remembered failure immediately, so the
		// negative cache can never outlive the outage that created it.
		delete_transient( $cache_key . self::ERROR_CACHE_SUFFIX );

		return $data;
	}

	/**
	 * Record a cache key so `flush_cache()` can invalidate it by name.
	 *
	 * @param string $cache_key Positive cache key (its `_err` twin is derived).
	 */
	private function remember_cache_key( string $cache_key ): void {
		$keys = get_option( self::CACHE_INDEX_OPTION, [] );
		if ( ! is_array( $keys ) ) {
			$keys = [];
		}
		if ( in_array( $cache_key, $keys, true ) ) {
			return;
		}
		$keys[] = $cache_key;
		// One entry per distinct URL the plugin calls — two today. The cap is
		// only here so a future caller with query-string variations cannot
		// grow this option without bound.
		if ( count( $keys ) > 50 ) {
			$keys = array_slice( $keys, -50 );
		}
		update_option( self::CACHE_INDEX_OPTION, $keys, false );
	}

	/**
	 * Record a failed call, then return it as a `WP_Error`.
	 *
	 * Every failure path in `get()` ends here so that all three things that
	 * have to happen on a failure always happen together: the failure is
	 * remembered (so the next page load does not block on the same dead
	 * endpoint), it is written somewhere a human can find it, and it is
	 * broadcast as an action other code can hook.
	 *
	 * @param string              $code      Stable `WP_Error` code.
	 * @param string              $message   Human-readable, already translated.
	 * @param string              $cache_key Positive cache key for this URL.
	 * @param array<string,mixed> $context   Diagnostic detail (URL, status...).
	 */
	private function fail( string $code, string $message, string $cache_key, array $context = [] ): WP_Error {
		set_transient(
			$cache_key . self::ERROR_CACHE_SUFFIX,
			[
				'code'    => $code,
				'message' => $message,
			],
			self::ERROR_CACHE_TTL
		);

		/**
		 * Filters whether Vewport API failures are written to the PHP error log.
		 *
		 * Logging is on by default: before this the plugin failed completely
		 * silently, which left site owners and support with nothing to look
		 * at. Volume is bounded by the negative cache (at most one entry per
		 * minute per endpoint). Return false to silence it.
		 *
		 * @param bool                $enabled Whether to write to the error log.
		 * @param string              $code    Stable error code.
		 * @param array<string,mixed> $context Diagnostic detail.
		 */
		if ( apply_filters( 'vewport_log_errors', true, $code, $context ) ) {
			$detail = empty( $context ) ? '' : ' ' . (string) wp_json_encode( $context );
			// phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- deliberate operator-facing diagnostics, rate-limited by the negative cache and filterable via `vewport_log_errors`.
			error_log( sprintf( '[vewport] API error (%s): %s%s', $code, $message, $detail ) );
		}

		/**
		 * Fires when a Vewport API call fails.
		 *
		 * Lets a site route Vewport outages into whatever monitoring it
		 * already runs, without patching the plugin.
		 *
		 * @param string              $code    Stable error code.
		 * @param string              $message Human-readable message.
		 * @param array<string,mixed> $context Diagnostic detail (URL, status...).
		 */
		do_action( 'vewport_api_error', $code, $message, $context );

		return new WP_Error( $code, $message );
	}

	/**
	 * List every screen visible to the API key's organization.
	 *
	 * @return array<int,array<string,mixed>>|WP_Error
	 */
	public function list_screens(): array|WP_Error {
		return $this->get( '/screens' );
	}

	/**
	 * List every design visible to the API key's organization.
	 *
	 * @return array<int,array<string,mixed>>|WP_Error
	 */
	public function list_designs(): array|WP_Error {
		return $this->get( '/designs' );
	}

	/**
	 * Flush every cached API response, positive and negative.
	 *
	 * Two passes, because neither alone is sufficient. The Transients API
	 * pass is the one that works when a persistent object cache is in play
	 * (where nothing is stored in `wp_options` at all); the `wp_options` scan
	 * is what catches rows written before the key index existed, and any that
	 * outlived it.
	 */
	public function flush_cache(): void {
		global $wpdb;

		$keys = get_option( self::CACHE_INDEX_OPTION, [] );
		if ( is_array( $keys ) ) {
			foreach ( $keys as $key ) {
				if ( ! is_string( $key ) || '' === $key ) {
					continue;
				}
				delete_transient( $key );
				delete_transient( $key . self::ERROR_CACHE_SUFFIX );
			}
		}
		delete_option( self::CACHE_INDEX_OPTION );

		$like_value   = $wpdb->esc_like( '_transient_' . self::CACHE_PREFIX ) . '%';
		$like_timeout = $wpdb->esc_like( '_transient_timeout_' . self::CACHE_PREFIX ) . '%';

		// phpcs:disable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching -- prefix-scoped transient cleanup.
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
