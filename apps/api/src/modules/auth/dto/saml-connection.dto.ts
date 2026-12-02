import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';
import { OrgRole, type UpsertSamlConnectionRequest } from '@vewport/shared-types';

/**
 * Request body for `PUT /v1/auth/saml/connection` — the single
 * create-or-update endpoint for an organization's SAML connection.
 *
 * `idpSsoUrl` is validated to be an `http(s)://` URL (the browser is
 * redirected there). `idpCertificate` must be a non-empty string — the
 * IdP's public x509 signing certificate (PEM); the SAML library
 * tolerates the surrounding `-----BEGIN/END CERTIFICATE-----` armor and
 * whitespace, so we do not over-validate its internal format here.
 *
 * `defaultRole` is constrained to viewer / editor / admin — `OWNER` is
 * deliberately rejected: ownership is a billing / account-control role
 * and must never be granted automatically by an external IdP.
 *
 * Plan-gating (enabling SAML requires a BUSINESS or ENTERPRISE plan) is
 * NOT expressed here — it depends on the caller's organization, so it
 * is enforced in `SamlService.upsertConnection`.
 */
export class SamlConnectionDto implements UpsertSamlConnectionRequest {
  @ApiProperty({
    description:
      'Whether SP-initiated SAML login is active for this organization. Enabling requires a Business or Enterprise plan.',
    example: true,
  })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    description:
      "The identity provider's entity ID / issuer — the expected `Issuer` of inbound SAML assertions.",
    example: 'http://www.okta.com/exk1abc2defGHIjkl3m4',
    maxLength: 1024,
  })
  @IsString()
  @MaxLength(1024)
  idpEntityId!: string;

  @ApiProperty({
    description:
      "The identity provider's SSO login URL the browser is redirected to. Must be an http(s) URL.",
    example: 'https://example.okta.com/app/example/exk1abc/sso/saml',
    maxLength: 2048,
  })
  @IsString()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'idpSsoUrl must be a valid http(s) URL' },
  )
  @MaxLength(2048)
  idpSsoUrl!: string;

  @ApiProperty({
    description:
      "The identity provider's public x509 signing certificate (PEM). Used to verify the assertion signature.",
    example:
      '-----BEGIN CERTIFICATE-----\nMIIDpDCCAoygAwIBAgIG...\n-----END CERTIFICATE-----',
  })
  @IsString()
  @MaxLength(16384)
  idpCertificate!: string;

  @ApiProperty({
    description:
      'Role granted to users provisioned just-in-time on their first SAML sign-in. Must be viewer, editor, or admin — owner is never assignable via SSO.',
    enum: [OrgRole.VIEWER, OrgRole.EDITOR, OrgRole.ADMIN],
    example: OrgRole.VIEWER,
  })
  @IsIn([OrgRole.VIEWER, OrgRole.EDITOR, OrgRole.ADMIN], {
    message: 'defaultRole must be one of: viewer, editor, admin',
  })
  defaultRole!: OrgRole;
}
