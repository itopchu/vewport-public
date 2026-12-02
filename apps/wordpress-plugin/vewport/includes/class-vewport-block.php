<?php
/**
 * Registers the `vewport/player` Gutenberg block.
 *
 * The block is DYNAMIC: `save()` stores nothing but the attributes in the
 * block comment, and this PHP render callback builds the iframe on every
 * front-end request.
 *
 * That is deliberate and load-bearing. The block used to be save-side
 * rendered, which froze the portal URL into `post_content` at the moment the
 * editor pressed Update — so a site that later pointed its Portal URL at a
 * self-hosted deployment kept serving the old host forever, and every post
 * saved before that change was silently wrong in the database. Resolving the
 * URL here, at render time, means the setting is always honoured, including
 * for posts saved by earlier plugin versions (their frozen markup is ignored
 * in favour of this callback's output).
 *
 * The prebuilt editor JS ships in `blocks/vewport-player/build/index.js`.
 *
 * @package Vewport
 */

// If this file is called directly, abort.
defined( 'ABSPATH' ) || exit;

/**
 * Registers the block via `register_block_type` and renders it in PHP.
 */
class Vewport_Block {

	/**
	 * Register the WordPress hooks.
	 */
	public function __construct() {
		add_action( 'init', [ $this, 'register' ] );
	}

	/**
	 * Load block metadata from `block.json` and register it with WordPress.
	 *
	 * `render_callback` is passed as an argument rather than via block.json's
	 * `render` field because that field requires WordPress 6.1 and this
	 * plugin supports 6.0.
	 */
	public function register(): void {
		$block_dir = VEWPORT_PLUGIN_DIR . 'blocks/vewport-player';
		if ( ! file_exists( $block_dir . '/block.json' ) ) {
			return;
		}
		$block_type = register_block_type(
			$block_dir,
			[
				'render_callback' => [ $this, 'render' ],
			]
		);

		if ( ! $block_type instanceof WP_Block_Type || ! function_exists( 'wp_set_script_translations' ) ) {
			return;
		}

		// The editor bundle is full of `__( ..., 'vewport' )` calls that were
		// dead weight until now: JS strings do not come from the PHP text
		// domain, they need the script handle bound to a JSON translation
		// file. `editor_script_handles` is WP 6.1+; `editor_script` is the
		// 6.0 spelling and this plugin still supports 6.0.
		$handles = [];
		if ( ! empty( $block_type->editor_script_handles ) && is_array( $block_type->editor_script_handles ) ) {
			$handles = $block_type->editor_script_handles;
		} elseif ( ! empty( $block_type->editor_script ) ) {
			$handles = [ (string) $block_type->editor_script ];
		}

		foreach ( $handles as $handle ) {
			wp_set_script_translations( (string) $handle, 'vewport', VEWPORT_PLUGIN_DIR . 'languages' );
		}
	}

	/**
	 * Render the block on the front end.
	 *
	 * Attributes arrive from the block comment delimiter (defaults filled in
	 * from `block.json`), so posts saved by any plugin version render through
	 * the currently configured portal URL.
	 *
	 * @param array<string,mixed> $attributes Block attributes.
	 *
	 * @return string Rendered HTML.
	 */
	public function render( $attributes ): string {
		$attributes = is_array( $attributes ) ? $attributes : [];

		$screen_id = isset( $attributes['screen_id'] ) ? (string) $attributes['screen_id'] : '';
		$width     = isset( $attributes['width'] ) ? (string) $attributes['width'] : '100%';
		$height    = isset( $attributes['height'] ) ? (string) $attributes['height'] : '400px';

		// Validation, the invalid-ID notice and the markup all live in
		// Vewport_Embed so the block and the shortcode cannot drift apart.
		// This used to short-circuit on its own copy of the check, which is
		// how the block would have kept emitting a bare HTML comment while
		// the shortcode had grown an editor-visible explanation.
		$iframe = Vewport_Embed::iframe_html( $screen_id, $width, $height );

		// `get_block_wrapper_attributes` supplies the `wp-block-vewport-player`
		// class the front-end stylesheet targets, plus alignment classes from
		// the `align` support declared in block.json.
		$wrapper = function_exists( 'get_block_wrapper_attributes' )
			? get_block_wrapper_attributes()
			: 'class="wp-block-vewport-player"';

		return sprintf( '<div %1$s>%2$s</div>', $wrapper, $iframe );
	}
}
