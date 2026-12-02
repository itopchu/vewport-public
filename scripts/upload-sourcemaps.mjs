#!/usr/bin/env node
/**
 * Vewport — Sentry source-map upload script.
 *
 * Uploads source maps to Sentry when SENTRY_AUTH_TOKEN + SENTRY_ORG +
 * SENTRY_PROJECT are set. CI without those env vars sees a clean
 * skip (exit 0). This is intentional: every developer / CI runner
 * does NOT need a Sentry token, but production deploys do.
 *
 * Without source-map upload, Sentry shows minified stack traces and
 * operators get unactionable error reports. Tagging the upload with a
 * release identifier (commit SHA preferred) is what lets Sentry match
 * minified stacks at runtime to the original sources.
 *
 * Usage:
 *   SENTRY_AUTH_TOKEN=... SENTRY_ORG=... SENTRY_PROJECT=... \
 *     node scripts/upload-sourcemaps.mjs
 *
 * Pre-requisite: each app's `pnpm build` must have run first so the
 * dist / .next / build directories contain the .map files.
 *
 * Optional env:
 *   SENTRY_RELEASE   default: current git SHA via `git rev-parse HEAD`.
 *   SENTRY_URL       default: https://sentry.io/  (override for self-hosted).
 *   SOURCEMAPS_APPS  comma-list of apps to upload — useful for partial CI
 *                    runs. Default: "api,web,player". Unknown values fail
 *                    pre-flight.
 *
 * Exit codes:
 *   0  — success OR cleanly skipped (env vars unset).
 *   1  — sentry-cli call failed for at least one app.
 *   2  — pre-flight failure (no build artifacts found, unknown app, etc).
 */

import { spawnSync, execSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

/**
 * Per-app build-output config. `dir` is where source maps live AFTER a
 * successful build. `urlPrefix` is the path Sentry uses to match the
 * minified files to the source-maps at runtime — for browser apps this
 * mirrors the URL path of the served bundle; for node it's '~/'.
 */
const APP_CONFIGS = Object.freeze({
  api: Object.freeze({
    label: 'apps/api (NestJS server)',
    dir: resolve(REPO_ROOT, 'apps/api/dist'),
    urlPrefix: '~/dist',
    rewrite: true,
  }),
  web: Object.freeze({
    label: 'apps/web (Next.js)',
    dir: resolve(REPO_ROOT, 'apps/web/.next'),
    urlPrefix: '~/_next',
    rewrite: false,
  }),
  player: Object.freeze({
    label: 'apps/player (Vite)',
    dir: resolve(REPO_ROOT, 'apps/player/dist'),
    urlPrefix: '~/',
    rewrite: true,
  }),
});

function log(message) {
  const ts = new Date().toISOString();
  process.stdout.write('[' + ts + '] [sc-sourcemaps] ' + message + '\n');
}

function logError(message) {
  const ts = new Date().toISOString();
  process.stderr.write('[' + ts + '] [sc-sourcemaps] ERROR: ' + message + '\n');
}

/**
 * Resolves the release identifier the upload should be tagged with.
 * Order: explicit SENTRY_RELEASE env -> git rev-parse HEAD ->
 * timestamp fallback (so a detached / non-git build still has a stable
 * release name).
 */
function resolveRelease() {
  const explicit = process.env.SENTRY_RELEASE;
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit.trim();
  }
  try {
    const sha = execSync('git rev-parse HEAD', {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (sha.length > 0) {
      return sha;
    }
  } catch {
    // Not a git checkout, or git not installed — fall through.
  }
  return 'vewport@' + new Date().toISOString().replace(/[:.]/g, '-');
}

/**
 * Resolves which apps to upload based on SOURCEMAPS_APPS. Returns the
 * ordered list of app keys. Throws on an unknown app name.
 */
function resolveApps() {
  const raw = process.env.SOURCEMAPS_APPS;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return ['api', 'web', 'player'];
  }
  const parts = raw
    .split(',')
    .map((piece) => piece.trim())
    .filter((piece) => piece.length > 0);
  for (const part of parts) {
    if (!Object.prototype.hasOwnProperty.call(APP_CONFIGS, part)) {
      throw new Error(
        'SOURCEMAPS_APPS contains unknown app "' +
          part +
          '" (allowed: ' +
          Object.keys(APP_CONFIGS).join(', ') +
          ')',
      );
    }
  }
  return parts;
}

/**
 * Resolves the local sentry-cli binary. Prefers the workspace-installed
 * version (transitive via @sentry/nextjs in apps/web); falls back to a
 * PATH lookup so CI runners with their own sentry-cli still work.
 */
function resolveSentryCliInvocation() {
  // The pnpm-installed @sentry/cli ships as a JS shim that downloads/
  // delegates to the native binary. Spawning via `node <script>` keeps
  // us cross-platform without depending on the .bin shim being on PATH.
  const candidate = resolve(
    REPO_ROOT,
    'node_modules/@sentry/cli/bin/sentry-cli',
  );
  if (existsSync(candidate)) {
    return { command: process.execPath, baseArgs: [candidate] };
  }
  // Fallback: assume `sentry-cli` exists on PATH (e.g. installed
  // globally on a CI runner image). spawnSync will surface ENOENT
  // with a clear message if it doesn't.
  return { command: 'sentry-cli', baseArgs: [] };
}

/**
 * Runs sentry-cli for a single app. Returns the exit code.
 */
function uploadOne({ appKey, config, release, invocation, authToken, org, project }) {
  log('▶ ' + appKey + ' — ' + config.label);
  log('  release=' + release + '  dir=' + config.dir);

  if (!existsSync(config.dir)) {
    logError(
      appKey +
        ': build directory not found at ' +
        config.dir +
        ' — run `pnpm --filter @vewport/' +
        appKey +
        ' build` first.',
    );
    return 2;
  }
  const dirStat = statSync(config.dir);
  if (!dirStat.isDirectory()) {
    logError(appKey + ': ' + config.dir + ' exists but is not a directory.');
    return 2;
  }

  const cliArgs = [
    ...invocation.baseArgs,
    'releases',
    'files',
    release,
    'upload-sourcemaps',
    config.dir,
    '--url-prefix',
    config.urlPrefix,
    '--ignore-file',
    '.gitignore',
    '--ext',
    'js',
    '--ext',
    'mjs',
    '--ext',
    'cjs',
    '--ext',
    'map',
  ];
  if (config.rewrite) {
    cliArgs.push('--rewrite');
  }

  const env = {
    ...process.env,
    SENTRY_AUTH_TOKEN: authToken,
    SENTRY_ORG: org,
    SENTRY_PROJECT: project,
  };
  const sentryUrl = process.env.SENTRY_URL;
  if (typeof sentryUrl === 'string' && sentryUrl.trim().length > 0) {
    env.SENTRY_URL = sentryUrl;
  }

  const result = spawnSync(invocation.command, cliArgs, {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
  });

  if (result.error) {
    logError(appKey + ': failed to spawn sentry-cli: ' + result.error.message);
    return 1;
  }
  const code = typeof result.status === 'number' ? result.status : 1;
  if (code === 0) {
    log('✔ ' + appKey + ': source maps uploaded.');
  } else {
    logError(appKey + ': sentry-cli exited with code=' + code);
  }
  return code;
}

/**
 * Tags the release as deployed (associates the release with this commit
 * + timestamp so Sentry knows which release a captured event belongs to).
 * Idempotent — re-running for the same release no-ops on Sentry's side.
 */
function ensureRelease({ release, invocation, authToken, org, project }) {
  const args = [
    ...invocation.baseArgs,
    'releases',
    'new',
    release,
  ];
  const env = {
    ...process.env,
    SENTRY_AUTH_TOKEN: authToken,
    SENTRY_ORG: org,
    SENTRY_PROJECT: project,
  };
  const sentryUrl = process.env.SENTRY_URL;
  if (typeof sentryUrl === 'string' && sentryUrl.trim().length > 0) {
    env.SENTRY_URL = sentryUrl;
  }
  const result = spawnSync(invocation.command, args, {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
  });
  if (result.error) {
    logError('failed to spawn sentry-cli for release create: ' + result.error.message);
    return 1;
  }
  return typeof result.status === 'number' ? result.status : 1;
}

function main() {
  const authToken = process.env.SENTRY_AUTH_TOKEN;
  const org = process.env.SENTRY_ORG;
  const project = process.env.SENTRY_PROJECT;

  const missing = [];
  if (!authToken || authToken.trim().length === 0) missing.push('SENTRY_AUTH_TOKEN');
  if (!org || org.trim().length === 0) missing.push('SENTRY_ORG');
  if (!project || project.trim().length === 0) missing.push('SENTRY_PROJECT');

  if (missing.length > 0) {
    log(
      'skipping — missing env: ' +
        missing.join(', ') +
        ' (this is a no-op in CI / dev).',
    );
    process.exit(0);
  }

  let apps;
  try {
    apps = resolveApps();
  } catch (preflightError) {
    const msg =
      preflightError instanceof Error
        ? preflightError.message
        : String(preflightError);
    logError('pre-flight: ' + msg);
    process.exit(2);
  }

  const release = resolveRelease();
  const invocation = resolveSentryCliInvocation();

  log('Sentry source-map upload starting');
  log('  org=' + org + '  project=' + project + '  release=' + release);
  log('  apps=' + apps.join(','));

  // Pre-flight: verify every requested app has a build dir BEFORE we
  // make any network calls. Failing fast with code=2 is much friendlier
  // than half-uploading and then erroring on app #3.
  for (const appKey of apps) {
    const config = APP_CONFIGS[appKey];
    if (!existsSync(config.dir)) {
      logError(
        'pre-flight: ' +
          appKey +
          ' build dir missing at ' +
          config.dir +
          ' — run `pnpm build` first.',
      );
      process.exit(2);
    }
  }

  const releaseCode = ensureRelease({
    release,
    invocation,
    authToken,
    org,
    project,
  });
  if (releaseCode !== 0) {
    logError(
      'sentry-cli failed to create/update release ' + release + ' (exit=' + releaseCode + ')',
    );
    process.exit(1);
  }

  let aggregateCode = 0;
  for (const appKey of apps) {
    const config = APP_CONFIGS[appKey];
    const code = uploadOne({
      appKey,
      config,
      release,
      invocation,
      authToken,
      org,
      project,
    });
    if (code !== 0 && aggregateCode === 0) {
      aggregateCode = code;
    } else if (code !== 0 && code > aggregateCode) {
      aggregateCode = code;
    }
  }

  if (aggregateCode === 0) {
    log('All source maps uploaded successfully for release ' + release);
  } else {
    logError(
      'Source-map upload finished with errors (exit=' + aggregateCode + ').',
    );
  }
  process.exit(aggregateCode);
}

try {
  main();
} catch (error) {
  const err = error instanceof Error ? error : new Error(String(error));
  logError(err.message);
  if (err.stack) {
    process.stderr.write(err.stack + '\n');
  }
  process.exit(1);
}
