<?php
/**
 * Shared builder for Vewport player embeds.
 *
 * Both front-end entry points — the `[vewport_player]` shortcode and the
 * `vewport/player` block — resolve the portal URL through this class, at
 * RENDER time. That single resolution point is the whole reason it exists:
 * when the block resolved its own URL in JavaScript at SAVE time, the value
 * was frozen into post content and could never follow a site that changed
 * its Portal URL setting.
 *
 * @package Vewport
 */

// If this file is called directly, abort.
defined( 'ABSPATH' ) || exit;

/**
 * Static helpers shared by the shortcode and the block render callback.
 */
final class Vewport_Embed {

	/**
	 * UUID v1-v5 regex, case-insensitive. Used to reject malformed IDs
	 * before building the iframe URL.
	 */
	public const UUID_PATTERN = '/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i';

	/**
	 * Fallback portal host, matching the plugin's option default.
	 */
	public const DEFAULT_PORTAL_URL = 'https://app.vewport.com';

	/**
	 * Resolve the configured portal base URL, without a trailing slash.
	 *
	 * Read fresh on every render so a change under Settings > Vewport
	 * takes effect on already-published content immediately.
	 */
	public static function portal_url(): string {
		$configured = (string) get_option( 'vewport_portal_url', self::DEFAULT_PORTAL_URL );
		$configured = trim( $configured );

		if ( '' === $configured ) {
			$configured = self::DEFAULT_PORTAL_URL;
		}

		/**
		 * Filters the Vewport portal base URL used to build embed iframes.
		 *
		 * @param string $configured Portal base URL from the plugin settings.
		 */
		$filtered = (string) apply_filters( 'vewport_portal_url', $configured );

		return rtrim( '' !== trim( $filtered ) ? trim( $filtered ) : $configured, '/' );
	}

	/**
	 * Whether a screen ID is a syntactically valid UUID.
	 *
	 * @param string $screen_id Raw screen ID.
	 */
	public static function is_valid_screen_id( string $screen_id ): bool {
		return '' !== $screen_id && 1 === preg_match( self::UUID_PATTERN, $screen_id );
	}

	/**
	 * Build the embed URL for a screen.
	 *
	 * @param string $screen_id Validated screen UUID.
	 *
	 * @return string Absolute player URL.
	 */
	public static function embed_url( string $screen_id ): string {
		// Phase 6.1 will introduce a dedicated `/player/embed` route on
		// the portal. Until then we use the query-string form that the
		// portal already serves.
		return add_query_arg(
			[
				'screen_id' => $screen_id,
				'embed'     => '1',
			],
			self::portal_url() . '/player'
		);
	}

	/**
	 * Build the iframe markup for a screen, or an HTML comment when the
	 * screen ID is missing / malformed.
	 *
	 * @param string $screen_id Raw screen ID.
	 * @param string $width     CSS length for the iframe width.
	 * @param string $height    CSS length for the iframe height.
	 *
	 * @return string Ready-to-print HTML.
	 */
	public static function iframe_html( string $screen_id, string $width, string $height ): string {
		$screen_id = sanitize_text_field( $screen_id );
		$width     = sanitize_text_field( $width );
		$height    = sanitize_text_field( $height );

		if ( ! self::is_valid_screen_id( $screen_id ) ) {
			return self::invalid_screen_notice( $screen_id );
		}

		if ( '' === $width ) {
			$width = '100%';
		}
		if ( '' === $height ) {
			$height = '400px';
		}

		return sprintf(
			'<iframe src="%1$s" width="%2$s" height="%3$s" style="border:0;max-width:100%%;" loading="lazy" allowfullscreen title="%4$s"></iframe>',
			esc_url( self::embed_url( $screen_id ) ),
			esc_attr( $width ),
			esc_attr( $height ),
			esc_attr__( 'Vewport player embed', 'vewport' )
		);
	}

	/**
	 * Markup rendered in place of the iframe when the screen ID is unusable.
	 *
	 * A misconfigured embed used to emit nothing but an HTML comment, which
	 * made it invisible to the one person who could fix it: the page simply
	 * had a hole where the player should be, with no clue in the rendered
	 * output. This shows the diagnosis to users who can edit content and
	 * stays completely silent for public visitors, who cannot act on it and
	 * have no business seeing the site's configuration.
	 *
	 * Note for full-page caching: the visible branch is gated on a
	 * capability, and page caches do not serve stored pages to logged-in
	 * users, so a cached copy taken for an editor is not served onward. The
	 * notice deliberately contains nothing secret either way — the screen ID
	 * is already in `post_content` and the link is a wp-admin URL.
	 *
	 * @param string $screen_id Raw (already sanitized) screen ID.
	 *
	 * @return string Ready-to-print HTML.
	 */
	public static function invalid_screen_notice( string $screen_id ): string {
		// The breadcrumb stays regardless: it is what makes "view source"
		// answer the question for whoever is debugging the page.
		$comment = '<!-- vewport: invalid screen_id -->';

		if ( ! is_user_logged_in() || ! current_user_can( 'edit_posts' ) ) {
			return $comment;
		}

		if ( '' === $screen_id ) {
			$detail = esc_html__( 'No screen ID was set on this embed.', 'vewport' );
		} else {
			// Cap the echoed value: a pasted URL or an entire paragraph in
			// the field must not blow out the layout of the page it broke.
			$shown = strlen( $screen_id ) > 64 ? substr( $screen_id, 0, 64 ) . '...' : $screen_id;
			$detail = sprintf(
				/* translators: %s: the screen ID configured on the embed. */
				esc_html__( 'The configured screen ID %s is not a valid Vewport screen UUID.', 'vewport' ),
				'<code>' . esc_html( $shown ) . '</code>'
			);
		}

		$help = esc_html__( 'Copy the ID from the Screens page of the Vewport portal — it looks like 8f14e45f-e29b-41d4-a716-446655440000.', 'vewport' );

		$settings_link = '';
		if ( current_user_can( 'manage_options' ) ) {
			$settings_link = sprintf(
				' <a href="%1$s">%2$s</a>',
				esc_url( admin_url( 'options-general.php?page=vewport' ) ),
				esc_html__( 'Vewport settings', 'vewport' )
			);
		}

		return $comment . sprintf(
			'<div class="vewport-embed-notice" style="border:1px dashed #8c8f94;border-radius:4px;padding:12px 14px;color:#50575e;font-size:14px;line-height:1.5;">'
			. '<strong>%1$s</strong><br />%2$s<br />%3$s%4$s'
			. '</div>',
			esc_html__( 'Vewport player not shown', 'vewport' ),
			$detail,
			$help,
			$settings_link
		);
	}
}
