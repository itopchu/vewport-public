import { escapeLikeTerm, likeContains } from '../like-escape';

describe('escapeLikeTerm', () => {
  it('escapes the percent wildcard', () => {
    expect(escapeLikeTerm('50%')).toBe('50\\%');
  });

  it('escapes the underscore wildcard', () => {
    expect(escapeLikeTerm('a_b')).toBe('a\\_b');
  });

  it('escapes the backslash escape character itself', () => {
    expect(escapeLikeTerm('a\\b')).toBe('a\\\\b');
  });

  it('escapes a mix of all three special characters', () => {
    // raw:    %_\
    // escaped: \% \_ \\
    expect(escapeLikeTerm('%_\\')).toBe('\\%\\_\\\\');
  });

  it('leaves ordinary text untouched', () => {
    expect(escapeLikeTerm('lobby screen')).toBe('lobby screen');
  });

  it('returns an empty string for empty input', () => {
    expect(escapeLikeTerm('')).toBe('');
  });
});

describe('likeContains', () => {
  it('lowercases, escapes, and wraps in contains-wildcards', () => {
    expect(likeContains('Lobby_50%')).toBe('%lobby\\_50\\%%');
  });

  it('wraps plain text in leading/trailing wildcards only', () => {
    expect(likeContains('News')).toBe('%news%');
  });

  it('keeps the wrapping wildcards unescaped while escaping the term', () => {
    // The leading/trailing `%` are the wildcards we WANT; only the
    // user-supplied `%` between them is escaped.
    expect(likeContains('a%b')).toBe('%a\\%b%');
  });
});
