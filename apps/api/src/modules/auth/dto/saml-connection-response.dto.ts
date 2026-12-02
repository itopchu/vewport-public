import { ApiProperty } from '@nestjs/swagger';
import {
  OrgRole,
  type SamlConnection as SamlConnectionShape,
} from '@vewport/shared-types';
import { SamlConnection } from '../entities/saml-connection.entity';

/**
 * Wire view of an organization's SAML connection. Mirrors the
 * `SamlConnection` shared type.
 *
 * The `idpCertificate` is returned in full — it is the *public* half of
 * the IdP signing key (not secret material) and the org admin needs to
 * see it to verify the connection. There is no SP private key in this
 * shape, so nothing here is redacted.
 */
export class SamlConnectionResponseDto implements SamlConnectionShape {
  @ApiProperty({ description: 'Connection id (UUID).', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id (UUID).', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({
    description: 'Whether SP-initiated SAML login is active for this org.',
  })
  enabled!: boolean;

  @ApiProperty({
    description: "The IdP's entity ID / issuer.",
    example: 'http://www.okta.com/exk1abc2defGHIjkl3m4',
  })
  idpEntityId!: string;

  @ApiProperty({
    description: "The IdP's SSO login URL the browser is redirected to.",
    example: 'https://example.okta.com/app/example/exk1abc/sso/saml',
  })
  idpSsoUrl!: string;

  @ApiProperty({
    description: "The IdP's public x509 signing certificate (PEM).",
  })
  idpCertificate!: string;

  @ApiProperty({
    description: 'Role granted to JIT-provisioned users.',
    enum: OrgRole,
    example: OrgRole.VIEWER,
  })
  defaultRole!: OrgRole;

  @ApiProperty({
    description: 'ISO-8601 timestamp the connection was created.',
    example: '2026-05-21T09:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'ISO-8601 timestamp the connection was last updated.',
    example: '2026-05-21T09:00:00.000Z',
  })
  updatedAt!: string;

  /** Projects a `SamlConnection` entity onto its wire DTO. */
  static from(entity: SamlConnection): SamlConnectionResponseDto {
    const dto = new SamlConnectionResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.enabled = entity.enabled;
    dto.idpEntityId = entity.idpEntityId;
    dto.idpSsoUrl = entity.idpSsoUrl;
    dto.idpCertificate = entity.idpCertificate;
    dto.defaultRole = entity.defaultRole;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
