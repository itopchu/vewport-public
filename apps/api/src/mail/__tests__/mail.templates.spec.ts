import { escapeMailHtml, renderMailHtml } from '../mail.templates';

describe('escapeMailHtml', () => {
  it('escapes every HTML metacharacter', () => {
    expect(escapeMailHtml(`<img src=x onerror="a&b='c'">`)).toBe(
      '&lt;img src=x onerror=&quot;a&amp;b=&#39;c&#39;&quot;&gt;',
    );
  });
});

describe('renderMailHtml', () => {
  it('escapes user-controlled values in headings and paragraphs', () => {
    const html = renderMailHtml({
      heading: `Join <script>alert(1)</script> on Vewport`,
      paragraphs: [`"Evil & Co" <b>invited</b> you.`],
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;Evil &amp; Co&quot; &lt;b&gt;invited&lt;/b&gt; you.');
  });

  it('renders the CTA as a link with the exact URL and escaped label', () => {
    const html = renderMailHtml({
      heading: 'Reset your password',
      paragraphs: ['A reset was requested.'],
      cta: { label: 'Set a new password', url: 'https://app.vewport.com/reset-password?token=a_b-c' },
    });
    expect(html).toContain('href="https://app.vewport.com/reset-password?token=a_b-c"');
    expect(html).toContain('Set a new password');
  });

  it('escapes a hostile CTA URL so it cannot break out of the href attribute', () => {
    const html = renderMailHtml({
      heading: 'x',
      paragraphs: ['y'],
      cta: { label: 'Go', url: 'https://evil.test/"><script>alert(1)</script>' },
    });
    expect(html).not.toContain('"><script>');
    expect(html).toContain('href="https://evil.test/&quot;&gt;&lt;script&gt;');
  });

  it('renders facts rows and converts newlines to <br /> in paragraphs', () => {
    const html = renderMailHtml({
      heading: 'New sign-in',
      paragraphs: ['Line one\nLine two'],
      facts: [
        { label: 'Device', value: 'Chrome on Windows (desktop)' },
        { label: 'IP', value: '203.0.113.9' },
      ],
      footerLines: ['Small print.'],
    });
    expect(html).toContain('Line one<br />Line two');
    expect(html).toContain('Chrome on Windows (desktop)');
    expect(html).toContain('203.0.113.9');
    expect(html).toContain('Small print.');
  });

  it('omits CTA, facts, and footer blocks when not provided', () => {
    const html = renderMailHtml({ heading: 'Plain', paragraphs: ['Body only.'] });
    // No button cell (the wordmark/footer links remain, the CTA does not).
    expect(html).not.toContain('background-color:#265fe0;');
    expect(html).not.toContain('<hr');
  });
});
