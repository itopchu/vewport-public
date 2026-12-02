import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { JWTPayload } from '@vewport/shared-types';
import type { AuthUserSnapshot } from '../../../common/auth-pair/auth-pair-cache.service';
import type { EnvConfig } from '../../../config/app.config';
import { UsersService } from '../../users/users.service';
import type { AuthenticatedUser } from '../types/authenticated-user';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly users: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get('JWT_SECRET', { infer: true }),
      algorithms: ['HS256'],
    });
  }

  async validate(payload: JWTPayload): Promise<AuthenticatedUser> {
    if (!payload.sub) {
      throw new UnauthorizedException('Invalid token payload');
    }
    // SECURITY (P0, 2026-07-19) — defence in depth against token-type confusion.
    // A session access token is the ONLY token this strategy may accept. Tokens
    // minted for a narrower purpose carry a `purpose` claim; the pre-2FA TOTP
    // challenge (`purpose: 'totp'`) is one, and it proves only that a password
    // was presented, NOT that the second factor was satisfied. Accepting one
    // here is a complete 2FA bypass — it was accepted, because this check did
    // not exist and the challenge was signed with `JWT_SECRET`.
    //
    // The primary fix is key separation (AuthService.totpChallengeSecret), which
    // already makes such a token fail signature verification before reaching
    // this line. This check is the second layer: it fails closed on ANY future
    // purpose-scoped token, so reintroducing the overlap cannot silently
    // reopen the bypass. Reject unknown claim values rather than allow-listing.
    if ('purpose' in payload && payload.purpose !== undefined) {
      throw new UnauthorizedException(
        'This token is not a session token and cannot authenticate a request',
      );
    }
    // Auth-pair cache (SECURITY.md I-32): this lookup is served from a
    // 30s-TTL Redis snapshot when warm and falls open to the DB otherwise.
    // The checks BELOW are unchanged and run against whichever source
    // answered — a revocation write may lag ≤30s behind (owner-accepted),
    // bounded further by the write-side DELs listed in I-32.
    // Typed as the SNAPSHOT (not the full User entity) so the compiler proves
    // this strategy consumes only fields the I-32 cache carries.
    let user: AuthUserSnapshot;
    try {
      user = await this.users.findByIdForAuth(payload.sub);
    } catch {
      throw new UnauthorizedException('User no longer exists');
    }
    // A deleted (anonymised) account is locked out the instant its tombstone
    // is stamped — even live, unexpired access tokens stop working here.
    if (user.deletedAt) {
      throw new UnauthorizedException('This account has been deleted');
    }
    // A globally-banned account is locked out the instant a platform admin
    // stamps `disabledAt` — like the deletion tombstone, this invalidates
    // even live, unexpired access tokens on their very next request.
    if (user.disabledAt) {
      throw new UnauthorizedException('This account has been disabled');
    }
    // Session-generation check: a password reset or 2FA-disable bumps the
    // user's `tokenVersion`, instantly invalidating every access token minted
    // under an older generation. A token predating this field carries no claim
    // and is treated as generation 0, so the rollout never mass-logs-out.
    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      throw new UnauthorizedException('This session has been revoked');
    }
    return {
      id: user.id,
      email: user.email,
      systemRole: user.systemRole,
      mustSetPassword: user.mustSetPassword,
      emailVerified: user.emailVerified,
      // Which login session this token belongs to (refresh-token row id).
      // Absent on tokens minted before the claim shipped — deliberately left
      // undefined rather than defaulted, so session endpoints can tell
      // "unknown" apart from "some session" and degrade instead of guessing.
      // Ignore a non-string claim outright: a malformed `sid` must never
      // become a session identifier.
      sessionId: typeof payload.sid === 'string' && payload.sid !== '' ? payload.sid : undefined,
    };
  }
}
