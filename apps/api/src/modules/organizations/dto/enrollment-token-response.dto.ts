import { ApiProperty } from '@nestjs/swagger';
import type {
  EnrollmentTokenResult,
  EnrollmentTokenSummary,
} from '@vewport/shared-types';

/**
 * Response of `POST /v1/organizations/me/enrollment-tokens` — implements the
 * shared {@link EnrollmentTokenResult}. The {@link token} is the PLAINTEXT value,
 * shown exactly ONCE (only the hash is persisted). Build the player deep link as
 * `play.vewport.com?enroll=<token>`.
 */
export class EnrollmentTokenResultDto implements EnrollmentTokenResult {
  @ApiProperty({
    description:
      'The plaintext enrollment token. Shown ONCE; not recoverable afterwards. Use as `?enroll=<token>` on the player URL.',
  })
  token!: string;

  @ApiProperty({ description: 'Token row id (used to revoke it later)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'ISO-8601 instant the token stops validating' })
  expiresAt!: string;

  @ApiProperty({ description: 'Operator-supplied label, or null', nullable: true })
  label!: string | null;

  @ApiProperty({ description: 'How many times the token may be consumed' })
  maxUses!: number;
}

/**
 * One row of `GET /v1/organizations/me/enrollment-tokens` — implements the
 * shared {@link EnrollmentTokenSummary}. NEVER carries the plaintext token or its
 * hash — metadata only.
 */
export class EnrollmentTokenSummaryDto implements EnrollmentTokenSummary {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true })
  label!: string | null;

  @ApiProperty()
  expiresAt!: string;

  @ApiProperty({ nullable: true, description: 'First-consumption instant, or null' })
  usedAt!: string | null;

  @ApiProperty()
  useCount!: number;

  @ApiProperty()
  maxUses!: number;

  @ApiProperty()
  createdAt!: string;
}
