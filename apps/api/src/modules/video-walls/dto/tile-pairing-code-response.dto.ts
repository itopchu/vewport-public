import { ApiProperty } from '@nestjs/swagger';

/**
 * Response of `POST /v1/video-walls/:wallId/tiles/:tileId/pair-code` — the
 * wall-native tile equivalent of a screen's pairing code (video-wall full fork
 * Phase 3). The operator shows this short code on the dashboard; the device
 * enters it at `POST /v1/player/pair`, which resolves it to THIS tile and mints
 * the tile's device token. Carries no tile id / token — only the public code.
 */
export class TilePairingCodeResponseDto {
  @ApiProperty({
    description: 'Short, human-readable pairing code (rendered XXX-XXX).',
    example: 'K7M-3PQ',
  })
  code!: string;

  @ApiProperty({
    description: 'ISO-8601 instant at which the code expires (short rotating TTL).',
    example: '2026-07-01T12:34:56.000Z',
  })
  expiresAt!: string;
}
