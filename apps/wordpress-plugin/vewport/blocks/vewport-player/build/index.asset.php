<?php
/**
 * Script dependencies for the Vewport Player block editor script.
 *
 * @package Vewport
 */

return [
	'dependencies' => [
		'wp-blocks',
		'wp-block-editor',
		'wp-components',
		'wp-element',
		'wp-i18n',
	],
	// Kept in lockstep with the plugin version, and ALWAYS bumped when
	// `index.js` changes: WordPress uses this as the script's cache-busting
	// query arg, and a stale editor bundle would keep writing the pre-1.0.1
	// save-side markup into new posts.
	'version'      => '1.1.0',
];
