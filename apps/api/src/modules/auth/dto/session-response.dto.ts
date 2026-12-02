import { ApiProperty } from '@nestjs/swagger';
import type {
  RevokeOtherSessionsResult,
  UserSession,
  UserSessionList,
} from '@vewport/shared-types';

/**
 * Wire view of one active login session, mapped from a `RefreshToken` entity
 * by {@link UserSessionListResponseDto.from}.
 *
 * SECURITY: this shape deliberately has no field for the refresh token or its
 * hash. `id` is the row's UUID primary key — an opaque handle that identifies
 * a session for revocation without being usable as a credential. Never add a
 * token field here; the entity is never returned directly for exactly this
 * reason.
 */
export class UserSessionResponseDto implements UserSession {
  @ApiProperty({
    description:
      'Session id (the refresh-token row id, a UUID). Pass to DELETE /auth/sessions/{id}. Not a credential.',
    format: 'uuid',
    example: '7a1f5c2e-4b3d-4f8a-9c1e-2d6b8f0a3c47',
  })
  id!: string;

  @ApiProperty({
    description:
      'ISO-8601 instant the user signed in — the oldest surviving link of this session rotation chain.',
    example: '2026-07-14T08:12:44.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description:
      'ISO-8601 instant this session was last used (its most recent login or token rotation). Equals createdAt if it has never rotated.',
    example: '2026-07-18T19:02:10.000Z',
  })
  lastUsedAt!: string;

  @ApiProperty({
    description: "ISO-8601 instant the session's refresh credential expires.",
    example: '2026-07-21T08:12:44.000Z',
  })
  expiresAt!: string;

  @ApiProperty({
    description: 'IP seen at the most recent authentication, or null if not captured.',
    nullable: true,
    example: '203.0.113.42',
  })
  ipAddress!: string | null;

  @ApiProperty({
    description: 'User-agent seen at the most recent authentication, or null if not captured.',
    nullable: true,
    example: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
  })
  userAgent!: string | null;

  @ApiProperty({
    description:
      'True for the session making this request. Always false for every row when currentSessionKnown is false.',
    example: true,
  })
  current!: boolean;
}

/** Response body of `GET /auth/sessions`. */
export class UserSessionListResponseDto implements UserSessionList {
  @ApiProperty({
    description: 'Active sessions, most recently used first.',
    type: [UserSessionResponseDto],
  })
  sessions!: UserSessionResponseDto[];

  @ApiProperty({
    description:
      "False when the caller access token predates the session claim, so 'this device' could not be identified. Every current flag is then false and the UI must say so rather than implying none of the sessions is the current one. Self-heals on the next token refresh.",
    example: true,
  })
  currentSessionKnown!: boolean;

  /** Projects the service-layer view onto the wire DTO. */
  static from(result: UserSessionList): UserSessionListResponseDto {
    const dto = new UserSessionListResponseDto();
    dto.sessions = result.sessions.map((session) => {
      const item = new UserSessionResponseDto();
      item.id = session.id;
      item.createdAt = session.createdAt;
      item.lastUsedAt = session.lastUsedAt;
      item.expiresAt = session.expiresAt;
      item.ipAddress = session.ipAddress;
      item.userAgent = session.userAgent;
      item.current = session.current;
      return item;
    });
    dto.currentSessionKnown = result.currentSessionKnown;
    return dto;
  }
}

/** Response body of `POST /auth/sessions/revoke-others`. */
export class RevokeOtherSessionsResponseDto implements RevokeOtherSessionsResult {
  @ApiProperty({
    description: 'How many sessions were revoked. 0 when the caller had no other session.',
    example: 3,
  })
  revokedCount!: number;

  static from(result: RevokeOtherSessionsResult): RevokeOtherSessionsResponseDto {
    const dto = new RevokeOtherSessionsResponseDto();
    dto.revokedCount = result.revokedCount;
    return dto;
  }
}
