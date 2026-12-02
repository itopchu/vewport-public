<?php
/**
 * `[vewport_player]` shortcode.
 *
 * Renders a Vewport embed iframe for a given screen. The actual
 * embed URL points at the portal (`/player?screen_id=...&embed=1`) so the
 * portal is responsible for serving the player chrome.
 *
 * @package Vewport
 */

// If this file is called directly, abort.
defined( 'ABSPATH' ) || exit;

/**
 * Registers the shortcode handler.
 */
class Vewport_Shortcode {

	/**
	 * Shortcode tag.
	 */
	private const TAG = 'vewport_player';

	/**
	 * Register the WordPress hooks.
	 */
	public function __construct() {
		add_shortcode( self::TAG, [ $this, 'render' ] );
	}

	/**
	 * Shortcode render callback.
	 *
	 * @param array<string,string>|string $atts Raw shortcode attributes.
	 *
	 * @return string HTML to inject in place of the shortcode.
	 */
	public function render( $atts ): string {
		$atts = shortcode_atts(
			[
				'screen_id' => '',
				'width'     => '100%',
				'height'    => '400px',
			],
			is_array( $atts ) ? $atts : [],
			self::TAG
		);

		// Validation, portal-URL resolution, escaping and the markup itself
		// live in Vewport_Embed so the shortcode and the block cannot drift
		// apart — the block shipping its own URL resolution is exactly how
		// the portal setting stopped being honoured there.
		return Vewport_Embed::iframe_html(
			(string) $atts['screen_id'],
			(string) $atts['width'],
			(string) $atts['height']
		);
	}
}
