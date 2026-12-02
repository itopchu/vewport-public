/**
 * Vewport Player block — editor + save registration.
 *
 * Hand-written vanilla ES5-compatible bundle that uses the WordPress
 * browser globals (`window.wp.*`). Ships without a build step so the
 * plugin ZIP can be installed as-is — no `npm install` required. Mirrors
 * `../src/index.js`; keep the two in lockstep.
 *
 * The block is DYNAMIC: `save` returns null and the iframe is rendered in
 * PHP by `Vewport_Block::render`, so the portal URL is read from the site's
 * settings on every request instead of being frozen into post content.
 */
(function (wp) {
	if (!wp || !wp.blocks || !wp.element) { return; }

	var registerBlockType = wp.blocks.registerBlockType;
	var el = wp.element.createElement;
	var Fragment = wp.element.Fragment;
	var __ = (wp.i18n && wp.i18n.__) ? wp.i18n.__ : function (s) { return s; };

	var blockEditor = wp.blockEditor || wp.editor || {};
	var InspectorControls = blockEditor.InspectorControls;
	var useBlockProps = blockEditor.useBlockProps || function () { return {}; };

	var components = wp.components || {};
	var PanelBody = components.PanelBody;
	var TextControl = components.TextControl;
	var Placeholder = components.Placeholder;

	var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

	// Attribute shape as of v1.0.0 — unchanged by the dynamic-render
	// migration, so the deprecation only restates the old save output.
	var V1_ATTRIBUTES = {
		screen_id: { type: 'string', default: '' },
		width: { type: 'string', default: '100%' },
		height: { type: 'string', default: '400px' }
	};

	function saveProps() {
		return (wp.blockEditor && wp.blockEditor.useBlockProps && wp.blockEditor.useBlockProps.save)
			? wp.blockEditor.useBlockProps.save()
			: {};
	}

	registerBlockType('vewport/player', {
		edit: function (props) {
			var attributes = props.attributes || {};
			var setAttributes = props.setAttributes || function () {};

			var screenId = attributes.screen_id || '';
			var width = attributes.width || '100%';
			var height = attributes.height || '400px';

			var isValid = screenId && UUID_RE.test(screenId);
			var statusText = !screenId
				? __('No screen selected. Paste a screen ID in the sidebar.', 'vewport')
				: isValid
					? __('Screen preview will appear on the published page.', 'vewport')
					: __('That does not look like a valid screen ID (UUID expected).', 'vewport');

			var inspector = InspectorControls ? el(
				InspectorControls,
				{ key: 'inspector' },
				PanelBody ? el(
					PanelBody,
					{ title: __('Screen', 'vewport'), initialOpen: true },
					TextControl ? el(TextControl, {
						label: __('Screen ID', 'vewport'),
						value: screenId,
						onChange: function (v) { setAttributes({ screen_id: v }); },
						help: __('UUID from the Screens page of the Vewport portal.', 'vewport')
					}) : null,
					TextControl ? el(TextControl, {
						label: __('Width', 'vewport'),
						value: width,
						onChange: function (v) { setAttributes({ width: v || '100%' }); },
						help: __('CSS length, e.g. 100% or 640px.', 'vewport')
					}) : null,
					TextControl ? el(TextControl, {
						label: __('Height', 'vewport'),
						value: height,
						onChange: function (v) { setAttributes({ height: v || '400px' }); },
						help: __('CSS length, e.g. 400px.', 'vewport')
					}) : null
				) : null
			) : null;

			var body = Placeholder ? el(
				Placeholder,
				{
					icon: 'desktop',
					label: __('Vewport Player', 'vewport'),
					instructions: statusText
				}
			) : el('div', { className: 'vewport-player-placeholder' }, statusText);

			var blockProps = useBlockProps();

			return el(
				Fragment,
				null,
				inspector,
				el('div', blockProps, body)
			);
		},
		// Dynamic block: PHP renders the iframe, so nothing is written into
		// post content beyond the attributes in the block comment. This is
		// what lets the site's Portal URL setting be honoured at render time
		// instead of being frozen at save time.
		save: function () {
			return null;
		},
		deprecated: [
			{
				attributes: V1_ATTRIBUTES,
				// v1.0.0 save-side render. Kept verbatim (portal host
				// included — `window.vewportBlockConfig` was never defined,
				// so every stored block used this fallback) so blocks saved
				// by that version still parse as valid and migrate silently.
				save: function (props) {
					var attributes = props.attributes || {};
					var screenId = attributes.screen_id || '';
					var width = attributes.width || '100%';
					var height = attributes.height || '400px';

					if (!screenId || !UUID_RE.test(screenId)) {
						return null;
					}

					var src = 'https://app.vewport.com/player?screen_id=' + encodeURIComponent(screenId) + '&embed=1';

					return el(
						'div',
						saveProps(),
						el('iframe', {
							src: src,
							width: width,
							height: height,
							style: { border: 0, maxWidth: '100%' },
							loading: 'lazy',
							allowFullScreen: true,
							title: 'Vewport player embed'
						})
					);
				}
			}
		]
	});
})(window.wp);
