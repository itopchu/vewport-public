import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// `notFound()` normally throws a Next.js control-flow error; we replace it with
// a tagged throw so the test can assert it fired without depending on Next
// internals.
class NotFoundError extends Error {}
vi.mock('next/navigation', () => ({
  notFound: (): never => {
    throw new NotFoundError('NEXT_NOT_FOUND');
  },
}));

// Server translations → identity-ish stub returning the dotted key.
vi.mock('next-intl/server', () => ({
  getTranslations: async (): Promise<(key: string) => string> => (key: string) =>
    `help.${key}`,
}));

// next/link → plain anchor for jsdom.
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
import {
  GUIDE_SLUGS,
  isGuideSlug,
  readGuide,
  titleFromMarkdown,
} from '@/content/user-guide/guides';
// eslint-disable-next-line import/first
import HelpGuidePage, { generateStaticParams } from '../page';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('guide slug allowlist', () => {
  it('accepts every known slug and rejects unknown ones', () => {
    for (const slug of GUIDE_SLUGS) {
      expect(isGuideSlug(slug)).toBe(true);
    }
    expect(isGuideSlug('not-a-real-guide')).toBe(false);
    expect(isGuideSlug('../admin-guide')).toBe(false);
    expect(isGuideSlug('')).toBe(false);
  });

  it('generateStaticParams covers the full allowlist', () => {
    const params = generateStaticParams();
    expect(params.map((p) => p.slug).sort()).toEqual([...GUIDE_SLUGS].sort());
  });

  it('readGuide returns null for an unknown slug (no fs touch)', async () => {
    expect(await readGuide('definitely-not-a-guide')).toBeNull();
  });

  it('readGuide returns markdown for a known slug', async () => {
    const md = await readGuide('getting-started');
    expect(md).toBeTruthy();
    expect(md as string).toContain('# Getting started');
  });

  it('titleFromMarkdown reads the first h1, else humanises the slug', () => {
    expect(titleFromMarkdown('# Hello World\n\ntext', 'admin-guide')).toBe(
      'Hello World',
    );
    expect(titleFromMarkdown('no heading here', 'screens-and-pairing')).toBe(
      'Screens And Pairing',
    );
  });
});

describe('HelpGuidePage', () => {
  it('calls notFound() for an unknown slug', async () => {
    await expect(
      HelpGuidePage({ params: Promise.resolve({ slug: 'bogus-slug' }) }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('renders a known guide with a Back to Help link', async () => {
    const element = await HelpGuidePage({
      params: Promise.resolve({ slug: 'getting-started' }),
    });
    render(element);
    const back = screen.getByTestId('help-guide-back');
    expect(back.getAttribute('href')).toBe('/help');
    // The translated label key resolves through the stubbed getTranslations.
    expect(back.textContent).toContain('help.guide.back');
    // The article carries the slug and the rendered markdown body.
    const article = screen.getByTestId('help-guide-article');
    expect(article.getAttribute('data-slug')).toBe('getting-started');
    expect(screen.getByTestId('markdown-body')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Getting started',
    );
  });
});
