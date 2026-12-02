/**
 * Vewport Player block — editor source.
 *
 * NOTE: `build/index.js` is the file actually loaded by WordPress. It is a
 * hand-written vanilla build that talks to the WordPress browser globals
 * (`window.wp.*`) so the plugin can ship without a Node build step. This
 * source file mirrors the same logic in a readable ES module form and is
 * kept for reference / future migration to `@wordpress/scripts`. Keep the
 * two in lockstep — there is no toolchain that regenerates one from the other.
 *
 * The block is DYNAMIC: `save` returns null and PHP renders the iframe
 * (`includes/class-vewport-block.php`). The previous save-side render baked
 * the portal URL into `post_content`, which meant a site that configured its
 * own Portal URL kept serving `https://app.vewport.com` forever. The old
 * markup is declared in `deprecated` below so existing posts keep validating
 * in the editor; on the front end they are already rendered by PHP.
 */
import { registerBlockType } from '@wordpress/blocks';
import { InspectorControls, useBlockProps } from '@wordpress/block-editor';
import { PanelBody, Placeholder, TextControl } from '@wordpress/components';
import { __ } from '@wordpress/i18n';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Attribute shape as of v1.0.0 — unchanged by the dynamic-render migration,
 * so the deprecation only has to restate the old `save` output.
 */
const V1_ATTRIBUTES = {
	screen_id: { type: 'string', default: '' },
	width: { type: 'string', default: '100%' },
	height: { type: 'string', default: '400px' },
};

registerBlockType('vewport/player', {
	edit({ attributes, setAttributes }) {
		const { screen_id: screenId = '', width = '100%', height = '400px' } = attributes;
		const isValid = screenId && UUID_RE.test(screenId);
		const statusText = !screenId
			? __('No screen selected. Paste a screen ID in the sidebar.', 'vewport')
			: isValid
				? __('Screen preview will appear on the published page.', 'vewport')
				: __('That does not look like a valid screen ID (UUID expected).', 'vewport');
		const blockProps = useBlockProps();
		return (
			<>
				<InspectorControls>
					<PanelBody title={__('Screen', 'vewport')} initialOpen>
						<TextControl
							label={__('Screen ID', 'vewport')}
							value={screenId}
							onChange={(v) => setAttributes({ screen_id: v })}
							help={__('UUID from the Screens page of the Vewport portal.', 'vewport')}
						/>
						<TextControl
							label={__('Width', 'vewport')}
							value={width}
							onChange={(v) => setAttributes({ width: v || '100%' })}
							help={__('CSS length, e.g. 100% or 640px.', 'vewport')}
						/>
						<TextControl
							label={__('Height', 'vewport')}
							value={height}
							onChange={(v) => setAttributes({ height: v || '400px' })}
							help={__('CSS length, e.g. 400px.', 'vewport')}
						/>
					</PanelBody>
				</InspectorControls>
				<div {...blockProps}>
					<Placeholder
						icon="desktop"
						label={__('Vewport Player', 'vewport')}
						instructions={statusText}
					/>
				</div>
			</>
		);
	},
	// Dynamic block: the server owns the markup, so nothing is written into
	// post content beyond the attributes in the block comment.
	save() {
		return null;
	},
	deprecated: [
		{
			attributes: V1_ATTRIBUTES,
			// v1.0.0 save-side render. Kept verbatim (portal host included)
			// so blocks stored by that version still parse as valid and are
			// migrated silently to the dynamic form on the next save.
			save({ attributes }) {
				const { screen_id: screenId = '', width = '100%', height = '400px' } = attributes;
				if (!screenId || !UUID_RE.test(screenId)) {
					return null;
				}
				const src = `https://app.vewport.com/player?screen_id=${encodeURIComponent(screenId)}&embed=1`;
				const blockProps = useBlockProps.save();
				return (
					<div {...blockProps}>
						<iframe
							src={src}
							width={width}
							height={height}
							style={{ border: 0, maxWidth: '100%' }}
							loading="lazy"
							allowFullScreen
							title="Vewport player embed"
						/>
					</div>
				);
			},
		},
	],
});
