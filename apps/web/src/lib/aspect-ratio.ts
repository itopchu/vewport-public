/**
 * Reduce a pixel resolution to its `W:H` aspect label (`1920x1080` → `16:9`).
 *
 * Lives in `lib/` rather than beside either consumer because it is read from
 * two different route segments: the screen Overview page renders it as the
 * display aspect row, and the Display settings card renders it in the live
 * aspect hint under the resolution inputs.
 */
export function aspectLabel(w: number, h: number): string {
  if (!w || !h) return '—';
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(w, h);
  return `${w / d}:${h / d}`;
}
