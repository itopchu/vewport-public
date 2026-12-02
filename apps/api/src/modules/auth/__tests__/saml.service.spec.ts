import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { OrgPlan, OrgRole, SystemRole } from '@vewport/shared-types';
import { SamlConnection } from '../entities/saml-connection.entity';
import { SamlService } from '../saml.service';
import type { SamlConnectionDto } from '../dto/saml-connection.dto';

/**
 * Unit tests for {@link SamlService}.
 *
 * Focus areas:
 *  - JIT provisioning — a brand-new user is created with a membership;
 *    an existing user gains a membership; an existing member keeps their
 *    role (SSO never escalates).
 *  - Plan gating — `upsertConnection` with `enabled: true` is rejected
 *    on a FREE org and accepted on a BUSINESS org.
 *
 * Plain in-memory fakes, no real DB — mirrors
 * `widgets.service.spec.ts` / `webhook-endpoints.service.spec.ts`.
 */

// ---- In-memory row stores ----

interface OrgRow {
  id: string;
  slug: string;
  plan: OrgPlan;
}

interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  systemRole: SystemRole;
  emailVerified: boolean;
  lastLoginAt: Date | null;
}

interface MembershipRow {
  id: string;
  userId: string;
  organizationId: string;
  role: OrgRole;
  isActive: boolean;
}

interface ConnectionRow {
  id: string;
  organizationId: string;
  enabled: boolean;
  idpEntityId: string;
  idpSsoUrl: string;
  idpCertificate: string;
  defaultRole: OrgRole;
  createdAt: Date;
  updatedAt: Date;
}

interface World {
  orgs: OrgRow[];
  users: UserRow[];
  memberships: MembershipRow[];
  connections: ConnectionRow[];
}

// ---- Generic table-backed repository fake ----

function makeRepo<T extends { id?: string }>(
  rows: T[],
  prefix: string,
): Repository<T> {
  let seq = rows.length;
  const matches = (row: T, where: Partial<T>): boolean =>
    Object.entries(where).every(
      ([k, v]) => (row as Record<string, unknown>)[k] === v,
    );
  return {
    findOne: jest.fn(
      async (args: { where: Partial<T> }): Promise<T | null> =>
        rows.find((r) => matches(r, args.where)) ?? null,
    ),
    count: jest.fn(
      async (args?: { where?: Partial<T> }): Promise<number> =>
        args?.where
          ? rows.filter((r) => matches(r, args.where as Partial<T>)).length
          : rows.length,
    ),
    create: jest.fn((input: Partial<T>): T => ({ ...input }) as T),
    save: jest.fn(async (entity: T): Promise<T> => {
      if (!entity.id) {
        seq += 1;
        entity.id = prefix + '-' + seq;
      }
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        rows[idx] = entity;
      } else {
        rows.push(entity);
      }
      return entity;
    }),
    remove: jest.fn(async (entity: T): Promise<T> => {
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) rows.splice(idx, 1);
      return entity;
    }),
  } as unknown as Repository<T>;
}

/**
 * A `DataSource` fake whose `transaction(cb)` hands the callback an
 * `EntityManager`-shaped object that returns the table-backed repos for
 * the `User`, `Membership` and `Organization` entities — the three the
 * service touches inside the JIT-provisioning transaction.
 *
 * The fake honours rollback: it snapshots every `World` table before
 * running the callback and restores them in place if the callback
 * throws, so a partially-applied write (e.g. a user row created just
 * before a seat-limit `ForbiddenException`) does not leak.
 */
function makeDataSource(
  world: World,
  userRepo: Repository<UserRow>,
  membershipRepo: Repository<MembershipRow>,
  orgRepo: Repository<OrgRow>,
): DataSource {
  const tx = {
    getRepository: (entity: unknown): unknown => {
      const name =
        typeof entity === 'function'
          ? (entity as { name: string }).name
          : String(entity);
      if (name === 'User') return userRepo;
      if (name === 'Membership') return membershipRepo;
      if (name === 'Organization') return orgRepo;
      throw new Error('unexpected repository request: ' + name);
    },
  };
  return {
    transaction: jest.fn(async <R>(cb: (manager: typeof tx) => Promise<R>): Promise<R> => {
      const snapshot = {
        orgs: [...world.orgs],
        users: [...world.users],
        memberships: [...world.memberships],
        connections: [...world.connections],
      };
      try {
        return await cb(tx);
      } catch (error: unknown) {
        // Restore each table in place (the repos hold references to
        // these exact array instances, so splice rather than reassign).
        world.orgs.splice(0, world.orgs.length, ...snapshot.orgs);
        world.users.splice(0, world.users.length, ...snapshot.users);
        world.memberships.splice(0, world.memberships.length, ...snapshot.memberships);
        world.connections.splice(0, world.connections.length, ...snapshot.connections);
        throw error;
      }
    }),
  } as unknown as DataSource;
}

/**
 * SECURITY (P0, 2026-07-19): JIT provisioning is gated on the org having PROVEN
 * it controls the asserted email's domain. `domainVerified` defaults to true so
 * the pre-existing provisioning tests keep exercising the behaviour they were
 * written for; the takeover tests below set it false, which is the real state
 * of any org that has not completed DNS verification.
 */
function buildService(
  world: World,
  opts: { domainVerified?: boolean } = {},
): {
  service: SamlService;
  world: World;
} {
  const connectionRepo = makeRepo<ConnectionRow>(world.connections, 'conn');
  const orgRepo = makeRepo<OrgRow>(world.orgs, 'org');
  const userRepo = makeRepo<UserRow>(world.users, 'user');
  const membershipRepo = makeRepo<MembershipRow>(world.memberships, 'mem');
  const dataSource = makeDataSource(world, userRepo, membershipRepo, orgRepo);
  const orgDomains = {
    isDomainVerifiedForOrg: jest.fn(async () => opts.domainVerified !== false),
  };
  const service = new SamlService(
    connectionRepo as unknown as Repository<SamlConnection>,
    orgRepo as never,
    dataSource,
    orgDomains as never,
  );
  return { service, world };
}

function emptyWorld(): World {
  return { orgs: [], users: [], memberships: [], connections: [] };
}

const VALID_DTO: SamlConnectionDto = {
  enabled: true,
  idpEntityId: 'http://www.okta.com/exk1abc',
  idpSsoUrl: 'https://example.okta.com/app/example/sso/saml',
  idpCertificate: '-----BEGIN CERTIFICATE-----\nMIIDfake\n-----END CERTIFICATE-----',
  defaultRole: OrgRole.VIEWER,
};

// ---- JIT provisioning ----

describe('SamlService.findOrCreateSamlUser', () => {
  it('creates a new user and a membership in the connection org', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.BUSINESS });
    const { service } = buildService(world);

    const user = await service.findOrCreateSamlUser({
      email: 'New.Person@ACME.com',
      firstName: 'New',
      lastName: 'Person',
      organizationId: 'org-1',
      defaultRole: OrgRole.EDITOR,
    });

    expect(world.users).toHaveLength(1);
    // Email is lowercased on the join key.
    expect(world.users[0]?.email).toBe('new.person@acme.com');
    expect(world.users[0]?.emailVerified).toBe(true);
    expect(user.email).toBe('new.person@acme.com');
    expect(user.systemRole).toBe(SystemRole.USER);

    expect(world.memberships).toHaveLength(1);
    expect(world.memberships[0]?.organizationId).toBe('org-1');
    expect(world.memberships[0]?.role).toBe(OrgRole.EDITOR);
    expect(world.memberships[0]?.isActive).toBe(true);
  });

  it('matches an existing user by email and adds the org membership', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.BUSINESS });
    world.users.push({
      id: 'user-1',
      email: 'existing@acme.com',
      passwordHash: 'hash',
      firstName: 'Existing',
      lastName: 'User',
      systemRole: SystemRole.USER,
      emailVerified: true,
      lastLoginAt: null,
    });
    const { service } = buildService(world);

    const user = await service.findOrCreateSamlUser({
      email: 'existing@acme.com',
      firstName: 'Existing',
      lastName: 'User',
      organizationId: 'org-1',
      defaultRole: OrgRole.VIEWER,
    });

    // No second user row.
    expect(world.users).toHaveLength(1);
    expect(user.id).toBe('user-1');
    // A membership into the connection org was created.
    expect(world.memberships).toHaveLength(1);
    expect(world.memberships[0]?.role).toBe(OrgRole.VIEWER);
    // lastLoginAt was stamped.
    expect(world.users[0]?.lastLoginAt).not.toBeNull();
  });

  it('ADR-174 regression: JIT-provisions a new member far beyond any historical seat cap', async () => {
    // Team membership is UNLIMITED on every plan — STARTER's historical cap
    // was 3; with 10 active memberships already present, an 11th SAML user
    // must still be provisioned (never a ForbiddenException from a seats arm).
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.STARTER });
    for (let i = 1; i <= 10; i += 1) {
      world.memberships.push({
        id: 'mem-' + i,
        userId: 'member-user-' + i,
        organizationId: 'org-1',
        role: OrgRole.VIEWER,
        isActive: true,
      });
    }
    const { service } = buildService(world);

    await service.findOrCreateSamlUser({
      email: 'eleventh@acme.com',
      firstName: 'Eleventh',
      lastName: 'Member',
      organizationId: 'org-1',
      defaultRole: OrgRole.VIEWER,
    });

    expect(world.users).toHaveLength(1);
    expect(world.memberships).toHaveLength(11);
  });

  it('reactivates an existing inactive membership, keeping the prior role', async () => {
    // Three active members plus a soft-deleted membership for the returning
    // user. Reactivation matches the EXISTING membership row.
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.STARTER });
    world.users.push({
      id: 'user-back',
      email: 'returning@acme.com',
      passwordHash: 'hash',
      firstName: 'Return',
      lastName: 'User',
      systemRole: SystemRole.USER,
      emailVerified: true,
      lastLoginAt: null,
    });
    world.memberships.push(
      { id: 'mem-1', userId: 'a', organizationId: 'org-1', role: OrgRole.VIEWER, isActive: true },
      { id: 'mem-2', userId: 'b', organizationId: 'org-1', role: OrgRole.VIEWER, isActive: true },
      { id: 'mem-3', userId: 'c', organizationId: 'org-1', role: OrgRole.VIEWER, isActive: true },
      { id: 'mem-back', userId: 'user-back', organizationId: 'org-1', role: OrgRole.EDITOR, isActive: false },
    );
    const { service } = buildService(world);

    await service.findOrCreateSamlUser({
      email: 'returning@acme.com',
      firstName: 'Return',
      lastName: 'User',
      organizationId: 'org-1',
      defaultRole: OrgRole.VIEWER,
    });

    // No new membership row; the existing one was reactivated, role kept.
    expect(world.memberships).toHaveLength(4);
    const reactivated = world.memberships.find((m) => m.id === 'mem-back');
    expect(reactivated?.isActive).toBe(true);
    expect(reactivated?.role).toBe(OrgRole.EDITOR);
  });

  it('keeps an existing member at their current role (SSO never escalates)', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.BUSINESS });
    world.users.push({
      id: 'user-1',
      email: 'admin@acme.com',
      passwordHash: 'hash',
      firstName: 'Org',
      lastName: 'Admin',
      systemRole: SystemRole.USER,
      emailVerified: true,
      lastLoginAt: null,
    });
    world.memberships.push({
      id: 'mem-1',
      userId: 'user-1',
      organizationId: 'org-1',
      role: OrgRole.ADMIN,
      isActive: true,
    });
    const { service } = buildService(world);

    await service.findOrCreateSamlUser({
      email: 'admin@acme.com',
      firstName: 'Org',
      lastName: 'Admin',
      organizationId: 'org-1',
      // The connection's defaultRole is viewer, but the existing
      // membership must NOT be downgraded.
      defaultRole: OrgRole.VIEWER,
    });

    expect(world.memberships).toHaveLength(1);
    expect(world.memberships[0]?.role).toBe(OrgRole.ADMIN);
  });
});

// ---- Plan gating ----

describe('SamlService.upsertConnection plan availability', () => {
  // Post pricing-overhaul: SSO is NOT plan-gated. Only screens/storage/seats
  // are limited by plan; features like SSO are available on every tier
  // (see SamlService.upsertConnection). So enabling a connection on a FREE-plan
  // org is allowed, not rejected.
  it('allows enabling a connection on a FREE-plan org (SSO is not plan-gated)', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-free', slug: 'free-co', plan: OrgPlan.FREE });
    const { service } = buildService(world);

    const connection = await service.upsertConnection('org-free', {
      ...VALID_DTO,
      enabled: true,
    });
    expect(connection.enabled).toBe(true);
    expect(world.connections).toHaveLength(1);
  });

  it('allows a disabled connection on a FREE-plan org', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-free', slug: 'free-co', plan: OrgPlan.FREE });
    const { service } = buildService(world);

    const connection = await service.upsertConnection('org-free', {
      ...VALID_DTO,
      enabled: false,
    });
    expect(connection.enabled).toBe(false);
    expect(world.connections).toHaveLength(1);
  });

  it('allows enabling a connection on a BUSINESS-plan org', async () => {
    const world = emptyWorld();
    world.orgs.push({
      id: 'org-biz',
      slug: 'biz-co',
      plan: OrgPlan.BUSINESS,
    });
    const { service } = buildService(world);

    const connection = await service.upsertConnection('org-biz', {
      ...VALID_DTO,
      enabled: true,
    });
    expect(connection.enabled).toBe(true);
    expect(connection.organizationId).toBe('org-biz');
    expect(connection.defaultRole).toBe(OrgRole.VIEWER);
    expect(world.connections).toHaveLength(1);
  });

  it('allows enabling a connection on an ENTERPRISE-plan org', async () => {
    const world = emptyWorld();
    world.orgs.push({
      id: 'org-ent',
      slug: 'ent-co',
      plan: OrgPlan.ENTERPRISE,
    });
    const { service } = buildService(world);

    const connection = await service.upsertConnection('org-ent', {
      ...VALID_DTO,
      enabled: true,
    });
    expect(connection.enabled).toBe(true);
  });

  it('updates an existing connection in place rather than duplicating', async () => {
    const world = emptyWorld();
    world.orgs.push({
      id: 'org-biz',
      slug: 'biz-co',
      plan: OrgPlan.BUSINESS,
    });
    const { service } = buildService(world);

    await service.upsertConnection('org-biz', { ...VALID_DTO, enabled: true });
    const updated = await service.upsertConnection('org-biz', {
      ...VALID_DTO,
      enabled: true,
      idpSsoUrl: 'https://example.okta.com/app/example/sso/saml-v2',
    });

    expect(world.connections).toHaveLength(1);
    expect(updated.idpSsoUrl).toBe(
      'https://example.okta.com/app/example/sso/saml-v2',
    );
  });
});

// ---- Connection resolution ----

describe('SamlService.getConnectionByOrgSlug', () => {
  it('returns null when the org slug is unknown', async () => {
    const { service } = buildService(emptyWorld());
    expect(await service.getConnectionByOrgSlug('nope')).toBeNull();
  });

  it('returns null when the org has no connection', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.BUSINESS });
    const { service } = buildService(world);
    expect(await service.getConnectionByOrgSlug('acme')).toBeNull();
  });

  it('returns null when the connection is disabled', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.BUSINESS });
    world.connections.push({
      id: 'conn-1',
      organizationId: 'org-1',
      enabled: false,
      idpEntityId: 'idp',
      idpSsoUrl: 'https://idp.example.com/sso',
      idpCertificate: 'cert',
      defaultRole: OrgRole.VIEWER,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { service } = buildService(world);
    expect(await service.getConnectionByOrgSlug('acme')).toBeNull();
  });

  it('resolves an enabled connection by org slug (case-insensitive)', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.BUSINESS });
    world.connections.push({
      id: 'conn-1',
      organizationId: 'org-1',
      enabled: true,
      idpEntityId: 'idp',
      idpSsoUrl: 'https://idp.example.com/sso',
      idpCertificate: 'cert',
      defaultRole: OrgRole.EDITOR,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { service } = buildService(world);
    const resolved = await service.getConnectionByOrgSlug('ACME');
    expect(resolved).not.toBeNull();
    expect(resolved?.organization.id).toBe('org-1');
    expect(resolved?.connection.defaultRole).toBe(OrgRole.EDITOR);
  });
});

/**
 * P0 regression (2026-07-19) — SAML cross-tenant account takeover.
 *
 * `findOrCreateSamlUser` resolved the asserted email against the ENTIRE users
 * table with no organization predicate, and the ACS handler minted a full
 * session for whatever row came back. The certificate authenticating the
 * assertion is tenant-supplied (`saml_connections.idp_certificate`, writable by
 * any OWNER/ADMIN), so the attack cost one free signup: register an org, point
 * its connection at a cert you control, self-sign an assertion naming the
 * victim, and receive a session as them.
 *
 * The gate: an org may only vouch for an email whose domain it has PROVEN it
 * controls (DNS TXT). It applies to the two paths that ADD a person to an org —
 * JIT-creating a user, and linking an existing non-member. An established
 * member is deliberately exempt, so releasing a domain never locks out a team.
 */
describe('SamlService.findOrCreateSamlUser — domain-ownership gate', () => {
  it('REFUSES to link an existing user from another org when the domain is unverified', async () => {
    const world = emptyWorld();
    // The attacker's own org, with a SAML connection they fully control.
    world.orgs.push({ id: 'org-attacker', slug: 'evil', plan: OrgPlan.FREE });
    // The victim: a real user who belongs to a DIFFERENT organization.
    world.users.push({
      id: 'user-victim',
      email: 'victim@othercompany.com',
      firstName: 'V',
      lastName: 'Ictim',
      systemRole: SystemRole.USER,
      emailVerified: true,
    } as never);
    world.memberships.push({
      id: 'mem-victim',
      userId: 'user-victim',
      organizationId: 'org-victim',
      role: OrgRole.OWNER,
      isActive: true,
    } as never);

    const { service } = buildService(world, { domainVerified: false });

    await expect(
      service.findOrCreateSamlUser({
        email: 'victim@othercompany.com',
        firstName: 'V',
        lastName: 'Ictim',
        organizationId: 'org-attacker',
        defaultRole: OrgRole.OWNER,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // The victim must not have been dragged into the attacker's org.
    const leaked = world.memberships.filter(
      (m) => m.organizationId === 'org-attacker',
    );
    expect(leaked).toHaveLength(0);
  });

  it('REFUSES to JIT-create a user at a domain the org has not proven', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-attacker', slug: 'evil', plan: OrgPlan.FREE });
    const { service } = buildService(world, { domainVerified: false });

    await expect(
      service.findOrCreateSamlUser({
        email: 'ceo@othercompany.com',
        firstName: 'C',
        lastName: 'EO',
        organizationId: 'org-attacker',
        defaultRole: OrgRole.OWNER,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Squatting an unowned address must not create the account either — a
    // pre-created row would collide with the real person's later signup.
    expect(world.users).toHaveLength(0);
  });

  it('ALLOWS an established member to sign in even when no domain is verified', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.BUSINESS });
    world.users.push({
      id: 'user-1',
      email: 'staff@acme.com',
      firstName: 'S',
      lastName: 'Taff',
      systemRole: SystemRole.USER,
      emailVerified: true,
    } as never);
    world.memberships.push({
      id: 'mem-1',
      userId: 'user-1',
      organizationId: 'org-1',
      role: OrgRole.EDITOR,
      isActive: true,
    } as never);

    // Domain unverified — e.g. the org released it, or has not verified yet.
    const { service } = buildService(world, { domainVerified: false });

    const result = await service.findOrCreateSamlUser({
      email: 'staff@acme.com',
      firstName: 'S',
      lastName: 'Taff',
      organizationId: 'org-1',
      defaultRole: OrgRole.VIEWER,
    });

    expect(result.id).toBe('user-1');
    // And SSO still must not escalate an established role.
    const mem = world.memberships.find((m) => m.userId === 'user-1');
    expect(mem?.role).toBe(OrgRole.EDITOR);
  });

  it('ALLOWS JIT provisioning once the domain IS verified', async () => {
    const world = emptyWorld();
    world.orgs.push({ id: 'org-1', slug: 'acme', plan: OrgPlan.BUSINESS });
    const { service } = buildService(world, { domainVerified: true });

    const result = await service.findOrCreateSamlUser({
      email: 'newhire@acme.com',
      firstName: 'New',
      lastName: 'Hire',
      organizationId: 'org-1',
      defaultRole: OrgRole.VIEWER,
    });

    expect(result.email).toBe('newhire@acme.com');
    expect(world.memberships).toHaveLength(1);
    expect(world.memberships[0].organizationId).toBe('org-1');
  });
});
