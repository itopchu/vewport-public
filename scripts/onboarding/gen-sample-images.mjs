#!/usr/bin/env node
/**
 * Generate the Vewport onboarding-sample brand imagery via the Google Imagen
 * API. The sample workspace is a VEWPORT SELF-SHOWCASE — it advertises the
 * product and makes a new user feel they are in a polished, real signage
 * platform. So the imagery is brand-blue (#265fe0) and signage-in-context, not
 * generic stock. Output PNGs land in apps/api/scripts/fixtures/onboarding/.
 *
 * The API key is read from GOOGLE_API_KEY (env) or .env.local — NEVER hardcode.
 * Reproducible: re-run to regenerate (set FORCE=1 to overwrite existing).
 *
 *   node scripts/onboarding/gen-sample-images.mjs
 */
import { writeFile, mkdir, readFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..');
const OUT_DIR = join(REPO_ROOT, 'apps', 'api', 'scripts', 'fixtures', 'onboarding');

const MODEL = 'imagen-4.0-generate-001';
const ENDPOINT = (key) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:predict?key=${key}`;

async function resolveKey() {
  if (process.env.GOOGLE_API_KEY) return process.env.GOOGLE_API_KEY.trim();
  try {
    const env = await readFile(join(REPO_ROOT, '.env.local'), 'utf8');
    const line = env.split(/\r?\n/).find((l) => l.startsWith('GOOGLE_API_KEY='));
    if (line) return line.slice('GOOGLE_API_KEY='.length).replace(/^["']|["']$/g, '').trim();
  } catch {
    /* fallthrough */
  }
  throw new Error('GOOGLE_API_KEY not found in env or .env.local');
}

// Vewport brand showcase. Brand blue #265fe0 -> indigo. "no text" keeps Imagen
// from rendering garbled words; the in-context screens show abstract color only.
const SHOTS = [
  {
    file: 'vewport-hero.png',
    prompt:
      'Abstract premium technology brand background, deep electric blue (#265fe0) flowing into indigo and violet, smooth gradient mesh with soft volumetric light waves and delicate geometric line streaks, dark navy base, clean minimal modern SaaS aesthetic, lots of clean negative space, high resolution, no text, no words, no letters, no logo',
  },
  {
    file: 'vewport-videowall.png',
    prompt:
      'Modern minimalist corporate lobby with a large floor-to-ceiling multi-panel LED video wall glowing with a vibrant blue and violet abstract gradient, polished concrete floor reflecting the glow, soft ambient architectural lighting, wide angle architectural photography, no people, the display shows only smooth abstract colorful gradients, no readable text, no words, no letters',
  },
  {
    file: 'vewport-retail.png',
    prompt:
      'Sleek modern retail store interior with a large wall-mounted digital display screen glowing with a vibrant blue and violet abstract gradient, minimalist design, brushed metal and glass, soft lighting, professional architectural photography, no people, the screen shows only smooth abstract color gradients, no text, no words, no letters',
  },
  {
    file: 'vewport-welcome.png',
    prompt:
      'Modern office reception and lobby with a large wall-mounted digital welcome display screen glowing with a vibrant blue abstract gradient, minimalist Scandinavian design, green plants, soft daylight, architectural lifestyle photography, no people, the screen shows only abstract color and gradients, no readable text, no words, no letters',
  },
];

async function generateOne(key, shot) {
  const res = await fetch(ENDPOINT(key), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instances: [{ prompt: shot.prompt }],
      parameters: { sampleCount: 1, aspectRatio: '16:9', personGeneration: 'dont_allow' },
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Imagen ${res.status} for ${shot.file}: ${body.slice(0, 400)}`);
  }
  const json = await res.json();
  const pred = json?.predictions?.[0];
  const b64 = pred?.bytesBase64Encoded ?? pred?.image?.imageBytes;
  if (!b64) throw new Error(`No image bytes for ${shot.file}: ${JSON.stringify(json).slice(0, 300)}`);
  const buf = Buffer.from(b64, 'base64');
  await writeFile(join(OUT_DIR, shot.file), buf);
  return buf.length;
}

async function main() {
  const key = await resolveKey();
  await mkdir(OUT_DIR, { recursive: true });
  for (const shot of SHOTS) {
    if (process.env.SHOT && !shot.file.includes(process.env.SHOT)) continue;
    const outPath = join(OUT_DIR, shot.file);
    if (!process.env.FORCE) {
      try {
        await access(outPath);
        console.log(`SKIP ${shot.file}  (exists)`);
        continue;
      } catch {
        /* not present — generate */
      }
    }
    try {
      const bytes = await generateOne(key, shot);
      console.log(`OK   ${shot.file}  ${(bytes / 1024).toFixed(0)} KB`);
    } catch (err) {
      console.error(`FAIL ${shot.file}  ${err.message}`);
    }
  }
  console.log(`\nWrote to ${OUT_DIR}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
