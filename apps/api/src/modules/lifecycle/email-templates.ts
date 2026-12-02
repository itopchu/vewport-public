/**
 * Lifecycle email templates — typed builders returning `{subject, html, text}`.
 *
 * Plain typed HTML (not react-email JSX) so they compile in the NestJS build
 * with no extra JSX/tsconfig wiring; the rendered output is the same email HTML
 * either way. Every template leads with a useful action (value-first) and ends
 * with the shared footer carrying "Manage emails" + a working unsubscribe link.
 */

export interface EmailContext {
  firstName: string;
  /** Dashboard origin, e.g. https://app.vewport.com */
  appUrl: string;
  /** Email-preferences page URL (login required). */
  manageUrl: string;
  /** One-click unsubscribe URL (no login). */
  unsubscribeUrl: string;
  /** Days until the free period ends (countdown campaigns only). */
  daysLeft?: number;
  /** Human-readable dunning grace deadline date (dunning campaigns only). */
  graceDeadline?: string;
  /** Workspace name the billing notice concerns (billing campaigns only). */
  orgName?: string;
  /** Effective screen limit (screen-quota campaigns only). */
  screenLimit?: number;
  /** Current non-sample screen count (screen-quota campaigns only). */
  screenCount?: number;
  /** Names of the screens that were disabled (quota-enforced campaign only). */
  disabledScreens?: string[];
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const BRAND = '#265fe0';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Shared responsive HTML shell + footer. `bodyHtml` is trusted template HTML. */
function layout(opts: {
  previewText: string;
  bodyHtml: string;
  ctx: EmailContext;
}): string {
  const { previewText, bodyHtml, ctx } = opts;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
</head>
<body style="margin:0;background:#f4f6fb;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a2230;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(previewText)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6fb;padding:24px 0;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e6eaf2;">
<tr><td style="padding:24px 28px 8px;">
<span style="display:inline-block;width:28px;height:28px;border-radius:7px;background:${BRAND};color:#fff;font-weight:700;text-align:center;line-height:28px;">V</span>
<span style="font-weight:600;font-size:16px;margin-left:8px;vertical-align:middle;">Vewport</span>
</td></tr>
<tr><td style="padding:8px 28px 24px;font-size:15px;line-height:1.6;">
${bodyHtml}
</td></tr>
<tr><td style="padding:16px 28px 24px;border-top:1px solid #eef1f7;font-size:12px;line-height:1.6;color:#7a8699;">
You're receiving this because you have a Vewport workspace.
<a href="${ctx.manageUrl}" style="color:${BRAND};">Manage emails</a> ·
<a href="${ctx.unsubscribeUrl}" style="color:${BRAND};">Unsubscribe</a><br>
Vewport — digital signage that runs itself. Hosted in the EU.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function button(href: string, label: string): string {
  return `<a href="${href}" style="display:inline-block;background:${BRAND};color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;font-size:14px;">${escapeHtml(label)}</a>`;
}

function footerTextLines(ctx: EmailContext): string {
  return (
    `\n\n— The Vewport team\n` +
    `Manage emails: ${ctx.manageUrl}\n` +
    `Unsubscribe: ${ctx.unsubscribeUrl}`
  );
}

/** Day-0 welcome (transactional-adjacent). Tailored next step. */
export function welcomeEmail(ctx: EmailContext, includeFreeOffer = true): RenderedEmail {
  const subject = 'Welcome to Vewport — get your first screen live';
  const dashUrl = `${ctx.appUrl}/dashboard`;
  const html = layout({
    previewText: 'Your first screen can be live this afternoon.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">Welcome, ${escapeHtml(ctx.firstName)} 👋</h1>
<p style="margin:0 0 14px;">Vewport runs digital signage on any browser screen — a smart TV, a laptop, or a $35 Raspberry Pi. Three steps to your first live screen:</p>
<ol style="margin:0 0 18px;padding-left:20px;">
<li style="margin-bottom:6px;"><strong>Design</strong> something in the editor (or start from a sample).</li>
<li style="margin-bottom:6px;"><strong>Pair</strong> a screen with a 6-character code.</li>
<li><strong>Schedule</strong> it — and it stays on without you.</li>
</ol>
<p style="margin:0 0 20px;">${button(dashUrl, 'Open your dashboard')}</p>
${includeFreeOffer ? '<p style="margin:0;color:#7a8699;font-size:13px;">Free for 1 month on 1 screen — no card needed.</p>' : ''}`,
  });
  const text =
    `Welcome, ${ctx.firstName}!\n\n` +
    `Vewport runs digital signage on any browser screen. Three steps to go live:\n` +
    `1. Design something in the editor (or start from a sample).\n` +
    `2. Pair a screen with a 6-character code.\n` +
    `3. Schedule it — and it stays on without you.\n\n` +
    `Open your dashboard: ${dashUrl}\n\n` +
    (includeFreeOffer ? `Free for 1 month on 1 screen — no card needed.` : '') +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Free-period countdown (account-status / transactional). Helpful, not fearful. */
export function freeCountdownEmail(ctx: EmailContext): RenderedEmail {
  const days = ctx.daysLeft ?? 0;
  const dayWord = days === 1 ? 'day' : 'days';
  const subject = `Your Vewport screens keep playing for ${days} more ${dayWord}`;
  const billingUrl = `${ctx.appUrl}/billing`;
  const html = layout({
    previewText: `Here's how to keep your screens live past the free period.`,
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">${days} ${dayWord} left on your free period</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — your complimentary 1-month period ends in <strong>${days} ${dayWord}</strong>. Your content is safe either way; after that, a paid plan keeps your screens playing.</p>
<p style="margin:0 0 14px;">Plans start at <strong>€15/mo</strong> (3 screens) and everything you've built stays exactly as it is.</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Choose a plan')}</p>
<p style="margin:0;color:#7a8699;font-size:13px;">No rush — your designs, playlists, and schedules are kept whether or not you upgrade.</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `Your complimentary 1-month period ends in ${days} ${dayWord}. Your content is safe either way; a paid plan keeps your screens playing.\n\n` +
    `Plans start at €15/mo (3 screens) and everything you've built stays as it is.\n\n` +
    `Choose a plan: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Post-expiry win-back (account-status / transactional). Honest about soft-lock. */
export function winbackEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'Your Vewport content is safe — reconnect any time';
  const billingUrl = `${ctx.appUrl}/billing`;
  const html = layout({
    previewText: 'Your designs and playlists are still here whenever you want them.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">Your workspace is right where you left it</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — your free period has ended, so playback is paused, but <strong>nothing was deleted</strong>. Your designs, playlists, and schedules are all still editable.</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Reconnect your screens')}</p>
<p style="margin:0;color:#7a8699;font-size:13px;">Pick any plan and your screens go live again in minutes.</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `Your free period has ended, so playback is paused — but nothing was deleted. Your designs, playlists, and schedules are still editable.\n\n` +
    `Reconnect your screens: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

// ── Billing dunning + screen-quota notices (TRANSACTIONAL) ──────────────────
// All of these are account-status notices about money the customer owes or
// capacity they are losing — they bypass the marketing consent gate, exactly
// like the free-period countdown above. Campaign keys are per-episode
// (suffixed with the pastDueSince/exceededSince epoch) so a NEW past-due
// episode months later re-fires the whole sequence.

/** Stage 1 — a payment just failed; Stripe will retry, nothing lost yet. */
export function dunningPaymentFailedEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'Payment failed for your Vewport subscription';
  const billingUrl = `${ctx.appUrl}/billing`;
  const deadline = ctx.graceDeadline ?? '';
  const orgName = ctx.orgName ?? 'your workspace';
  const html = layout({
    previewText: 'Your screens keep playing — please update your payment method.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">We couldn't process your payment</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — the latest payment for <strong>${escapeHtml(orgName)}</strong> didn't go through. No action has been taken yet: your screens keep playing and your plan is unchanged while we retry the charge.</p>
<p style="margin:0 0 14px;">Please update your payment method before <strong>${escapeHtml(deadline)}</strong> — after that your workspace drops to the Free plan until payment resumes.</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Update payment method')}</p>
<p style="margin:0;color:#7a8699;font-size:13px;">Already fixed it? You can ignore this email — a successful charge clears everything automatically.</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `The latest payment for ${orgName} didn't go through. Your screens keep playing and your plan is unchanged while we retry the charge.\n\n` +
    `Please update your payment method before ${deadline} — after that your workspace drops to the Free plan until payment resumes.\n\n` +
    `Update payment method: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Action-required — the bank wants 3-D Secure / SCA confirmation. */
export function dunningActionRequiredEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'Your bank needs you to confirm a Vewport payment';
  const billingUrl = `${ctx.appUrl}/billing`;
  const orgName = ctx.orgName ?? 'your workspace';
  const html = layout({
    previewText: 'One quick confirmation keeps your subscription active.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">One quick confirmation needed</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — your bank requires an extra confirmation (3-D Secure) before the payment for <strong>${escapeHtml(orgName)}</strong> can complete. Until then the charge is on hold.</p>
<p style="margin:0 0 14px;">Open billing and follow the prompt from your bank — it takes under a minute, and your screens keep playing meanwhile.</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Confirm the payment')}</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `Your bank requires an extra confirmation (3-D Secure) before the payment for ${orgName} can complete.\n\n` +
    `Open billing and follow the prompt from your bank — your screens keep playing meanwhile.\n\n` +
    `Confirm the payment: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Stage 2 — day-7 reminder, still past due. */
export function dunningReminderEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'Reminder: your Vewport payment is still outstanding';
  const billingUrl = `${ctx.appUrl}/billing`;
  const deadline = ctx.graceDeadline ?? '';
  const orgName = ctx.orgName ?? 'your workspace';
  const html = layout({
    previewText: 'Your plan stays active until ' + deadline + ' — update your card to keep it.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">Your payment is still outstanding</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — we still couldn't collect the payment for <strong>${escapeHtml(orgName)}</strong>. Your plan and screens are untouched for now.</p>
<p style="margin:0 0 14px;">If the payment hasn't gone through by <strong>${escapeHtml(deadline)}</strong>, your workspace moves to the Free plan (content is kept, capacity shrinks).</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Update payment method')}</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `We still couldn't collect the payment for ${orgName}. Your plan and screens are untouched for now.\n\n` +
    `If the payment hasn't gone through by ${deadline}, your workspace moves to the Free plan (content is kept, capacity shrinks).\n\n` +
    `Update payment method: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Stage 3 — final warning, downgrade imminent. */
export function dunningFinalWarningEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'Final notice: your Vewport plan downgrades tomorrow';
  const billingUrl = `${ctx.appUrl}/billing`;
  const deadline = ctx.graceDeadline ?? '';
  const orgName = ctx.orgName ?? 'your workspace';
  const html = layout({
    previewText: 'Last chance to keep your paid plan — update your payment method now.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">Final notice before downgrade</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — the payment for <strong>${escapeHtml(orgName)}</strong> is still failing. On <strong>${escapeHtml(deadline)}</strong> your workspace drops to the Free plan: nothing is deleted, but screens beyond the Free limit stop playing.</p>
<p style="margin:0 0 14px;">Updating your payment method now keeps everything exactly as it is.</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Fix payment now')}</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `The payment for ${orgName} is still failing. On ${deadline} your workspace drops to the Free plan: nothing is deleted, but screens beyond the Free limit stop playing.\n\n` +
    `Updating your payment method now keeps everything exactly as it is.\n\n` +
    `Fix payment now: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Sent once the grace window lapsed and the org was downgraded to FREE. */
export function dunningDowngradedEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'Your Vewport workspace moved to the Free plan';
  const billingUrl = `${ctx.appUrl}/billing`;
  const orgName = ctx.orgName ?? 'your workspace';
  const html = layout({
    previewText: 'Nothing was deleted — paying the open invoice restores your plan.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">Your workspace is now on the Free plan</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — the payment for <strong>${escapeHtml(orgName)}</strong> never completed, so the workspace moved to the Free plan. <strong>Nothing was deleted</strong>: designs, playlists, and schedules are all still there.</p>
<p style="margin:0 0 14px;">Settle the open invoice (or pick a plan again) and your paid capacity comes back automatically.</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Restore your plan')}</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `The payment for ${orgName} never completed, so the workspace moved to the Free plan. Nothing was deleted: designs, playlists, and schedules are all still there.\n\n` +
    `Settle the open invoice (or pick a plan again) and your paid capacity comes back automatically.\n\n` +
    `Restore your plan: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Screen quota exceeded — grace window opened, nothing disabled yet. */
export function screenQuotaExceededEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'You have more screens than your Vewport plan includes';
  const billingUrl = `${ctx.appUrl}/billing`;
  const orgName = ctx.orgName ?? 'your workspace';
  const count = ctx.screenCount ?? 0;
  const limit = ctx.screenLimit ?? 0;
  const deadline = ctx.graceDeadline ?? '';
  const html = layout({
    previewText: 'All screens keep playing until ' + deadline + ' — upgrade or remove some.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">Over your screen limit</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — <strong>${escapeHtml(orgName)}</strong> currently runs <strong>${count}</strong> screens but its plan includes <strong>${limit}</strong>. All of them keep playing for now.</p>
<p style="margin:0 0 14px;">If you're still over the limit on <strong>${escapeHtml(deadline)}</strong>, the newest extra screens are paused automatically (never deleted — re-enable them any time you have capacity).</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Upgrade your plan')}</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `${orgName} currently runs ${count} screens but its plan includes ${limit}. All of them keep playing for now.\n\n` +
    `If you're still over the limit on ${deadline}, the newest extra screens are paused automatically (never deleted).\n\n` +
    `Upgrade your plan: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Screen-quota grace lapsed — the named excess screens were disabled. */
export function screenQuotaEnforcedEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'Some Vewport screens were paused to match your plan';
  const billingUrl = `${ctx.appUrl}/billing`;
  const orgName = ctx.orgName ?? 'your workspace';
  const limit = ctx.screenLimit ?? 0;
  const names = ctx.disabledScreens ?? [];
  const listHtml = names
    .map((n) => `<li style="margin-bottom:4px;">${escapeHtml(n)}</li>`)
    .join('');
  const html = layout({
    previewText: 'These screens were paused, not deleted — upgrade to turn them back on.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">Screens paused to match your plan</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — <strong>${escapeHtml(orgName)}</strong> stayed over its <strong>${limit}</strong>-screen limit past the grace window, so these screens were paused (newest first):</p>
<ul style="margin:0 0 14px;padding-left:20px;">${listHtml}</ul>
<p style="margin:0 0 14px;">They are <strong>paused, not deleted</strong> — their pairing and settings are intact. Upgrade (or remove other screens) and re-enable them with one click.</p>
<p style="margin:0 0 20px;">${button(billingUrl, 'Upgrade your plan')}</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `${orgName} stayed over its ${limit}-screen limit past the grace window, so these screens were paused (newest first):\n` +
    names.map((n) => `- ${n}`).join('\n') +
    `\n\nThey are paused, not deleted — their pairing and settings are intact. Upgrade (or remove other screens) and re-enable them with one click.\n\n` +
    `Upgrade your plan: ${billingUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}

/** Dormant re-engagement (MARKETING — consent-gated, respects unsubscribe). */
export function dormantEmail(ctx: EmailContext): RenderedEmail {
  const subject = 'A quick win for your Vewport screens';
  const dashUrl = `${ctx.appUrl}/dashboard`;
  const html = layout({
    previewText: 'Your screens are set up — here is one thing worth trying.',
    ctx,
    bodyHtml: `
<h1 style="font-size:20px;margin:8px 0 12px;">Still here whenever you need it</h1>
<p style="margin:0 0 14px;">Hi ${escapeHtml(ctx.firstName)} — it's been a little while. Your workspace is ready, and here's a quick win: schedule different content by time of day so your screens change themselves (great for menus, promos, or shift messages).</p>
<p style="margin:0 0 20px;">${button(dashUrl, 'Open the scheduler')}</p>`,
  });
  const text =
    `Hi ${ctx.firstName},\n\n` +
    `It's been a little while. Your workspace is ready — here's a quick win: schedule different content by time of day so your screens change themselves.\n\n` +
    `Open the scheduler: ${dashUrl}` +
    footerTextLines(ctx);
  return { subject, html, text };
}
