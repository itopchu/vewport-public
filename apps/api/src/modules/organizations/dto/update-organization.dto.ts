import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  ORGANIZATION_COMPANY_SIZES,
  type OrganizationBusinessProfile,
  type OrganizationCompanySize,
} from '@vewport/shared-types';

/**
 * Body for `PATCH /v1/organizations/me`. All fields optional —
 * the caller may submit any subset to patch. Empty body is rejected by the
 * controller.
 *
 * `slug` IS user-editable (since 2026-05-26): the operator surfaces the
 * org slug in kiosk URLs (`{playerUrl}/{orgSlug}/{screenSlug}`).
 * Changing it invalidates previously shared kiosk URLs and any external
 * integration that references the org slug — the caller knows that.
 * Uniqueness is enforced by the DB unique index; the service throws
 * ConflictException on collision.
 */

/**
 * Curated subset of IANA timezone identifiers we surface in the UI.
 * Adding a new entry here is enough — no migration needed because the
 * value is stored as a string in `Organization.settings.timezone`.
 *
 * The list intentionally favors the launch markets (NL/BE/LU/DE/FR per
 * the i18n roadmap) plus the most common North American zones for
 * international customers.
 */
export const SUPPORTED_TIMEZONES = [
  'UTC',
  'Europe/Amsterdam',
  'Europe/Brussels',
  'Europe/Luxembourg',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/London',
  'Europe/Istanbul',
  'Europe/Warsaw',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Australia/Sydney',
  'Asia/Singapore',
  'Asia/Tokyo',
] as const;

export type SupportedTimezone = (typeof SUPPORTED_TIMEZONES)[number];

/**
 * BCP-47 / ISO-639 locale codes we surface in the UI. Matches the
 * dashboard's fully-translated message catalogs in
 * `apps/web/src/i18n/routing.ts` (`LOCALES`) one-for-one — both the
 * personal "Dashboard language" picker and the org "Language" combobox
 * offer exactly this set, so the @IsIn() guard must accept all of them
 * or org-save would 422 for any locale beyond the original four.
 */
export const SUPPORTED_LOCALES = [
  'en',
  'nl',
  'de',
  'fr',
  'es',
  'it',
  'pt',
  'pl',
  'ru',
  'tr',
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/**
 * Optional "business account" profile (company/billing identity) — nested under
 * `UpdateOrganizationDto.businessProfile`. Every field is independently nullable:
 * a caller may omit a field (leave it as-is — though the service replaces the
 * whole object, so the web client always sends the full shape) or send it as
 * `null` to clear it. `@ValidateIf(v !== null)` lets an explicit `null` through
 * while still validating any non-null value.
 *
 * Mirrors {@link OrganizationBusinessProfile} in `@vewport/shared-types` — the
 * single source of truth for the cross-boundary shape.
 */
export class BusinessProfileDto implements OrganizationBusinessProfile {
  @ApiPropertyOptional({
    description: 'Billing/invoice email. May differ from the owner login email.',
    example: 'billing@ada-labs.example',
    nullable: true,
    maxLength: 320,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsEmail()
  @MaxLength(320)
  billingEmail!: string | null;

  @ApiPropertyOptional({
    description: 'VAT / tax registration id (free-form, e.g. an EU VAT number).',
    example: 'NL123456789B01',
    nullable: true,
    maxLength: 64,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(64)
  vatId!: string | null;

  @ApiPropertyOptional({
    description: 'Registered legal entity name, if different from the display name.',
    example: 'Ada Labs B.V.',
    nullable: true,
    maxLength: 255,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(255)
  legalName!: string | null;

  @ApiPropertyOptional({
    description: 'Self-reported industry / sector (free-form).',
    example: 'Retail',
    nullable: true,
    maxLength: 120,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(120)
  industry!: string | null;

  @ApiPropertyOptional({
    description: 'Coarse company-size bucket.',
    enum: ORGANIZATION_COMPANY_SIZES,
    example: '11-50',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsIn(ORGANIZATION_COMPANY_SIZES as readonly string[], {
    message: 'companySize must be one of the supported buckets',
  })
  companySize!: OrganizationCompanySize | null;

  @ApiPropertyOptional({
    description: 'Business street address (line 1).',
    example: 'Keizersgracht 123',
    nullable: true,
    maxLength: 255,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(255)
  addressLine1!: string | null;

  @ApiPropertyOptional({
    description: 'Business street address (line 2 — suite, floor, etc.).',
    example: 'Unit 4',
    nullable: true,
    maxLength: 255,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(255)
  addressLine2!: string | null;

  @ApiPropertyOptional({
    description: 'City / locality.',
    example: 'Amsterdam',
    nullable: true,
    maxLength: 120,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(120)
  city!: string | null;

  @ApiPropertyOptional({
    description: 'Postal / ZIP code.',
    example: '1015 CJ',
    nullable: true,
    maxLength: 32,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(32)
  postalCode!: string | null;

  @ApiPropertyOptional({
    description: 'Country (free-form name or code).',
    example: 'Netherlands',
    nullable: true,
    maxLength: 120,
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(120)
  country!: string | null;
}

export class UpdateOrganizationDto {
  @ApiPropertyOptional({
    description: 'Display name of the organization. The slug is not affected.',
    example: 'Ada Labs',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  name?: string;

  @ApiPropertyOptional({
    description:
      'URL-safe organization slug used as the first path segment in kiosk player URLs (`{playerUrl}/{orgSlug}/{screenSlug}`). Lowercase letters, digits, and dashes only; cannot start or end with a dash and cannot contain consecutive dashes. Globally unique. Changing this invalidates any previously shared kiosk URLs and external integrations that reference the slug.',
    example: 'ada-labs',
    minLength: 2,
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @Length(2, 80)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'slug must be lowercase alphanumeric segments separated by single dashes (e.g. "ada-labs")',
  })
  slug?: string;

  @ApiPropertyOptional({
    description:
      'IANA timezone identifier (e.g. "Europe/Amsterdam"). Stored on settings.timezone. Used for scheduling, recordings, and analytics displays.',
    enum: SUPPORTED_TIMEZONES,
    example: 'Europe/Amsterdam',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]+(?:\/[A-Za-z_+-]+){0,2}$/, {
    message: 'timezone must look like "Region/City" (IANA format)',
  })
  @IsIn(SUPPORTED_TIMEZONES as readonly string[], {
    message: 'timezone must be one of the supported values',
  })
  timezone?: SupportedTimezone;

  @ApiPropertyOptional({
    description: 'BCP-47 / ISO-639 locale code. Stored on settings.locale.',
    enum: SUPPORTED_LOCALES,
    example: 'en',
  })
  @IsOptional()
  @IsString()
  @IsIn(SUPPORTED_LOCALES as readonly string[], {
    message: 'locale must be one of the supported values',
  })
  locale?: SupportedLocale;

  @ApiPropertyOptional({
    description:
      'Business account profile (billing email, VAT/tax id, legal name, industry, company size, postal address). Sent as a whole object — the service replaces the stored profile with it. Each field is independently nullable.',
    type: () => BusinessProfileDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => BusinessProfileDto)
  businessProfile?: BusinessProfileDto;

  @ApiPropertyOptional({
    description:
      'Org-wide pairing lock DEFAULT (pairing-redesign P2.3, revised by ADR 175). OWNER-only — when true, self-service pairing (generate code / bind / confirm) is refused with 403 for EVERY dashboard role (the former restrict-to-owners arm was removed; only a platform SUPER_ADMIN bypasses). A screen can override via its tri-state pairingLocked (PATCH /v1/screens/:id). The PATCH route is already @Roles(OWNER), so ADMIN can never flip this. Defaults to false (self-service pairing allowed).',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  disableSelfServicePairing?: boolean;

  @ApiPropertyOptional({
    description:
      'Optional org-DEFAULT disconnect PIN (pairing-redesign P2.4). OWNER-only. A 4..8 DIGIT string SETS the PIN — the on-device disconnect button then requires it before a screen unpairs (unless the screen carries its own PIN override, which wins — ADR 175). Send an explicit `null` or empty string to CLEAR it (no PIN ⇒ disconnect is immediate, the dark-by-default behaviour). The server stores only a bcrypt hash; the plaintext is never persisted, logged, or returned, and the GET exposes only `disconnectPinRequired`.',
    example: '1234',
    nullable: true,
    minLength: 4,
    maxLength: 8,
  })
  @IsOptional()
  // Allow an explicit `null` (clear) through validation; "" is also treated as
  // a clear by the controller. Any other value must be a 4..8 digit string.
  @ValidateIf((_o, value) => value !== null && value !== '')
  @IsString()
  @Matches(/^[0-9]{4,8}$/, {
    message: 'disconnectPin must be 4 to 8 digits (or null/"" to clear)',
  })
  disconnectPin?: string | null;

  @ApiPropertyOptional({
    description:
      'Org-level schedule-gap default content (ADR 181 follow-up). OWNER-only. The UUID of a playlist to play on a screen that would otherwise show NOTHING — no active schedule AND no assigned playlist. It never overrides an active schedule, an assigned playlist, an emergency override, or a disabled/suspended blackout. Send an explicit `null` to CLEAR it (back to the blank-on-gap default). The playlist must belong to this organization.',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  // An explicit `null` clears the default; any other value must be a real uuid.
  @ValidateIf((_o, value) => value !== null)
  @IsUUID('4', {
    message: 'defaultContentPlaylistId must be a playlist UUID (or null to clear)',
  })
  defaultContentPlaylistId?: string | null;
}
