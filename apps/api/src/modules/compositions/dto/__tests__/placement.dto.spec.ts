import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MAX_PLACEMENTS_PER_COMPOSITION } from '@vewport/shared-types';
import { PlacementDto } from '../placement.dto';
import { SavePlacementsDto } from '../save-placements.dto';

/**
 * Validation contract for the composition placement DTOs.
 *
 * These guard the structural invariants the rest of Phase 1 leans on:
 *   - the content discriminator never admits `kind: "composition"`
 *     (cycle prevention — plan Risk #1),
 *   - the transform rectangle stays finite and strictly positive,
 *   - the placement id keeps to a renderer-safe slug charset,
 *   - opacity stays in 0..1,
 *   - a livestream URL is a real http(s) URL (no javascript:/ftp:),
 *   - and the placements array stays bounded.
 *
 * Style mirrors the screens DTO spec: plainToInstance + class-validator
 * `validate`, asserting on the returned ValidationError[] tree.
 */

interface PlacementOverrides {
  id?: unknown;
  name?: unknown;
  transform?: unknown;
  content?: unknown;
  fitMode?: unknown;
  opacity?: unknown;
}

/** A known-good design placement; tests override one field at a time. */
function buildPlacement(overrides: PlacementOverrides = {}): Record<string, unknown> {
  return {
    id: 'placement-1',
    transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
    content: { kind: 'design', designId: '11111111-1111-4111-8111-111111111111' },
    fitMode: 'cover',
    ...overrides,
  };
}

/** Flatten a ValidationError tree into the set of properties that failed. */
function failedProperties(
  errors: Awaited<ReturnType<typeof validate>>,
  acc: Set<string> = new Set<string>(),
): Set<string> {
  for (const error of errors) {
    acc.add(error.property);
    if (error.children && error.children.length > 0) {
      failedProperties(error.children, acc);
    }
  }
  return acc;
}

async function validatePlacement(
  plain: Record<string, unknown>,
): Promise<Awaited<ReturnType<typeof validate>>> {
  const dto = plainToInstance(PlacementDto, plain);
  return validate(dto, { whitelist: false });
}

describe('PlacementDto', () => {
  it('(a) accepts a valid design placement', async () => {
    const errors = await validatePlacement(buildPlacement());
    expect(errors).toHaveLength(0);
  });

  it('(b) accepts valid media / widget / livestream placements', async () => {
    const media = buildPlacement({
      content: { kind: 'media', mediaAssetId: '22222222-2222-4222-8222-222222222222' },
      fitMode: 'contain',
      opacity: 0.5,
    });
    const widget = buildPlacement({
      id: 'widget_clock-01',
      content: { kind: 'widget', widgetType: 'clock', config: { tz: 'Europe/Amsterdam' } },
      fitMode: 'stretch',
      transform: { x: 10, y: 20, w: 300, h: 200, rotation: 45, zIndex: 5 },
    });
    const livestream = buildPlacement({
      content: { kind: 'livestream', url: 'https://stream.example.com/live.m3u8' },
      fitMode: 'tile',
      name: 'Lobby feed',
    });

    expect(await validatePlacement(media)).toHaveLength(0);
    expect(await validatePlacement(widget)).toHaveLength(0);
    expect(await validatePlacement(livestream)).toHaveLength(0);
  });

  it('(c) rejects content with kind "composition" (cycle prevention)', async () => {
    const errors = await validatePlacement(
      buildPlacement({
        content: { kind: 'composition', compositionId: '33333333-3333-4333-8333-333333333333' },
      }),
    );

    expect(errors.length).toBeGreaterThan(0);
    expect(failedProperties(errors).has('content')).toBe(true);
  });

  it('(c2) rejects an unknown content kind', async () => {
    const errors = await validatePlacement(
      buildPlacement({ content: { kind: 'banana', designId: 'x' } }),
    );

    expect(errors.length).toBeGreaterThan(0);
    expect(failedProperties(errors).has('content')).toBe(true);
  });

  it('(d) rejects an invalid fitMode', async () => {
    const errors = await validatePlacement(buildPlacement({ fitMode: 'squish' }));

    expect(failedProperties(errors).has('fitMode')).toBe(true);
  });

  it('(e) rejects a transform with non-positive width', async () => {
    const errors = await validatePlacement(
      buildPlacement({ transform: { x: 0, y: 0, w: 0, h: 1080, zIndex: 0 } }),
    );

    expect(failedProperties(errors).has('transform')).toBe(true);
  });

  it('(e2) rejects a transform with negative width', async () => {
    const errors = await validatePlacement(
      buildPlacement({ transform: { x: 0, y: 0, w: -5, h: 1080, zIndex: 0 } }),
    );

    expect(failedProperties(errors).has('transform')).toBe(true);
  });

  it('(e3) rejects a transform with NaN width', async () => {
    const errors = await validatePlacement(
      buildPlacement({ transform: { x: 0, y: 0, w: Number.NaN, h: 1080, zIndex: 0 } }),
    );

    expect(failedProperties(errors).has('transform')).toBe(true);
  });

  it('(e4) rejects a transform with Infinity height', async () => {
    const errors = await validatePlacement(
      buildPlacement({
        transform: { x: 0, y: 0, w: 1920, h: Number.POSITIVE_INFINITY, zIndex: 0 },
      }),
    );

    expect(failedProperties(errors).has('transform')).toBe(true);
  });

  it('(f) rejects a placement id outside the slug charset', async () => {
    const errors = await validatePlacement(buildPlacement({ id: 'bad id!' }));

    expect(failedProperties(errors).has('id')).toBe(true);
  });

  it('(f2) rejects a placement id longer than 64 chars', async () => {
    const errors = await validatePlacement(buildPlacement({ id: 'a'.repeat(65) }));

    expect(failedProperties(errors).has('id')).toBe(true);
  });

  it('(g) rejects opacity above 1', async () => {
    const errors = await validatePlacement(buildPlacement({ opacity: 1.5 }));

    expect(failedProperties(errors).has('opacity')).toBe(true);
  });

  it('(g2) rejects opacity below 0', async () => {
    const errors = await validatePlacement(buildPlacement({ opacity: -0.1 }));

    expect(failedProperties(errors).has('opacity')).toBe(true);
  });

  it('(i) rejects a javascript: livestream url', async () => {
    const errors = await validatePlacement(
      buildPlacement({
        content: { kind: 'livestream', url: 'javascript:alert(1)' },
        fitMode: 'cover',
      }),
    );

    expect(errors.length).toBeGreaterThan(0);
    expect(failedProperties(errors).has('content')).toBe(true);
  });

  it('(i2) rejects an ftp: livestream url', async () => {
    const errors = await validatePlacement(
      buildPlacement({
        content: { kind: 'livestream', url: 'ftp://files.example.com/clip.mp4' },
        fitMode: 'cover',
      }),
    );

    expect(errors.length).toBeGreaterThan(0);
    expect(failedProperties(errors).has('content')).toBe(true);
  });

  it('(i3) rejects a livestream url without a protocol', async () => {
    const errors = await validatePlacement(
      buildPlacement({
        content: { kind: 'livestream', url: 'stream.example.com/live.m3u8' },
        fitMode: 'cover',
      }),
    );

    expect(errors.length).toBeGreaterThan(0);
    expect(failedProperties(errors).has('content')).toBe(true);
  });
});

describe('SavePlacementsDto', () => {
  function buildBody(count: number): Record<string, unknown> {
    const placements = Array.from({ length: count }, (_unused, index) =>
      buildPlacement({ id: 'placement-' + String(index) }),
    );
    return { placements, expectedVersion: 1 };
  }

  it('accepts a full array at the maximum size', async () => {
    const dto = plainToInstance(SavePlacementsDto, buildBody(MAX_PLACEMENTS_PER_COMPOSITION));
    const errors = await validate(dto, { whitelist: false });
    expect(errors).toHaveLength(0);
  });

  it('(h) rejects more than MAX_PLACEMENTS_PER_COMPOSITION placements', async () => {
    const dto = plainToInstance(SavePlacementsDto, buildBody(MAX_PLACEMENTS_PER_COMPOSITION + 1));
    const errors = await validate(dto, { whitelist: false });

    expect(failedProperties(errors).has('placements')).toBe(true);
    const placementsError = errors.find((error) => error.property === 'placements');
    expect(placementsError?.constraints).toHaveProperty('arrayMaxSize');
  });

  it('rejects expectedVersion below 1', async () => {
    const dto = plainToInstance(SavePlacementsDto, {
      placements: [buildPlacement()],
      expectedVersion: 0,
    });
    const errors = await validate(dto, { whitelist: false });

    expect(failedProperties(errors).has('expectedVersion')).toBe(true);
  });

  it('propagates nested placement validation failures', async () => {
    const dto = plainToInstance(SavePlacementsDto, {
      placements: [buildPlacement({ fitMode: 'squish' })],
      expectedVersion: 1,
    });
    const errors = await validate(dto, { whitelist: false });

    expect(failedProperties(errors).has('placements')).toBe(true);
  });
});
