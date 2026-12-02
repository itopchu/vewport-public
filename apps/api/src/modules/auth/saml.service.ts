import { randomBytes } from 'node:crypto';
import {
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { OrgRole, SystemRole } from '@vewport/shared-types';
import { Organization } from '../organizations/entities/organization.entity';
import { Membership } from '../organizations/entities/membership.entity';
import { OrganizationDomainsService } from '../organizations/organization-domains.service';
import { User } from '../users/entities/user.entity';
import { SamlConnection } from './entities/saml-connection.entity';
import type { SamlConnectionDto } from './dto/saml-connection.dto';
import type { AuthenticatedUser } from './types/authenticated-user';

/** bcrypt cost factor — mirrors `AuthService.BCRYPT_ROUNDS`. */
const BCRYPT_ROUNDS = 12;

/** A resolved connection plus the organization that owns it. */
export interface ResolvedSamlConnection {
  connection: SamlConnection;
  organization: Organization;
}

/** Inputs for the SAML JIT-provisioning flow ({@link SamlService.findOrCreateSamlUser}). */
export interface SamlUserInput {
  /** The user's email — the join key. Lowercased before lookup. */
  email: string;
  /** Given name from the assertion (falls back to the email local-part). */
  firstName: string;
  /** Family name from the assertion (may be empty). */
  lastName: string;
  /** The organization the SAML connection belongs to — the user joins it. */
  organizationId: string;
  /** Role for a freshly-provisioned membership. */
  defaultRole: OrgRole;
}

/**
 * SAML 2.0 SSO service — per-organization identity-provider connections.
 *
 * Two responsibilities:
 *
 *  1. **Connection management** — `getConnectionForOrg` /
 *     `upsertConnection` / `deleteConnection` back the org-scoped admin
 *     API, and `getConnectionByOrgSlug` backs the public login path.
 *     SSO is available on every plan — it is NOT plan-gated (only
 *     screens/storage are limited per the pricing model).
 *
 *  2. **JIT user provisioning** — `findOrCreateSamlUser` matches an
 *     incoming SAML user by email and, if missing, creates the `User`
 *     row. Unlike the OAuth `findOrCreateOAuthUser` flow, a SAML user
 *     does NOT get a new personal organization — they join the
 *     organization that owns the SAML connection, with the connection's
 *     `defaultRole`. An existing user keeps whatever role they already
 *     hold in that org.
 *
 * Tenant isolation: every connection query is scoped by
 * `organizationId`. There is at most one connection per org (a UNIQUE
 * index on `organization_id`).
 */
@Injectable()
export class SamlService {
  private readonly logger = new Logger(SamlService.name);

  constructor(
    @InjectRepository(SamlConnection)
    private readonly connectionRepo: Repository<SamlConnection>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    private readonly dataSource: DataSource,
    /**
     * SECURITY: the domain-ownership authority. `findOrCreateSamlUser` refuses
     * to add anyone to an org whose email domain this service has not proven.
     */
    private readonly orgDomains: OrganizationDomainsService,
  ) {}

  /**
   * Resolves the *enabled* SAML connection for an organization slug —
   * the entry point of the SP-initiated login path.
   *
   * Returns `null` (rather than throwing) when the slug matches no org,
   * the org has no connection, or the connection is disabled. The
   * caller (the SAML strategy) turns a `null` into an
   * `UnauthorizedException`, so a probe of a non-existent slug leaks
   * nothing beyond "SSO is not available here".
   */
  async getConnectionByOrgSlug(
    slug: string,
  ): Promise<ResolvedSamlConnection | null> {
    const normalized = slug.trim().toLowerCase();
    if (!normalized) {
      return null;
    }

    const organization = await this.orgRepo.findOne({
      where: { slug: normalized },
    });
    if (!organization) {
      this.logger.warn('SAML login attempted for unknown org slug ' + slug);
      return null;
    }

    const connection = await this.connectionRepo.findOne({
      where: { organizationId: organization.id },
    });
    if (!connection || !connection.enabled) {
      this.logger.warn(
        'SAML login attempted for org ' +
          organization.id +
          ' with no enabled connection',
      );
      return null;
    }

    return { connection, organization };
  }

  /**
   * Loads an organization's SAML connection for the admin API. Returns
   * the connection even when it is disabled (the settings UI must be
   * able to show + re-enable a paused connection); `null` when the org
   * has never configured SAML.
   */
  async getConnectionForOrg(orgId: string): Promise<SamlConnection | null> {
    return this.connectionRepo.findOne({
      where: { organizationId: orgId },
    });
  }

  /**
   * Creates or updates an organization's SAML connection.
   *
   * No plan gate: SSO is available on every plan (only screens/storage
   * are plan-limited), so a connection may be enabled regardless of tier.
   */
  async upsertConnection(
    orgId: string,
    dto: SamlConnectionDto,
  ): Promise<SamlConnection> {
    // SAML SSO is available on every plan — there are no tool/feature gates.
    const existing = await this.connectionRepo.findOne({
      where: { organizationId: orgId },
    });

    this.logger.log(
      (existing ? 'Updating' : 'Creating') +
        ' SAML connection for org ' +
        orgId +
        ' (enabled=' +
        String(dto.enabled) +
        ')',
    );

    try {
      if (existing) {
        existing.enabled = dto.enabled;
        existing.idpEntityId = dto.idpEntityId;
        existing.idpSsoUrl = dto.idpSsoUrl;
        existing.idpCertificate = dto.idpCertificate;
        existing.defaultRole = dto.defaultRole;
        const saved = await this.connectionRepo.save(existing);
        this.logger.log('SAML connection ' + saved.id + ' updated');
        return saved;
      }

      const created = this.connectionRepo.create({
        organizationId: orgId,
        enabled: dto.enabled,
        idpEntityId: dto.idpEntityId,
        idpSsoUrl: dto.idpSsoUrl,
        idpCertificate: dto.idpCertificate,
        defaultRole: dto.defaultRole,
      });
      const saved = await this.connectionRepo.save(created);
      this.logger.log(
        'SAML connection ' + saved.id + ' created for org ' + orgId,
      );
      return saved;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to upsert SAML connection for org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to save the SAML connection',
      );
    }
  }

  /**
   * Removes an organization's SAML connection. Idempotent — deleting
   * when no connection exists is a no-op (no error). After deletion the
   * org's `/auth/saml/<slug>/login` route resolves to `null` and
   * returns a clean 401.
   */
  async deleteConnection(orgId: string): Promise<void> {
    const existing = await this.connectionRepo.findOne({
      where: { organizationId: orgId },
    });
    if (!existing) {
      this.logger.warn(
        'SAML connection delete for org ' + orgId + ' — nothing to delete',
      );
      return;
    }
    this.logger.log('Deleting SAML connection ' + existing.id + ' for org ' + orgId);
    try {
      await this.connectionRepo.remove(existing);
      this.logger.log('SAML connection for org ' + orgId + ' deleted');
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to delete SAML connection for org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to delete the SAML connection',
      );
    }
  }

  /**
   * JIT-provisions (or matches) the SAML-authenticated user.
   *
   * Email is the join key — lowercased before lookup, matching the
   * local-auth and OAuth flows. Behaviour:
   *
   *  - **New user** — creates a `User` (with an unguessable random
   *    placeholder password hash — the user always authenticates via
   *    the IdP, never with this hash; `emailVerified` is `true` because
   *    the org's IdP vouched for the address) AND a `Membership`
   *    linking them to the connection's organization with `defaultRole`.
   *  - **Existing user, not yet a member** — creates a `Membership`
   *    with `defaultRole`.
   *  - **Existing user, already a member** — keeps their current role
   *    (SSO never downgrades or escalates an established membership).
   *
   * Every path stamps `lastLoginAt` and runs inside a single
   * transaction. Returns the trimmed `AuthenticatedUser` the strategy
   * hands to passport.
   */
  async findOrCreateSamlUser(input: SamlUserInput): Promise<AuthenticatedUser> {
    const email = input.email.toLowerCase().trim();
    if (!email) {
      throw new InternalServerErrorException(
        'SAML assertion did not carry an email or nameID claim',
      );
    }

    try {
      const result = await this.dataSource.transaction(async (tx) => {
        const userRepo = tx.getRepository(User);
        const membershipRepo = tx.getRepository(Membership);

        let user = await userRepo.findOne({ where: { email } });

        // SECURITY (P0, 2026-07-19) — cross-tenant account takeover.
        //
        // This lookup is intentionally global: a person's identity is their
        // email, and `users` has no organization column. That is FINE for
        // someone who already belongs to this org, and CATASTROPHIC for anyone
        // who does not — because the certificate that authenticated the
        // assertion above is tenant-supplied (`saml_connections.
        // idp_certificate`, writable by any OWNER/ADMIN). Before this gate, one
        // free signup bought a session as any user on the platform: register an
        // org, point its connection at a cert you control, and assert the
        // victim's address.
        //
        // So the org must have PROVEN it controls the email's domain before it
        // may vouch for anyone it does not already employ. Two paths need the
        // gate, and they are exactly the two that ADD a person to an org:
        //   1. JIT-creating a brand-new user, and
        //   2. linking an EXISTING user who is not yet a member.
        // An established member signing in is untouched — no domain check, so
        // releasing a domain never locks out the team.
        const membershipRepoForGate = tx.getRepository(Membership);
        const alreadyMember = user
          ? await membershipRepoForGate.findOne({
              where: { userId: user.id, organizationId: input.organizationId },
            })
          : null;

        if (!alreadyMember) {
          const domainProven = await this.orgDomains.isDomainVerifiedForOrg(
            input.organizationId,
            email,
          );
          if (!domainProven) {
            this.logger.warn(
              'SAML JIT REFUSED for ' +
                email +
                ' — org ' +
                input.organizationId +
                ' has not verified that email domain' +
                (user ? ' (user exists but is not a member — takeover attempt?)' : ''),
            );
            throw new ForbiddenException({
              code: 'SAML_DOMAIN_NOT_VERIFIED',
              message:
                'Single sign-on cannot add this user: your organization has not ' +
                'verified the email domain. An administrator must verify it in ' +
                'Settings → Security before this address can sign in.',
            });
          }
        }

        if (!user) {
          const placeholderPassword = randomBytes(32).toString('base64url');
          const passwordHash = await bcrypt.hash(
            placeholderPassword,
            BCRYPT_ROUNDS,
          );
          user = await userRepo.save(
            userRepo.create({
              email,
              passwordHash,
              firstName: input.firstName.slice(0, 100),
              lastName: input.lastName.slice(0, 100),
              systemRole: SystemRole.USER,
              // The org's IdP authenticated and vouched for this
              // address — treat it as verified.
              emailVerified: true,
              lastLoginAt: new Date(),
            }),
          );
          this.logger.log(
            'SAML JIT-provisioned new user ' + user.id + ' (' + email + ')',
          );
        } else {
          user.lastLoginAt = new Date();
          await userRepo.save(user);
        }

        const existingMembership = await membershipRepo.findOne({
          where: { userId: user.id, organizationId: input.organizationId },
        });

        if (!existingMembership) {
          // Team membership is UNLIMITED on every plan (ADR-174) — the
          // former JIT seat-cap gate is gone; SSO may always provision a
          // new membership.
          await membershipRepo.save(
            membershipRepo.create({
              userId: user.id,
              organizationId: input.organizationId,
              role: input.defaultRole,
              isActive: true,
            }),
          );
          this.logger.log(
            'SAML linked user ' +
              user.id +
              ' to org ' +
              input.organizationId +
              ' as ' +
              input.defaultRole,
          );
        } else if (!existingMembership.isActive) {
          // A previously-removed (soft-deleted) member who signs back in
          // via SSO is reactivated, keeping their prior role.
          existingMembership.isActive = true;
          await membershipRepo.save(existingMembership);
          this.logger.log(
            'SAML reactivated membership for user ' +
              user.id +
              ' in org ' +
              input.organizationId,
          );
        }

        return user;
      });

      return {
        id: result.id,
        email: result.email,
        systemRole: result.systemRole,
        mustSetPassword: result.mustSetPassword,
        emailVerified: result.emailVerified,
      };
    } catch (error: unknown) {
      // A deliberate HttpException (e.g. the domain-mismatch
      // ForbiddenException raised inside the
      // transaction) carries its own status + message — surface it as-is
      // rather than masking it behind a generic 500.
      if (error instanceof HttpException) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'SAML JIT provisioning failed for ' + email + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to provision the SAML user',
      );
    }
  }
}
