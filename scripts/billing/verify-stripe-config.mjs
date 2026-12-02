#!/usr/bin/env node
// ---------------------------------------------------------------------------
// verify-stripe-config.mjs — Billing go-live preflight (Phase 0).
//
// Validates that the Stripe billing env is wired the way the RUNTIME actually
// reads it, BEFORE flipping BILLING_STUB_MODE=false in production. Catches the
// #1 go-live failure mode: setting the wrong env var names (the legacy
// STRIPE_PRICE_* are dead config; the runtime resolves BILLING_PRICE_* only —
// see billing.service.ts planFromPriceId), or a price that is inactive /
// one-time / on the wrong interval / wrong currency, or a missing webhook.
//
// Zero dependencies: talks to the Stripe REST API via global fetch (Node 18+).
// Read-only — it never creates, charges, or mutates anything in Stripe.
//
// USAGE (run against TEST mode first, then live):
//   STRIPE_SECRET_KEY=sk_test_... \
//   STRIPE_WEBHOOK_SECRET=whsec_... \
//   BILLING_STUB_MODE=false \
//   BILLING_PRICE_STARTER=price_... BILLING_PRICE_PROFESSIONAL=price_... \
//   BILLING_PRICE_CUSTOM_SCREEN=price_... BILLING_PRICE_CUSTOM_SEAT=price_... \
//   node scripts/billing/verify-stripe-config.mjs
//
//   # or, with the ct100 prod env file:
//   docker compose --env-file .env.prod run --rm --no-deps api \
//     node /app/scripts/billing/verify-stripe-config.mjs   # (mount/path may vary)
//
// Optional flags:
//   --expected-api=https://api.example.com   Assert the registered webhook URL
//                                            points at this API origin.
//   --webhook-path=/v1/billing/webhook       Override the expected webhook path.
//
// Exit code 0 = all required checks PASS. Non-zero = at least one FAIL.
// ---------------------------------------------------------------------------

const STRIPE_API = 'https://api.stripe.com/v1';
const WEBHOOK_PATH = argValue('--webhook-path') ?? '/v1/billing/webhook';
const EXPECTED_API = argValue('--expected-api') ?? null;

// The 7 webhook events the dunning/grace + plan-apply paths depend on.
const REQUIRED_EVENTS = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.payment_action_required',
];

// Expected shape per BILLING_PRICE_* env, derived from the live pricing model
// (docs/BILLING_MODEL.md). amount is in MINOR units (cents). A mismatch on
// `amount`/`currency` is a WARN (operator may price differently); a mismatch on
// existence/active/recurring/interval is a FAIL (it breaks the model).
const PRICE_SPECS = [
  { env: 'BILLING_PRICE_STARTER',            required: true,  interval: 'month', amount: 1500, currency: 'eur', label: 'Starter (€15/mo)' },
  { env: 'BILLING_PRICE_PROFESSIONAL',       required: true,  interval: 'month', amount: 5000, currency: 'eur', label: 'Professional (€50/mo)' },
  { env: 'BILLING_PRICE_CUSTOM_SCREEN',      required: true,  interval: 'month', amount: 500,  currency: 'eur', label: 'Custom screen-unit (€5/mo, 1 screen + 5 GB)' },
  { env: 'BILLING_PRICE_CUSTOM_SEAT',        required: true,  interval: 'month', amount: 100,  currency: 'eur', label: 'Custom seat-unit (€1/mo)' },
  { env: 'BILLING_PRICE_STARTER_ANNUAL',     required: false, interval: 'year',  amount: null, currency: 'eur', label: 'Starter annual (interval=year)' },
  { env: 'BILLING_PRICE_PROFESSIONAL_ANNUAL',required: false, interval: 'year',  amount: null, currency: 'eur', label: 'Professional annual (interval=year)' },
  { env: 'BILLING_PRICE_SCREEN_ADDON',       required: false, interval: 'month', amount: null, currency: 'eur', label: 'Screen add-on (named-plan +1 screen)' },
  { env: 'BILLING_PRICE_ENTERPRISE',         required: false, interval: null,    amount: null, currency: 'eur', label: 'Enterprise (optional)' },
];

const results = [];
let hasFail = false;

function argValue(flag) {
  const hit = process.argv.find((a) => a.startsWith(flag + '='));
  return hit ? hit.slice(flag.length + 1) : undefined;
}

function record(level, name, message) {
  results.push({ level, name, message });
  if (level === 'FAIL') hasFail = true;
}

async function stripeGet(path) {
  const key = process.env.STRIPE_SECRET_KEY;
  const res = await fetch(STRIPE_API + path, {
    headers: { Authorization: 'Bearer ' + key, 'Stripe-Version': '2024-06-20' },
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

function checkEnvPreflight() {
  const stub = (process.env.BILLING_STUB_MODE ?? 'true').toLowerCase();
  if (stub !== 'false') {
    record('FAIL', 'BILLING_STUB_MODE', `is "${stub}" — must be "false" to collect real charges. (It defaults to "true".)`);
  } else {
    record('PASS', 'BILLING_STUB_MODE', 'false — real charging mode.');
  }

  const allowStub = (process.env.BILLING_ALLOW_STUB_IN_PROD ?? '').toLowerCase();
  if (allowStub === 'true') {
    record('WARN', 'BILLING_ALLOW_STUB_IN_PROD', 'is "true" — REMOVE it before go-live so the fail-fast boot guard re-arms against an accidental stubbed-prod regression.');
  } else {
    record('PASS', 'BILLING_ALLOW_STUB_IN_PROD', 'unset/false — boot guard armed.');
  }

  if (!process.env.STRIPE_SECRET_KEY) {
    record('FAIL', 'STRIPE_SECRET_KEY', 'unset — cannot talk to Stripe.');
  } else {
    const k = process.env.STRIPE_SECRET_KEY;
    const mode = k.startsWith('sk_live_') ? 'LIVE' : k.startsWith('sk_test_') ? 'test' : 'UNKNOWN';
    record(mode === 'UNKNOWN' ? 'WARN' : 'PASS', 'STRIPE_SECRET_KEY', `present (${mode} mode).`);
  }

  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    record('FAIL', 'STRIPE_WEBHOOK_SECRET', 'unset — webhook signature verification will reject every event, so no payment will ever apply a plan.');
  } else {
    record('PASS', 'STRIPE_WEBHOOK_SECRET', 'present.');
  }
}

async function checkPrices() {
  const seenIds = new Map(); // detect two plans sharing a price id
  for (const spec of PRICE_SPECS) {
    const id = process.env[spec.env];
    if (!id) {
      record(spec.required ? 'FAIL' : 'WARN', spec.env,
        spec.required
          ? `unset — ${spec.label} cannot be sold. (Note: legacy STRIPE_PRICE_* vars are DEAD; the runtime reads BILLING_PRICE_* only.)`
          : `unset — optional (${spec.label} stays disabled; checkout returns a clean 400).`);
      continue;
    }
    if (seenIds.has(id)) {
      record('FAIL', spec.env, `shares price id ${id} with ${seenIds.get(id)} — each plan/SKU needs its own Stripe price, or plan resolution is ambiguous.`);
    }
    seenIds.set(id, spec.env);

    const { ok, status, body } = await stripeGet(`/prices/${encodeURIComponent(id)}?expand[]=product`);
    if (!ok) {
      record('FAIL', spec.env, `Stripe says price ${id} is not retrievable (HTTP ${status}${body?.error?.message ? ': ' + body.error.message : ''}). Wrong id, or key is for a different account/mode.`);
      continue;
    }
    const problems = [];
    const warns = [];
    if (body.active === false) problems.push('price is ARCHIVED/inactive');
    if (body.type !== 'recurring') problems.push(`type is "${body.type}" (must be recurring/subscription)`);
    if (spec.interval && body.recurring && body.recurring.interval !== spec.interval) {
      problems.push(`billing interval is "${body.recurring.interval}" (expected "${spec.interval}")`);
    }
    if (spec.currency && body.currency && body.currency !== spec.currency) {
      warns.push(`currency is "${body.currency}" (model uses "${spec.currency}")`);
    }
    if (spec.amount != null && typeof body.unit_amount === 'number' && body.unit_amount !== spec.amount) {
      warns.push(`amount is ${(body.unit_amount / 100).toFixed(2)} ${(body.currency || '').toUpperCase()} (model expects ${(spec.amount / 100).toFixed(2)})`);
    }
    const desc = `${spec.label} → ${id}` + (body.unit_amount != null ? ` (${(body.unit_amount / 100).toFixed(2)} ${(body.currency || '').toUpperCase()}/${body.recurring?.interval ?? '?'})` : '');
    if (problems.length) {
      record('FAIL', spec.env, `${desc} — ${problems.join('; ')}.`);
    } else if (warns.length) {
      record('WARN', spec.env, `${desc} — ${warns.join('; ')}. Confirm this is intentional.`);
    } else {
      record('PASS', spec.env, desc);
    }
  }
}

async function checkWebhook() {
  const { ok, status, body } = await stripeGet('/webhook_endpoints?limit=100');
  if (!ok) {
    record('FAIL', 'webhook', `could not list Stripe webhook endpoints (HTTP ${status}).`);
    return;
  }
  const endpoints = Array.isArray(body.data) ? body.data : [];
  const candidates = endpoints.filter((e) => typeof e.url === 'string' && e.url.endsWith(WEBHOOK_PATH));
  const matching = EXPECTED_API
    ? candidates.filter((e) => e.url.startsWith(EXPECTED_API))
    : candidates;

  if (!matching.length) {
    record('FAIL', 'webhook.endpoint',
      `no Stripe webhook endpoint whose URL ends with "${WEBHOOK_PATH}"${EXPECTED_API ? ` under ${EXPECTED_API}` : ''}. Register one → it produces STRIPE_WEBHOOK_SECRET. Without it, paid checkouts never upgrade the org.`);
    return;
  }
  for (const e of matching) {
    if (e.status !== 'enabled') {
      record('FAIL', 'webhook.status', `endpoint ${e.url} is "${e.status}" (must be enabled).`);
      continue;
    }
    const events = Array.isArray(e.enabled_events) ? e.enabled_events : [];
    const wildcard = events.includes('*');
    const missing = wildcard ? [] : REQUIRED_EVENTS.filter((ev) => !events.includes(ev));
    if (missing.length) {
      record('FAIL', 'webhook.events', `endpoint ${e.url} is missing required events: ${missing.join(', ')}.`);
    } else {
      record('PASS', 'webhook', `${e.url} enabled, ${wildcard ? 'all events (*)' : 'all 7 required events'} subscribed.`);
    }
  }
}

function printReport() {
  const order = { FAIL: 0, WARN: 1, PASS: 2 };
  results.sort((a, b) => order[a.level] - order[b.level]);
  const icon = { PASS: '✓', WARN: '!', FAIL: '✗' };
  console.log('\n  Stripe billing go-live preflight\n  ' + '─'.repeat(60));
  for (const r of results) {
    console.log(`  [${icon[r.level]}] ${r.level.padEnd(4)} ${r.name}\n        ${r.message}`);
  }
  const fails = results.filter((r) => r.level === 'FAIL').length;
  const warns = results.filter((r) => r.level === 'WARN').length;
  console.log('  ' + '─'.repeat(60));
  console.log(`  ${fails} FAIL · ${warns} WARN · ${results.length - fails - warns} PASS`);
  if (fails === 0) {
    console.log('\n  ✓ Config is consistent. Next: drive one real TEST-MODE checkout end to end\n    (Stripe test card 4242 4242 4242 4242) and confirm the org plan flips via\n    the webhook, then run a Stripe test-clock past_due→downgrade cycle.\n    See docs/deploy/BILLING_GOLIVE.md §4.\n');
  } else {
    console.log('\n  ✗ Fix the FAIL rows before setting BILLING_STUB_MODE=false in prod.\n');
  }
}

async function main() {
  if (!process.env.STRIPE_SECRET_KEY) {
    // Still run the env preflight so the operator sees what's missing, then bail
    // before any network call.
    checkEnvPreflight();
    printReport();
    process.exit(hasFail ? 1 : 0);
  }
  checkEnvPreflight();
  try {
    await checkPrices();
    await checkWebhook();
  } catch (err) {
    record('FAIL', 'stripe.api', `request failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  printReport();
  process.exit(hasFail ? 1 : 0);
}

main();
