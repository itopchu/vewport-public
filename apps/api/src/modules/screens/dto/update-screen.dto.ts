import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';
import { ScreenDeviceKind } from '@vewport/shared-types';
import type { ScreenCapabilities } from '@vewport/shared-types';
import { CreateScreenDto } from './create-screen.dto';

export class UpdateScreenDto extends PartialType(CreateScreenDto) {
  @ApiPropertyOptional({
    description:
      'URL-safe slug used as the path segment in the player kiosk URL. Must be globally unique. Lowercase letters, digits, and dashes only; cannot start or end with a dash. Changing this invalidates any previously shared kiosk URL for this screen.',
    example: 'lobby-1',
    minLength: 4,
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @Length(4, 64)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'slug must be lowercase alphanumeric segments separated by single dashes (e.g. "lobby-1")',
  })
  slug?: string;

  @ApiPropertyOptional({
    description:
      'Operator on/off switch. false = intentionally inactive (kept, but excluded from "needs attention" and de-emphasized); true = active.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description:
      'Force fullscreen (auto): when true the paired player auto-enters fullscreen on the next user gesture (tap / click / keypress) and re-enters whenever fullscreen is lost.',
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  forceFullscreen?: boolean;

  @ApiPropertyOptional({
    description:
      'Per-screen pairing lock override (ADR 175). OWNER-only. Tri-state: true = self-service pairing (regenerate code / bind / confirm) is refused for THIS screen regardless of the org default; false = pairing is explicitly allowed even when the org-wide lock is on; explicit null = revert to inheriting the org default (disableSelfServicePairing). Omit the key to leave it unchanged.',
    example: null,
    nullable: true,
  })
  @IsOptional()
  // Allow an explicit `null` (revert to inherit) through validation; any other
  // value must be a boolean.
  @ValidateIf((_o, value) => value !== null)
  @IsBoolean()
  pairingLocked?: boolean | null;

  @ApiPropertyOptional({
    description:
      'Per-screen disconnect-PIN override (ADR 175). OWNER-only. A 4..8 DIGIT string SETS the override — the on-device disconnect button then requires THIS PIN (the org PIN is ignored for this screen). Send an explicit `null` or empty string to CLEAR it (revert to the org-level PIN, or no PIN at all). The server stores only a bcrypt hash; the plaintext is never persisted, logged, or returned, and the GET exposes only `disconnectPinSet`.',
    example: '1234',
    nullable: true,
    minLength: 4,
    maxLength: 8,
  })
  @IsOptional()
  // Allow an explicit `null` (clear) through validation; "" is also treated as
  // a clear by the service. Any other value must be a 4..8 digit string —
  // identical validation to the org-level `disconnectPin` on
  // PATCH /v1/organizations/me.
  @ValidateIf((_o, value) => value !== null && value !== '')
  @IsString()
  @Matches(/^[0-9]{4,8}$/, {
    message: 'disconnectPin must be 4 to 8 digits (or null/"" to clear)',
  })
  disconnectPin?: string | null;

  @ApiPropertyOptional({
    enum: ScreenDeviceKind,
    description:
      'Screen role: `display` (passive signage) or `kiosk` (interactive — runs a Kiosk App / ordering flow).',
  })
  @IsOptional()
  @IsEnum(ScreenDeviceKind)
  deviceKind?: ScreenDeviceKind;

  @ApiPropertyOptional({
    description:
      'Operator-declared hardware capabilities as booleans (touch / printer / paymentTerminal / scanner / nfc / cashDrawer). Unknown keys are ignored server-side.',
    type: 'object',
    additionalProperties: { type: 'boolean' },
  })
  @IsOptional()
  @IsObject()
  capabilities?: ScreenCapabilities;
}
