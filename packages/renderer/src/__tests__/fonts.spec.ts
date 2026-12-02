import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TEXT_FONT_STACK,
  DESIGNER_FONT_GROUPS,
  FONT_FAMILIES,
  FONT_GOOGLE_FAMILIES,
  FONT_LOAD_FAMILIES,
  buildGoogleFontsHref,
  type FontGroup,
} from '@vewport/shared-types';
import {
  __resetFontsReadyForTests,
  ensureFontsReady,
  registerOrgFonts,
} from '../fonts';

describe('shared FONT_FAMILIES set', () => {
  it('exposes a non-empty, unique-valued curated set', () => {
    expect(FONT_FAMILIES.length).toBeGreaterThan(0);
    const values = FONT_FAMILIES.map((f) => f.value);
    expect(new Set(values).size).toBe(values.length);
  });

  it('offers the multi-script faces the slice requires (Noto Sans + Arabic)', () => {
    const labels = FONT_FAMILIES.map((f) => f.label);
    expect(labels.some((l) => l.includes('Noto Sans (multi-script)'))).toBe(true);
    expect(labels.some((l) => l.includes('Noto Sans Arabic'))).toBe(true);
    // Arabic face is loaded as a real web font.
    const arabic = FONT_FAMILIES.find((f) => f.label === 'Noto Sans Arabic');
    expect(arabic?.googleFamily).toBe('Noto Sans Arabic');
  });

  it('keeps the legacy Latin faces (Inter / Space Grotesk / JetBrains Mono)', () => {
    const families = FONT_FAMILIES.map((f) => f.googleFamily);
    expect(families).toContain('Inter');
    expect(families).toContain('Space Grotesk');
    expect(families).toContain('JetBrains Mono');
  });

  it('every option falls back through the script-covering Noto faces', () => {
    // The load-bearing invariant: every non-mono content font MUST keep the
    // already-loaded Arabic-covering Noto face in its fallback tail — Arabic is
    // the one script with no guaranteed system font on a minimal kiosk, so
    // without it Arabic text tofus. (Latin/Cyrillic/Greek degrade fine through
    // the primary + the generic serif/sans-serif tail.) Mono is exempt.
    for (const opt of FONT_FAMILIES) {
      if (opt.group === 'mono') {
        expect(opt.value).toMatch(/monospace$/);
        continue;
      }
      expect(opt.value).toContain("'Noto Sans Arabic'");
    }
  });

  it('the default stack matches the first picker option and covers Arabic', () => {
    expect(DEFAULT_TEXT_FONT_STACK).toContain("'Noto Sans Arabic'");
    // The default is exactly the primary Inter option value (single source).
    expect(FONT_FAMILIES[0].value).toBe(DEFAULT_TEXT_FONT_STACK);
  });

  it('FONT_GOOGLE_FAMILIES is the de-duplicated set of web-font families', () => {
    expect(new Set(FONT_GOOGLE_FAMILIES).size).toBe(FONT_GOOGLE_FAMILIES.length);
    // System faces (Arial, Georgia, …) are never fetched.
    expect(FONT_GOOGLE_FAMILIES).not.toContain('Arial');
    expect(FONT_GOOGLE_FAMILIES).not.toContain('Georgia');
    // FONT_LOAD_FAMILIES is the same probe set.
    expect(FONT_LOAD_FAMILIES).toEqual(FONT_GOOGLE_FAMILIES);
  });

  it('every picker group has at least one option', () => {
    for (const g of DESIGNER_FONT_GROUPS) {
      const group: FontGroup = g.group;
      expect(FONT_FAMILIES.some((f) => f.group === group)).toBe(true);
      expect(g.i18nKey).toMatch(/^designer\.text\.fontGroup\./);
    }
  });

  it('builds a stable Google Fonts CSS2 url with + escaping and weights', () => {
    const href = buildGoogleFontsHref(['Noto Sans Arabic', 'Inter']);
    expect(href).toContain('family=Noto+Sans+Arabic:wght@');
    expect(href).toContain('family=Inter:wght@');
    expect(href).toContain('display=swap');
    expect(href.startsWith('https://fonts.googleapis.com/css2?')).toBe(true);
  });
});

describe('ensureFontsReady', () => {
  afterEach(() => {
    __resetFontsReadyForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('resolves immediately when document.fonts is unavailable', async () => {
    const original = (document as Document & { fonts?: unknown }).fonts;
    // Simulate an environment with no CSS Font Loading API.
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: undefined,
    });
    await expect(ensureFontsReady([], 50)).resolves.toBeUndefined();
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: original,
    });
  });

  it('loads each requested family then awaits fonts.ready', async () => {
    const load = vi.fn().mockResolvedValue([]);
    const fakeFonts = { ready: Promise.resolve(), load };
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: fakeFonts,
    });

    await ensureFontsReady(['Noto Sans', 'Noto Sans Arabic'], 1000);

    expect(load).toHaveBeenCalledTimes(2);
    // Space-containing families are quoted in the shorthand.
    expect(load).toHaveBeenCalledWith("400 16px 'Noto Sans'");
    expect(load).toHaveBeenCalledWith("400 16px 'Noto Sans Arabic'");
  });

  it('never rejects when a family fails to load (resolves via fonts.ready)', async () => {
    const load = vi.fn().mockRejectedValue(new Error('offline'));
    const fakeFonts = { ready: Promise.resolve(), load };
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: fakeFonts,
    });
    await expect(ensureFontsReady(['Noto Sans'], 1000)).resolves.toBeUndefined();
  });

  it('resolves on timeout when fonts.ready never settles (offline kiosk)', async () => {
    vi.useFakeTimers();
    const load = vi.fn().mockReturnValue(new Promise(() => {}));
    const fakeFonts = { ready: new Promise(() => {}), load };
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: fakeFonts,
    });
    const p = ensureFontsReady(['Noto Sans'], 1500);
    let resolved = false;
    void p.then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(1500);
    await Promise.resolve();
    expect(resolved).toBe(true);
    vi.useRealTimers();
  });

  it('memoises PER font-set — same family list reuses the promise', async () => {
    const load = vi.fn().mockResolvedValue([]);
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve(), load },
    });
    const a = ensureFontsReady(['Noto Sans'], 1000);
    const b = ensureFontsReady(['Noto Sans'], 1000);
    expect(a).toBe(b);
    await a;
    // Second call reused the memo: the one family was probed exactly once.
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('re-keys per font-set — a DIFFERENT family list is probed afresh', async () => {
    const load = vi.fn().mockResolvedValue([]);
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve(), load },
    });
    const a = ensureFontsReady(['Noto Sans'], 1000);
    const b = ensureFontsReady(['Noto Sans Arabic'], 1000);
    // Distinct sets → distinct memo entries → both are awaited.
    expect(a).not.toBe(b);
    await Promise.all([a, b]);
    expect(load).toHaveBeenCalledWith("400 16px 'Noto Sans'");
    expect(load).toHaveBeenCalledWith("400 16px 'Noto Sans Arabic'");
  });

  it('awaits a newly-registered org family (ADR 179 re-key)', async () => {
    const load = vi.fn().mockResolvedValue([]);
    const add = vi.fn();
    const faceLoad = vi.fn().mockResolvedValue({});
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve(), load, add },
    });
    // Minimal FontFace shim: records construction + resolves load().
    const FontFaceMock = vi
      .fn()
      .mockImplementation(function () { return { load: faceLoad }; });
    vi.stubGlobal('FontFace', FontFaceMock);

    // Prime the curated set — resolves without ever probing the org face.
    await ensureFontsReady(['Inter'], 1000);
    expect(load).not.toHaveBeenCalledWith("400 16px 'Acme Brand'");

    // Register an org face; a later ensureFontsReady MUST now await it even
    // when called with the SAME curated argument (the org family widens the
    // effective probe set and invalidates the prior memo).
    await registerOrgFonts([
      { family: 'Acme Brand', url: 'https://cdn.example/m/tok/acme.woff2' },
    ]);
    expect(FontFaceMock).toHaveBeenCalledWith(
      'Acme Brand',
      'url("https://cdn.example/m/tok/acme.woff2")',
      { display: 'swap' },
    );
    expect(add).toHaveBeenCalledTimes(1);

    await ensureFontsReady(['Inter'], 1000);
    expect(load).toHaveBeenCalledWith("400 16px 'Acme Brand'");
  });

  it('awaits an IN-FLIGHT org registration (cold first paint) before resolving', async () => {
    // Reproduces the player cold-paint race: start() fires registerOrgFonts
    // fire-and-forget then paints. ensureFontsReady must wait for the face to be
    // ADDED (not just probe a not-yet-added face and resolve early → FOUT-swap).
    const load = vi.fn().mockResolvedValue(undefined);
    const add = vi.fn();
    let resolveFace: (v: unknown) => void = () => undefined;
    const faceLoad = vi
      .fn()
      .mockImplementation(() => new Promise((r) => {
        resolveFace = r;
      }));
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve(), load, add },
    });
    vi.stubGlobal('FontFace', vi.fn().mockImplementation(function () { return { load: faceLoad }; }));

    // Fire-and-forget (NOT awaited), then gate a first paint immediately.
    void registerOrgFonts([
      { family: 'Acme Brand', url: 'https://cdn.example/m/tok/a.woff2' },
    ]);
    let settled = false;
    const ready = ensureFontsReady(['Inter'], 5000).then(() => {
      settled = true;
    });
    await new Promise((r) => setTimeout(r, 0));
    // Still waiting on the in-flight face — the fix's whole point.
    expect(settled).toBe(false);
    expect(add).not.toHaveBeenCalled();

    resolveFace({}); // the font finishes downloading → set.add(loaded) runs
    await ready;
    expect(add).toHaveBeenCalledTimes(1); // added BEFORE ensureFontsReady resolved
    expect(settled).toBe(true);
  });
});
