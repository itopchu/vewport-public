import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { OrganizationDomain } from '../entities/organization-domain.entity';
import { OrganizationDomainsService } from '../organization-domains.service';

jest.mock('node:dns/promises', () => ({ resolveTxt: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resolveTxt } = jest.requireMock('node:dns/promises') as {
  resolveTxt: jest.Mock;
};

/**
 * {@link OrganizationDomainsService} — the trust anchor behind the P0 SAML
 * cross-tenant takeover fix (2026-07-19).
 *
 * The assertions that matter are the ones about FAILING CLOSED:
 * `isDomainVerifiedForOrg` is the predicate every federated add-a-person path
 * consults, so any input it mishandles into a `true` reopens the takeover.
 */
describe('OrganizationDomainsService', () => {
  let rows: OrganizationDomain[];
  let svc: OrganizationDomainsService;

  function makeRepo(): Repository<OrganizationDomain> {
    const matches = (
      row: OrganizationDomain,
      where: Partial<OrganizationDomain>,
    ): boolean =>
      Object.entries(where).every(
        ([k, v]) => (row as unknown as Record<string, unknown>)[k] === v,
      );
    let seq = 0;
    return {
      find: jest.fn(async (args: { where: Partial<OrganizationDomain> }) =>
        rows.filter((r) => matches(r, args.where)),
      ),
      findOne: jest.fn(
        async (args: { where: Partial<OrganizationDomain> }) =>
          rows.find((r) => matches(r, args.where)) ?? null,
      ),
      create: jest.fn(
        (input: Partial<OrganizationDomain>) =>
          ({ ...input }) as OrganizationDomain,
      ),
      save: jest.fn(async (row: OrganizationDomain) => {
        if (!row.id) {
          seq += 1;
          row.id = `dom-${seq}`;
          row.createdAt = new Date();
        }
        if (!rows.includes(row)) rows.push(row);
        return row;
      }),
      remove: jest.fn(async (row: OrganizationDomain) => {
        const i = rows.indexOf(row);
        if (i >= 0) rows.splice(i, 1);
        return row;
      }),
    } as unknown as Repository<OrganizationDomain>;
  }

  beforeEach(() => {
    rows = [];
    resolveTxt.mockReset();
    svc = new OrganizationDomainsService(makeRepo());
  });

  describe('normalizeDomain', () => {
    it('canonicalises case, whitespace, an email address, and a trailing dot', () => {
      expect(svc.normalizeDomain('  ACME.com ')).toBe('acme.com');
      expect(svc.normalizeDomain('person@Acme.COM')).toBe('acme.com');
      expect(svc.normalizeDomain('acme.com.')).toBe('acme.com');
    });

    it('rejects URLs, paths, bare TLDs, and empty labels', () => {
      for (const bad of ['https://acme.com', 'acme.com/path', 'com', '.acme.com', 'a..b.com', '']) {
        expect(() => svc.normalizeDomain(bad)).toThrow(BadRequestException);
      }
    });

    it('rejects public email providers, which would otherwise grant the world', () => {
      for (const bad of ['gmail.com', 'GMAIL.com', 'outlook.com', 'proton.me']) {
        expect(() => svc.normalizeDomain(bad)).toThrow(BadRequestException);
      }
    });
  });

  describe('addDomain', () => {
    it('creates an UNVERIFIED claim with a token — a claim alone confers nothing', async () => {
      const row = await svc.addDomain('org-1', 'Acme.com');
      expect(row.domain).toBe('acme.com');
      expect(row.verifiedAt).toBeNull();
      expect(row.verificationToken).toMatch(/^vewport-site-verification=/);
      await expect(svc.isDomainVerifiedForOrg('org-1', 'x@acme.com')).resolves.toBe(false);
    });

    it('is idempotent for the owning org', async () => {
      const a = await svc.addDomain('org-1', 'acme.com');
      const b = await svc.addDomain('org-1', 'acme.com');
      expect(b.id).toBe(a.id);
      expect(rows).toHaveLength(1);
    });

    it('REFUSES a domain another org has already VERIFIED', async () => {
      const owned = await svc.addDomain('org-1', 'acme.com');
      owned.verifiedAt = new Date();

      await expect(svc.addDomain('org-attacker', 'acme.com')).rejects.toBeInstanceOf(
        ConflictException,
      );
      // Ownership must not have moved.
      expect(rows[0].organizationId).toBe('org-1');
    });

    it('lets a real owner take over another org UNVERIFIED claim, with a fresh token', async () => {
      const squatted = await svc.addDomain('org-squatter', 'acme.com');
      const originalToken = squatted.verificationToken;

      const taken = await svc.addDomain('org-real', 'acme.com');
      expect(taken.organizationId).toBe('org-real');
      // A fresh token, so the squatter cannot pre-publish and race the proof.
      expect(taken.verificationToken).not.toBe(originalToken);
      expect(taken.verifiedAt).toBeNull();
    });
  });

  describe('verifyDomain', () => {
    it('stamps verifiedAt when the TXT record matches', async () => {
      const row = await svc.addDomain('org-1', 'acme.com');
      resolveTxt.mockResolvedValue([[row.verificationToken]]);

      const verified = await svc.verifyDomain('org-1', row.id);
      expect(verified.verifiedAt).toBeInstanceOf(Date);
      expect(resolveTxt).toHaveBeenCalledWith('_vewport-verification.acme.com');
    });

    it('reassembles a TXT value split into chunks by the resolver', async () => {
      const row = await svc.addDomain('org-1', 'acme.com');
      const half = Math.floor(row.verificationToken.length / 2);
      resolveTxt.mockResolvedValue([
        [row.verificationToken.slice(0, half), row.verificationToken.slice(half)],
      ]);
      await expect(svc.verifyDomain('org-1', row.id)).resolves.toMatchObject({
        domain: 'acme.com',
      });
    });

    it('does NOT verify on a non-matching record', async () => {
      const row = await svc.addDomain('org-1', 'acme.com');
      resolveTxt.mockResolvedValue([['some-other-value']]);

      await expect(svc.verifyDomain('org-1', row.id)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(rows[0].verifiedAt).toBeNull();
    });

    it('does NOT verify when DNS lookup fails (NXDOMAIN while propagating)', async () => {
      const row = await svc.addDomain('org-1', 'acme.com');
      resolveTxt.mockRejectedValue(new Error('queryTxt ENOTFOUND'));

      await expect(svc.verifyDomain('org-1', row.id)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(rows[0].verifiedAt).toBeNull();
    });

    it('cannot be driven cross-tenant — another org cannot verify this row', async () => {
      const row = await svc.addDomain('org-1', 'acme.com');
      resolveTxt.mockResolvedValue([[row.verificationToken]]);

      await expect(svc.verifyDomain('org-attacker', row.id)).rejects.toThrow();
      expect(rows[0].verifiedAt).toBeNull();
    });
  });

  describe('isDomainVerifiedForOrg — the authorization predicate', () => {
    async function verified(orgId: string, domain: string): Promise<void> {
      const row = await svc.addDomain(orgId, domain);
      resolveTxt.mockResolvedValue([[row.verificationToken]]);
      await svc.verifyDomain(orgId, row.id);
    }

    it('is true only for the org that proved the domain', async () => {
      await verified('org-1', 'acme.com');
      await expect(svc.isDomainVerifiedForOrg('org-1', 'a@acme.com')).resolves.toBe(true);
      await expect(svc.isDomainVerifiedForOrg('org-2', 'a@acme.com')).resolves.toBe(false);
    });

    it('is case-insensitive on the asserted email', async () => {
      await verified('org-1', 'acme.com');
      await expect(svc.isDomainVerifiedForOrg('org-1', 'A.Person@ACME.COM')).resolves.toBe(
        true,
      );
    });

    it('does NOT match a subdomain or a lookalike suffix', async () => {
      await verified('org-1', 'acme.com');
      for (const email of [
        'a@evil.acme.com',
        'a@acme.com.evil.com',
        'a@notacme.com',
        'a@acme.co',
      ]) {
        await expect(svc.isDomainVerifiedForOrg('org-1', email)).resolves.toBe(false);
      }
    });

    it('fails closed on malformed input rather than throwing', async () => {
      await verified('org-1', 'acme.com');
      for (const bad of ['', 'no-at-sign', '@', 'a@', 'a@ ']) {
        await expect(svc.isDomainVerifiedForOrg('org-1', bad)).resolves.toBe(false);
      }
    });

    it('is false once the domain is released', async () => {
      await verified('org-1', 'acme.com');
      await svc.removeDomain('org-1', rows[0].id);
      await expect(svc.isDomainVerifiedForOrg('org-1', 'a@acme.com')).resolves.toBe(false);
    });
  });
});
