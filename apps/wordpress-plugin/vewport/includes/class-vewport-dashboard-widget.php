<?php
/**
 * Vewport admin dashboard widget.
 *
 * Adds a "Vewport Screens" widget to the WordPress admin dashboard
 * that lists every screen in the operator's tenant with a live status
 * indicator, last-seen timestamp, and a refresh button that invalidates
 * the API cache.
 *
 * @package Vewport
 */

// If this file is called directly, abort.
defined( 'ABSPATH' ) || exit;

/**
 * Registers + renders the dashboard widget and its AJAX refresh handler.
 */
class Vewport_Dashboard_Widget {

	/**
	 * Slug for the widget (also used as its AJAX action suffix).
	 */
	private const WIDGET_ID = 'vewport_status';

	/**
	 * Nonce action tied to the refresh button.
	 */
	private const NONCE_ACTION = 'vewport_widget_refresh';

	/**
	 * AJAX action name bound to the refresh button.
	 */
	private const AJAX_ACTION = 'vewport_widget_refresh';

	/**
	 * Register the WordPress hooks.
	 */
	public function __construct() {
		add_action( 'wp_dashboard_setup', [ $this, 'register' ] );
		add_action( 'wp_ajax_' . self::AJAX_ACTION, [ $this, 'ajax_refresh' ] );
	}

	/**
	 * Register the dashboard widget itself.
	 */
	public function register(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			// Dashboard widgets are already per-capability but we gate again
			// defensively: only admins should see tenant screen data.
			return;
		}

		wp_add_dashboard_widget(
			self::WIDGET_ID,
			__( 'Vewport Screens', 'vewport' ),
			[ $this, 'render' ]
		);
	}

	/**
	 * Render the full widget chrome (header, body, refresh button).
	 */
	public function render(): void {
		echo '<div class="vewport-widget" data-vewport-widget>';
		echo '<div class="vewport-widget__body">';
		$this->render_body();
		echo '</div>';
		echo '<p class="vewport-widget__footer" style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;">';
		printf(
			'<a href="%s">%s</a>',
			esc_url( admin_url( 'options-general.php?page=vewport' ) ),
			esc_html__( 'Settings', 'vewport' )
		);
		printf(
			'<button type="button" class="button button-secondary" id="vewport-widget-refresh" data-nonce="%s">%s</button>',
			esc_attr( wp_create_nonce( self::NONCE_ACTION ) ),
			esc_html__( 'Refresh', 'vewport' )
		);
		echo '</p>';
		echo '</div>';

		$this->print_inline_assets();
	}

	/**
	 * Render only the status list + totals. Used both by `render()` and by
	 * the AJAX refresh endpoint.
	 */
	private function render_body(): void {
		$api_key = (string) get_option( 'vewport_api_key', '' );
		if ( '' === $api_key ) {
			printf(
				'<p>%s <a href="%s">%s</a>.</p>',
				esc_html__( 'Configure your API key first.', 'vewport' ),
				esc_url( admin_url( 'options-general.php?page=vewport' ) ),
				esc_html__( 'Open settings', 'vewport' )
			);
			return;
		}

		$result = Vewport_Api_Client::get_instance()->list_screens();

		if ( is_wp_error( $result ) ) {
			printf(
				'<div class="notice notice-error inline" style="margin:0;padding:8px 12px;"><p>%s</p></div>',
				esc_html( $result->get_error_message() )
			);
			return;
		}

		if ( empty( $result ) ) {
			printf(
				'<p>%s</p>',
				esc_html__( 'No screens found in this organization yet.', 'vewport' )
			);
			return;
		}

		$totals = [
			'online'  => 0,
			'offline' => 0,
			'pairing' => 0,
			'error'   => 0,
		];

		echo '<ul class="vewport-screens" style="list-style:none;margin:0;padding:0;">';
		foreach ( $result as $screen ) {
			if ( ! is_array( $screen ) ) {
				continue;
			}
			$name      = isset( $screen['name'] ) ? (string) $screen['name'] : __( '(unnamed screen)', 'vewport' );
			$status    = isset( $screen['status'] ) ? strtolower( (string) $screen['status'] ) : 'offline';
			$last_seen = isset( $screen['lastSeenAt'] ) ? (string) $screen['lastSeenAt'] : '';
			if ( isset( $totals[ $status ] ) ) {
				++$totals[ $status ];
			} else {
				++$totals['offline'];
			}

			$dot_color = $this->status_color( $status );
			$last_seen_display = $this->format_last_seen( $last_seen );

			printf(
				'<li style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #f0f0f1;">'
				. '<span aria-hidden="true" style="display:inline-block;width:10px;height:10px;border-radius:50%%;background:%1$s;flex:0 0 10px;"></span>'
				. '<strong style="flex:1 1 auto;">%2$s</strong>'
				. '<span style="color:#646970;font-size:12px;text-transform:capitalize;">%3$s</span>'
				. '<span style="color:#8c8f94;font-size:12px;">%4$s</span>'
				. '</li>',
				esc_attr( $dot_color ),
				esc_html( $name ),
				esc_html( $status ),
				esc_html( $last_seen_display )
			);
		}
		echo '</ul>';

		printf(
			'<p style="margin-top:10px;color:#646970;">%s</p>',
			esc_html(
				sprintf(
					/* translators: 1: online count, 2: offline count, 3: pairing count. */
					__( '%1$d online, %2$d offline, %3$d pairing', 'vewport' ),
					$totals['online'],
					$totals['offline'] + $totals['error'],
					$totals['pairing']
				)
			)
		);
	}

	/**
	 * AJAX endpoint invoked by the Refresh button.
	 *
	 * Verifies the nonce + capability, flushes the API cache, re-renders
	 * the widget body, and echoes the HTML fragment.
	 */
	public function ajax_refresh(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_send_json_error(
				[ 'message' => __( 'Insufficient permissions.', 'vewport' ) ],
				403
			);
		}

		check_ajax_referer( self::NONCE_ACTION, 'nonce' );

		Vewport_Api_Client::get_instance()->flush_cache();

		ob_start();
		$this->render_body();
		$html = (string) ob_get_clean();

		wp_send_json_success( [ 'html' => $html ] );
	}

	/**
	 * Map a screen status to a hex colour used for the status dot.
	 */
	private function status_color( string $status ): string {
		switch ( $status ) {
			case 'online':
				return '#00a32a'; // WP green.
			case 'pairing':
				return '#dba617'; // WP yellow.
			case 'error':
				return '#d63638'; // WP red.
			case 'offline':
			default:
				return '#8c8f94'; // WP grey.
		}
	}

	/**
	 * Format an ISO-8601 timestamp as a "human time diff" for display.
	 */
	private function format_last_seen( string $iso ): string {
		if ( '' === $iso ) {
			return __( 'never seen', 'vewport' );
		}
		$ts = strtotime( $iso );
		if ( false === $ts ) {
			return __( 'unknown', 'vewport' );
		}
		return sprintf(
			/* translators: %s: human-readable time difference, e.g. "3 minutes". */
			__( '%s ago', 'vewport' ),
			human_time_diff( $ts, time() )
		);
	}

	/**
	 * Inline the tiny JS that powers the Refresh button.
	 *
	 * We deliberately avoid a separate enqueued script because the payload
	 * is trivial and enqueueing into the dashboard reliably is awkward
	 * from a widget render callback.
	 */
	private function print_inline_assets(): void {
		$ajax_url = admin_url( 'admin-ajax.php' );
		?>
		<script>
		(function () {
			var btn = document.getElementById('vewport-widget-refresh');
			if (!btn || btn.dataset.scBound === '1') { return; }
			btn.dataset.scBound = '1';
			btn.addEventListener('click', function () {
				var widget = btn.closest('[data-vewport-widget]');
				if (!widget) { return; }
				var body = widget.querySelector('.vewport-widget__body');
				if (!body) { return; }
				var originalLabel = btn.textContent;
				btn.disabled = true;
				btn.textContent = <?php echo wp_json_encode( __( 'Refreshing...', 'vewport' ) ); ?>;
				var formData = new FormData();
				formData.append('action', <?php echo wp_json_encode( self::AJAX_ACTION ); ?>);
				formData.append('nonce', btn.dataset.nonce || '');
				fetch(<?php echo wp_json_encode( $ajax_url ); ?>, {
					method: 'POST',
					credentials: 'same-origin',
					body: formData
				}).then(function (r) {
					return r.json();
				}).then(function (json) {
					if (json && json.success && json.data && typeof json.data.html === 'string') {
						body.innerHTML = json.data.html;
					} else {
						body.innerHTML = '<div class="notice notice-error inline" style="margin:0;padding:8px 12px;"><p>' +
							(json && json.data && json.data.message ? json.data.message : <?php echo wp_json_encode( __( 'Refresh failed.', 'vewport' ) ); ?>) +
							'</p></div>';
					}
				}).catch(function () {
					body.innerHTML = '<div class="notice notice-error inline" style="margin:0;padding:8px 12px;"><p>' +
						<?php echo wp_json_encode( __( 'Network error while refreshing.', 'vewport' ) ); ?> +
						'</p></div>';
				}).then(function () {
					btn.disabled = false;
					btn.textContent = originalLabel;
				});
			});
		})();
		</script>
		<?php
	}
}
