#!/usr/bin/env node
/**
 * One-shot helper to create the Vewport product + price catalog on
 * Stripe. Run once per environment (dev, staging, prod) with a valid
 * STRIPE_SECRET_KEY in the shell env. The output lines can be pasted into
 * the matching .env file.
 *
 * Usage:
 *   STRIPE_SECRET_KEY=sk_test_... node scripts/stripe-bootstrap.mjs
 *
 * If BILLING_STUB_MODE=true (default in .env.example), the script exits
 * with a friendly reminder instead of calling Stripe.
 */

import 'dotenv/config';

const STUB = (process.env.BILLING_STUB_MODE ?? 'true').toLowerCase() === 'true';
const SECRET = process.env.STRIPE_SECRET_KEY;

const PLAN_CATALOG = [
  {
    envKey: 'BILLING_PRICE_STARTER',
    productName: 'Vewport Starter',
    description: 'Up to 5 screens, 5 GB storage, 50 designs, 3 team members.',
    unitAmountUsd: 29,
  },
  {
    envKey: 'BILLING_PRICE_PROFESSIONAL',
    productName: 'Vewport Professional',
    description: 'Up to 25 screens, 25 GB storage, unlimited designs, 10 team members.',
    unitAmountUsd: 99,
  },
  {
    envKey: 'BILLING_PRICE_ENTERPRISE',
    productName: 'Vewport Enterprise',
    description: 'Unlimited screens, storage, designs, and seats.',
    unitAmountUsd: 499,
  },
];

const ADDON = {
  envKey: 'BILLING_PRICE_SCREEN_ADDON',
  productName: 'Vewport Screen Add-On',
  description: 'Adds one additional screen slot to any paid plan.',
  unitAmountUsd: 10,
};

function exit(msg, code = 0) {
  console.log(msg);
  process.exit(code);
}

if (STUB) {
  exit(
    [
      'BILLING_STUB_MODE is true — skipping Stripe bootstrap.',
      'In stub mode, set any non-empty placeholders for:',
      '  BILLING_PRICE_STARTER, BILLING_PRICE_PROFESSIONAL,',
      '  BILLING_PRICE_ENTERPRISE, BILLING_PRICE_SCREEN_ADDON.',
      '',
      'Re-run with BILLING_STUB_MODE=false and a real STRIPE_SECRET_KEY',
      'to provision a Stripe product catalog.',
    ].join('\n'),
    0,
  );
}

if (!SECRET || SECRET.length === 0 || SECRET.startsWith('sk_test_xxxx')) {
  exit(
    'STRIPE_SECRET_KEY is not set to a real value — aborting. Set it in .env first.',
    1,
  );
}

async function main() {
  const { default: Stripe } = await import('stripe');
  const client = new Stripe(SECRET, { apiVersion: '2024-06-20' });

  const lines = [];
  console.log('Creating Vewport product catalog on Stripe…\n');

  for (const entry of PLAN_CATALOG) {
    const product = await client.products.create({
      name: entry.productName,
      description: entry.description,
    });
    const price = await client.prices.create({
      product: product.id,
      currency: 'usd',
      unit_amount: entry.unitAmountUsd * 100,
      recurring: { interval: 'month' },
    });
    console.log(
      '  ' + entry.productName + ' → product ' + product.id + ', price ' + price.id,
    );
    lines.push(entry.envKey + '=' + price.id);
  }

  const addonProduct = await client.products.create({
    name: ADDON.productName,
    description: ADDON.description,
  });
  const addonPrice = await client.prices.create({
    product: addonProduct.id,
    currency: 'usd',
    unit_amount: ADDON.unitAmountUsd * 100,
    recurring: { interval: 'month' },
  });
  console.log(
    '  ' + ADDON.productName + ' → product ' + addonProduct.id + ', price ' + addonPrice.id,
  );
  lines.push(ADDON.envKey + '=' + addonPrice.id);

  console.log('\nDone. Paste these into your .env:\n');
  console.log(lines.join('\n'));
}

main().catch((err) => {
  console.error('Bootstrap failed:', err?.message ?? err);
  process.exit(1);
});
