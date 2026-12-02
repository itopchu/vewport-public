import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

// next/link → plain anchor for the jsdom render (matches the project pattern).
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }): JSX.Element => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// eslint-disable-next-line import/first
import { Markdown, __test__ } from '../markdown';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('Markdown — block rendering', () => {
  it('renders h1/h2/h3 headings at the right level', () => {
    render(<Markdown source={'# Title\n\n## Section\n\n### Sub'} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Title');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Section');
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Sub');
  });

  it('renders a paragraph, folding wrapped lines into one', () => {
    render(<Markdown source={'First line\nsecond line.'} />);
    expect(
      screen.getByText('First line second line.', { selector: 'p' }),
    ).toBeTruthy();
  });

  it('renders an unordered list with all items', () => {
    render(<Markdown source={'- alpha\n- beta\n- gamma'} />);
    const list = screen.getByRole('list');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items.map((li) => li.textContent)).toEqual(['alpha', 'beta', 'gamma']);
    expect(list.tagName).toBe('UL');
  });

  it('renders an ordered list', () => {
    render(<Markdown source={'1. one\n2. two'} />);
    const list = screen.getByRole('list');
    expect(list.tagName).toBe('OL');
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('renders nested lists by indentation', () => {
    const md = ['1. Step one', '2. Step two:', '   - sub a', '   - sub b'].join(
      '\n',
    );
    render(<Markdown source={md} />);
    const lists = screen.getAllByRole('list');
    // One ordered top-level list + one nested unordered list.
    expect(lists.length).toBe(2);
    const nested = lists.find((l) => l.tagName === 'UL');
    expect(nested).toBeTruthy();
    expect(within(nested as HTMLElement).getAllByRole('listitem')).toHaveLength(2);
  });

  it('renders a GFM table with headers and body cells', () => {
    const md = [
      '| Role | Can do |',
      '|------|--------|',
      '| Viewer | View only |',
      '| Admin | Manage things |',
    ].join('\n');
    render(<Markdown source={md} />);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(2);
    // 2 body rows.
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('Manage things')).toBeTruthy();
  });

  it('renders a blockquote', () => {
    render(<Markdown source={'> A helpful tip.'} />);
    const quote = document.querySelector('blockquote');
    expect(quote).toBeTruthy();
    expect(quote?.textContent).toContain('A helpful tip.');
  });

  it('renders a fenced code block as a <pre><code>', () => {
    render(<Markdown source={'```\nnpm run dev\n```'} />);
    const pre = document.querySelector('pre');
    expect(pre).toBeTruthy();
    expect(pre?.textContent).toContain('npm run dev');
  });
});

describe('Markdown — inline rendering', () => {
  it('renders bold and italic', () => {
    render(<Markdown source={'This is **bold** and *italic* text.'} />);
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    expect(screen.getByText('italic').tagName).toBe('EM');
  });

  it('renders underscore italics', () => {
    render(<Markdown source={'A _slanted_ word.'} />);
    expect(screen.getByText('slanted').tagName).toBe('EM');
  });

  it('renders inline code', () => {
    render(<Markdown source={'Run `?code=ABC123` to pair.'} />);
    const code = screen.getByText('?code=ABC123');
    expect(code.tagName).toBe('CODE');
  });

  it('renders an external link in a new tab with safe rel', () => {
    render(<Markdown source={'See [the site](https://example.com).'} />);
    const link = screen.getByRole('link', { name: 'the site' });
    expect(link.getAttribute('href')).toBe('https://example.com');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('rewrites a relative .md link to the in-app /help route', () => {
    render(
      <Markdown source={'Read the [admin guide](./admin-guide.md#billing).'} />,
    );
    const link = screen.getByRole('link', { name: 'admin guide' });
    expect(link.getAttribute('href')).toBe('/help/admin-guide#billing');
    // In-app links do not open a new tab.
    expect(link.getAttribute('target')).toBeNull();
  });
});

describe('Markdown — HTML escaping / safety', () => {
  it('renders raw HTML as literal text, never as DOM', () => {
    render(<Markdown source={'Danger: <script>alert(1)</script> done.'} />);
    // The literal markup is shown as text…
    expect(document.body.textContent).toContain('<script>alert(1)</script>');
    // …and no actual <script> element was created.
    expect(document.querySelector('script')).toBeNull();
  });

  it('sanitizes javascript: link hrefs to #', () => {
    render(
      <Markdown
        source={'[click me](javascript:alert(1))'}
      />,
    );
    const link = screen.getByRole('link', { name: 'click me' });
    expect(link.getAttribute('href')).toBe('#');
  });
});

describe('sanitizeHref', () => {
  const { sanitizeHref } = __test__;

  it('passes through http(s), anchors, and absolute paths', () => {
    expect(sanitizeHref('https://example.com/x')).toBe('https://example.com/x');
    expect(sanitizeHref('http://example.com')).toBe('http://example.com');
    expect(sanitizeHref('#anchor')).toBe('#anchor');
    expect(sanitizeHref('/screens')).toBe('/screens');
  });

  it('rewrites relative guide links to /help routes', () => {
    expect(sanitizeHref('./playlists.md')).toBe('/help/playlists');
    expect(sanitizeHref('screens-and-pairing.md#anchor')).toBe(
      '/help/screens-and-pairing#anchor',
    );
  });

  it('collapses unsafe schemes to #', () => {
    expect(sanitizeHref('javascript:alert(1)')).toBe('#');
    expect(sanitizeHref('data:text/html,<script>')).toBe('#');
    expect(sanitizeHref('')).toBe('#');
  });
});
