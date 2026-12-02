import { ApiProperty } from '@nestjs/swagger';
import { OrgPlan, OrgRole } from '@vewport/shared-types';
import type { OrganizationBusinessProfile } from '@vewport/shared-types';
import type {
  OrganizationBranding,
  OrganizationLimits,
} from '../entities/organization.entity';

export class OrganizationSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Acme Inc' })
  name!: string;

  @ApiProperty({ example: 'acme-inc' })
  slug!: string;

  @ApiProperty({ enum: OrgPlan, example: OrgPlan.FREE })
  plan!: OrgPlan;

  @ApiProperty({ enum: OrgRole, example: OrgRole.OWNER })
  role!: OrgRole;
}

export class OrganizationDetailDto extends OrganizationSummaryDto {
  @ApiProperty({
    description: 'Optional branding settings',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  branding!: OrganizationBranding | null;

  @ApiProperty({
    description: 'Plan-derived limits for this organization',
    type: 'object',
    additionalProperties: true,
  })
  limits!: OrganizationLimits;

  @ApiProperty({
    description: 'IANA timezone identifier (from settings.timezone). Defaults to UTC if unset.',
    example: 'Europe/Amsterdam',
  })
  timezone!: string;

  @ApiProperty({
    description: 'BCP-47 / ISO-639 locale (from settings.locale). Defaults to "en" if unset.',
    example: 'en',
  })
  locale!: string;

  @ApiProperty({
    description:
      'Optional business account profile (billing email, VAT/tax id, legal name, industry, company size, postal address). Null until the owner saves one.',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  businessProfile!: OrganizationBusinessProfile | null;

  @ApiProperty({
    description:
      'Org-wide pairing lock DEFAULT (pairing-redesign P2.3, revised by ADR 175). When true, generating a pairing code or binding/confirming a device is refused with 403 for every dashboard role (only a platform SUPER_ADMIN bypasses; the former restrict-to-owners arm was removed). Screens can override via their tri-state pairingLocked. Defaults to false (self-service pairing allowed).',
    example: false,
  })
  disableSelfServicePairing!: boolean;

  @ApiProperty({
    description:
      'Optional disconnect PIN (pairing-redesign P2.4). True when a disconnect PIN is set — the on-device disconnect button then requires it before a screen unpairs. Presence flag only: the PIN and its hash are never exposed. Defaults to false (no PIN, immediate disconnect). Set/cleared OWNER-only via PATCH /v1/organizations/me (disconnectPin).',
    example: false,
  })
  disconnectPinRequired!: boolean;

  @ApiProperty({
    description:
      'Org-level schedule-gap default content (ADR 181 follow-up): the UUID of the playlist a screen plays when it would otherwise show nothing (no active schedule AND no assigned playlist). Null when unset (blank on gap). Set/cleared OWNER-only via PATCH /v1/organizations/me (defaultContentPlaylistId). The dashboard resolves the display name from its playlist list.',
    nullable: true,
    format: 'uuid',
  })
  defaultContentPlaylistId!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}
