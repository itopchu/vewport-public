/**
 * EditorToolbarDivider — the thin vertical separator between groups in
 * a canvas-editor toolbar. One shared definition so the designer,
 * composition and video-wall toolbars all use the identical rule.
 */
export function EditorToolbarDivider(): JSX.Element {
  return <div aria-hidden className="mx-1 h-6 w-px shrink-0 bg-border" />;
}
