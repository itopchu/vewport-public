/**
 * Markdown.tsx — a small, self-contained Markdown → React renderer for the
 * public Docs section.
 *
 * Ported from the in-app web viewer (`apps/web/src/components/help/markdown.tsx`)
 * with three deliberate changes for the marketing site:
 *   1. styling uses the marketing design tokens (`text-ink-*`, `bg-bg-*`,
 *      `border-line`, `text-accent-fg`) instead of the web app's tokens;
 *   2. `sanitizeHref` is locale-aware — relative `./slug.md#anchor` cross-links
 *      rewrite to `/<locale>/docs/<slug>#anchor` (the `readme` slug → the docs
 *      index), so guides cross-link inside the public site;
 *   3. h2/h3 headings get GitHub-style `id`s (deduped per document) so in-doc
 *      anchors and the "On this page" outline work.
 *
 * It covers exactly the Markdown subset the USER-GUIDE docs use:
 *   - ATX headings `#`, `##`, `###` (h1–h3)
 *   - paragraphs
 *   - blockquotes (`> …`, including multi-line)
 *   - unordered lists (`- `) and ordered lists (`1. `), nested by indentation
 *   - GFM pipe tables (header row + `---` separator + body rows)
 *   - fenced code blocks (``` …) — defensive, the guides use none
 *   - inline: **bold**, *italic* / _italic_, `inline code`, and [links](url)
 *
 * Safety: NO `dangerouslySetInnerHTML` anywhere. All text flows through React,
 * which escapes it. Link `href`s are sanitised to an http(s)/relative allowlist
 * so a crafted `javascript:`/`data:` URL in a doc can never become an active
 * link. The renderer cannot inject executable HTML.
 */

import { Fragment } from 'react';
import type { JSX, ReactNode } from 'react';
import Link from 'next/link';
import type { Locale } from '@/lib/i18n';

// =============================================================================
// Heading slugs — GitHub-style, deduped per document
// =============================================================================

/**
 * Slugify heading text the way GitHub does: lower-case, drop inline-code and
 * emphasis markers, strip punctuation, spaces → hyphens. The result is the
 * heading's `id` and the target of `#anchor` links.
 */
function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/`[^`]*`/g, '')
    .replace(/[*_]/g, '')
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * A per-document slug allocator that appends `-2`, `-3`, … on collisions,
 * matching GitHub's algorithm so existing cross-doc anchors keep resolving.
 */
function createSlugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text: string): string => {
    const base = slugifyHeading(text) || 'section';
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count + 1}`;
  };
}

// =============================================================================
// Inline parsing — bold / italic / code / links, with HTML-safe escaping
// =============================================================================

/**
 * Sanitise a link target to a safe subset:
 *   - absolute http(s) URLs
 *   - in-app absolute paths (`/foo`)
 *   - same-doc anchors (`#bar`)
 *   - relative `./other-guide.md[#anchor]` → `/<locale>/docs/<slug>[#anchor]`
 *     (`./README.md` → the docs index `/<locale>/docs`)
 *
 * Anything else (e.g. `javascript:`, `data:`) collapses to `#`, so a malicious
 * href can never execute.
 */
function sanitizeHref(raw: string, locale: Locale): string {
  const href = raw.trim();
  if (href.length === 0) return '#';

  // Same-doc anchor or in-app absolute path — always safe.
  if (href.startsWith('#') || href.startsWith('/')) return href;

  // Relative link to a sibling guide: `./screens-and-pairing.md#anchor` or
  // `screens-and-pairing.md`. Rewrite to the public docs route so cross-links
  // stay inside the marketing site rather than 404-ing on a repo path.
  const relMatch = /^(?:\.\/)?([a-z0-9-]+)\.md(#[a-z0-9-]+)?$/i.exec(href);
  if (relMatch) {
    const slug = (relMatch[1] ?? '').toLowerCase();
    const anchor = relMatch[2] ?? '';
    // README is the docs index, not a `/docs/readme` article.
    const base = slug === 'readme' ? `/${locale}/docs` : `/${locale}/docs/${slug}`;
    return `${base}${anchor}`;
  }

  // Absolute http(s) only.
  try {
    const url = new URL(href);
    if (url.protocol === 'http:' || url.protocol === 'https:') return href;
  } catch {
    // Not a parseable absolute URL — fall through to the safe default.
  }
  return '#';
}

interface InlineToken {
  type: 'text' | 'bold' | 'italic' | 'code' | 'link';
  value: string;
  href?: string;
}

/**
 * Tokenise a single line of inline Markdown. Order of precedence:
 * code spans first (so `**` inside backticks is literal), then links, then
 * bold (`**`), then italic (`*`/`_`). Unmatched markers render as plain text.
 */
function tokenizeInline(input: string, locale: Locale): InlineToken[] {
  const tokens: InlineToken[] = [];
  let rest = input;

  const pattern =
    /(`[^`]+`)|(\[[^\]]*\]\([^)]*\))|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(_[^_]+_)/;

  while (rest.length > 0) {
    const match = pattern.exec(rest);
    if (!match || match.index === undefined) {
      tokens.push({ type: 'text', value: rest });
      break;
    }
    if (match.index > 0) {
      tokens.push({ type: 'text', value: rest.slice(0, match.index) });
    }
    const matched = match[0];

    if (matched.startsWith('`')) {
      tokens.push({ type: 'code', value: matched.slice(1, -1) });
    } else if (matched.startsWith('[')) {
      const linkMatch = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(matched);
      if (linkMatch) {
        tokens.push({
          type: 'link',
          value: linkMatch[1] ?? '',
          href: sanitizeHref(linkMatch[2] ?? '', locale),
        });
      } else {
        tokens.push({ type: 'text', value: matched });
      }
    } else if (matched.startsWith('**')) {
      tokens.push({ type: 'bold', value: matched.slice(2, -2) });
    } else if (matched.startsWith('*')) {
      tokens.push({ type: 'italic', value: matched.slice(1, -1) });
    } else {
      tokens.push({ type: 'italic', value: matched.slice(1, -1) });
    }

    rest = rest.slice(match.index + matched.length);
  }

  return tokens;
}

/**
 * Render inline tokens to React nodes. Bold/italic content is itself re-parsed
 * for inline markup, but `code` is treated as literal text. React escapes every
 * string, so no HTML can be injected.
 */
function renderInline(input: string, keyPrefix: string, locale: Locale): ReactNode[] {
  return tokenizeInline(input, locale).map((token, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (token.type) {
      case 'code':
        return (
          <code
            key={key}
            className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[0.85em] text-ink-1"
          >
            {token.value}
          </code>
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-ink-1">
            {renderInline(token.value, key, locale)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="italic">
            {renderInline(token.value, key, locale)}
          </em>
        );
      case 'link': {
        const href = token.href ?? '#';
        const external = /^https?:\/\//i.test(href);
        const className =
          'font-medium text-accent-fg underline-offset-4 hover:underline';
        if (external) {
          return (
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className={className}
            >
              {renderInline(token.value, key, locale)}
            </a>
          );
        }
        return (
          <Link key={key} href={href} className={className}>
            {renderInline(token.value, key, locale)}
          </Link>
        );
      }
      case 'text':
      default:
        return <Fragment key={key}>{token.value}</Fragment>;
    }
  });
}

// =============================================================================
// Block parsing
// =============================================================================

interface ListItemNode {
  text: string;
  children?: ListBlock;
}

interface ListBlock {
  ordered: boolean;
  items: ListItemNode[];
}

type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'blockquote'; lines: string[] }
  | { kind: 'list'; list: ListBlock }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'code'; text: string };

const ORDERED_RE = /^(\s*)(\d+)\.\s+(.*)$/;
const UNORDERED_RE = /^(\s*)[-*]\s+(.*)$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-') || !trimmed.includes('|')) return false;
  return splitTableRow(trimmed).every((cell) => /^:?-+:?$/.test(cell));
}

function isListLine(line: string): boolean {
  return ORDERED_RE.test(line) || UNORDERED_RE.test(line);
}

function parseList(lines: string[]): ListBlock {
  const indentOf = (line: string): number => (/^(\s*)/.exec(line)?.[1] ?? '').length;

  const baseIndent = Math.min(
    ...lines.filter(isListLine).map((line) => indentOf(line)),
  );

  const firstMarker = lines.find(isListLine) ?? '';
  const ordered = ORDERED_RE.test(firstMarker);
  const items: ListItemNode[] = [];
  let childBuffer: string[] = [];

  const lastItem = (): ListItemNode | undefined => items[items.length - 1];

  const flushChild = (): void => {
    const last = lastItem();
    if (childBuffer.length > 0 && last) {
      last.children = parseList(childBuffer);
      childBuffer = [];
    }
  };

  for (const line of lines) {
    const indent = indentOf(line);
    const ordMatch = ORDERED_RE.exec(line);
    const unordMatch = UNORDERED_RE.exec(line);
    const isMarker = Boolean(ordMatch || unordMatch);

    if (isMarker && indent <= baseIndent) {
      flushChild();
      const value = ordMatch ? (ordMatch[3] ?? '') : (unordMatch?.[2] ?? '');
      items.push({ text: value });
      continue;
    }

    const current = lastItem();
    if (!current) continue;
    if (isMarker) {
      childBuffer.push(line);
    } else if (childBuffer.length > 0) {
      childBuffer.push(line);
    } else {
      current.text += ` ${line.trim()}`;
    }
  }
  flushChild();

  return { ordered, items };
}

/** Parse the whole document into a flat list of blocks. */
function parseBlocks(source: string): Block[] {
  const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  const isBlank = (line: string): boolean => line.trim().length === 0;
  const at = (idx: number): string => lines[idx] ?? '';

  while (i < lines.length) {
    const line = at(i);

    if (isBlank(line)) {
      i += 1;
      continue;
    }

    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !at(i).trim().startsWith('```')) {
        codeLines.push(at(i));
        i += 1;
      }
      i += 1;
      blocks.push({ kind: 'code', text: codeLines.join('\n') });
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: (headingMatch[1] ?? '#').length as 1 | 2 | 3,
        text: (headingMatch[2] ?? '').trim(),
      });
      i += 1;
      continue;
    }

    if (line.trim().startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && at(i).trim().startsWith('>')) {
        quoteLines.push(at(i).replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines });
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(at(i + 1))) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && at(i).includes('|') && !isBlank(at(i))) {
        rows.push(splitTableRow(at(i)));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    if (isListLine(line)) {
      const listLines: string[] = [];
      while (i < lines.length && !isBlank(at(i))) {
        const cur = at(i);
        if (/^#{1,3}\s/.test(cur) || cur.trim().startsWith('>')) break;
        listLines.push(cur);
        i += 1;
      }
      blocks.push({ kind: 'list', list: parseList(listLines) });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length && !isBlank(at(i))) {
      const cur = at(i);
      if (
        /^#{1,3}\s/.test(cur) ||
        cur.trim().startsWith('>') ||
        cur.trim().startsWith('```') ||
        isListLine(cur)
      ) {
        break;
      }
      paraLines.push(cur.trim());
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: 'paragraph', text: paraLines.join(' ') });
    }
  }

  return blocks;
}

// =============================================================================
// "On this page" outline
// =============================================================================

export interface HeadingEntry {
  id: string;
  text: string;
  level: 2 | 3;
}

/**
 * Extract the h2/h3 outline for a document, using the SAME slug allocator the
 * renderer uses, so the `id`s line up exactly. Inline markup is stripped from
 * the visible label.
 */
export function extractHeadings(source: string): HeadingEntry[] {
  const slugger = createSlugger();
  const entries: HeadingEntry[] = [];
  for (const block of parseBlocks(source)) {
    if (block.kind !== 'heading') continue;
    const id = slugger(block.text);
    if (block.level === 2 || block.level === 3) {
      entries.push({ id, text: stripInlineMarkup(block.text), level: block.level });
    }
  }
  return entries;
}

/** Plain-text view of inline markup for labels (TOC, aria). */
function stripInlineMarkup(text: string): string {
  return text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim();
}

// =============================================================================
// Rendering
// =============================================================================

function renderList(list: ListBlock, keyPrefix: string, locale: Locale): JSX.Element {
  const itemClass = 'pl-1.5 text-ink-2';
  const children = list.items.map((item, idx) => {
    const key = `${keyPrefix}-i${idx}`;
    return (
      <li key={key} className={itemClass}>
        {renderInline(item.text, `${key}-t`, locale)}
        {item.children ? renderList(item.children, `${key}-c`, locale) : null}
      </li>
    );
  });

  if (list.ordered) {
    return (
      <ol
        key={keyPrefix}
        className="ml-5 list-decimal space-y-1.5 text-[0.9375rem] leading-relaxed marker:text-ink-3"
      >
        {children}
      </ol>
    );
  }
  return (
    <ul
      key={keyPrefix}
      className="ml-5 list-disc space-y-1.5 text-[0.9375rem] leading-relaxed marker:text-accent-fg"
    >
      {children}
    </ul>
  );
}

function renderBlock(
  block: Block,
  index: number,
  locale: Locale,
  slugger: (text: string) => string,
): JSX.Element {
  const key = `b-${index}`;
  switch (block.kind) {
    case 'heading': {
      if (block.level === 1) {
        return (
          <h1 key={key} className="t-h2 text-ink-1">
            {renderInline(block.text, key, locale)}
          </h1>
        );
      }
      if (block.level === 2) {
        return (
          <h2
            key={key}
            id={slugger(block.text)}
            className="t-h3 mt-10 scroll-mt-24 text-ink-1"
          >
            {renderInline(block.text, key, locale)}
          </h2>
        );
      }
      return (
        <h3
          key={key}
          id={slugger(block.text)}
          className="t-card-title mt-8 scroll-mt-24 text-ink-1"
        >
          {renderInline(block.text, key, locale)}
        </h3>
      );
    }
    case 'paragraph':
      return (
        <p key={key} className="text-[0.9375rem] leading-relaxed text-ink-2">
          {renderInline(block.text, key, locale)}
        </p>
      );
    case 'blockquote':
      return (
        <blockquote
          key={key}
          className="rounded-r-md border-l-2 border-accent bg-bg-elevated/40 py-2 pl-4 pr-3 text-[0.9375rem] leading-relaxed text-ink-2"
        >
          {block.lines.map((line, li) => (
            <p key={`${key}-q${li}`} className={li > 0 ? 'mt-2' : undefined}>
              {renderInline(line, `${key}-q${li}`, locale)}
            </p>
          ))}
        </blockquote>
      );
    case 'list':
      return renderList(block.list, key, locale);
    case 'code':
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded-lg border border-line bg-bg-elevated p-4 font-mono text-xs leading-relaxed text-ink-1"
        >
          <code>{block.text}</code>
        </pre>
      );
    case 'table':
      return (
        <div key={key} className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-line bg-bg-subtle/60">
                {block.headers.map((header, hi) => (
                  <th
                    key={`${key}-h${hi}`}
                    scope="col"
                    className="px-3 py-2 text-left font-semibold text-ink-1"
                  >
                    {renderInline(header, `${key}-h${hi}`, locale)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr
                  key={`${key}-r${ri}`}
                  className="border-b border-line/60 last:border-0"
                >
                  {row.map((cell, ci) => (
                    <td
                      key={`${key}-r${ri}-c${ci}`}
                      className="px-3 py-2 align-top text-ink-2"
                    >
                      {renderInline(cell, `${key}-r${ri}-c${ci}`, locale)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return <span key={key} />;
  }
}

export interface MarkdownProps {
  /** Raw Markdown source. */
  source: string;
  /** Locale, used to rewrite relative cross-doc links into `/<locale>/docs/…`. */
  locale: Locale;
}

/**
 * Render a trusted-but-escaped Markdown document to styled React. All output is
 * tokenised with the marketing design-system tokens; no raw HTML is ever
 * injected (see the module header for the safety model). Heading `id`s are
 * allocated with a single per-document slugger shared with {@link extractHeadings}.
 */
export function Markdown({ source, locale }: MarkdownProps): JSX.Element {
  const blocks = parseBlocks(source);
  const slugger = createSlugger();
  return (
    <div className="space-y-5" data-testid="docs-markdown-body">
      {blocks.map((block, index) => renderBlock(block, index, locale, slugger))}
    </div>
  );
}

// Exported for unit testing of the link-sanitisation + slug gates.
export const __test__ = { sanitizeHref, slugifyHeading, createSlugger };
