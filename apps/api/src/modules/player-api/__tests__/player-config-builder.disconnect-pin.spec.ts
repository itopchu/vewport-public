import 'reflect-metadata';
import { OrgPlan } from '@vewport/shared-types';
import { PlayerConfigBuilder } from '../player-config.builder';
import type { Screen } from '../../screens/entities/screen.entity';
import type { Organization } from '../../organizations/entities/organization.entity';

/**
 * Targeted unit test for the pairing-redesign P2.4 `disconnectPinRequired` flag
 * the PlayerConfigBuilder writes into the player config — effective value is
 * `screen.disconnectPinHash ?? org.disconnectPinHash` (per-screen override
 * wins, ADR 175). `buildConfig` is pure (no IO), so the repo/service deps are
 * unused here.
 */
describe('PlayerConfigBuilder.buildConfig — disconnectPinRequired (P2.4)', () => {
  function makeBuilder(): PlayerConfigBuilder {
    return new PlayerConfigBuilder(
      {} as never, // screenRepo
      {} as never, // designRepo
      {} as never, // playlistsService
      { get: () => false } as never, // config (VIDEOWALL_CLOCK_SYNC)
      { listOrgFonts: jest.fn(async () => []) } as never, // fonts (ADR 179)
      { listForPlayer: jest.fn(async () => []) } as never, // widgetPlugins (ADR 183)
    );
  }

  function makeScreen(p: Partial<Screen> = {}): Screen {
    return {
      id: 'screen-1',
      slug: 'lobby',
      name: 'Lobby',
      orientation: 'landscape',
      resolutionW: 1920,
      resolutionH: 1080,
      status: 'online',
      organizationId: 'org-1',
      disconnectPinHash: null,
      ...p,
    } as unknown as Screen;
  }

  function makeOrg(p: Partial<Organization> = {}): Organization {
    return {
      id: 'org-1',
      name: 'Ada Labs',
      plan: OrgPlan.PROFESSIONAL,
      branding: null,
      disconnectPinHash: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      freeExpiresAt: null,
      ...p,
    } as Organization;
  }

  it('is true when the org has a disconnect PIN hash set', () => {
    const config = makeBuilder().buildConfig(
      makeScreen(),
      makeOrg({ disconnectPinHash: 'a'.repeat(64) }),
      null,
      null,
      null,
      null,
      null,
    );
    expect(config.disconnectPinRequired).toBe(true);
  });

  it('is false when the org has no disconnect PIN hash (dark by default)', () => {
    const config = makeBuilder().buildConfig(
      makeScreen(),
      makeOrg({ disconnectPinHash: null }),
      null,
      null,
      null,
      null,
      null,
    );
    expect(config.disconnectPinRequired).toBe(false);
  });

  it('is true when the SCREEN has a PIN override even though the org has none (ADR 175)', () => {
    const config = makeBuilder().buildConfig(
      makeScreen({ disconnectPinHash: 'b'.repeat(60) }),
      makeOrg({ disconnectPinHash: null }),
      null,
      null,
      null,
      null,
      null,
    );
    expect(config.disconnectPinRequired).toBe(true);
  });

  it('is true when both screen and org carry a hash (screen wins, flag unchanged)', () => {
    const config = makeBuilder().buildConfig(
      makeScreen({ disconnectPinHash: 'b'.repeat(60) }),
      makeOrg({ disconnectPinHash: 'a'.repeat(64) }),
      null,
      null,
      null,
      null,
      null,
    );
    expect(config.disconnectPinRequired).toBe(true);
  });

  it('an absent screen column (pre-migration payload) falls back to the org hash', () => {
    const config = makeBuilder().buildConfig(
      makeScreen({ disconnectPinHash: undefined }),
      makeOrg({ disconnectPinHash: 'a'.repeat(64) }),
      null,
      null,
      null,
      null,
      null,
    );
    expect(config.disconnectPinRequired).toBe(true);
  });
});
