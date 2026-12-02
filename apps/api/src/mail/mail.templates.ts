/**
 * Branded HTML layout for transactional email.
 *
 * Every template method in `MailService` feeds structured content through
 * `renderMailHtml` so the HTML part of each message shares one visual system:
 * white card on a soft neutral background, the Vewport wordmark in brand blue,
 * one primary CTA button, and a muted footer. The plain-text part remains the
 * canonical copy (it is what dev console transport logs and what text-only
 * clients read) — the HTML part is presentation only and must never carry
 * information the text part lacks.
 *
 * Email-client constraints shape everything here:
 * - Inline styles + table layout only (Outlook/Gmail strip <style> and flex).
 * - Raw hex is REQUIRED — email clients resolve no CSS custom properties, so
 *   the design-token pipeline cannot reach this file. The values below are the
 *   brand palette mirrored from `design/tokens/vewport.tokens.json`.
 * - No remote images: clients block them by default, so the "logo" is a text
 *   wordmark and the CTA is a styled table cell, never an <img>.
 *
 * SECURITY: every interpolated value (names, org names, device strings, IPs,
 * URLs) is escaped before it reaches markup. Org and inviter names are
 * user-controlled input — treat them as hostile.
 */

/** Brand palette (email-safe mirror of the token file — keep in sync). */
const COLOR = {
  /** Brand blue — accent/CTA background (tokens: --accent, #265fe0). */
  accent: '#265fe0',
  /** Page backdrop behind the card. */
  backdrop: '#f4f6fb',
  /** Card surface. */
  surface: '#ffffff',
  /** Primary text on the card. */
  text: '#1a1d24',
  /** Secondary / footer text. */
  muted: '#6b7280',
  /** Hairline divider. */
  border: '#e5e8ef',
  /** Text on the accent button. */
  onAccent: '#ffffff',
} as const;

const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export interface MailCta {
  label: string;
  url: string;
}

export interface MailFact {
  label: string;
  value: string;
}

export interface MailHtmlOptions {
  /**
   * Hidden preview line inboxes show next to the subject. Defaults to the
   * first paragraph when omitted.
   */
  preheader?: string;
  heading: string;
  /** Plain-text paragraphs; escaped here, embedded `\n` become <br>. */
  paragraphs: string[];
  /** Optional label/value rows (e.g. When / Device / IP on login alerts). */
  facts?: MailFact[];
  cta?: MailCta;
  /** Paragraphs rendered after the CTA (e.g. numbered instructions). */
  paragraphsAfterCta?: string[];
  /** Muted small-print lines under the divider (expiry, ignore-note). */
  footerLines?: string[];
}

/** Minimal HTML entity escape for text interpolated into markup. */
export function escapeMailHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function textToHtml(value: string): string {
  return escapeMailHtml(value).replace(/\n/g, '<br />');
}

function renderParagraphs(paragraphs: string[]): string {
  return paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px 0;font-size:15px;line-height:22px;color:${COLOR.text};">` +
        `${textToHtml(p)}</p>`,
    )
    .join('');
}

/**
 * Bulletproof CTA: a table-cell "button" so it renders solid in Outlook and
 * Gmail alike. The full target URL intentionally appears ONLY in the href —
 * the plain-text part of the same message carries the raw link for clients
 * (and users) that need to see or copy it.
 */
function renderCta(cta: MailCta): string {
  const url = escapeMailHtml(cta.url);
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px 0;">` +
    `<tr><td style="border-radius:8px;background-color:${COLOR.accent};">` +
    `<a href="${url}" target="_blank" rel="noopener" ` +
    `style="display:inline-block;padding:12px 28px;font-family:${FONT_STACK};font-size:15px;` +
    `font-weight:600;line-height:20px;color:${COLOR.onAccent};text-decoration:none;border-radius:8px;">` +
    `${escapeMailHtml(cta.label)}</a>` +
    `</td></tr></table>`
  );
}

function renderFacts(facts: MailFact[]): string {
  const rows = facts
    .map(
      (f) =>
        `<tr>` +
        `<td style="padding:6px 16px 6px 0;font-size:13px;line-height:18px;color:${COLOR.muted};white-space:nowrap;vertical-align:top;">${escapeMailHtml(f.label)}</td>` +
        `<td style="padding:6px 0;font-size:13px;line-height:18px;color:${COLOR.text};vertical-align:top;">${textToHtml(f.value)}</td>` +
        `</tr>`,
    )
    .join('');
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ` +
    `style="margin:0 0 16px 0;padding:12px 16px;width:100%;background-color:${COLOR.backdrop};border-radius:8px;">` +
    `${rows}</table>`
  );
}

export function renderMailHtml(options: MailHtmlOptions): string {
  const preheader = options.preheader ?? options.paragraphs[0] ?? '';
  const footer = (options.footerLines ?? [])
    .map(
      (line) =>
        `<p style="margin:0 0 6px 0;font-size:12px;line-height:18px;color:${COLOR.muted};">${textToHtml(line)}</p>`,
    )
    .join('');

  return (
    `<!DOCTYPE html>` +
    `<html lang="en"><head><meta charset="utf-8" />` +
    `<meta name="viewport" content="width=device-width, initial-scale=1" />` +
    `<title>${escapeMailHtml(options.heading)}</title></head>` +
    `<body style="margin:0;padding:0;background-color:${COLOR.backdrop};">` +
    // Preheader: visible to inbox preview, invisible in the opened mail.
    `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeMailHtml(preheader)}</div>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" ` +
    `style="background-color:${COLOR.backdrop};padding:32px 16px;">` +
    `<tr><td align="center">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" ` +
    `style="max-width:480px;font-family:${FONT_STACK};">` +
    // Wordmark
    `<tr><td style="padding:0 4px 16px 4px;">` +
    `<span style="font-size:20px;font-weight:700;letter-spacing:-0.02em;color:${COLOR.accent};">Vewport</span>` +
    `</td></tr>` +
    // Card
    `<tr><td style="background-color:${COLOR.surface};border:1px solid ${COLOR.border};border-radius:12px;padding:28px;">` +
    `<h1 style="margin:0 0 16px 0;font-size:19px;line-height:26px;font-weight:700;color:${COLOR.text};">` +
    `${escapeMailHtml(options.heading)}</h1>` +
    `${renderParagraphs(options.paragraphs)}` +
    `${options.facts !== undefined && options.facts.length > 0 ? renderFacts(options.facts) : ''}` +
    `${options.cta !== undefined ? renderCta(options.cta) : ''}` +
    `${options.paragraphsAfterCta !== undefined ? renderParagraphs(options.paragraphsAfterCta) : ''}` +
    `${footer.length > 0 ? `<hr style="margin:20px 0;border:none;border-top:1px solid ${COLOR.border};" />${footer}` : ''}` +
    `</td></tr>` +
    // Beneath-card footer
    `<tr><td style="padding:16px 4px 0 4px;">` +
    `<p style="margin:0;font-size:12px;line-height:18px;color:${COLOR.muted};">` +
    `Vewport &middot; digital signage &middot; ` +
    `<a href="https://vewport.com" target="_blank" rel="noopener" style="color:${COLOR.muted};">vewport.com</a>` +
    `</p>` +
    `</td></tr>` +
    `</table>` +
    `</td></tr></table>` +
    `</body></html>`
  );
}
