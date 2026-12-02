import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import {
  DOMAIN_ACCESS_MODES,
  DOMAIN_POLICY_BLOCKED_CODE,
  type DomainAccessMode,
  type DomainPolicyBlockedError,
  type OrganizationAccessRuleKind,
} from '@vewport/shared-types';
import { Organization } from './entities/organization.entity';
import { OrganizationAccessRule } from './entities/organization-access-rule.entity';
import {
  isBareDomainShape,
  OrganizationDomainsService,
} from './organization-domains.service';

/**
 * Invitation domain access policy (ADR 176; SECURITY.md I-34).
 *
 * Owns `organizations.domain_access_mode` + the `organization_access_rules`
 * entries, and is the single authority behind {@link assertEmailAllowed} /
 * {@link isEmailAllowed} — the predicate the two membership-adding invitation
 * paths consult (`MembersService.invite` and invite accept via
 * `MembersService.enforceInviteAcceptPolicy`).
 *
 * SCOPE (deliberate, per ADR 176): the policy gates ONLY invite + accept.
 * Registration, OAuth org-assignment, and SAML JIT are untouched — SAML JIT
 * keeps its own verified-domain gate (I-21), which fails CLOSED and must never
 * gain an allow-all fallback. This policy is the opposite posture: an ADDITIVE
 * restriction on an otherwise-open path, so its inert state (mode `off`, or
 * zero verified domains) means "no NEW restriction", not "allow federated
 * provisioning".
 *
 * ACTIVATION GATE: both `allowlist` and `blocklist` are INERT while the org
 * has ZERO verified domains. The policy only arms once the org has proven —
 * via DNS TXT — that it owns at least one domain, so an org cannot lock its
 * own team out (or weaponize a blocklist) before demonstrating ownership.
 *
 * Tenant isolation: every read and write is scoped by `organizationId`
 * (CLAUDE.md Rule 6).
 */
@Injectable()
export class OrganizationAccessPolicyService {
  private readonly logger = new Logger(OrganizationAccessPolicyService.name);

  constructor(
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(OrganizationAccessRule)
    private readonly ruleRepo: Repository<OrganizationAccessRule>,
    private readonly domains: OrganizationDomainsService,
  ) {}

  /** The org's mode + whether it can arm (≥1 verified domain) + its rules. */
  async getPolicy(organizationId: string): Promise<{
    mode: DomainAccessMode;
    armed: boolean;
    rules: OrganizationAccessRule[];
  }> {
    const org = await this.orgRepo.findOne({ where: { id: organizationId } });
    if (!org) {
      throw new NotFoundException('Organization not found');
    }
    const [verifiedCount, rules] = await Promise.all([
      this.domains.countVerified(organizationId),
      this.ruleRepo.find({
        where: { organizationId },
        order: { createdAt: 'ASC' },
      }),
    ]);
    return { mode: org.domainAccessMode, armed: verifiedCount > 0, rules };
  }

  /**
   * Switch the org's access-policy mode. Allowed even while the org has zero
   * verified domains — the mode is then stored but INERT, which lets an admin
   * stage rules before completing DNS verification.
   */
  async setMode(
    organizationId: string,
    mode: DomainAccessMode,
  ): Promise<void> {
    if (!DOMAIN_ACCESS_MODES.includes(mode)) {
      // The DTO's @IsIn already refuses this; kept for non-HTTP callers.
      throw new BadRequestException(
        'mode must be one of: ' + DOMAIN_ACCESS_MODES.join(', '),
      );
    }
    const result = await this.orgRepo.update(
      { id: organizationId },
      { domainAccessMode: mode },
    );
    if (!result.affected) {
      throw new NotFoundException('Organization not found');
    }
    this.logger.log(
      `Org ${organizationId} set domain access mode to '${mode}'`,
    );
  }

  /**
   * Add an allow/block entry. `pattern` is normalized to lowercase; containing
   * `@` it must be a plausible email, otherwise a bare domain — never a
   * wildcard or regex. A duplicate (same org, same list, same pattern) is 409.
   */
  async addRule(
    organizationId: string,
    kind: OrganizationAccessRuleKind,
    rawPattern: string,
  ): Promise<OrganizationAccessRule> {
    const pattern = this.normalizePattern(rawPattern);

    const existing = await this.ruleRepo.findOne({
      where: { organizationId, rule: kind, pattern },
    });
    if (existing) {
      throw new ConflictException({
        code: 'DUPLICATE_ACCESS_RULE',
        message: `'${pattern}' is already on this organization's ${kind} list.`,
      });
    }

    try {
      const saved = await this.ruleRepo.save(
        this.ruleRepo.create({ organizationId, rule: kind, pattern }),
      );
      this.logger.log(
        `Org ${organizationId} added access rule ${kind}:'${pattern}' (${saved.id})`,
      );
      return saved;
    } catch (error: unknown) {
      // Insert race on the composite unique index — same outcome as the
      // pre-check above.
      if (
        error instanceof QueryFailedError &&
        error.message
          .toLowerCase()
          .includes('uq_organization_access_rules_org_rule_pattern')
      ) {
        throw new ConflictException({
          code: 'DUPLICATE_ACCESS_RULE',
          message: `'${pattern}' is already on this organization's ${kind} list.`,
        });
      }
      throw error;
    }
  }

  /** Remove an entry. Org-scoped lookup — a foreign org's rule id is a 404. */
  async removeRule(organizationId: string, ruleId: string): Promise<void> {
    const row = await this.ruleRepo.findOne({
      where: { id: ruleId, organizationId },
    });
    if (!row) {
      throw new NotFoundException('Access rule not found');
    }
    await this.ruleRepo.remove(row);
    this.logger.log(
      `Org ${organizationId} removed access rule ${row.rule}:'${row.pattern}' (${ruleId})`,
    );
  }

  /**
   * THE policy predicate: may this email be invited into / accept an invite
   * for this org?
   *
   *  - mode `off` → always true.
   *  - zero verified domains → always true (INERT — the activation gate).
   *  - `allowlist` → true iff the email's domain is a VERIFIED org domain, or
   *    the email/domain matches an `allow` entry.
   *  - `blocklist` → false iff the email/domain matches a `block` entry.
   *
   * Comparison is plain lowercase equality (D6): the email and every stored
   * pattern are lowercased, so there is nothing for casing to leak through.
   * A missing org or an unknown mode value fails CLOSED (false).
   */
  async isEmailAllowed(
    organizationId: string,
    email: string,
  ): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    const at = normalized.lastIndexOf('@');
    const domain = at === -1 ? '' : normalized.slice(at + 1);

    const org = await this.orgRepo.findOne({ where: { id: organizationId } });
    if (!org) {
      // Accept-time callers reach here with an org id from a stored
      // invitation; a vanished org must not read as "allowed".
      this.logger.warn(
        `Access-policy check for unknown org ${organizationId} — failing closed`,
      );
      return false;
    }

    const mode = org.domainAccessMode;
    if (mode === 'off') return true;

    // ACTIVATION GATE (D4): with zero VERIFIED domains the policy is inert in
    // BOTH modes — the owner must complete domain ownership before the org
    // can restrict (or block) anyone.
    const verifiedCount = await this.domains.countVerified(organizationId);
    if (verifiedCount === 0) return true;

    if (mode === 'allowlist') {
      if (
        domain.length > 0 &&
        (await this.domains.isDomainVerifiedForOrg(organizationId, normalized))
      ) {
        return true;
      }
      const match = await this.findMatchingRule(
        organizationId,
        'allow',
        normalized,
        domain,
      );
      return match !== null;
    }

    if (mode === 'blocklist') {
      const match = await this.findMatchingRule(
        organizationId,
        'block',
        normalized,
        domain,
      );
      return match === null;
    }

    // Unknown mode value (bad manual write) — fail closed, loudly.
    this.logger.warn(
      `Org ${organizationId} has unknown domain_access_mode '${String(mode)}' — failing closed`,
    );
    return false;
  }

  /**
   * Throwing form of {@link isEmailAllowed}: 403 `DOMAIN_POLICY_BLOCKED` on
   * refusal. The message names the policy, not which rule matched — an
   * invitee must not be able to enumerate an org's lists from the error.
   */
  async assertEmailAllowed(
    organizationId: string,
    email: string,
  ): Promise<void> {
    const allowed = await this.isEmailAllowed(organizationId, email);
    if (allowed) return;
    this.logger.warn(
      `Domain access policy refused ${email.trim().toLowerCase()} for org ${organizationId}`,
    );
    const payload: DomainPolicyBlockedError = {
      code: DOMAIN_POLICY_BLOCKED_CODE,
      message:
        "This email address is not permitted by the organization's access policy. " +
        'An owner or admin can adjust the policy under Settings → Security.',
    };
    throw new ForbiddenException(payload);
  }

  /**
   * Exact-match lookup: the invitee's full email OR its bare domain against
   * the given list. One indexed query with two candidate patterns.
   */
  private async findMatchingRule(
    organizationId: string,
    kind: OrganizationAccessRuleKind,
    email: string,
    domain: string,
  ): Promise<OrganizationAccessRule | null> {
    const candidates = domain.length > 0 ? [email, domain] : [email];
    return this.ruleRepo.findOne({
      where: candidates.map((pattern) => ({
        organizationId,
        rule: kind,
        pattern,
      })),
    });
  }

  /**
   * Lowercase + shape-check a rule pattern. Containing `@` it must look like
   * one whole email address (non-empty local part, valid bare domain);
   * otherwise it must be a valid bare domain. Rejects URLs, wildcards, and
   * anything with whitespace.
   */
  private normalizePattern(input: string): string {
    const value = input.trim().toLowerCase();
    if (value.length === 0 || /\s/.test(value)) {
      throw new BadRequestException({
        code: 'INVALID_ACCESS_RULE_PATTERN',
        message:
          'Enter an email address ("person@acme.com") or a bare domain ("acme.com").',
      });
    }
    const at = value.indexOf('@');
    if (at !== -1) {
      const local = value.slice(0, at);
      const domain = value.slice(at + 1);
      // One '@' only, non-empty local part, RFC-plausible lengths, valid domain.
      if (
        local.length === 0 ||
        local.length > 64 ||
        domain.includes('@') ||
        !isBareDomainShape(domain)
      ) {
        throw new BadRequestException({
          code: 'INVALID_ACCESS_RULE_PATTERN',
          message:
            'That does not look like a valid email address. Use "person@acme.com" or a bare domain "acme.com".',
        });
      }
      return value;
    }
    if (!isBareDomainShape(value)) {
      throw new BadRequestException({
        code: 'INVALID_ACCESS_RULE_PATTERN',
        message:
          'That does not look like a valid domain. Use a bare domain such as "acme.com" — not a URL or wildcard.',
      });
    }
    return value;
  }
}
