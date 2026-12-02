import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import {
  DOMAIN_ACCESS_MODES,
  ORGANIZATION_ACCESS_RULE_KINDS,
  type DomainAccessMode,
  type OrganizationAccessRuleKind,
} from '@vewport/shared-types';
import type { OrganizationAccessRule } from '../entities/organization-access-rule.entity';

/** Body of `PATCH /v1/organizations/me/access-policy` — switch the mode. */
export class UpdateDomainAccessModeDto {
  @ApiProperty({
    description:
      "Invitation access-policy mode (ADR 176). 'off' = no restriction (the default). " +
      "'allowlist' = invitees must match a verified org domain or an allow entry. " +
      "'blocklist' = invitees matching a block entry are refused. " +
      'Both modes stay INERT (allow-all) until the organization has at least one VERIFIED domain.',
    enum: DOMAIN_ACCESS_MODES,
    example: 'allowlist',
  })
  @IsIn(DOMAIN_ACCESS_MODES)
  mode!: DomainAccessMode;
}

/** Body of `POST /v1/organizations/me/access-policy/rules` — add one entry. */
export class AddOrganizationAccessRuleDto {
  @ApiProperty({
    description: "Which list the entry joins: 'allow' or 'block'.",
    enum: ORGANIZATION_ACCESS_RULE_KINDS,
    example: 'allow',
  })
  @IsIn(ORGANIZATION_ACCESS_RULE_KINDS)
  rule!: OrganizationAccessRuleKind;

  @ApiProperty({
    description:
      'Exact email address ("person@partner.com") or bare domain ("partner.com" — matches every ' +
      'address at that domain). Normalized to lowercase; wildcards and URLs are rejected.',
    example: 'partner.com',
    minLength: 3,
    maxLength: 320,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(320)
  pattern!: string;
}

/** One allow/block entry as returned to org admins. */
export class OrganizationAccessRuleDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: ORGANIZATION_ACCESS_RULE_KINDS, example: 'allow' })
  rule!: OrganizationAccessRuleKind;

  @ApiProperty({
    description: 'Lowercased match pattern — an exact email (contains "@") or a bare domain.',
    example: 'partner.com',
  })
  pattern!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  static from(row: OrganizationAccessRule): OrganizationAccessRuleDto {
    return {
      id: row.id,
      rule: row.rule,
      pattern: row.pattern,
      createdAt: row.createdAt.toISOString(),
    };
  }
}

/** Response of `GET /v1/organizations/me/access-policy`. */
export class OrganizationAccessPolicyDto {
  @ApiProperty({ enum: DOMAIN_ACCESS_MODES, example: 'off' })
  mode!: DomainAccessMode;

  @ApiProperty({
    description:
      'True when the organization has at least one VERIFIED domain — i.e. a non-off mode is ' +
      'actually enforced. While false, allowlist/blocklist are stored but INERT.',
  })
  armed!: boolean;

  @ApiProperty({ type: [OrganizationAccessRuleDto] })
  rules!: OrganizationAccessRuleDto[];
}
