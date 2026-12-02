import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { IsNull, Not, Repository } from 'typeorm';
import { OrganizationDomain } from './entities/organization-domain.entity';

/**
 * DNS TXT record host prefix. An org proves it controls `acme.com` by
 * publishing the verification token at `_vewport-verification.acme.com`.
 */
export const DOMAIN_VERIFICATION_HOST_PREFIX = '_vewport-verification';

/**
 * Bare-domain shape: labels of alphanumerics/hyphens separated by dots, with a
 * final alphabetic TLD of 2+ characters. Deliberately strict — it rejects
 * `@acme.com`, `https://acme.com`, `acme.com/path`, and bare TLDs. Anchored and
 * possessive-free, with bounded repetition, so it cannot backtrack
 * catastrophically on adversarial input (no nested unbounded quantifiers).
 */
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Shape check for an already-lowercased bare domain. Shared with
 * `OrganizationAccessPolicyService` (ADR 176) so access-rule patterns and
 * verifiable domains agree on what "a domain" is — one regex, two consumers.
 */
export function isBareDomainShape(value: string): boolean {
  return DOMAIN_RE.test(value);
}

/**
 * Public-suffix-ish denylist. Verifying one of these would let an org claim
 * every consumer mailbox on that provider and JIT-provision arbitrary people
 * into itself — the takeover this whole mechanism exists to prevent, just with
 * an extra step. Not exhaustive by design: it blocks the mass-market providers
 * that would make the attack cheap and general.
 */
const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'ymail.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'zoho.com',
  'yandex.com',
  'qq.com',
  '163.com',
]);

/**
 * Organization email-domain ownership (`organization_domains`).
 *
 * SECURITY (P0, 2026-07-19): this service is the authority behind
 * {@link isDomainVerifiedForOrg}, which gates every federated path that ADDS a
 * person to an organization. See the entity docblock for the full account of
 * the SAML cross-tenant takeover it closes.
 *
 * Tenant isolation: every read and write is scoped by `organizationId`
 * (CLAUDE.md Rule 6). The one deliberate exception is the global uniqueness
 * check in {@link addDomain}, which MUST look across all orgs — that is the
 * point of it.
 */
@Injectable()
export class OrganizationDomainsService {
  private readonly logger = new Logger(OrganizationDomainsService.name);

  constructor(
    @InjectRepository(OrganizationDomain)
    private readonly domainRepo: Repository<OrganizationDomain>,
  ) {}

  /**
   * Normalise user input to a bare, lowercased domain and validate its shape.
   * Accepts `Acme.COM`, ` acme.com `, and `user@acme.com` (takes the domain
   * part) so the settings UI is forgiving, but stores exactly one canonical
   * form — comparisons downstream are plain equality and must never have to
   * guess.
   */
  normalizeDomain(input: string): string {
    let value = input.trim().toLowerCase();
    const at = value.lastIndexOf('@');
    if (at !== -1) value = value.slice(at + 1);
    value = value.replace(/\.$/, ''); // trailing dot (FQDN form)

    if (!DOMAIN_RE.test(value)) {
      throw new BadRequestException({
        code: 'INVALID_DOMAIN',
        message:
          'Enter a bare domain such as "acme.com" — not an email address, URL, or path.',
      });
    }
    if (PUBLIC_EMAIL_DOMAINS.has(value)) {
      throw new BadRequestException({
        code: 'PUBLIC_EMAIL_DOMAIN',
        message:
          'Public email providers cannot be verified as an organization domain. ' +
          'Use a domain your organization controls.',
      });
    }
    return value;
  }

  /** Every domain claimed by this org, verified or not. */
  async list(organizationId: string): Promise<OrganizationDomain[]> {
    return this.domainRepo.find({
      where: { organizationId },
      order: { createdAt: 'ASC' },
    });
  }

  /**
   * Claim a domain. Creates an UNVERIFIED row plus the TXT token the org must
   * publish. A claim confers no authority until {@link verifyDomain} succeeds.
   *
   * Refuses a domain any org has already VERIFIED — including this one — so a
   * second org cannot contest an established domain. An unverified claim
   * elsewhere does not block, because an unproven claim must not be able to
   * deny a legitimate owner.
   */
  async addDomain(
    organizationId: string,
    rawDomain: string,
  ): Promise<OrganizationDomain> {
    const domain = this.normalizeDomain(rawDomain);

    // Deliberately UNSCOPED — global uniqueness is the security property.
    const existing = await this.domainRepo.findOne({ where: { domain } });
    if (existing) {
      if (existing.organizationId === organizationId) {
        return existing; // idempotent re-claim by the owner
      }
      if (existing.verifiedAt) {
        this.logger.warn(
          `Domain claim refused: ${domain} is already verified by org ${existing.organizationId} ` +
            `(attempted by org ${organizationId})`,
        );
        throw new ConflictException({
          code: 'DOMAIN_ALREADY_VERIFIED',
          message:
            'This domain is already verified by another organization. ' +
            'Contact support if you believe this is an error.',
        });
      }
      // Another org has an UNVERIFIED claim. Take it over — an unproven claim
      // must never be able to lock a real owner out. Whoever proves DNS
      // control first wins.
      existing.organizationId = organizationId;
      existing.verificationToken = this.mintToken();
      return this.domainRepo.save(existing);
    }

    const row = this.domainRepo.create({
      organizationId,
      domain,
      verificationToken: this.mintToken(),
      verifiedAt: null,
    });
    const saved = await this.domainRepo.save(row);
    this.logger.log(`Org ${organizationId} claimed domain ${domain} (pending verification)`);
    return saved;
  }

  /**
   * Prove control by reading the DNS TXT record. On success stamps
   * `verifiedAt`, which is the moment the domain starts conferring authority.
   *
   * A DNS lookup failure is reported as "not found yet" rather than an error:
   * NXDOMAIN is the normal state while a record propagates, and surfacing it as
   * a 500 would train operators to ignore real failures.
   */
  async verifyDomain(
    organizationId: string,
    domainId: string,
  ): Promise<OrganizationDomain> {
    const row = await this.domainRepo.findOne({
      where: { id: domainId, organizationId },
    });
    if (!row) {
      throw new NotFoundException('Domain not found');
    }
    if (row.verifiedAt) return row; // already proven; verification is idempotent

    const host = `${DOMAIN_VERIFICATION_HOST_PREFIX}.${row.domain}`;
    let records: string[][] = [];
    try {
      records = await resolveTxt(host);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.log(
        `Domain verification for ${row.domain} (org ${organizationId}) found no TXT record: ${message}`,
      );
      throw new BadRequestException({
        code: 'DOMAIN_VERIFICATION_PENDING',
        message:
          `No TXT record found at ${host}. DNS changes can take up to an hour ` +
          'to propagate — publish the record and try again.',
      });
    }

    // resolveTxt returns chunked strings per record; a long value may be split.
    const flattened = records.map((chunks) => chunks.join(''));
    if (!flattened.includes(row.verificationToken)) {
      this.logger.warn(
        `Domain verification for ${row.domain} (org ${organizationId}) found ${flattened.length} ` +
          'TXT record(s), none matching the expected token',
      );
      throw new BadRequestException({
        code: 'DOMAIN_VERIFICATION_MISMATCH',
        message:
          `A TXT record exists at ${host} but does not match the expected value. ` +
          'Check that you copied the full token.',
      });
    }

    row.verifiedAt = new Date();
    const saved = await this.domainRepo.save(row);
    this.logger.log(
      `Org ${organizationId} VERIFIED domain ${row.domain} — it may now vouch for that domain's users`,
    );
    return saved;
  }

  /**
   * Release a domain. Immediately revokes the org's ability to provision or
   * link users at that domain; existing members are unaffected.
   */
  async removeDomain(organizationId: string, domainId: string): Promise<void> {
    const row = await this.domainRepo.findOne({
      where: { id: domainId, organizationId },
    });
    if (!row) {
      throw new NotFoundException('Domain not found');
    }
    await this.domainRepo.remove(row);
    this.logger.log(
      `Org ${organizationId} released domain ${row.domain} — it can no longer vouch for that domain`,
    );
  }

  /**
   * THE authorization predicate. Is this email's domain PROVEN to belong to
   * this org?
   *
   * Called on every federated path that would add a person to an organization.
   * Returns false for an unverified claim, a domain owned by another org, and
   * any malformed input — it fails closed on everything.
   *
   * Do not add a "no domains configured means allow everything" convenience
   * branch. That would restore the exact hole this closes.
   */
  async isDomainVerifiedForOrg(
    organizationId: string,
    email: string,
  ): Promise<boolean> {
    const at = email.lastIndexOf('@');
    if (at === -1) return false;
    const domain = email.slice(at + 1).trim().toLowerCase();
    if (!domain) return false;

    const row = await this.domainRepo.findOne({
      where: { organizationId, domain },
    });
    return row?.verifiedAt != null;
  }

  /**
   * How many domains this org has PROVEN (verifiedAt non-null). Used by the
   * invitation access policy (ADR 176, SECURITY.md I-34) as its activation
   * gate: with zero verified domains the allow/block policy stays INERT. Note
   * this is the inverse posture of {@link isDomainVerifiedForOrg} — the SAML
   * JIT gate fails closed with no domains, while the invite policy (an
   * ADDITIVE restriction on an otherwise-open path) arms only once ownership
   * is proven. Do not conflate the two.
   */
  async countVerified(organizationId: string): Promise<number> {
    return this.domainRepo.count({
      where: { organizationId, verifiedAt: Not(IsNull()) },
    });
  }

  /** 32 bytes of CSPRNG entropy, prefixed so the record is self-describing in DNS. */
  private mintToken(): string {
    return `vewport-site-verification=${randomBytes(32).toString('base64url')}`;
  }
}
