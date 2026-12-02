/**
 * Dependency-free helpers shared by the i18n tooling (build-manifest, check-parity).
 *
 * The placeholder extractor is a small brace-aware ICU MessageFormat walker.
 * It recurses INTO plural/select branch bodies (so nested `{name}` is found)
 * but never mistakes a branch's literal text (e.g. "1 screen left") for an
 * argument — which a naive `\{(\w+)\}` regex would. We can't use
 * @formatjs/icu-messageformat-parser here: pnpm's strict node_modules makes it
 * unresolvable from a bare script, so we keep this self-contained.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path to apps/web/messages. */
export const MESSAGES_DIR = path.resolve(HERE, '..', '..', 'apps', 'web', 'messages');

/** The source-of-truth locale every other locale is measured against. */
export const SOURCE_LOCALE = 'en';

/** Locale codes with a committed `<code>.json` (ignores `_`-prefixed meta files). */
export function localeCodes() {
  return fs
    .readdirSync(MESSAGES_DIR)
    .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}

export function loadLocale(code) {
  return JSON.parse(fs.readFileSync(path.join(MESSAGES_DIR, `${code}.json`), 'utf8'));
}

/** Flatten a nested message object into `{ 'a.b.c': 'value' }`. */
export function flatten(obj, prefix = '', acc = {}) {
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      flatten(value, full, acc);
    } else {
      acc[full] = value;
    }
  }
  return acc;
}

/**
 * Extract the ICU argument names + complex-arg types from a message.
 * Returns `{ args: string[], types: string[] }`, both sorted & de-duped.
 * `args` is what a translator MUST preserve verbatim (e.g. `error`, `count`);
 * `types` flags ICU constructs (`plural`/`select`/…) whose skeleton must stay.
 */
export function extractArgs(message) {
  if (typeof message !== 'string') return { args: [], types: [] };
  const args = new Set();
  const types = new Set();
  let i = 0;
  const isIdent = (c) => c !== undefined && /[A-Za-z0-9_]/.test(c);
  const isWs = (c) => c !== undefined && /\s/.test(c);

  const skipWs = () => {
    while (i < message.length && isWs(message[i])) i++;
  };
  const readIdent = () => {
    let s = '';
    while (i < message.length && isIdent(message[i])) {
      s += message[i];
      i++;
    }
    return s;
  };

  const parseMessage = (stopOnBrace) => {
    while (i < message.length) {
      const c = message[i];
      if (c === '}' && stopOnBrace) return;
      if (c === '{') {
        i++;
        parseArgument();
      } else {
        i++;
      }
    }
  };

  const parseBranches = () => {
    // `selector { body } selector { body } …` until the closing `}`
    while (i < message.length) {
      skipWs();
      if (message[i] === '}') return;
      // selector token (=1, one, other, …)
      while (i < message.length && !isWs(message[i]) && message[i] !== '{' && message[i] !== '}') i++;
      skipWs();
      if (message[i] === '{') {
        i++;
        parseMessage(true);
        if (message[i] === '}') i++;
      } else {
        return; // malformed — bail defensively
      }
    }
  };

  const skipToClose = () => {
    let depth = 1;
    while (i < message.length && depth > 0) {
      if (message[i] === '{') depth++;
      else if (message[i] === '}') {
        depth--;
        if (depth === 0) return;
      }
      i++;
    }
  };

  const parseArgument = () => {
    skipWs();
    const name = readIdent();
    if (!name) return;
    skipWs();
    if (message[i] === '}') {
      args.add(name);
      i++;
      return;
    }
    if (message[i] === ',') {
      i++;
      skipWs();
      const type = readIdent();
      args.add(name);
      if (type) types.add(type);
      skipWs();
      if (message[i] === ',') {
        i++;
        if (type === 'plural' || type === 'select' || type === 'selectordinal') {
          parseBranches();
        } else {
          skipToClose();
        }
      }
      if (message[i] === '}') i++;
    }
  };

  parseMessage(false);
  return { args: [...args].sort(), types: [...types].sort() };
}
