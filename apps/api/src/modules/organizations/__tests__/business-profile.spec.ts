import 'reflect-metadata';
import { OrgPlan } from '@vewport/shared-types';
import type { OrganizationBusinessProfile } from '@vewport/shared-types';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { OrganizationsService } from '../organizations.service';
import type { Organization } from '../entities/organization.entity';
import type { Membership } from '../entities/membership.entity';

/** Minimal org row used by updateMe. */
function makeOrg(p: Partial<Organization> = {}): Organization {
  return {
    id: 'org-1',
    name: 'Ada Labs',
    slug: 'ada-labs',
    plan: OrgPlan.FREE,
    branding: null,
    settings: {},
    businessProfile: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...p,
  } as Organization;
}

/**
 * Build a service whose org repo returns `org` from findOne and echoes the
 * saved entity back from save(), so we can assert how updateMe mutates it.
 */
function makeService(org: Organization): OrganizationsService {
  const orgRepo = {
    findOne: jest.fn().mockResolvedValue(org),
    exists: jest.fn().mockResolvedValue(false),
    save: jest.fn().mockImplementation((e: Organization) => Promise.resolve(e)),
  } as unknown as Repository<Organization>;
  const membershipRepo = {} as unknown as Repository<Membership>;
  return new OrganizationsService(orgRepo, membershipRepo);
}

describe('OrganizationsService.updateMe — businessProfile', () => {
  it('persists a full business profile on a row that had none', async () => {
    const org = makeOrg({ businessProfile: null });
    const service = makeService(org);

    const profile: OrganizationBusinessProfile = {
      billingEmail: 'billing@ada-labs.example',
      vatId: 'NL123456789B01',
      legalName: 'Ada Labs B.V.',
      industry: 'Retail',
      companySize: '11-50',
      addressLine1: 'Keizersgracht 123',
      addressLine2: null,
      city: 'Amsterdam',
      postalCode: '1015 CJ',
      country: 'Netherlands',
    };

    const saved = await service.updateMe('org-1', { businessProfile: profile });
    expect(saved.businessProfile).toEqual(profile);
  });

  it('merges a partial submit over the existing profile (no clobber)', async () => {
    const existing: OrganizationBusinessProfile = {
      billingEmail: 'old@ada-labs.example',
      vatId: 'NL999',
      legalName: 'Ada Labs B.V.',
      industry: 'Retail',
      companySize: '1-10',
      addressLine1: 'Old Street 1',
      addressLine2: null,
      city: 'Utrecht',
      postalCode: '0000',
      country: 'Netherlands',
    };
    const org = makeOrg({ businessProfile: existing });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', {
      businessProfile: { billingEmail: 'new@ada-labs.example', companySize: '51-200' },
    });

    expect(saved.businessProfile?.billingEmail).toBe('new@ada-labs.example');
    expect(saved.businessProfile?.companySize).toBe('51-200');
    // Untouched fields survive.
    expect(saved.businessProfile?.legalName).toBe('Ada Labs B.V.');
    expect(saved.businessProfile?.vatId).toBe('NL999');
    expect(saved.businessProfile?.city).toBe('Utrecht');
  });

  it('clears a field when sent as null', async () => {
    const existing: OrganizationBusinessProfile = {
      billingEmail: 'old@ada-labs.example',
      vatId: 'NL999',
      legalName: 'Ada Labs B.V.',
      industry: null,
      companySize: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      postalCode: null,
      country: null,
    };
    const org = makeOrg({ businessProfile: existing });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', {
      businessProfile: { vatId: null },
    });

    expect(saved.businessProfile?.vatId).toBeNull();
    expect(saved.businessProfile?.billingEmail).toBe('old@ada-labs.example');
  });

  it('does not touch businessProfile when the patch omits it', async () => {
    const existing: OrganizationBusinessProfile = {
      billingEmail: 'keep@ada-labs.example',
      vatId: null,
      legalName: null,
      industry: null,
      companySize: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      postalCode: null,
      country: null,
    };
    const org = makeOrg({ businessProfile: existing });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', { name: 'Renamed' });
    expect(saved.name).toBe('Renamed');
    expect(saved.businessProfile).toEqual(existing);
  });
});

describe('OrganizationsService.updateMe — disableSelfServicePairing (P2.3)', () => {
  it('turns the pairing kill-switch on', async () => {
    const org = makeOrg({ disableSelfServicePairing: false });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', {
      disableSelfServicePairing: true,
    });
    expect(saved.disableSelfServicePairing).toBe(true);
  });

  it('turns the pairing kill-switch back off', async () => {
    const org = makeOrg({ disableSelfServicePairing: true });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', {
      disableSelfServicePairing: false,
    });
    expect(saved.disableSelfServicePairing).toBe(false);
  });

  it('leaves the flag untouched when the patch omits it', async () => {
    const org = makeOrg({ disableSelfServicePairing: true });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', { name: 'Renamed' });
    expect(saved.name).toBe('Renamed');
    expect(saved.disableSelfServicePairing).toBe(true);
  });
});

describe('OrganizationsService.updateMe — disconnectPin (P2.4)', () => {
  // A non-null placeholder for "a PIN is already set" setups (the clear /
  // untouched cases only care about null vs non-null, not the hash value).
  const EXISTING_PIN_HASH = '$2a$12$existingbcrypthashplaceholderfortests0000000000000000';

  it('hashes the PIN and stores ONLY the hash (never the plaintext)', async () => {
    const org = makeOrg({ disconnectPinHash: null });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', { disconnectPin: '1234' });

    // The stored value is a bcrypt hash that verifies the PIN — not the plaintext,
    // and not a fast/unsalted digest.
    expect(saved.disconnectPinHash).not.toBeNull();
    expect(await bcrypt.compare('1234', saved.disconnectPinHash as string)).toBe(true);
    expect(saved.disconnectPinHash).not.toBe('1234');
    // The plaintext appears nowhere on the persisted entity.
    expect(JSON.stringify(saved)).not.toContain('1234');
  });

  it('reflects a set PIN as disconnectPinRequired = true via the hash presence', async () => {
    const org = makeOrg({ disconnectPinHash: null });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', { disconnectPin: '987654' });
    expect(Boolean(saved.disconnectPinHash)).toBe(true);
  });

  it('clears the PIN when sent as null (disconnectPinRequired → false)', async () => {
    const org = makeOrg({ disconnectPinHash: EXISTING_PIN_HASH });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', { disconnectPin: null });
    expect(saved.disconnectPinHash).toBeNull();
    expect(Boolean(saved.disconnectPinHash)).toBe(false);
  });

  it('clears the PIN when sent as an empty string', async () => {
    const org = makeOrg({ disconnectPinHash: EXISTING_PIN_HASH });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', { disconnectPin: '' });
    expect(saved.disconnectPinHash).toBeNull();
  });

  it('leaves the PIN untouched when the patch omits disconnectPin', async () => {
    const org = makeOrg({ disconnectPinHash: EXISTING_PIN_HASH });
    const service = makeService(org);

    const saved = await service.updateMe('org-1', { name: 'Renamed' });
    expect(saved.name).toBe('Renamed');
    expect(saved.disconnectPinHash).toBe(EXISTING_PIN_HASH);
  });
});

describe('OrganizationsService.updateMe — defaultContentPlaylistId (ADR 181)', () => {
  const PL = '22222222-2222-4222-8222-222222222222';

  /**
   * A service whose org repo additionally answers the org-scoped playlist
   * existence probe (`orgRepo.manager.findOne(Playlist, { where })`) via the
   * supplied lookup — so the tenant-isolation check in updateMe is exercised.
   */
  function makeServiceWithPlaylists(
    org: Organization,
    playlistLookup: (where: {
      id: string;
      organizationId: string;
    }) => { id: string } | null,
  ): OrganizationsService {
    const orgRepo = {
      findOne: jest.fn().mockResolvedValue(org),
      exists: jest.fn().mockResolvedValue(false),
      save: jest
        .fn()
        .mockImplementation((e: Organization) => Promise.resolve(e)),
      manager: {
        findOne: jest.fn(
          async (
            _entity: unknown,
            args: { where: { id: string; organizationId: string } },
          ) => playlistLookup(args.where),
        ),
      },
    } as unknown as Repository<Organization>;
    return new OrganizationsService(orgRepo, {} as never);
  }

  it('sets the default when the playlist belongs to the org', async () => {
    const org = makeOrg({ defaultContentPlaylistId: null });
    const service = makeServiceWithPlaylists(org, (w) =>
      w.id === PL && w.organizationId === 'org-1' ? { id: PL } : null,
    );

    const saved = await service.updateMe('org-1', {
      defaultContentPlaylistId: PL,
    });
    expect(saved.defaultContentPlaylistId).toBe(PL);
  });

  it('rejects a playlist that belongs to another org (tenant isolation, Rule 6)', async () => {
    const org = makeOrg({ defaultContentPlaylistId: null });
    // The org-scoped lookup finds nothing — the playlist is another tenant's.
    const service = makeServiceWithPlaylists(org, () => null);

    await expect(
      service.updateMe('org-1', { defaultContentPlaylistId: PL }),
    ).rejects.toThrow(/not found in this organization/);
  });

  it('clears the default when sent as null', async () => {
    const org = makeOrg({ defaultContentPlaylistId: PL });
    const service = makeServiceWithPlaylists(org, () => ({ id: PL }));

    const saved = await service.updateMe('org-1', {
      defaultContentPlaylistId: null,
    });
    expect(saved.defaultContentPlaylistId).toBeNull();
  });

  it('leaves the default untouched when the patch omits it', async () => {
    const org = makeOrg({ defaultContentPlaylistId: PL });
    const service = makeServiceWithPlaylists(org, () => ({ id: PL }));

    const saved = await service.updateMe('org-1', { name: 'Renamed' });
    expect(saved.name).toBe('Renamed');
    expect(saved.defaultContentPlaylistId).toBe(PL);
  });
});
