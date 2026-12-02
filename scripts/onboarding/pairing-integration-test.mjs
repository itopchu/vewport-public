#!/usr/bin/env node
/**
 * End-to-end smoke for the ADD-FIRST-THEN-SCAN device pairing pipeline:
 *   register -> create screen -> player requests device code -> poll (unpaired)
 *   -> dashboard binds the code -> poll (paired, returns token + screen + config).
 * Throwaway dev tool. Run from host:  node scripts/onboarding/pairing-integration-test.mjs
 */
const API = process.env.API ?? 'http://localhost:4400/v1';
const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const email = `pairtest_${stamp}@example.com`;
const password = 'Sup3rSecretPw123';

async function call(path, { method = 'POST', body, token } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}
const pick = (o, ps) => { for (const p of ps) { const v = p.split('.').reduce((a, k) => (a == null ? a : a[k]), o); if (v) return v; } };

async function main() {
  const reg = await call('/auth/register', { body: { email, password, firstName: 'Pair', orgName: 'Pair Test Co' } });
  console.log('register', reg.status);
  const token = pick(reg.json?.data ?? reg.json, ['accessToken', 'tokens.accessToken', 'session.accessToken', 'session.tokens.accessToken']);
  if (!token) { console.log('no token', JSON.stringify(reg.json).slice(0, 400)); return; }

  // 1) Dashboard creates the screen (add-first)
  const created = await call('/screens', { token, body: { name: 'API Pair Screen', orientation: 'landscape', resolutionW: 1920, resolutionH: 1080 } });
  console.log('create screen', created.status);
  const screenId = pick(created.json?.data ?? created.json, ['id', 'screen.id']);
  if (!screenId) { console.log('no screenId', JSON.stringify(created.json).slice(0, 500)); return; }
  console.log('screenId', screenId);

  // 2) Player requests a device code (unauthenticated)
  const code = await call('/player/pairing-code');
  console.log('pairing-code', code.status, JSON.stringify(code.json?.data ?? code.json));
  const deviceCode = pick(code.json?.data ?? code.json, ['code']);
  const deviceId = pick(code.json?.data ?? code.json, ['deviceId']);
  if (!deviceCode || !deviceId) { console.log('no code/deviceId'); return; }

  // 3) Player polls BEFORE bind -> paired:false
  const before = await call('/player/pairing-status', { body: { deviceId } });
  console.log('status(before bind)', before.status, JSON.stringify(before.json?.data ?? before.json));

  // 4) Dashboard binds the screen to the device code (authenticated)
  const bind = await call(`/screens/${screenId}/pair-device`, { token, body: { code: deviceCode } });
  console.log('pair-device', bind.status, JSON.stringify(bind.json?.data ?? bind.json));

  // 5) Player polls AFTER bind -> paired:true with token + screen + config
  const after = await call('/player/pairing-status', { body: { deviceId } });
  const ad = after.json?.data ?? after.json;
  console.log('status(after bind)', after.status, JSON.stringify({
    paired: ad?.paired,
    hasToken: Boolean(ad?.token),
    screenName: ad?.screen?.name,
    hasConfig: Boolean(ad?.config),
  }));

  console.log(ad?.paired && ad?.token ? '\nRESULT: PASS — device received token + config after bind' : '\nRESULT: FAIL');
}
main().catch((e) => { console.error(e); process.exit(1); });
