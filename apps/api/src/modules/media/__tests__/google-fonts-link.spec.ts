import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildGoogleFontsHref } from '@vewport/shared-types';

/**
 * ADR 179 — the two hand-synced Google Fonts `<link>`s (the player's static
 * `apps/player/index.html` and the web app's `apps/web/src/app/layout.tsx`) MUST
 * both derive from {@link buildGoogleFontsHref} so they can never drift from the
 * shared font catalogue (`packages/shared-types/src/fonts.ts`). This guards
 * exactly that contract.
 */
const REPO_ROOT = join(__dirname, '..', '..', '..', '..', '..', '..');

describe('Google Fonts links stay in lockstep with buildGoogleFontsHref()', () => {
  it("player index.html embeds the EXACT buildGoogleFontsHref() URL", () => {
    const html = readFileSync(
      join(REPO_ROOT, 'apps', 'player', 'index.html'),
      'utf8',
    );
    const expected = buildGoogleFontsHref();
    // The static HTML cannot call the helper, so it carries the generated URL
    // verbatim — assert it is present byte-for-byte.
    expect(html).toContain(expected);
  });

  it('web layout.tsx generates its href FROM buildGoogleFontsHref() (drift-proof)', () => {
    const tsx = readFileSync(
      join(REPO_ROOT, 'apps', 'web', 'src', 'app', 'layout.tsx'),
      'utf8',
    );
    // The web layout is a component, so it calls the helper directly rather than
    // hardcoding — assert the import + the call, and that no stale literal
    // Google Fonts css2 URL was left behind.
    expect(tsx).toContain('buildGoogleFontsHref');
    expect(tsx).toContain('href={buildGoogleFontsHref()}');
    expect(tsx).not.toContain('fonts.googleapis.com/css2');
  });

  it('the generated URL never over-requests a weight a face lacks (limited axes present)', () => {
    const href = buildGoogleFontsHref();
    // Bebas Neue / Anton / Pacifico publish only weight 400 — a broader request
    // 400s the whole CSS2 response, so the per-family axis must be exactly 400.
    expect(href).toContain('Bebas+Neue:wght@400&');
    expect(href).toContain('Anton:wght@400&');
    expect(href).toContain('Pacifico:wght@400&');
    // Space Grotesk has no 100/200/800/900.
    expect(href).toContain('Space+Grotesk:wght@300;400;500;600;700&');
  });
});
