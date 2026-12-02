import { WidgetBundlePreparationService } from '../services/widget-bundle-preparation.service';
import { goodManifest } from './widget-bundle.fixture';
import { parse } from 'node-html-parser';

function setup(overrides: Record<string, number> = {}) {
  const values: Record<string, number> = {
    WIDGET_BUNDLE_PREPARE_CONCURRENCY: 2, WIDGET_BUNDLE_PREPARE_TIMEOUT_MS: 5000,
    WIDGET_BUNDLE_MAX_ENTRY_BYTES: 512 * 1024, WIDGET_BUNDLE_MAX_PREPARED_BYTES: 15 * 1024 * 1024,
    WIDGET_BUNDLE_MAX_PREPARE_REFERENCES: 1000, ...overrides,
  };
  const config = { get: (key: string) => values[key] } as unknown as ConstructorParameters<typeof WidgetBundlePreparationService>[0];
  return new WidgetBundlePreparationService(config);
}
function files(html: string, assets: Record<string, string | Buffer> = {}) {
  return Object.entries({ 'index.html': html, ...assets }).map(([path, data]) => ({ path, data: Buffer.isBuffer(data) ? data : Buffer.from(data) }));
}
const preparedHtml = (result: Awaited<ReturnType<WidgetBundlePreparationService['prepare']>>) => result.entries.find((entry) => entry.path === '__vewport__/entry-v1.html')!.data.toString('utf8');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9BkAAAAASUVORK5CYII=', 'base64');

describe('WidgetBundlePreparationService closed static package', () => {
  it('keeps customer markup in an encoded child and reserves the runtime before base64 allocation', async () => {
    const result = await setup().prepare(files('<script>window.label="customer-only";</script><p>café</p>'), goodManifest);
    const runtime = result.entries.find(entry => entry.path === result.entryPath)!.data.toString();
    expect(runtime).toContain('frame-src blob:');
    expect(runtime).not.toContain('customer-only');
    expect(runtime).toContain(Buffer.from(preparedHtml(result)).toString('base64'));
    const encode = jest.spyOn(Buffer.prototype, 'toString');
    try {
      await expect(setup({ WIDGET_BUNDLE_MAX_PREPARED_BYTES: 1000 }).prepare(files('<p>small</p>'), goodManifest)).rejects.toThrow(/isolation runtime/);
      expect(encode.mock.calls.some(args => args[0] === 'base64')).toBe(false);
    } finally { encode.mockRestore(); }
  });

  it.each(['sandboxed', 'declarative'] as const)('rejects customer runtime namespace forgery in %s mode', async mode => {
    await expect(setup().prepare(files('<p>customer</p>', { '__vewport__/isolated-v1.html': 'forgery' }), { ...goodManifest, mode })).rejects.toMatchObject({ status: 400 });
  });

  it('prepares local module graphs, CSS imports/images/fonts while retaining originals', async () => {
    const entries = files('<html><head><link rel="stylesheet" href="css/main.css"></head><body><img src="img/dot.png"><script type="module" src="js/main.js"></script></body></html>', {
      'js/main.js': 'import {title} from "./title.js"; document.title=title;', 'js/title.js': 'export const title="Café";',
      'css/main.css': '@import "./theme.css"; body{background-image:url(../img/dot.png)}',
      'css/theme.css': '@font-face{font-family:test;src:url(../fonts/font.woff2)} body{color:rgb(1,2,3)}',
      'img/dot.png': png, 'fonts/font.woff2': Buffer.from('test-font'),
    });
    const result = await setup().prepare(entries, goodManifest);
    expect(result.entries.slice(0, entries.length)).toEqual(entries);
    expect(result.entryPath).toBe('__vewport__/isolated-v1.html');
    const html = preparedHtml(result);
    expect(html).toContain('data:image/png'); expect(html).toContain('data:font/woff2');
    expect(html).toContain('Café'); expect(html).not.toMatch(/(?:src|href)="(?:css|js|img)\//);
    expect(html).toContain("connect-src 'none'"); expect(html).not.toContain('@import');
  });

  it('preserves classic script order and global declarations', async () => {
    const result = await setup().prepare(files('<script src="one.js"></script><script src="two.js"></script>', {
      'one.js': 'const sharedTitle="first";', 'two.js': 'window.result=sharedTitle;',
    }), goodManifest);
    const scripts = parse(preparedHtml(result)).querySelectorAll('script');
    expect(scripts).toHaveLength(2);
    expect(scripts[0].rawText).toMatch(/const sharedTitle/);
    expect(scripts[1].rawText).toMatch(/window.result\s*=\s*sharedTitle/);
  });

  it('serializes JavaScript and CSS closing-tag strings without introducing HTML nodes', async () => {
    const result = await setup().prepare(files('<link rel="stylesheet" href="main.css"><script src="main.js"></script>', {
      'main.js': 'window.closeText="</script><img src=x>";',
      'main.css': 'body::after{content:"</style><img src=x>"}',
    }), goodManifest);
    const root = parse(preparedHtml(result));
    expect(root.querySelectorAll('img')).toHaveLength(0);
    expect(root.querySelectorAll('script')).toHaveLength(1);
    expect(root.querySelectorAll('style')).toHaveLength(1);
  });

  it('resolves nested HTML-relative inline CSS assets with standard CSS parsing', async () => {
    const entries = files('unused', { 'pages/view.html': '<div style="background:url(../img/dot.png);color:red">Hi</div>', 'img/dot.png': png });
    const result = await setup().prepare(entries, { ...goodManifest, entry: 'pages/view.html' });
    expect(parse(preparedHtml(result)).querySelector('div')?.getAttribute('style')).toContain('data:image/png');
  });

  it.each([
    ['remote script', '<script src="https://example.invalid/app.js"></script>', {}],
    ['absolute path', '<script src="/app.js"></script>', {}],
    ['escaping path', '<script src="../app.js"></script>', {}],
    ['encoded escape', '<img src="%2e%2e%2fsecret.png">', {}],
    ['missing image', '<img src="missing.png">', {}],
    ['bare npm import', '<script type="module" src="app.js"></script>', { 'app.js': 'import React from "react";' }],
    ['remote CSS import', '<link rel="stylesheet" href="main.css">', { 'main.css': '@import "https://example.invalid/main.css";' }],
    ['dynamic module import', '<script type="module" src="app.js"></script>', { 'app.js': 'import("./other.js");', 'other.js': 'export const x=1;' }],
    ['require', '<script type="module" src="app.js"></script>', { 'app.js': 'require("./other.js")', 'other.js': 'module.exports=1;' }],
    ['classic import', '<script src="app.js"></script>', { 'app.js': 'import "./other.js";', 'other.js': 'export const x=1;' }],
    ['defer semantics', '<script src="app.js" defer></script>', { 'app.js': 'window.x=1' }],
    ['multiple module roots', '<script type="module">window.x=1</script><script type="module">window.x=2</script>', {}],
    ['reserved namespace', '<p>hi</p>', { '__vewport__/entry-v1.html': 'collision' }],
    ['base tag', '<base href="https://example.invalid/"><p>hi</p>', {}],
  ] as const)('rejects %s without fetching or executing dependencies', async (_name, html, assets) => {
    await expect(setup().prepare(files(html, assets), goodManifest)).rejects.toMatchObject({ status: 400 });
  });

  it('bounds entry and prepared output using tiny configured limits', async () => {
    await expect(setup({ WIDGET_BUNDLE_MAX_ENTRY_BYTES: 3 }).prepare(files('<p>long</p>'), goodManifest)).rejects.toMatchObject({ status: 413 });
    await expect(setup({ WIDGET_BUNDLE_MAX_PREPARED_BYTES: 120 }).prepare(files('<img src="dot.png">', { 'dot.png': png }), goodManifest)).rejects.toMatchObject({ status: 413 });
  });

  it('bounds repeated references rather than unbounded inlining', async () => {
    await expect(setup({ WIDGET_BUNDLE_MAX_PREPARE_REFERENCES: 1 }).prepare(files('<img src="dot.png"><img src="dot.png">', { 'dot.png': png }), goodManifest)).rejects.toThrow(/limit/);
  });

  it('rejects CSS asset amplification before the compiler assembles data URLs', async () => {
    const service = setup({ WIDGET_BUNDLE_MAX_PREPARED_BYTES: 900 });
    const entries = files('<link rel="stylesheet" href="main.css">', {
      'main.css': 'a{background:url(dot.png)}b{background:url(dot.png)}c{background:url(dot.png)}',
      'dot.png': Buffer.alloc(220, 1),
    });
    await expect(service.prepare(entries, goodManifest)).rejects.toThrow(/expansion budget/);
  });

  it('normalizes mixed-case CSS imports before compilation', async () => {
    const result = await setup().prepare(files('<link rel="stylesheet" href="main.css">', {
      'main.css': '@IMPORT "theme.css";', 'theme.css': 'body{color:red}',
    }), goodManifest);
    expect(preparedHtml(result)).not.toMatch(/@import/i);
    expect(preparedHtml(result)).toContain('color:red');
  });

  it.each(['linked', 'nested-import', 'style-element', 'style-attribute', 'module-import'] as const)(
    'ignores untrusted previous source maps in %s CSS while preserving its declarations', async mode => {
      // Invalid map JSON would fail if any parser adopts the customer annotation.
      const marker = 'VEWPORT_SYNTHETIC_MAP_ONLY';
      const annotation = '/*# sourceMappingURL=data:application/json;base64,' + Buffer.from(marker).toString('base64') + ' */';
      const css = 'body{color:rgb(1,2,3)}' + annotation;
      const assets: Record<string, string> = {};
      let html: string;
      if (mode === 'linked') {
        html = '<link rel="stylesheet" href="main.css">'; assets['main.css'] = css;
      } else if (mode === 'nested-import') {
        html = '<link rel="stylesheet" href="main.css">'; assets['main.css'] = '@import "theme.css";'; assets['theme.css'] = css;
      } else if (mode === 'style-element') html = '<style>' + css + '</style>';
      else if (mode === 'style-attribute') html = '<div style="color:rgb(1,2,3);' + annotation + '">Content</div>';
      else {
        html = '<script type="module" src="app.js"></script>';
        assets['app.js'] = 'import "./main.css"; window.title="Synthetic";'; assets['main.css'] = css;
      }
      const result = await setup().prepare(files(html, assets), goodManifest);
      const prepared = preparedHtml(result);
      expect(result.entries.slice(0, Object.keys(assets).length + 1)).toEqual(files(html, assets));
      expect(prepared).toMatch(/color:(?:rgb\(1,2,3\)|#010203)/);
      expect(prepared).not.toContain(marker);
      expect(prepared).not.toContain('sourceMappingURL');
    },
  );

  it('applies expansion reservations to repeated mixed-case CSS imports and rejects escaped keywords', async () => {
    const service = setup({ WIDGET_BUNDLE_MAX_PREPARED_BYTES: 900 });
    const entries = files('<link rel="stylesheet" href="main.css">', {
      'main.css': '@IMPORT "theme.css";@Import "theme.css";',
      'theme.css': 'a{background:url(dot.png)}', 'dot.png': Buffer.alloc(220, 1),
    });
    await expect(service.prepare(entries, goodManifest)).rejects.toThrow(/expansion budget/);
    await expect(setup().prepare(files('<link rel="stylesheet" href="main.css">', {
      'main.css': '@\\69mport "theme.css";', 'theme.css': 'body{color:red}',
    }), goodManifest)).rejects.toThrow(/CSS|normalized/);
  });

  it('preflights repeated module asset identities with distinct fragments', async () => {
    const service = setup({ WIDGET_BUNDLE_MAX_PREPARED_BYTES: 900 });
    const entries = files('<script type="module" src="main.js"></script>', {
      'main.js': 'import a from "./dot.png#a";import b from "./dot.png#b";import c from "./dot.png#c";console.log(a,b,c);',
      'dot.png': Buffer.alloc(220, 1),
    });
    await expect(service.prepare(entries, goodManifest)).rejects.toThrow(/expansion budget/);
  });

  it('rejects excess concurrent preparation and releases the slot afterward', async () => {
    const service = setup({ WIDGET_BUNDLE_PREPARE_CONCURRENCY: 1 });
    const entries = files('<script src="app.js"></script>', { 'app.js': 'window.x=1;' });
    const first = service.prepare(entries, goodManifest);
    await expect(service.prepare(entries, goodManifest)).rejects.toMatchObject({ status: 429 });
    await first;
    await expect(service.prepare(entries, goodManifest)).resolves.toBeDefined();
  });

  it('honors an already-aborted preparation deadline and frees its slot', async () => {
    const spy = jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort());
    const service = setup();
    try { await expect(service.prepare(files('<p>test</p>'), goodManifest)).rejects.toMatchObject({ status: 503 }); }
    finally { spy.mockRestore(); }
    await expect(service.prepare(files('<p>test</p>'), goodManifest)).resolves.toBeDefined();
  });

  it('rejects reserved generated paths even for declarative bundles', async () => {
    await expect(setup().prepare(files('unused', { '__vewport__/entry-v1.html': 'untrusted' }), { ...goodManifest, mode: 'declarative' })).rejects.toMatchObject({ status: 400 });
  });

  it('reports CSS syntax without exposing the host working directory', async () => {
    const result = setup().prepare(files('<link rel="stylesheet" href="main.css">', { 'main.css': 'a{color:' }), goodManifest);
    await expect(result).rejects.toThrow(/Invalid widget CSS in main.css/);
    await expect(result).rejects.not.toThrow(/[A-Z]:\\|claude|node_modules/);
  });
});
