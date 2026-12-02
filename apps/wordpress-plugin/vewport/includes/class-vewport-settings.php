<?php
/**
 * Settings page for the Vewport plugin.
 *
 * Provides a dedicated submenu under `Settings` that lets administrators
 * paste their API key, override the API base URL, and override the portal
 * URL used by the shortcode / block.
 *
 * @package Vewport
 */

// If this file is called directly, abort.
defined( 'ABSPATH' ) || exit;

/**
 * Wires the Settings API menu entry, registered settings, and render output.
 */
class Vewport_Settings {

	/**
	 * Settings group slug used by `settings_fields`.
	 */
	private const OPTION_GROUP = 'vewport_options';

	/**
	 * Admin page slug.
	 */
	private const PAGE_SLUG = 'vewport';

	/**
	 * Nonce action guarding the Test-connection request.
	 */
	private const NONCE_ACTION = 'vewport_test_connection';

	/**
	 * AJAX action name bound to the Test-connection button.
	 */
	private const AJAX_ACTION = 'vewport_test_connection';

	/**
	 * Transient that makes the post-activation notice fire exactly once.
	 */
	public const ACTIVATION_NOTICE_TRANSIENT = 'vewport_activation_notice';

	/**
	 * Register the WordPress hooks.
	 */
	public function __construct() {
		add_action( 'admin_menu', [ $this, 'register_menu' ] );
		add_action( 'admin_init', [ $this, 'register_settings' ] );
		add_action( 'admin_notices', [ $this, 'maybe_render_key_format_notice' ] );
		add_action( 'admin_notices', [ $this, 'maybe_render_activation_notice' ] );
		// Admin-only AJAX: registered on `wp_ajax_` ONLY, never
		// `wp_ajax_nopriv_`, so there is no unauthenticated entry point.
		add_action( 'wp_ajax_' . self::AJAX_ACTION, [ $this, 'ajax_test_connection' ] );
	}

	/**
	 * Add the Vewport settings page under the Settings top-level menu.
	 */
	public function register_menu(): void {
		add_options_page(
			__( 'Vewport', 'vewport' ),
			__( 'Vewport', 'vewport' ),
			'manage_options',
			self::PAGE_SLUG,
			[ $this, 'render_page' ]
		);
	}

	/**
	 * Register all Settings-API settings, sections, and fields.
	 */
	public function register_settings(): void {
		register_setting(
			self::OPTION_GROUP,
			'vewport_api_key',
			[
				'type'              => 'string',
				'sanitize_callback' => [ $this, 'sanitize_api_key' ],
				'default'           => '',
			]
		);

		register_setting(
			self::OPTION_GROUP,
			'vewport_api_url',
			[
				'type'              => 'string',
				'sanitize_callback' => [ $this, 'sanitize_url' ],
				'default'           => 'https://api.vewport.com/v1',
			]
		);

		register_setting(
			self::OPTION_GROUP,
			'vewport_portal_url',
			[
				'type'              => 'string',
				'sanitize_callback' => [ $this, 'sanitize_url' ],
				'default'           => 'https://app.vewport.com',
			]
		);

		add_settings_section(
			'vewport_section_connection',
			__( 'Connection', 'vewport' ),
			[ $this, 'render_section_connection' ],
			self::PAGE_SLUG
		);

		add_settings_field(
			'vewport_api_key',
			__( 'API key', 'vewport' ),
			[ $this, 'render_field_api_key' ],
			self::PAGE_SLUG,
			'vewport_section_connection',
			[ 'label_for' => 'vewport_api_key' ]
		);

		add_settings_field(
			'vewport_api_url',
			__( 'API base URL', 'vewport' ),
			[ $this, 'render_field_api_url' ],
			self::PAGE_SLUG,
			'vewport_section_connection',
			[ 'label_for' => 'vewport_api_url' ]
		);

		add_settings_field(
			'vewport_portal_url',
			__( 'Portal URL', 'vewport' ),
			[ $this, 'render_field_portal_url' ],
			self::PAGE_SLUG,
			'vewport_section_connection',
			[ 'label_for' => 'vewport_portal_url' ]
		);
	}

	/**
	 * Render the section description.
	 */
	public function render_section_connection(): void {
		echo '<p>' . esc_html__(
			'Connect this site to your Vewport tenant. The API key authenticates requests made from the dashboard widget and the shortcode preview.',
			'vewport'
		) . '</p>';
	}

	/**
	 * Render the API-key input field.
	 */
	public function render_field_api_key(): void {
		$value = (string) get_option( 'vewport_api_key', '' );
		printf(
			'<input type="password" id="vewport_api_key" name="vewport_api_key" value="%s" class="regular-text" autocomplete="off" spellcheck="false" />',
			esc_attr( $value )
		);
		echo '<p class="description">';
		echo esc_html__( 'Paste the key you generated in the Vewport portal under Settings > API Keys. Keys start with sc_live_.', 'vewport' );
		echo '</p>';
	}

	/**
	 * Render the API base URL field.
	 */
	public function render_field_api_url(): void {
		$value = (string) get_option( 'vewport_api_url', 'https://api.vewport.com/v1' );
		printf(
			'<input type="url" id="vewport_api_url" name="vewport_api_url" value="%s" class="regular-text" />',
			esc_attr( $value )
		);
		echo '<p class="description">';
		echo esc_html__( 'Only change this if you are pointing at a self-hosted Vewport deployment.', 'vewport' );
		echo '</p>';
	}

	/**
	 * Render the Portal URL field.
	 */
	public function render_field_portal_url(): void {
		$value = (string) get_option( 'vewport_portal_url', 'https://app.vewport.com' );
		printf(
			'<input type="url" id="vewport_portal_url" name="vewport_portal_url" value="%s" class="regular-text" />',
			esc_attr( $value )
		);
		echo '<p class="description">';
		echo esc_html__( 'Used to build iframe URLs for the shortcode and Gutenberg block.', 'vewport' );
		echo '</p>';
	}

	/**
	 * Render the full options page with nonce-protected submit.
	 *
	 * The Settings API handles the nonce (`settings_fields`) and the form
	 * target; we only provide the chrome.
	 */
	public function render_page(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'You do not have permission to access this page.', 'vewport' ) );
		}

		echo '<div class="wrap">';
		echo '<h1>' . esc_html__( 'Vewport', 'vewport' ) . '</h1>';
		echo '<p>' . esc_html__(
			'Configure the connection between this WordPress site and your Vewport tenant.',
			'vewport'
		) . '</p>';
		echo '<form method="post" action="options.php">';
		settings_fields( self::OPTION_GROUP );
		do_settings_sections( self::PAGE_SLUG );
		submit_button( __( 'Save changes', 'vewport' ) );
		echo '</form>';

		$this->render_test_connection();

		echo '</div>';
	}

	/**
	 * Render the Test-connection control and its result area.
	 *
	 * Sits outside the options.php form on purpose: it must not submit the
	 * settings, and it has to work BEFORE Save so a bad key can be caught
	 * without first committing it. Nothing here writes an option.
	 */
	private function render_test_connection(): void {
		echo '<hr />';
		echo '<h2>' . esc_html__( 'Test connection', 'vewport' ) . '</h2>';
		echo '<p>' . esc_html__(
			'Calls the Vewport API with the values in the form above — including unsaved changes — and reports what came back. Nothing is saved by testing.',
			'vewport'
		) . '</p>';
		printf(
			'<p><button type="button" class="button button-secondary" id="vewport-test-connection" data-nonce="%1$s">%2$s</button> '
			. '<span id="vewport-test-connection-result" role="status" aria-live="polite" style="margin-left:8px;"></span></p>',
			esc_attr( wp_create_nonce( self::NONCE_ACTION ) ),
			esc_html__( 'Test connection', 'vewport' )
		);

		$ajax_url = admin_url( 'admin-ajax.php' );
		?>
		<script>
		(function () {
			var btn = document.getElementById('vewport-test-connection');
			var out = document.getElementById('vewport-test-connection-result');
			if (!btn || !out || btn.dataset.scBound === '1') { return; }
			btn.dataset.scBound = '1';

			function field(id) {
				var el = document.getElementById(id);
				return el ? el.value : '';
			}

			btn.addEventListener('click', function () {
				var originalLabel = btn.textContent;
				btn.disabled = true;
				btn.textContent = <?php echo wp_json_encode( __( 'Testing...', 'vewport' ) ); ?>;
				out.textContent = '';
				out.style.color = '';

				var formData = new FormData();
				formData.append('action', <?php echo wp_json_encode( self::AJAX_ACTION ); ?>);
				formData.append('nonce', btn.dataset.nonce || '');
				// Send what is on screen so an unsaved key can be checked
				// before it is committed.
				formData.append('api_key', field('vewport_api_key'));
				formData.append('api_url', field('vewport_api_url'));

				fetch(<?php echo wp_json_encode( $ajax_url ); ?>, {
					method: 'POST',
					credentials: 'same-origin',
					body: formData
				}).then(function (r) {
					return r.json();
				}).then(function (json) {
					var ok = !!(json && json.success);
					var message = (json && json.data && json.data.message)
						? json.data.message
						: <?php echo wp_json_encode( __( 'The connection test did not return a result.', 'vewport' ) ); ?>;
					// textContent, never innerHTML: the message can quote an
					// API response we do not control.
					out.textContent = message;
					out.style.color = ok ? '#008a20' : '#d63638';
				}).catch(function () {
					out.textContent = <?php echo wp_json_encode( __( 'Network error while testing the connection.', 'vewport' ) ); ?>;
					out.style.color = '#d63638';
				}).then(function () {
					btn.disabled = false;
					btn.textContent = originalLabel;
				});
			});
		})();
		</script>
		<?php
	}

	/**
	 * AJAX endpoint behind the Test-connection button.
	 *
	 * Guarded by BOTH a capability check and a nonce check. Registered only
	 * for authenticated requests (`wp_ajax_`), so there is no anonymous path
	 * to it.
	 */
	public function ajax_test_connection(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_send_json_error(
				[ 'message' => __( 'Insufficient permissions.', 'vewport' ) ],
				403
			);
		}

		check_ajax_referer( self::NONCE_ACTION, 'nonce' );

		// phpcs:ignore WordPress.Security.NonceVerification.Missing -- verified by check_ajax_referer above.
		$posted_key = isset( $_POST['api_key'] ) ? sanitize_text_field( wp_unslash( $_POST['api_key'] ) ) : '';
		// phpcs:ignore WordPress.Security.NonceVerification.Missing -- verified by check_ajax_referer above.
		$posted_url = isset( $_POST['api_url'] ) ? esc_url_raw( trim( (string) wp_unslash( $_POST['api_url'] ) ) ) : '';

		// Point the client at the on-screen values for the duration of this
		// request only. `pre_option_*` short-circuits `get_option` without
		// writing anything, so a key that fails the test is never persisted.
		$key_filter = null;
		$url_filter = null;
		if ( '' !== $posted_key ) {
			$key_filter = static function () use ( $posted_key ) {
				return $posted_key;
			};
			add_filter( 'pre_option_vewport_api_key', $key_filter );
		}
		if ( '' !== $posted_url ) {
			$url_filter = static function () use ( $posted_url ) {
				return $posted_url;
			};
			add_filter( 'pre_option_vewport_api_url', $url_filter );
		}

		$client = Vewport_Api_Client::get_instance();
		// The response cache is keyed on the URL alone, so without this a
		// cached hit from the PREVIOUS key would be replayed and a dead key
		// would test green. Clearing also drops the negative cache, which is
		// what makes this button a usable "is it back yet?" probe.
		$client->flush_cache();
		$result = $client->list_screens();

		if ( null !== $key_filter ) {
			remove_filter( 'pre_option_vewport_api_key', $key_filter );
		}
		if ( null !== $url_filter ) {
			remove_filter( 'pre_option_vewport_api_url', $url_filter );
		}

		// Whatever the test cached belongs to the values under test, which
		// may never be saved. Do not leave it behind for the real traffic.
		$client->flush_cache();

		if ( is_wp_error( $result ) ) {
			wp_send_json_error( [ 'message' => $result->get_error_message() ] );
		}

		$count = count( $result );
		if ( 0 === $count ) {
			wp_send_json_success(
				[
					'message' => __( 'Connected. The key is valid, but its organization has no screens yet.', 'vewport' ),
					'count'   => 0,
				]
			);
		}

		wp_send_json_success(
			[
				'message' => sprintf(
					/* translators: %d: number of screens returned by the API. */
					_n( 'Connected. Vewport returned %d screen.', 'Connected. Vewport returned %d screens.', $count, 'vewport' ),
					$count
				),
				'count'   => $count,
			]
		);
	}

	/**
	 * Show a one-time pointer to the settings page after activation.
	 *
	 * Activation previously seeded three empty options and said nothing, so a
	 * freshly activated plugin looked identical to a configured one and the
	 * settings page had to be found by hunting through Settings.
	 */
	public function maybe_render_activation_notice(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}
		if ( ! get_transient( self::ACTIVATION_NOTICE_TRANSIENT ) ) {
			return;
		}

		// Fire once, whether or not it ends up being displayed.
		delete_transient( self::ACTIVATION_NOTICE_TRANSIENT );

		$screen = function_exists( 'get_current_screen' ) ? get_current_screen() : null;
		if ( null !== $screen && 'settings_page_' . self::PAGE_SLUG === $screen->id ) {
			// Already looking at the page the notice would point to.
			return;
		}

		printf(
			'<div class="notice notice-info is-dismissible"><p>%1$s <a href="%2$s">%3$s</a></p></div>',
			esc_html__( 'Vewport is active. Add your API key to connect this site to your Vewport tenant.', 'vewport' ),
			esc_url( admin_url( 'options-general.php?page=vewport' ) ),
			esc_html__( 'Open Vewport settings', 'vewport' )
		);
	}

	/**
	 * Sanitize the API key.
	 *
	 * Trims whitespace, strips tags, and soft-validates the `sc_live_` prefix.
	 * An admin notice is queued if the prefix looks wrong, but the key is
	 * still saved so users pointing at staging keys (e.g. `sc_test_`) are
	 * not blocked.
	 *
	 * @param string $value Raw POSTed value.
	 */
	public function sanitize_api_key( $value ): string {
		$clean = sanitize_text_field( (string) $value );

		if ( '' !== $clean && 0 !== strpos( $clean, 'sc_live_' ) ) {
			add_settings_error(
				'vewport_api_key',
				'vewport_api_key_prefix',
				__( 'Warning: Vewport production API keys usually start with "sc_live_". The value has been saved anyway.', 'vewport' ),
				'warning'
			);
		}

		return $clean;
	}

	/**
	 * Sanitize a URL setting. Falls back to the previous value when empty.
	 *
	 * @param string $value Raw POSTed value.
	 */
	public function sanitize_url( $value ): string {
		$clean = esc_url_raw( trim( (string) $value ) );
		return is_string( $clean ) ? $clean : '';
	}

	/**
	 * Render the settings errors/notices registered by the sanitizers.
	 *
	 * Only shown on our own settings page to avoid global noise.
	 */
	public function maybe_render_key_format_notice(): void {
		$screen = function_exists( 'get_current_screen' ) ? get_current_screen() : null;
		if ( null === $screen || 'settings_page_' . self::PAGE_SLUG !== $screen->id ) {
			return;
		}
		settings_errors( 'vewport_api_key' );
	}
}
