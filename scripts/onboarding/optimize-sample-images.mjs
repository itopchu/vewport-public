#!/usr/bin/env node
/**
 * Optimize the Imagen-generated Aurora Coffee PNGs into small signage-ready
 * WebPs for the onboarding-sample media library. Run inside the api container
 * (sharp is a native dep there):
 *
 *   docker compose exec -T api node /repo/scripts/onboarding/optimize-sample-images.mjs
 *
 * Reads/writes apps/api/scripts/fixtures/onboarding/. WebPs (16:9, 1600x900,
 * q80) typically land well under 200 KB each so the seeded sample stays far
 * inside the Free-tier 100 MB storage cap (and the seeder additionally tags
 * them isSample so their bytes are excluded from quota).
 */
import { readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// sharp is a native dep of @vewport/api and lives in apps/api/node_modules
// (a separate pnpm/volume scope), so anchor resolution there rather than at
// this script's location under /repo/scripts.
const apiRequire = createRequire(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'api', 'package.json'));
const sharp = apiRequire('sharp');

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIR = join(__dirname, '..', '..', 'apps', 'api', 'scripts', 'fixtures', 'onboarding');

async function main() {
  const files = (await readdir(DIR)).filter((f) => f.endsWith('.png'));
  if (files.length === 0) {
    console.log('No PNGs to optimize.');
    return;
  }
  for (const f of files) {
    const src = join(DIR, f);
    const out = join(DIR, f.replace(/\.png$/, '.webp'));
    const buf = await readFile(src);
    await sharp(buf)
      .resize(1600, 900, { fit: 'cover', position: 'attention' })
      .webp({ quality: 80, effort: 6 })
      .toFile(out);
    const { size } = await stat(out);
    console.log(`${f} -> ${f.replace(/\.png$/, '.webp')}  ${(size / 1024).toFixed(0)} KB`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
