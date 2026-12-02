import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { QueryFailedError, type FindOptionsWhere, type Repository } from 'typeorm';
import type {
  DomainAccessMode,
  OrganizationAccessRuleKind,
} from '@vewport/shared-types';
import { Organization } from '../entities/organization.entity';
import { OrganizationAccessRule } from '../entities/organization-access-rule.entity';
import type { OrganizationDomainsService } from '../organization-domains.service';
import { OrganizationAccessPolicyService } from '../organization-access-policy.service';

/**
 * ADR 176 / SECURITY.md I-34 — the invitation domain access policy matrix.
 *
 *  - `off` → allow everyone.
 *  - allowlist/blocklist with ZERO verified domains → INERT (allow everyone) —
 *    the activation gate.
 *  - allowlist (armed) → allow verified-domain emails + allow-entry matches
 *    (exact email AND bare domain), refuse everything else.
 *  - blocklist (armed) → refuse block-entry matches, allow everyone else.
 *  - case-insensitive end to end (D6); unknown mode / missing org fail CLOSED.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';

interface Harness {
  svc: OrganizationAccessPolicyService;
  domains: {
    countVerified: jest.Mock;
    isDomainVerifiedForOrg: jest.Mock;
  };
  orgUpdate: jest.Mock;
  ruleSave: jest.Mock;
}

interface HarnessOptions {
  mode?: DomainAccessMode | string;
  orgExists?: boolean;
  verifiedCount?: number;
  /** Domains for which isDomainVerifiedForOrg returns true. */
  verifiedDomains?: string[];
  /** Stored rules, pattern already lowercase (as the DB holds them). */
  rules?: Array<{ rule: OrganizationAccessRuleKind; pattern: string }>;
  /** When set, ruleRepo.save rejects with this error. */
  saveError?: Error;
}

function matchesWhere(
  rule: { rule: OrganizationAccessRuleKind; pattern: string },
  where: FindOptionsWhere<OrganizationAccessRule>,
): boolean {
  return (
    where.organizationId === ORG_ID &&
    (where.rule === undefined || where.rule === rule.rule) &&
    (where.pattern === undefined || where.pattern === rule.pattern)
  );
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const {
    mode = 'off',
    orgExists = true,
    verifiedCount = 0,
    verifiedDomains = [],
    rules = [],
    saveError,
  } = options;

  const storedRules: OrganizationAccessRule[] = rules.map((r, i) => {
    const row = new OrganizationAccessRule();
    row.id = `rule-${i}`;
    row.organizationId = ORG_ID;
    row.rule = r.rule;
    row.pattern = r.pattern;
    row.createdAt = new Date('2026-07-01T00:00:00.000Z');
    return row;
  });

  const orgUpdate = jest.fn(async () => ({ affected: orgExists ? 1 : 0 }));
  const orgRepo = {
    findOne: jest.fn(async () =>
      orgExists
        ? Object.assign(new Organization(), {
            id: ORG_ID,
            domainAccessMode: mode,
          })
        : null,
    ),
    update: orgUpdate,
  } as unknown as Repository<Organization>;

  const ruleSave = jest.fn(async (row: OrganizationAccessRule) => {
    if (saveError) throw saveError;
    return Object.assign(row, {
      id: 'rule-new',
      createdAt: new Date('2026-07-23T00:00:00.000Z'),
    });
  });
  const ruleRepo = {
    findOne: jest.fn(
      async (opts: {
        where:
          | FindOptionsWhere<OrganizationAccessRule>
          | FindOptionsWhere<OrganizationAccessRule>[];
      }) => {
        const clauses = Array.isArray(opts.where) ? opts.where : [opts.where];
        return (
          storedRules.find((r) => clauses.some((w) => matchesWhere(r, w))) ??
          null
        );
      },
    ),
    find: jest.fn(async () => storedRules),
    create: jest.fn((data: Partial<OrganizationAccessRule>) =>
      Object.assign(new OrganizationAccessRule(), data),
    ),
    save: ruleSave,
    remove: jest.fn(async (row: OrganizationAccessRule) => row),
  } as unknown as Repository<OrganizationAccessRule>;

  const domains = {
    countVerified: jest.fn(async () => verifiedCount),
    isDomainVerifiedForOrg: jest.fn(async (_orgId: string, email: string) => {
      const at = email.lastIndexOf('@');
      const domain = at === -1 ? '' : email.slice(at + 1).toLowerCase();
      return verifiedDomains.includes(domain);
    }),
  };

  const svc = new OrganizationAccessPolicyService(
    orgRepo,
    ruleRepo,
    domains as unknown as OrganizationDomainsService,
  );
  return { svc, domains, orgUpdate, ruleSave };
}

async function expectBlocked(
  svc: OrganizationAccessPolicyService,
  email: string,
): Promise<void> {
  await expect(svc.isEmailAllowed(ORG_ID, email)).resolves.toBe(false);
  const err: unknown = await svc.assertEmailAllowed(ORG_ID, email).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ForbiddenException);
  expect((err as ForbiddenException).getResponse()).toMatchObject({
    code: 'DOMAIN_POLICY_BLOCKED',
  });
}

describe('mode off — no restriction', () => {
  it('allows any email, even with verified domains and block rules present', async () => {
    const { svc } = makeHarness({
      mode: 'off',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
      rules: [{ rule: 'block', pattern: 'evil.com' }],
    });
    await expect(svc.isEmailAllowed(ORG_ID, 'anyone@evil.com')).resolves.toBe(true);
    await expect(svc.assertEmailAllowed(ORG_ID, 'anyone@evil.com')).resolves.toBeUndefined();
  });
});

describe('activation gate — INERT with zero verified domains (D4)', () => {
  it('allowlist with no verified domains allows a non-matching email', async () => {
    const { svc } = makeHarness({ mode: 'allowlist', verifiedCount: 0 });
    await expect(svc.isEmailAllowed(ORG_ID, 'stranger@anywhere.net')).resolves.toBe(true);
  });

  it('blocklist with no verified domains allows even a LISTED email', async () => {
    const { svc } = makeHarness({
      mode: 'blocklist',
      verifiedCount: 0,
      rules: [{ rule: 'block', pattern: 'listed@evil.com' }],
    });
    await expect(svc.isEmailAllowed(ORG_ID, 'listed@evil.com')).resolves.toBe(true);
  });
});

describe('allowlist (armed — ≥1 verified domain)', () => {
  it('allows an email on a VERIFIED org domain', async () => {
    const { svc } = makeHarness({
      mode: 'allowlist',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
    });
    await expect(svc.isEmailAllowed(ORG_ID, 'person@acme.com')).resolves.toBe(true);
  });

  it('refuses a non-matching email at both check and assert', async () => {
    const { svc } = makeHarness({
      mode: 'allowlist',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
    });
    await expectBlocked(svc, 'stranger@gmail.com');
  });

  it('allows an exact-EMAIL allow entry', async () => {
    const { svc } = makeHarness({
      mode: 'allowlist',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
      rules: [{ rule: 'allow', pattern: 'consultant@gmail.com' }],
    });
    await expect(svc.isEmailAllowed(ORG_ID, 'consultant@gmail.com')).resolves.toBe(true);
    await expectBlocked(svc, 'other@gmail.com');
  });

  it('allows a DOMAIN allow entry (every address at the domain)', async () => {
    const { svc } = makeHarness({
      mode: 'allowlist',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
      rules: [{ rule: 'allow', pattern: 'partner.com' }],
    });
    await expect(svc.isEmailAllowed(ORG_ID, 'anyone@partner.com')).resolves.toBe(true);
  });

  it('ignores BLOCK entries while in allowlist mode', async () => {
    const { svc } = makeHarness({
      mode: 'allowlist',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
      rules: [{ rule: 'block', pattern: 'partner.com' }],
    });
    // block rule for partner.com is not an ALLOW match → still refused,
    // but for the allowlist reason, not the block one.
    await expectBlocked(svc, 'anyone@partner.com');
  });
});

describe('blocklist (armed — ≥1 verified domain)', () => {
  const base: HarnessOptions = {
    mode: 'blocklist',
    verifiedCount: 1,
    verifiedDomains: ['acme.com'],
  };

  it('refuses a listed exact email', async () => {
    const { svc } = makeHarness({
      ...base,
      rules: [{ rule: 'block', pattern: 'fired@acme.com' }],
    });
    await expectBlocked(svc, 'fired@acme.com');
  });

  it('refuses every address at a listed domain', async () => {
    const { svc } = makeHarness({
      ...base,
      rules: [{ rule: 'block', pattern: 'competitor.io' }],
    });
    await expectBlocked(svc, 'ceo@competitor.io');
  });

  it('allows an unlisted email — even off-domain', async () => {
    const { svc } = makeHarness({
      ...base,
      rules: [{ rule: 'block', pattern: 'competitor.io' }],
    });
    await expect(svc.isEmailAllowed(ORG_ID, 'friend@gmail.com')).resolves.toBe(true);
  });

  it('a VERIFIED domain does NOT override a block entry (D4: blocklist has no verified-domain arm)', async () => {
    const { svc } = makeHarness({
      ...base,
      rules: [{ rule: 'block', pattern: 'fired@acme.com' }],
    });
    await expectBlocked(svc, 'fired@acme.com');
  });
});

describe('case-insensitivity (D6)', () => {
  it('mixed-case input matches lowercase stored patterns in both modes', async () => {
    const allow = makeHarness({
      mode: 'allowlist',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
      rules: [{ rule: 'allow', pattern: 'partner.com' }],
    });
    await expect(allow.svc.isEmailAllowed(ORG_ID, 'Sales@PARTNER.Com')).resolves.toBe(true);

    const block = makeHarness({
      mode: 'blocklist',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
      rules: [{ rule: 'block', pattern: 'fired@acme.com' }],
    });
    await expectBlocked(block.svc, 'FIRED@Acme.COM');
  });
});

describe('fail-closed edges', () => {
  it('a missing org is refused, not allowed', async () => {
    const { svc } = makeHarness({ orgExists: false });
    await expect(svc.isEmailAllowed(ORG_ID, 'person@acme.com')).resolves.toBe(false);
  });

  it('an unknown stored mode value is refused', async () => {
    const { svc } = makeHarness({
      mode: 'sideways',
      verifiedCount: 1,
      verifiedDomains: ['acme.com'],
    });
    await expect(svc.isEmailAllowed(ORG_ID, 'person@acme.com')).resolves.toBe(false);
  });
});

describe('rule CRUD', () => {
  it('lowercases and stores a domain pattern', async () => {
    const { svc, ruleSave } = makeHarness();
    const row = await svc.addRule(ORG_ID, 'allow', '  Partner.COM ');
    expect(row.pattern).toBe('partner.com');
    expect(ruleSave).toHaveBeenCalled();
  });

  it('lowercases and stores an email pattern', async () => {
    const { svc } = makeHarness();
    const row = await svc.addRule(ORG_ID, 'block', 'Fired@Acme.COM');
    expect(row.pattern).toBe('fired@acme.com');
  });

  it.each(['https://acme.com', '*.acme.com', '@acme.com', 'not a domain', 'a@b@c.com', ''])(
    'rejects invalid pattern %p with 400',
    async (bad) => {
      const { svc } = makeHarness();
      await expect(svc.addRule(ORG_ID, 'allow', bad)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );

  it('refuses a duplicate entry on the same list with 409', async () => {
    const { svc } = makeHarness({
      rules: [{ rule: 'allow', pattern: 'partner.com' }],
    });
    await expect(svc.addRule(ORG_ID, 'allow', 'PARTNER.com')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('maps an insert race on the unique index to the same 409', async () => {
    const { svc } = makeHarness({
      saveError: new QueryFailedError(
        'INSERT INTO "organization_access_rules"',
        [],
        new Error(
          'duplicate key value violates unique constraint "UQ_organization_access_rules_org_rule_pattern"',
        ),
      ),
    });
    await expect(svc.addRule(ORG_ID, 'allow', 'partner.com')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('removeRule 404s on a rule outside this org', async () => {
    const { svc } = makeHarness({ rules: [] });
    await expect(svc.removeRule(ORG_ID, 'someone-elses-rule')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('setMode persists and 404s a missing org', async () => {
    const present = makeHarness();
    await present.svc.setMode(ORG_ID, 'allowlist');
    expect(present.orgUpdate).toHaveBeenCalledWith(
      { id: ORG_ID },
      { domainAccessMode: 'allowlist' },
    );

    const absent = makeHarness({ orgExists: false });
    await expect(absent.svc.setMode(ORG_ID, 'blocklist')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
