import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { OrganizationDomain } from '../entities/organization-domain.entity';
import { DOMAIN_VERIFICATION_HOST_PREFIX } from '../organization-domains.service';

/** Claim an email domain for the active organization. */
export class AddOrganizationDomainDto {
  @ApiProperty({
    description:
      'Bare domain to claim, e.g. "acme.com". An email address or URL is accepted and reduced to its domain. ' +
      'Public email providers (gmail.com, outlook.com, …) are rejected.',
    example: 'acme.com',
    maxLength: 253,
  })
  @IsString()
  @MinLength(4)
  @MaxLength(253)
  domain!: string;
}

/**
 * A claimed domain as returned to org admins.
 *
 * SECURITY: `verificationToken` is deliberately included — it is a challenge
 * value the org must PUBLISH in public DNS, not a credential. It grants nothing
 * on its own: possessing it does not verify a domain, and publishing it is only
 * meaningful for someone who already controls the zone. The route is gated to
 * OWNER/ADMIN of the owning org regardless.
 */
export class OrganizationDomainDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'acme.com' })
  domain!: string;

  @ApiProperty({
    description: 'True once DNS ownership has been proven. Only a verified domain confers authority.',
  })
  verified!: boolean;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When ownership was proven, or null while pending.',
  })
  verifiedAt!: string | null;

  @ApiProperty({
    description: 'DNS host at which the TXT record must be published.',
    example: '_vewport-verification.acme.com',
  })
  verificationHost!: string;

  @ApiProperty({
    description: 'Exact TXT record value to publish.',
    example: 'vewport-site-verification=Zm9vYmFyYmF6...',
  })
  verificationToken!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  static from(row: OrganizationDomain): OrganizationDomainDto {
    return {
      id: row.id,
      domain: row.domain,
      verified: row.verifiedAt != null,
      verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
      verificationHost: `${DOMAIN_VERIFICATION_HOST_PREFIX}.${row.domain}`,
      verificationToken: row.verificationToken,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
