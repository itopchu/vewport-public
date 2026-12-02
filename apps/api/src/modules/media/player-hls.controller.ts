import {
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  PlayerHlsManifestQueryDto,
  PlayerHlsPlaylistQueryDto,
} from './dto/player-hls-query.dto';
import { MediaService } from './media.service';
import { MediaUrlSigner } from './services/media-url-signer.service';
import { PlayerHlsUrlSigner } from './services/player-hls-url-signer.service';
import { PLAYER_MEDIA_SIGN_TTL_SECONDS } from './services/player-payload-signer.service';

/**
 * PUBLIC (guard-free) HLS routes for headerless clients — the signage
 * player's `<video>`/hls.js and the dashboard's composition preview.
 *
 * Why not `media/:id/manifest.m3u8`? That controller is class-guarded
 * (JWT + tenant + roles); a player only holds a screen device token and
 * cannot attach ANY header from native HLS. Here the credential travels
 * inside the URL instead: an HMAC capability signature minted by
 * `PlayerHlsUrlSigner` at composition-resolve time (same 8 h budget as the
 * player's presigned media URLs). The handler verifies the signature
 * FIRST, then does the org-scoped asset lookup (Rule 6 — never a bare-id
 * read), then reuses the exact same manifest-rewrite machinery as the
 * dashboard routes:
 *
 *   master.m3u8  → variant URIs rewritten to RELATIVE `playlist?…` URIs,
 *                  each carrying its own signature over its variant key;
 *   playlist     → segment URIs rewritten to presigned/token bucket URLs
 *                  via the `MediaUrlSigner.signKey` chokepoint (the same
 *                  URL form as every other player media fetch).
 *
 * Declared in its own controller (not `MediaController`) because Nest
 * class-level guards apply to every method — a public route cannot live
 * on a guarded controller.
 */
@Controller('media/player-hls')
@ApiTags('Media')
export class PlayerHlsController {
  private readonly logger = new Logger(PlayerHlsController.name);

  constructor(
    private readonly media: MediaService,
    private readonly signer: MediaUrlSigner,
    private readonly urlSigner: PlayerHlsUrlSigner,
  ) {}

  @Get(':id/master.m3u8')
  @ApiOperation({
    summary:
      'Player-facing HLS master manifest (public capability URL — HMAC signature in the query, no auth header).',
  })
  @ApiResponse({ status: 200, description: 'Rewritten master playlist (application/vnd.apple.mpegurl)' })
  @ApiResponse({ status: 403, description: 'Missing/invalid/expired signature' })
  @ApiResponse({ status: 404, description: 'Asset not found in the signed organization' })
  @ApiResponse({
    status: 409,
    description: 'TRANSCODE_NOT_READY — transcode is pending/processing/failed/skipped',
  })
  async getMasterManifest(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: PlayerHlsManifestQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    this.assertSignature(
      this.urlSigner.isFresh(query.exp) &&
        this.urlSigner.verifyManifest(query.org, id, query.exp, query.sig),
      id,
      'manifest',
    );
    // Org-scoped lookup (no ownership scope — a capability URL is minted
    // server-side at resolve time, not by a per-user session). Throws the
    // same 404 as every other org-scoped media read.
    const asset = await this.media.findOne(query.org, id);
    if (asset.transcodeStatus !== 'succeeded' || !asset.hlsManifestKey) {
      throw new ConflictException({
        code: 'TRANSCODE_NOT_READY',
        status: asset.transcodeStatus,
        message:
          'Video transcode is ' + asset.transcodeStatus + ' — no manifest available',
      });
    }
    const rewritten = await this.signer.rewriteMasterManifest(
      asset.hlsManifestKey,
      (variantKey) => this.urlSigner.playlistPath(query.org, id, variantKey),
    );
    this.sendPlaylist(res, rewritten);
  }

  @Get(':id/playlist')
  @ApiOperation({
    summary:
      'Player-facing HLS variant playlist (public capability URL). Segment URIs inside are presigned/token bucket URLs.',
  })
  @ApiResponse({ status: 200, description: 'Rewritten variant playlist (application/vnd.apple.mpegurl)' })
  @ApiResponse({
    status: 403,
    description: 'Missing/invalid/expired signature, or key outside this asset',
  })
  @ApiResponse({ status: 404, description: 'Asset not found in the signed organization' })
  async getVariantPlaylist(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: PlayerHlsPlaylistQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    this.assertSignature(
      this.urlSigner.isFresh(query.exp) &&
        this.urlSigner.verifyPlaylist(query.org, id, query.key, query.exp, query.sig),
      id,
      'playlist',
    );
    const asset = await this.media.findOne(query.org, id);
    // The signature already binds the exact key we minted, but the key is
    // still attacker-visible input — keep the same directory + extension
    // allow-list the dashboard route enforces (defence in depth; also
    // covers a re-transcoded asset whose directories moved mid-TTL).
    if (!this.signer.keyBelongsToAsset(query.key, asset)) {
      throw new ForbiddenException('VARIANT_KEY_NOT_ALLOWED');
    }
    // Segment presigns MUST use the PLAYER TTL (8 h), not the signer's 1 h
    // dashboard default: a mounted hls.js instance keeps replaying the same
    // variant playlist for the life of the payload, so 1 h presigns would
    // 403 every looping video after the first hour (presign mode only —
    // token-mode segment URLs don't expire).
    const rewritten = await this.signer.rewriteVariantPlaylist(
      query.key,
      PLAYER_MEDIA_SIGN_TTL_SECONDS,
    );
    this.sendPlaylist(res, rewritten);
  }

  /** Uniform 403 for any capability failure — never distinguishes why. */
  private assertSignature(valid: boolean, assetId: string, kind: string): void {
    if (!valid) {
      this.logger.warn(
        'player-hls ' + kind + ' rejected for asset ' + assetId + ' (bad or expired signature)',
      );
      throw new ForbiddenException('INVALID_SIGNATURE');
    }
  }

  private sendPlaylist(res: Response, body: string): void {
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    // Rewritten playlists embed short-lived signatures — never edge/browser
    // cache them (mirrors the dashboard HLS routes).
    res.setHeader('Cache-Control', 'no-store');
    // Safari/WebKit native HLS loads the capability URL as a no-cors
    // <video src> subresource; Helmet's default CORP (same-origin, set in
    // main.ts) would make the browser discard the cross-origin response.
    // Relax it exactly like the /uploads/ static assets — these routes are
    // self-authenticating capability URLs, fetched cross-origin by design.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(body);
  }
}
