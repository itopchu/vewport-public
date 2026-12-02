#!/usr/bin/env node
/**
 * End-to-end smoke for the Vewport onboarding sample seeder: register a fresh
 * Free org, complete the welcome questionnaire with seedSamples:true, and print
 * the seed result. Throwaway dev tool (not shipped). Run from host:
 *   node scripts/onboarding/seed-integration-test.mjs
 */
const API = process.env.API ?? 'http://localhost:4400/v1';
const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const email = `seedtest_${stamp}@example.com`;
const password = 'Sup3rSecretPw123';

function pick(obj, paths) {
  for (const p of paths) {
    const v = p.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
    if (v) return v;
  }
  return undefined;
}

async function jpost(path, body, token) {
  const res = await fetch(API + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function main() {
  console.log('register', email);
  const reg = await jpost('/auth/register', {
    email,
    password,
    firstName: 'Seed',
    orgName: 'Seed Test Co',
  });
  console.log('register status', reg.status);
  if (reg.status >= 400) {
    console.log(JSON.stringify(reg.json).slice(0, 600));
    return;
  }
  const data = reg.json?.data ?? reg.json;
  const token = pick(data, [
    'accessToken',
    'tokens.accessToken',
    'session.accessToken',
    'session.tokens.accessToken',
  ]);
  const orgId = pick(data, [
    'organization.id',
    'org.id',
    'activeOrgId',
    'user.activeOrgId',
    'session.activeOrgId',
  ]);
  console.log('token?', Boolean(token), 'orgId', orgId);
  if (!token) {
    console.log('register response keys:', JSON.stringify(Object.keys(data ?? {})));
    console.log(JSON.stringify(data).slice(0, 800));
    return;
  }

  console.log('complete onboarding (seedSamples:true)...');
  const done = await jpost(
    '/onboarding/complete',
    { profile: { useCase: 'retail', goal: 'promotions', screenScale: 'one' }, seedSamples: true },
    token,
  );
  console.log('complete status', done.status);
  console.log(JSON.stringify(done.json, null, 2).slice(0, 2000));
  // emit orgId for the DB inspection step
  console.log('ORGID=' + (orgId ?? '(unknown)'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
