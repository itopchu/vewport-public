import 'reflect-metadata';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Response } from 'express';
import { PlayerHlsController } from '../player-hls.controller';
import type { MediaService } from '../media.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { MediaUrlSigner } from '../services/media-url-signer.service';
import type { PlayerHlsUrlSigner } from '../services/player-hls-url-signer.service';
import { PLAYER_MEDIA_SIGN_TTL_SECONDS } from '../services/player-payload-signer.service';
import type {
  PlayerHlsManifestQueryDto,
  PlayerHlsPlaylistQueryDto,
} from '../dto/player-hls-query.dto';

/**
 * Unit tests for {@link PlayerHlsController} response semantics:
 *
 *  - BOTH routes send `Cross-Origin-Resource-Policy: cross-origin` (Sprint 3
 *    F4 — Safari/WebKit loads the capability URL as a no-cors <video src>;
 *    Helmet's app-wide same-origin CORP would make the browser discard the
 *    cross-origin response) alongside `Cache-Control: no-store`.
 *  - The variant route rewrites segments with the PLAYER 8 h TTL (Sprint 3
 *    F5 — the signer's 1 h dashboard default would 403 looping video after
 *    the first hour in presign mode).
 *
 * Signature crypto is pinned by player-hls-url-signer.spec; manifest
 * rewriting by media-url-signer / media.controller.hls specs.
 */

const ORG = '11111111-1111-4111-8111-111111111111';
const ASSET = '22222222-2222-4222-8222-222222222222';
const VARIANT_KEY = 'transcoded/' + ASSET + '/720p/playlist.m3u8';

interface HeaderCapture {
  res: Response;
  headers: Record<string, string>;
  send: jest.Mock;
}

function makeRes(): HeaderCapture {
  const headers: Record<string, string> = {};
  const send = jest.fn();
  const res = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
    send,
  } as unknown as Response;
  return { res, headers, send };
}

function makeAsset(): MediaAsset {
  return {
    id: ASSET,
    transcodeStatus: 'succeeded',
    hlsManifestKey: 'transcoded/' + ASSET + '/master.m3u8',
    renditions: [],
  } as unknown as MediaAsset;
}

interface Harness {
  controller: PlayerHlsController;
  rewriteMasterManifest: jest.Mock;
  rewriteVariantPlaylist: jest.Mock;
}

function makeHarness(overrides?: { verify?: boolean }): Harness {
  const verify = overrides?.verify !== false;
  const rewriteMasterManifest = jest.fn(async () => '#EXTM3U\nrewritten-master');
  const rewriteVariantPlaylist = jest.fn(async () => '#EXTM3U\nrewritten-variant');
  const media = {
    findOne: jest.fn(async () => makeAsset()),
  } as unknown as MediaService;
  const signer = {
    rewriteMasterManifest,
    rewriteVariantPlaylist,
    keyBelongsToAsset: jest.fn(() => true),
  } as unknown as MediaUrlSigner;
  const urlSigner = {
    isFresh: jest.fn(() => verify),
    verifyManifest: jest.fn(() => verify),
    verifyPlaylist: jest.fn(() => verify),
    playlistPath: jest.fn(() => 'playlist?org=x&key=y&exp=1&sig=s'),
  } as unknown as PlayerHlsUrlSigner;
  return {
    controller: new PlayerHlsController(media, signer, urlSigner),
    rewriteMasterManifest,
    rewriteVariantPlaylist,
  };
}

const manifestQuery = {
  org: ORG,
  exp: 9999999999,
  sig: 'sig',
} as PlayerHlsManifestQueryDto;

const playlistQuery = {
  org: ORG,
  key: VARIANT_KEY,
  exp: 9999999999,
  sig: 'sig',
} as PlayerHlsPlaylistQueryDto;

describe('PlayerHlsController', () => {
  it('master route sends CORP cross-origin + no-store + the HLS content type', async () => {
    const { controller } = makeHarness();
    const { res, headers, send } = makeRes();

    await controller.getMasterManifest(ASSET, manifestQuery, res);

    expect(headers['Content-Type']).toBe('application/vnd.apple.mpegurl');
    expect(headers['Cache-Control']).toBe('no-store');
    expect(headers['Cross-Origin-Resource-Policy']).toBe('cross-origin');
    expect(send).toHaveBeenCalledWith('#EXTM3U\nrewritten-master');
  });

  it('variant route sends the same headers', async () => {
    const { controller } = makeHarness();
    const { res, headers, send } = makeRes();

    await controller.getVariantPlaylist(ASSET, playlistQuery, res);

    expect(headers['Content-Type']).toBe('application/vnd.apple.mpegurl');
    expect(headers['Cache-Control']).toBe('no-store');
    expect(headers['Cross-Origin-Resource-Policy']).toBe('cross-origin');
    expect(send).toHaveBeenCalledWith('#EXTM3U\nrewritten-variant');
  });

  it('variant route presigns segments with the PLAYER 8h TTL, not the 1h dashboard default', async () => {
    const { controller, rewriteVariantPlaylist } = makeHarness();
    const { res } = makeRes();

    await controller.getVariantPlaylist(ASSET, playlistQuery, res);

    expect(rewriteVariantPlaylist).toHaveBeenCalledTimes(1);
    expect(rewriteVariantPlaylist).toHaveBeenCalledWith(
      VARIANT_KEY,
      PLAYER_MEDIA_SIGN_TTL_SECONDS,
    );
  });

  it('rejects an invalid signature with 403 before any lookup or rewrite', async () => {
    const { controller, rewriteMasterManifest } = makeHarness({ verify: false });
    const { res } = makeRes();

    await expect(
      controller.getMasterManifest(ASSET, manifestQuery, res),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rewriteMasterManifest).not.toHaveBeenCalled();
  });

  it('surfaces TRANSCODE_NOT_READY as a 409 when the ladder is not succeeded', async () => {
    const media = {
      findOne: jest.fn(async () => ({
        ...makeAsset(),
        transcodeStatus: 'processing',
      })),
    } as unknown as MediaService;
    const pending = new PlayerHlsController(
      media,
      {
        rewriteMasterManifest: jest.fn(),
        rewriteVariantPlaylist: jest.fn(),
        keyBelongsToAsset: jest.fn(() => true),
      } as unknown as MediaUrlSigner,
      {
        isFresh: jest.fn(() => true),
        verifyManifest: jest.fn(() => true),
        verifyPlaylist: jest.fn(() => true),
        playlistPath: jest.fn(() => 'playlist?x'),
      } as unknown as PlayerHlsUrlSigner,
    );
    const { res } = makeRes();

    await expect(
      pending.getMasterManifest(ASSET, manifestQuery, res),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
