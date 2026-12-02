import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { posix } from 'node:path';
import { context, type Loader, type Plugin } from 'esbuild';
import { parse, TextNode, type HTMLElement } from 'node-html-parser';
import postcss, { CssSyntaxError } from 'postcss';
import valueParser from 'postcss-value-parser';
import { WIDGET_PLUGIN_NO_EGRESS_CSP, WIDGET_PLUGIN_RUNTIME_ENTRY, type WidgetPluginManifest } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { bundleAssetContentType } from '../util/widget-plugin-manifest';
import { buildWidgetPluginRuntime } from '../util/widget-plugin-runtime';

interface BundleEntry { path: string; data: Buffer }
interface PreparedBundle { entries: BundleEntry[]; entryPath: string }
const PREPARED_ENTRY = '__vewport__/entry-v1.html';
const RUNTIME_OVERHEAD_BYTES = buildWidgetPluginRuntime(Buffer.alloc(0)).length;

/** Closed static distribution preparation: no customer code executes and no resolver falls through to disk/network. */
@Injectable()
export class WidgetBundlePreparationService {
  private readonly logger = new Logger(WidgetBundlePreparationService.name);
  private running = 0;

  constructor(private readonly config: ConfigService<EnvConfig, true>) {}

  async prepare(entries: BundleEntry[], manifest: WidgetPluginManifest): Promise<PreparedBundle> {
    if (new Set(entries.map((entry) => entry.path)).size !== entries.length || entries.some((entry) => entry.path.startsWith('__vewport__/'))) {
      throw new BadRequestException('Duplicate or reserved __vewport__/ bundle path');
    }
    if (manifest.mode === 'declarative') return { entries, entryPath: manifest.entry };
    if (this.running >= this.config.get('WIDGET_BUNDLE_PREPARE_CONCURRENCY', { infer: true })) {
      throw new HttpException('Widget preparation is busy; retry shortly', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.running++;
    const signal = AbortSignal.timeout(this.config.get('WIDGET_BUNDLE_PREPARE_TIMEOUT_MS', { infer: true }));
    try {
      return await this.prepareStatic(entries, manifest, signal);
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Widget preparation failed', err.stack);
      throw new ServiceUnavailableException('Widget preparation is unavailable; no files were installed');
    } finally { this.running--; }
  }

  private async prepareStatic(entries: BundleEntry[], manifest: WidgetPluginManifest, signal: AbortSignal): Promise<PreparedBundle> {
    const files = new Map(entries.map((entry) => [entry.path, entry.data]));
    const entry = files.get(manifest.entry);
    if (!entry) throw new BadRequestException('Widget entry is missing');
    if (entry.length > this.config.get('WIDGET_BUNDLE_MAX_ENTRY_BYTES', { infer: true })) {
      throw new PayloadTooLargeException('Widget HTML entry is too large; keep assets in separate local files');
    }
    const maxBytes = this.config.get('WIDGET_BUNDLE_MAX_PREPARED_BYTES', { infer: true });
    const maxReferences = this.config.get('WIDGET_BUNDLE_MAX_PREPARE_REFERENCES', { infer: true });
    let generated = entry.length;
    let references = 0;
    const check = (): void => {
      if (signal.aborted) throw new ServiceUnavailableException('Widget preparation timed out; no files were installed');
      if (++references > maxReferences) throw new PayloadTooLargeException('Widget dependency/reference limit exceeded');
    };
    const budget = (value: string): string => {
      generated += Buffer.byteLength(value);
      if (generated > maxBytes) throw new PayloadTooLargeException('Prepared widget exceeds its byte limit; reduce repeated or large assets');
      return value;
    };
    const local = (from: string, ref: string): { path: string; suffix: string } => {
      check();
      const split = ref.search(/[?#]/);
      const raw = split < 0 ? ref : ref.slice(0, split);
      let decoded: string;
      try { decoded = decodeURIComponent(raw); } catch { throw new BadRequestException('Invalid encoded widget asset path'); }
      if (!decoded || /^[a-z][a-z\d+.-]*:/i.test(decoded) || decoded.startsWith('/') || decoded.includes('\\') || /\p{Cc}/u.test(decoded)) {
        throw new BadRequestException('Widget dependencies must be local ZIP paths: ' + ref.slice(0, 160));
      }
      const path = posix.normalize(posix.join(posix.dirname(from), decoded));
      if (path === '..' || path.startsWith('../') || !files.has(path)) {
        throw new BadRequestException('Missing or escaping widget asset: ' + ref.slice(0, 160));
      }
      return { path, suffix: split < 0 ? '' : ref.slice(split).replace(/^\?[^#]*/, '') };
    };
    const text = (data: Buffer): string => {
      try { return new TextDecoder('utf-8', { fatal: true }).decode(data); }
      catch { throw new BadRequestException('Widget HTML, JavaScript and CSS must use UTF-8'); }
    };
    const dataUrl = (from: string, ref: string, reserve?: (bytes: number) => void): string => {
      if (ref.startsWith('data:') || ref.startsWith('#')) return ref;
      const resolved = local(from, ref);
      const bytes = files.get(resolved.path)!;
      const mime = bundleAssetContentType(resolved.path);
      if (!mime.startsWith('image/') && !mime.startsWith('font/')) throw new BadRequestException('Only images/fonts can be embedded as passive widget assets');
      // Check the encoded footprint before allocating it.
      const size = 4 * Math.ceil(bytes.length / 3) + mime.length + 32;
      if (!reserve && generated + size > maxBytes) {
        throw new PayloadTooLargeException('Prepared widget asset exceeds the byte limit');
      }
      if (reserve) reserve(size);
      const result = 'data:' + mime + ';base64,' + bytes.toString('base64') + resolved.suffix;
      return reserve ? result : budget(result);
    };
    // Expand CSS assets in a standard AST BEFORE handing CSS to the compiler.
    // A compiler dataurl loader would otherwise amplify repeated large URLs
    // before the final output cap could reject them.
    const prepareCss = (path: string, source: string, reserve: (bytes: number) => void, ancestors: readonly string[] = []): string => {
      check();
      if (ancestors.includes(path)) throw new BadRequestException('Cyclic widget CSS import');
      let css: ReturnType<typeof postcss.parse>;
      // Customer source-map annotations must never resolve outside the ZIP map.
      try { css = postcss.parse(source, { from: undefined, map: false }); }
      catch (error: unknown) {
        if (error instanceof CssSyntaxError) throw new BadRequestException('Invalid widget CSS in ' + path + ':' + error.line + ':' + error.column + ': ' + error.reason);
        throw error;
      }
      css.walkAtRules((rule) => {
        if (rule.name.includes('\\')) throw new BadRequestException('Export escaped CSS at-rule names in normalized form');
        if (rule.name.toLowerCase() !== 'import') return;
        check();
        const params = valueParser(rule.params);
        const nodes = params.nodes.filter((node) => node.type !== 'space' && node.type !== 'comment');
        const first = nodes[0];
        const ref = first?.type === 'string' ? first.value : first?.type === 'function' && first.value.toLowerCase() === 'url'
          ? first.nodes.filter((node) => node.type !== 'space' && node.type !== 'comment').map((node) => node.value).join('') : null;
        if (!ref) throw new BadRequestException('CSS imports must name one local stylesheet');
        const resolved = local(path, ref);
        if (!resolved.path.toLowerCase().endsWith('.css')) throw new BadRequestException('CSS imports must reference CSS files');
        const tail = rule.params.slice(first.sourceEndIndex).trim();
        if (/^(layer|supports)\b/i.test(tail)) throw new BadRequestException('Export CSS layers/supports imports into a built stylesheet');
        const expanded = prepareCss(resolved.path, text(files.get(resolved.path)!), reserve, [...ancestors, path]);
        // Count each inserted copy before parsing/cloning it into the parent.
        reserve(Buffer.byteLength(expanded));
        const child = postcss.parse(expanded, { from: undefined, map: false });
        if (tail) {
          const media = postcss.atRule({ name: 'media', params: tail });
          media.append(child.nodes); rule.replaceWith(media);
        } else rule.replaceWith(...child.nodes);
      });
      css.walkDecls((declaration) => {
        const parsed = valueParser(declaration.value);
        parsed.walk((node) => {
          if (node.type !== 'function') return;
          if (node.value.includes('\\')) throw new BadRequestException('Export escaped CSS function names in normalized form');
          if (node.value.toLowerCase().endsWith('image-set')) throw new BadRequestException('Export widget image-set resources as ordinary url() assets');
          if (node.value.toLowerCase() !== 'url') return;
          const parts = node.nodes.filter((part) => part.type !== 'space' && part.type !== 'comment');
          if (parts.length !== 1 || (parts[0].type !== 'word' && parts[0].type !== 'string') || parts[0].value.includes('\\')) {
            throw new BadRequestException('Export widget CSS URLs as ordinary quoted or unquoted local paths');
          }
          const ref = parts[0].value;
          if (ref.startsWith('data:') || ref.startsWith('#')) return false;
          parts[0].value = dataUrl(path, ref, reserve);
          return false;
        });
        declaration.value = parsed.toString();
      });
      // URLs in unknown at-rules could bypass the passive-asset preflight.
      css.walkAtRules((rule) => {
        if (rule.name.includes('\\')) throw new BadRequestException('Export escaped CSS at-rule names in normalized form');
        const parsed = valueParser(rule.params);
        parsed.walk((node) => {
          if (node.type === 'function' && (node.value.includes('\\') || node.value.toLowerCase() === 'url')) {
            throw new BadRequestException('Export URL-bearing CSS at-rules into ordinary declarations');
          }
        });
      });
      const prepared = css.toString();
      reserve(Buffer.byteLength(prepared));
      return prepared;
    };
    const compile = async (path: string, mode: 'classic' | 'module' | 'css', content?: string): Promise<{ code: string; css: string }> => {
      check();
      const virtualPath = content === undefined ? path : '__vewport__/fragment-' + references + (mode === 'css' ? '.css' : '.js');
      const inputs = new Map(files);
      let nativeBytes = 0;
      const reserveNative = (bytes: number): void => {
        nativeBytes += bytes;
        if (nativeBytes > maxBytes) throw new PayloadTooLargeException('Widget compiler input/asset expansion budget exceeded');
      };
      if (content !== undefined) inputs.set(virtualPath, Buffer.from(content));
      const plugin: Plugin = {
        name: 'closed-widget-zip',
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) => {
            check();
            if (args.kind === 'entry-point') return { path: virtualPath, namespace: 'widget-zip' };
            if (args.kind === 'dynamic-import' || args.kind === 'require-call' || args.kind === 'require-resolve') {
              return { errors: [{ text: 'Dynamic imports and require() are unsupported; export a static browser module graph' }] };
            }
            if (args.kind === 'url-token' && /^(data:|#)/.test(args.path)) return { path: args.path, external: true };
            if (args.kind === 'import-rule' || args.kind === 'url-token') {
              return { errors: [{ text: 'Unprepared CSS dependency; export normalized local CSS assets' }] };
            }
            if (args.kind === 'import-statement' && !args.path.startsWith('./') && !args.path.startsWith('../')) {
              return { errors: [{ text: 'Bare/remote dependencies are unsupported; export a built static distribution' }] };
            }
            const base = args.importer.startsWith('__vewport__/') ? path : args.importer;
            const resolved = local(base, args.path);
            return { ...resolved, namespace: 'widget-zip' };
          });
          build.onLoad({ filter: /.*/, namespace: 'widget-zip' }, (args) => {
            check();
            const bytes = inputs.get(args.path);
            if (!bytes) return { errors: [{ text: 'Missing widget dependency' }] };
            const extension = posix.extname(args.path).toLowerCase();
            let loader: Loader;
            if (extension === '.js' || extension === '.mjs') loader = 'js';
            else if (extension === '.css') return { contents: prepareCss(args.path.startsWith('__vewport__/') ? path : args.path, text(bytes), reserveNative), loader: 'css' };
            else if (extension === '.json') loader = 'json';
            else if (/^\.(png|jpe?g|gif|webp|svg|woff2?|ttf|otf)$/.test(extension)) loader = 'dataurl';
            else return { errors: [{ text: 'Unsupported widget asset type; export JavaScript/CSS and passive images/fonts' }] };
            if (loader === 'dataurl') {
              // Includes repeated module identities with distinct URL fragments.
              reserveNative(4 * Math.ceil(bytes.length / 3) + bundleAssetContentType(args.path).length + 32);
            } else reserveNative(bytes.length);
            return { contents: loader === 'dataurl' ? bytes : text(bytes), loader };
          });
        },
      };
      const ctx = await context({
        entryPoints: [virtualPath], bundle: mode !== 'classic', format: mode === 'module' ? 'iife' : undefined,
        platform: 'browser', target: 'es2020', charset: 'utf8', minifyWhitespace: true, write: false, outdir: '__widget_output__',
        metafile: true, tsconfigRaw: '{}', sourcemap: false, legalComments: 'inline', logLevel: 'silent',
        plugins: [plugin],
      });
      const abort = (): void => { void ctx.cancel().catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error('Widget compiler cancellation failed', err.stack);
      }); };
      signal.addEventListener('abort', abort, { once: true });
      try {
        check();
        const result = await ctx.rebuild();
        check();
        if (result.warnings.length > 0) throw new BadRequestException('Widget preparation: ' + result.warnings[0].text);
        if (mode === 'classic' && Object.values(result.metafile?.outputs ?? {}).some((value) => value.imports.length > 0 || value.exports.length > 0)) {
          throw new BadRequestException('Classic widget scripts cannot import/export; use one type="module" entry');
        }
        const code = result.outputFiles?.find((file) => file.path.endsWith(mode === 'css' ? '.css' : '.js'))?.text ?? '';
        const css = mode === 'css' ? '' : result.outputFiles?.find((file) => file.path.endsWith('.css'))?.text ?? '';
        budget(code); budget(css);
        return { code, css };
      } catch (error: unknown) {
        if (signal.aborted) throw new ServiceUnavailableException('Widget preparation timed out; no files were installed');
        if (error instanceof HttpException) throw error;
        let detail = 'invalid static distribution';
        if (error && typeof error === 'object' && 'errors' in error && Array.isArray(error.errors)) {
          const first: unknown = error.errors[0];
          if (first && typeof first === 'object' && 'text' in first && typeof first.text === 'string') detail = first.text;
        }
        throw new BadRequestException('Widget preparation: ' + detail);
      } finally {
        signal.removeEventListener('abort', abort);
        await ctx.dispose();
      }
    };
    const root = parse(text(entry), { comment: true });
    const originalStyles = root.querySelectorAll('style');
    if (root.querySelector('base, iframe, object, embed, meta[http-equiv="refresh"]')) {
      throw new BadRequestException('Widget ZIP must be a single document without base tags, nested frames or refresh navigation');
    }
    let moduleCount = 0;
    for (const node of root.querySelectorAll('script')) {
      const kind = (node.getAttribute('type') ?? '').trim().toLowerCase();
      if (kind && !['module', 'text/javascript', 'application/javascript'].includes(kind)) continue; // JSON/data script, not executable.
      if (node.hasAttribute('async') || node.hasAttribute('defer')) {
        throw new BadRequestException('Move async/defer classic scripts to the end of body, or export one type="module" entry');
      }
      const mode = kind === 'module' ? 'module' : 'classic';
      if (mode === 'module' && ++moduleCount > 1) throw new BadRequestException('Export one module entry to preserve shared module state');
      const src = node.getAttribute('src');
      const path = src ? local(manifest.entry, src).path : manifest.entry;
      const result = await compile(path, mode, src ? undefined : node.rawText);
      node.removeAttribute('src'); node.removeAttribute('integrity'); node.removeAttribute('crossorigin');
      node.set_content(new TextNode(result.code));
      if (result.css) node.insertAdjacentHTML('beforebegin', '<style>' + result.css + '</style>');
    }
    for (const node of root.querySelectorAll('link')) {
      const rel = (node.getAttribute('rel') ?? '').toLowerCase();
      const href = node.getAttribute('href');
      if (rel === 'stylesheet' && href) {
        const result = await compile(local(manifest.entry, href).path, 'css');
        const style = parse('<style></style>').firstChild as HTMLElement;
        const media = node.getAttribute('media');
        if (media) style.setAttribute('media', media);
        if (node.hasAttribute('disabled')) style.setAttribute('media', 'not all');
        style.set_content(new TextNode(result.code)); node.replaceWith(style);
      } else if (rel === 'icon' && href) node.setAttribute('href', dataUrl(manifest.entry, href));
      else throw new BadRequestException('Unsupported widget link; remove preloads/import maps and keep local stylesheets or icons');
    }
    for (const node of originalStyles) {
      if (!node.parentNode) continue;
      const result = await compile(manifest.entry, 'css', node.rawText);
      node.set_content(new TextNode(result.code));
    }
    for (const node of root.querySelectorAll('[style]')) {
      const result = await compile(manifest.entry, 'css', '.vewport-inline{' + node.getAttribute('style') + '}');
      const css = postcss.parse(result.code, { from: undefined, map: false });
      const nodes = css.nodes.filter((value) => value.type !== 'comment');
      const rule = nodes[0];
      if (!rule || rule.type !== 'rule' || nodes.length !== 1 || rule.nodes.some((value) => value.type !== 'decl' && value.type !== 'comment')) {
        throw new BadRequestException('Invalid inline widget style');
      }
      node.setAttribute('style', rule.nodes.map((value) => value.toString()).join(';'));
    }
    for (const node of root.querySelectorAll('img, image')) {
      if (node.hasAttribute('srcset')) throw new BadRequestException('Export widget images with src rather than srcset');
      for (const attr of ['src', 'href', 'xlink:href']) {
        const ref = node.getAttribute(attr);
        if (ref) node.setAttribute(attr, dataUrl(manifest.entry, ref));
      }
    }
    if (root.querySelector('source, video, audio')) throw new BadRequestException('Use ordinary media for audio/video; widget passive assets support images/fonts');
    const meta = parse('<meta http-equiv="Content-Security-Policy">').firstChild as HTMLElement;
    meta.setAttribute('content', WIDGET_PLUGIN_NO_EGRESS_CSP);
    let head = root.querySelector('head');
    if (!head) {
      const html = root.querySelector('html');
      if (html) { html.insertAdjacentHTML('afterbegin', '<head></head>'); head = html.querySelector('head'); }
    }
    let prepared: string;
    if (head) { head.insertAdjacentHTML('afterbegin', meta.toString()); prepared = root.toString(); }
    else prepared = '<!doctype html><html><head>' + meta.toString() + '</head><body>' + root.toString() + '</body></html>';
    const preparedBytes = Buffer.byteLength(prepared);
    // Reserve the base64 copy and trusted document BEFORE allocating either.
    if (preparedBytes + 4 * Math.ceil(preparedBytes / 3) + RUNTIME_OVERHEAD_BYTES > maxBytes) {
      throw new PayloadTooLargeException('Prepared widget and isolation runtime exceed the byte limit');
    }
    check();
    const child = Buffer.from(prepared);
    const runtime = buildWidgetPluginRuntime(child);
    return {
      entries: [...entries, { path: PREPARED_ENTRY, data: child }, { path: WIDGET_PLUGIN_RUNTIME_ENTRY, data: runtime }],
      entryPath: WIDGET_PLUGIN_RUNTIME_ENTRY,
    };
  }
}
