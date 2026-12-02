import { sanitizeSvg } from '../sanitize-svg';

function clean(svg: string): string {
  return sanitizeSvg(Buffer.from(svg, 'utf8')).toString('utf8');
}

describe('sanitizeSvg', () => {
  it('removes <script> blocks', () => {
    const out = clean(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect/></svg>',
    );
    expect(out).not.toMatch(/<script/i);
    expect(out).toContain('<rect');
  });

  it('removes an unclosed <script> to end of document', () => {
    const out = clean('<svg><script>while(1){}');
    expect(out).not.toMatch(/<script/i);
  });

  it('strips inline event handlers (quoted and unquoted)', () => {
    const out = clean(
      `<svg><rect onload="alert(1)" onclick='x()' onmouseover=y /></svg>`,
    );
    expect(out).not.toMatch(/onload/i);
    expect(out).not.toMatch(/onclick/i);
    expect(out).not.toMatch(/onmouseover/i);
  });

  it('removes <foreignObject> (embedded HTML)', () => {
    const out = clean(
      '<svg><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><script>x()</script></body></foreignObject></svg>',
    );
    expect(out).not.toMatch(/foreignObject/i);
    expect(out).not.toMatch(/<script/i);
  });

  it('neutralises javascript: URIs in href / xlink:href', () => {
    const out = clean(
      `<svg><a href="javascript:alert(1)"><text>x</text></a><image xlink:href='javascript:evil()'/></svg>`,
    );
    expect(out).not.toMatch(/javascript:/i);
  });

  it('strips DOCTYPE / ENTITY declarations (XXE)', () => {
    const out = clean(
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>',
    );
    expect(out).not.toMatch(/<!DOCTYPE/i);
    expect(out).not.toMatch(/<!ENTITY/i);
  });

  it('keeps a clean SVG byte-identical (returns the same buffer)', () => {
    const safe = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>';
    const input = Buffer.from(safe, 'utf8');
    expect(sanitizeSvg(input)).toBe(input);
  });

  it('preserves inert data:image href values', () => {
    const out = clean(
      `<svg><image href="data:image/png;base64,iVBOR"/></svg>`,
    );
    expect(out).toContain('data:image/png;base64,iVBOR');
  });
});
