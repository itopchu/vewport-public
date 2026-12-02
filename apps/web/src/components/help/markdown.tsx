/**
 * markdown.tsx — a small, self-contained Markdown → React renderer.
 *
 * Deliberately NOT a general-purpose Markdown engine: it covers exactly the
 * subset the in-app USER-GUIDE docs use (verified by reading every guide):
 *
 *   - ATX headings `#`, `##`, `###` (h1–h3)
 *   - paragraphs
 *   - blockquotes (`> …`, including multi-line)
 *   - unordered lists (`- `) and ordered lists (`1. `), with nesting by
 *     indentation and folded continuation lines
 *   - GFM pipe tables (header row + `---` separator + body rows)
 *   - fenced code blocks (``` …) — defensive, even though the guides use none
 *   - inline: **bold**, *italic* / _italic_, `inline code`, and [links](url)
 *
 * Why hand-rolled rather than a dependency: the project must not add a new npm
 * package for this, and the guide content is a tiny, fully-known subset. The
 * renderer is intentionally minimal and tokenised — every element is styled
 * with the app's CSS-variable design tokens (rem-based, dark-first) rather
 * than raw colours or pixel values.
 *
 * Safety: NO `dangerouslySetInnerHTML` anywhere. All text flows through React,
 * which escapes it. Link `href`s are sanitised to an http(s)/relative allowlist
 * so a crafted `javascript:`/`data:` URL in a doc can never become an active
 * link. The renderer therefore cannot inject executable HTML even if a guide
 * were edited to contain `<script>` (it renders as literal text).
 */

import { Fragment } from 'react';
import type { JSX, ReactNode } from 'react';
import Link from 'next/link';

// =============================================================================
// Inline parsing — bold / italic / code / links, with HTML-safe escaping
// =============================================================================

/**
 * Sanitise a link target to a safe subset:
 *   - absolute http(s) URLs
 *   - in-app absolute paths (`/foo`)
 *   - same-doc anchors (`#bar`)
 *   - relative `./other-guide.md[#anchor]` → rewritten to `/help/<slug>[#anchor]`
 *
 * Anything else (e.g. `javascript:`, `data:`, `mailto:` without allowlisting)
 * collapses to `#`, so a malicious href can never execute.
 */
function sanitizeHref(raw: string): string {
  const href = raw.trim();
  if (href.length === 0) return '#';

  // Same-doc anchor or in-app absolute path — always safe.
  if (href.startsWith('#') || href.startsWith('/')) return href;

  // Relative link to a sibling guide: `./screens-and-pairing.md#anchor` or
  // `screens-and-pairing.md`. Rewrite to the in-app route so cross-links stay
  // inside the app rather than 404-ing on a repo path.
  const relMatch = /^(?:\.\/)?([a-z0-9-]+)\.md(#[a-z0-9-]+)?$/i.exec(href);
  if (relMatch) {
    const slug = (relMatch[1] ?? '').toLowerCase();
    const anchor = relMatch[2] ?? '';
    return `/help/${slug}${anchor}`;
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
function tokenizeInline(input: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let rest = input;

  // A single combined matcher; the first capturing group that hits wins.
  // - code:   `…`
  // - link:   [text](href)
  // - bold:   **…**
  // - italic: *…*  or  _…_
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
          href: sanitizeHref(linkMatch[2] ?? ''),
        });
      } else {
        tokens.push({ type: 'text', value: matched });
      }
    } else if (matched.startsWith('**')) {
      tokens.push({ type: 'bold', value: matched.slice(2, -2) });
    } else if (matched.startsWith('*')) {
      tokens.push({ type: 'italic', value: matched.slice(1, -1) });
    } else {
      // `_italic_`
      tokens.push({ type: 'italic', value: matched.slice(1, -1) });
    }

    rest = rest.slice(match.index + matched.length);
  }

  return tokens;
}

/**
 * Render inline tokens to React nodes. Bold/italic content is itself re-parsed
 * for inline markup (e.g. a link inside **bold**), but `code` is treated as
 * literal text. React escapes every string, so no HTML can be injected.
 */
function renderInline(input: string, keyPrefix: string): ReactNode[] {
  return tokenizeInline(input).map((token, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (token.type) {
      case 'code':
        return (
          <code
            key={key}
            className="rounded bg-[color:var(--surface-2)] px-1.5 py-0.5 font-mono text-[0.85em] text-[color:var(--text-1)]"
          >
            {token.value}
          </code>
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-[color:var(--text-1)]">
            {renderInline(token.value, key)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="italic">
            {renderInline(token.value, key)}
          </em>
        );
      case 'link': {
        const href = token.href ?? '#';
        const external = /^https?:\/\//i.test(href);
        const className =
          'font-medium text-[color:var(--accent)] underline-offset-4 hover:underline';
        if (external) {
          return (
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className={className}
            >
              {renderInline(token.value, key)}
            </a>
          );
        }
        return (
          <Link key={key} href={href} className={className}>
            {renderInline(token.value, key)}
          </Link>
        );
      }
      case 'text':
      default:
        // A keyed Fragment renders the text with NO wrapper element, so
        // `<strong>bold</strong>` stays a direct text child of <strong>
        // rather than `<strong><span>bold</span></strong>`.
        return <Fragment key={key}>{token.value}</Fragment>;
    }
  });
}

// =============================================================================
// Block parsing
// =============================================================================

interface ListItemNode {
  /** Inline content of the item (possibly multi-line, folded with spaces). */
  text: string;
  /** Nested child list, if the item had indented sub-bullets. */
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

/** Split a GFM table row `| a | b |` into trimmed cells. */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

/** A table separator row is the `|---|:--:|` line under the header. */
function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-') || !trimmed.includes('|')) return false;
  return splitTableRow(trimmed).every((cell) => /^:?-+:?$/.test(cell));
}

function isListLine(line: string): boolean {
  return ORDERED_RE.test(line) || UNORDERED_RE.test(line);
}

/**
 * Parse a run of list lines (already isolated by `parseBlocks`) into a nested
 * ListBlock. Nesting is purely indentation-driven: a line indented further than
 * the current level starts (or continues) a child list of the previous item; a
 * non-list line indented under an item folds into that item's text.
 */
function parseList(lines: string[]): ListBlock {
  const indentOf = (line: string): number => (/^(\s*)/.exec(line)?.[1] ?? '').length;

  // The base indent is the least-indented list marker in this run.
  const baseIndent = Math.min(
    ...lines.filter(isListLine).map((line) => indentOf(line)),
  );

  const firstMarker = lines.find(isListLine) ?? '';
  const ordered = ORDERED_RE.test(firstMarker);
  const items: ListItemNode[] = [];
  let childBuffer: string[] = [];

  /** The most recently pushed top-level item, or undefined if none yet. */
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
      // A new top-level item at this list's level.
      flushChild();
      const value = ordMatch ? (ordMatch[3] ?? '') : (unordMatch?.[2] ?? '');
      items.push({ text: value });
      continue;
    }

    // Anything more-indented belongs to the current item: either a nested
    // marker (kept verbatim for the recursive parse) or a folded continuation
    // line (de-indented and appended to the item text).
    const current = lastItem();
    if (!current) continue;
    if (isMarker) {
      childBuffer.push(line);
    } else if (childBuffer.length > 0) {
      // Continuation of a nested item — keep it with the child buffer.
      childBuffer.push(line);
    } else {
      // Continuation of the current top-level item.
      current.text += ` ${line.trim()}`;
    }
  }
  flushChild();

  return { ordered, items };
}

/** Parse the whole document into a flat list of blocks. */
function parseBlocks(source: string): Block[] {
  // Normalise line endings; strip a UTF-8 BOM if present.
  const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  const isBlank = (line: string): boolean => line.trim().length === 0;
  // Bounds-checked line accessor — returns '' past the end so the loops below
  // stay total without littering `?? ''` everywhere (satisfies
  // noUncheckedIndexedAccess).
  const at = (idx: number): string => lines[idx] ?? '';

  while (i < lines.length) {
    const line = at(i);

    if (isBlank(line)) {
      i += 1;
      continue;
    }

    // Fenced code block.
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !at(i).trim().startsWith('```')) {
        codeLines.push(at(i));
        i += 1;
      }
      i += 1; // consume closing fence
      blocks.push({ kind: 'code', text: codeLines.join('\n') });
      continue;
    }

    // Heading.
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

    // Blockquote (one or more consecutive `>` lines).
    if (line.trim().startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && at(i).trim().startsWith('>')) {
        quoteLines.push(at(i).replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines });
      continue;
    }

    // Table: a `|`-delimited line immediately followed by a separator row.
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(at(i + 1))) {
      const headers = splitTableRow(line);
      i += 2; // header + separator
      const rows: string[][] = [];
      while (i < lines.length && at(i).includes('|') && !isBlank(at(i))) {
        rows.push(splitTableRow(at(i)));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // List (collect the contiguous run of list + indented continuation lines).
    if (isListLine(line)) {
      const listLines: string[] = [];
      while (i < lines.length && !isBlank(at(i))) {
        const cur = at(i);
        // A heading or blockquote breaks the list even without a blank line.
        if (/^#{1,3}\s/.test(cur) || cur.trim().startsWith('>')) break;
        listLines.push(cur);
        i += 1;
      }
      blocks.push({ kind: 'list', list: parseList(listLines) });
      continue;
    }

    // Paragraph (gather until a blank line or a block-starting line).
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
// Rendering
// =============================================================================

function renderList(list: ListBlock, keyPrefix: string): JSX.Element {
  const itemClass = 'text-[color:var(--text-2)]';
  const children = list.items.map((item, idx) => {
    const key = `${keyPrefix}-i${idx}`;
    return (
      <li key={key} className={itemClass}>
        {renderInline(item.text, `${key}-t`)}
        {item.children ? renderList(item.children, `${key}-c`) : null}
      </li>
    );
  });

  if (list.ordered) {
    return (
      <ol
        key={keyPrefix}
        className="ml-5 list-decimal space-y-1.5 text-base leading-relaxed marker:text-[color:var(--text-3)]"
      >
        {children}
      </ol>
    );
  }
  return (
    <ul
      key={keyPrefix}
      className="ml-5 list-disc space-y-1.5 text-base leading-relaxed marker:text-[color:var(--text-3)]"
    >
      {children}
    </ul>
  );
}

function renderBlock(block: Block, index: number): JSX.Element {
  const key = `b-${index}`;
  switch (block.kind) {
    case 'heading': {
      if (block.level === 1) {
        return (
          <h1
            key={key}
            className="font-display text-2xl font-bold tracking-tight text-[color:var(--text-1)]"
          >
            {renderInline(block.text, key)}
          </h1>
        );
      }
      if (block.level === 2) {
        return (
          <h2
            key={key}
            className="mt-8 font-display text-lg font-semibold text-[color:var(--text-1)]"
          >
            {renderInline(block.text, key)}
          </h2>
        );
      }
      return (
        <h3
          key={key}
          className="mt-6 font-display text-base font-semibold text-[color:var(--text-1)]"
        >
          {renderInline(block.text, key)}
        </h3>
      );
    }
    case 'paragraph':
      return (
        <p key={key} className="text-base leading-relaxed text-[color:var(--text-2)]">
          {renderInline(block.text, key)}
        </p>
      );
    case 'blockquote':
      return (
        <blockquote
          key={key}
          className="border-l-2 border-[color:var(--accent)] bg-[color:var(--surface-2)]/40 py-2 pl-4 pr-3 text-base leading-relaxed text-[color:var(--text-2)]"
        >
          {block.lines.map((line, li) => (
            <p key={`${key}-q${li}`} className={li > 0 ? 'mt-2' : undefined}>
              {renderInline(line, `${key}-q${li}`)}
            </p>
          ))}
        </blockquote>
      );
    case 'list':
      return renderList(block.list, key);
    case 'code':
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded-lg border border-[color:var(--border)] bg-[color:var(--surface-2)] p-4 font-mono text-xs leading-relaxed text-[color:var(--text-1)]"
        >
          <code>{block.text}</code>
        </pre>
      );
    case 'table':
      return (
        <div
          key={key}
          className="overflow-x-auto rounded-lg border border-[color:var(--border)]"
        >
          <table className="w-full border-collapse text-base leading-relaxed">
            <thead>
              <tr className="border-b border-[color:var(--border)] bg-[color:var(--surface-2)]/60">
                {block.headers.map((header, hi) => (
                  <th
                    key={`${key}-h${hi}`}
                    scope="col"
                    className="px-3 py-2 text-left font-semibold text-[color:var(--text-1)]"
                  >
                    {renderInline(header, `${key}-h${hi}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr
                  key={`${key}-r${ri}`}
                  className="border-b border-[color:var(--border)]/60 last:border-0"
                >
                  {row.map((cell, ci) => (
                    <td
                      key={`${key}-r${ri}-c${ci}`}
                      className="px-3 py-2 align-top text-[color:var(--text-2)]"
                    >
                      {renderInline(cell, `${key}-r${ri}-c${ci}`)}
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
}

/**
 * Render a trusted-but-escaped Markdown document to styled React. All output is
 * tokenised with the app's design-system CSS variables; no raw HTML is ever
 * injected (see the module header for the safety model).
 */
export function Markdown({ source }: MarkdownProps): JSX.Element {
  const blocks = parseBlocks(source);
  return (
    <div className="space-y-4" data-testid="markdown-body">
      {blocks.map((block, index) => renderBlock(block, index))}
    </div>
  );
}

// Exported for unit testing of the link-sanitisation gate.
export const __test__ = { sanitizeHref };
