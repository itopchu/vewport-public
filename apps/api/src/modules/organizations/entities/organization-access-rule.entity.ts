import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { OrganizationAccessRuleKind } from '@vewport/shared-types';
import { Organization } from './organization.entity';

/**
 * One allow/block entry of an organization's invitation access policy
 * (`organization_access_rules`, ADR 176).
 *
 * The policy gates ONLY the two membership-adding invitation paths —
 * `MembersService.invite` and invite ACCEPT (`AuthService.acceptInvite` →
 * `MembersService.enforceInviteAcceptPolicy`). It never touches registration,
 * OAuth org-assignment, or SAML JIT (which has its own verified-domain gate,
 * SECURITY.md I-21). Which mode is active lives on
 * `organizations.domain_access_mode`; SECURITY.md I-34 is the register entry.
 *
 * `pattern` is stored LOWERCASE and comes in two shapes:
 *  - contains `@` → an exact email address (`ceo@partner.com`);
 *  - otherwise    → a bare domain (`partner.com`) matching every address there.
 *
 * Unlike `organization_domains`, rows here are PER-ORG (the composite unique
 * index includes `organization_id`): two orgs may both list `partner.com`,
 * because a rule confers no cross-org authority — it only restricts who THIS
 * org may invite. Rules cascade-delete with the owning organization.
 */
@Entity('organization_access_rules')
@Index('UQ_organization_access_rules_org_rule_pattern', ['organizationId', 'rule', 'pattern'], {
  unique: true,
})
export class OrganizationAccessRule {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Owning organization. Indexed for the per-org list/check queries. */
  @Index()
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization?: Organization;

  /** Which list this entry belongs to: `allow` or `block`. */
  @Column({ type: 'varchar', length: 8 })
  rule!: OrganizationAccessRuleKind;

  /**
   * Lowercased match pattern. 320 = max email length (64 local + `@` + 255
   * domain). Never a wildcard or regex — matching is plain equality against
   * the invitee's full email (when the pattern contains `@`) or its domain.
   */
  @Column({ type: 'varchar', length: 320 })
  pattern!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
