import { forwardRef, Inject, Injectable, Logger ,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import {
  KioskAppSource,
  OrgPlan,
  ScreenOrientation,
  ScreenStatus,
  type ActiveSchedule,
  type KioskCatalog,
  type KioskCatalogItem,
  type KioskCatalogSection,
  type KioskTheme,
  type PlayerKioskApp,
  type OrgFont,
  type PlayerWidgetPlugin,
  type PosConnectorKind,
  type ResolvedPlaylist,
  type ResolvedVideoWall,
  type ResolvedZone,
  type ScreenCapabilities,
  type ScreenContentPayload,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { isCheckoutPurchasable } from '../billing/billing-purchasability.util';
import { isFreeExpired } from '../organizations/organizations.service';
import { Design } from '../designs/entities/design.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Screen } from '../screens/entities/screen.entity';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { PlaylistsService } from '../playlists/playlists.service';
import { FontsService } from '../media/services/fonts.service';
import { WidgetPluginsService } from '../media/services/widget-plugins.service';
import {
  ActiveDesignDto,
  OrganizationForPlayerDto,
  PlayerConfigDto,
  ScreenResponseForPlayerDto,
} from './dto/player-config.dto';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

const PLAYER_WS_NAMESPACE = '/screens';
/**
 * Fallback heartbeat cadence (seconds) when no value resolves from config
 * (cut-down test rigs whose config stub returns undefined — a real boot
 * always resolves the `PLAYER_HEARTBEAT_INTERVAL_SECONDS` schema default).
 * The served value is snapshotted from env in the constructor (Phase 3.3,
 * docs/PERFORMANCE_PLAN.md): the player re-arms its beat timer when an
 * applied config changes `heartbeatIntervalSeconds`.
 */
const PLAYER_HEARTBEAT_INTERVAL_FALLBACK_SECONDS = 30;

/**
 * Base URL of the standalone kiosk runtime (`apps/kiosk`) that renders
 * first-party `source='template'` apps. The player loads this URL in the
 * interactive overlay iframe; the bridge `init` then carries the template id +
 * theme + resolved catalog. Configured via `KIOSK_RUNTIME_URL`; the dev default
 * matches the compose `kiosk` service host port.
 */
function kioskRuntimeUrl(): string {
  const v = process.env['KIOSK_RUNTIME_URL'];
  return v && v.length > 0 ? v : 'http://localhost:4404';
}

/**
 * Builds the player's `PlayerConfig` payload from a screen + org + the
 * server-resolved content snapshot.
 *
 * Extracted out of `PlayerApiController` (where `buildConfig` /
 * `deriveConfigSlots` lived as free functions / private methods) into an
 * injectable provider so BOTH the player-api controller (`POST /v1/player/pair`,
 * `GET /v1/player/config`) AND `ScreensService.bindDevice` (the new
 * add-first-then-scan flow) construct the identical payload from one place —
 * no behaviour drift between the two pairing paths.
 */
@Injectable()
export class PlayerConfigBuilder {
  private readonly logger = new Logger(PlayerConfigBuilder.name);

  /**
   * Whether at least one BILLING_PRICE_* checkout price is configured —
   * env-derived, so computed once at boot. While false, the expired-FREE
   * `playbackLock` is suppressed: the holding card tells the operator to
   * upgrade, and with no price configured every checkout 400s, making the
   * lock a dead end (same rule as TenantGuard; rationale in
   * billing-purchasability.util.ts).
   */
  private readonly checkoutPurchasable: boolean;

  /**
   * Heartbeat cadence served in every player/tile config (Phase 3.3 —
   * `PLAYER_HEARTBEAT_INTERVAL_SECONDS`, schema-bounded 10..60s, default
   * 30s). Env-derived, so snapshotted once at boot like
   * {@link checkoutPurchasable}.
   */
  private readonly heartbeatIntervalSeconds: number;

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    // PlaylistsModule is imported via forwardRef (it sits in the broader
    // Screens↔PlayerApi↔Playlists module cycle). As a provider, this builder is
    // instantiated during module bootstrap — before the forwardRef'd module's
    // exports settle — so the injection must itself be forwardRef'd or Nest
    // resolves PlaylistsService as undefined ("argument at index [2]").
    @Inject(forwardRef(() => PlaylistsService))
    private readonly playlistsService: PlaylistsService,
    // Video-wall full fork Phase 3: the wall clock-sync flag (VIDEOWALL_CLOCK_SYNC)
    // gates `syncEpochMs` exactly as the screen-side resolver in ScreensService.
    private readonly config: ConfigService<EnvConfig, true>,
    // ADR 179 — org brand fonts delivered on the config so the player can
    // register them before first paint. From MediaModule (imported by both
    // PlayerApiModule and ScreensModule, which construct this builder).
    private readonly fonts: FontsService,
    // ADR 183 — org widget plugins delivered on the config so the player can
    // register + mount them. From MediaModule (imported by both PlayerApiModule
    // and ScreensModule, which construct this builder).
    private readonly widgetPlugins: WidgetPluginsService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {
    this.checkoutPurchasable = isCheckoutPurchasable(this.config);
    // Guarded beyond `??`: cut-down test rigs stub `config.get` loosely
    // (returning e.g. `false` for every key), and a non-number must never
    // ship into the wire payload. Real boots always resolve the schema-
    // validated integer.
    const cadence: unknown = this.config.get('PLAYER_HEARTBEAT_INTERVAL_SECONDS', { infer: true });
    this.heartbeatIntervalSeconds =
      typeof cadence === 'number' && Number.isFinite(cadence) && cadence > 0
        ? cadence
        : PLAYER_HEARTBEAT_INTERVAL_FALLBACK_SECONDS;
    if (!this.checkoutPurchasable) {
      // Once per boot (not per config build): make the suppressed lock auditable.
      this.logger.log(
        'Free-period playback lock SUSPENDED: no BILLING_PRICE_* checkout price is configured, ' +
          'so an expired org could not purchase an upgrade. Configure a checkout price to re-arm it.',
      );
    }
  }

  /**
   * Public so the player-api controller (`pair()`, `getConfig()`) and
   * `ScreensService.bindDevice` can populate `PairResponseDto.screen` from the
   * same mapping the config payload uses.
   */
  toScreenResponse(screen: Screen): ScreenResponseForPlayerDto {
    return {
      id: screen.id,
      slug: screen.slug,
      name: screen.name,
      orientation: screen.orientation,
      resolutionW: screen.resolutionW,
      resolutionH: screen.resolutionH,
      status: screen.status,
      // "Force fullscreen (auto)" rides the config ONLY when set — the
      // omit-when-false shape (same pattern as deviceKind:'tile' below) keeps
      // the default-false fleet's payloads and config ETags byte-identical,
      // while a toggle changes the ETag so the player's next conditional
      // refetch gets a 200 with the flag.
      ...(screen.forceFullscreen ? { forceFullscreen: true as const } : {}),
    };
  }

  /**
   * Video-wall full fork Phase 3: map a wall-native {@link VideoWallTile} onto
   * the SAME player-facing screen shape a paired screen uses, so the pairing
   * bundle + config are structurally identical to a screen's. The tile's
   * orientation/status string values are a subset of {@link ScreenOrientation} /
   * {@link ScreenStatus}, so the cast is total. `deviceKind:'tile'` is the only
   * discriminant — set ONLY here, never on a screen, so screen payloads (and
   * their config ETag) stay byte-identical.
   */
  toTileScreenResponse(tile: VideoWallTile): ScreenResponseForPlayerDto {
    return {
      id: tile.id,
      slug: tile.slug,
      name: tile.name,
      orientation: tile.orientation as ScreenOrientation,
      resolutionW: tile.resolutionW,
      resolutionH: tile.resolutionH,
      status: tile.status as ScreenStatus,
      deviceKind: 'tile',
    };
  }

  private toOrganizationResponse(org: Organization): OrganizationForPlayerDto {
    const branding = org.branding
      ? {
          logoUrl: org.branding.logoUrl,
          primaryColor: org.branding.primaryColor,
          secondaryColor: org.branding.secondaryColor,
        }
      : null;
    return {
      id: org.id,
      name: org.name,
      branding,
    };
  }

  private toActiveDesign(design: Design | null): ActiveDesignDto | null {
    if (!design || design.canvasData === null) {
      return null;
    }
    return {
      id: design.id,
      name: design.name,
      canvasData: design.canvasData,
    };
  }

  /**
   * Resolve the assigned playlist for a screen, clearing a dangling
   * (deleted / foreign) reference best-effort. Mirrors the behaviour the
   * controller previously inlined.
   */
  async loadActivePlaylist(screen: Screen): Promise<ResolvedPlaylist | null> {
    if (!screen.currentPlaylistId) return null;
    const playlistId = screen.currentPlaylistId;
    const resolved = await this.playlistsService.resolveForPlayer(
      screen.organizationId,
      playlistId,
    );
    if (!resolved) {
      this.logger.warn(
        'Screen ' +
          screen.id +
          ' references missing playlist ' +
          screen.currentPlaylistId +
          ' — clearing assignment',
      );
      try {
        const cleared = await this.screenRepo.update(
          {
            id: screen.id,
            organizationId: screen.organizationId,
            currentPlaylistId: playlistId,
          },
          { currentPlaylistId: null },
        );
        if (cleared.affected === 1) screen.currentPlaylistId = null;
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to clear dangling playlist ref for screen ' + screen.id + ': ' + err.message,
          err.stack,
        );
      }
      return null;
    }
    return resolved;
  }

  /**
   * Map a ScreensService resolved content snapshot → the four PlayerConfig
   * content slots (design / playlist / livestream / video wall). If a schedule
   * won, emit activeSchedule metadata alongside the resolved content. If a
   * video wall won the other three slots are null. If
   * the fallback FK chain won, activeSchedule is null.
   */
  async deriveConfigSlots(
    screen: Screen,
    resolved: {
      payload: ScreenContentPayload | null;
      scheduleId: string | null;
      nextBoundaryAt: Date | null;
    },
  ): Promise<
    [
      Design | null,
      ResolvedPlaylist | null,
      string | null,
      ResolvedVideoWall | null,
      ActiveSchedule | null,
    ]
  > {
    let activeSchedule: ActiveSchedule | null = null;
    if (resolved.scheduleId) {
      const rows = await this.screenRepo.manager.query<Array<{ id: string; name: string }>>(
        'SELECT id, name FROM schedules WHERE id = $1 LIMIT 1',
        [resolved.scheduleId],
      );
      const row = rows[0];
      if (row) {
        activeSchedule = {
          id: row.id,
          name: row.name,
          resolvedAt: new Date().toISOString(),
          nextBoundaryAt: resolved.nextBoundaryAt ? resolved.nextBoundaryAt.toISOString() : null,
        };
      }
    }

    if (!resolved.payload) return [null, null, null, null, activeSchedule];
    if (resolved.payload.kind === 'videowall') {
      return [null, null, null, resolved.payload.videoWall, activeSchedule];
    }
    if (resolved.payload.kind === 'livestream') {
      return [null, null, resolved.payload.url, null, activeSchedule];
    }
    if (resolved.payload.kind === 'design') {
      if (!resolved.payload.designId) {
        return [null, null, null, null, activeSchedule];
      }
      // Moderation (Workstream E): a design disabled by platform staff is
      // never delivered to a player — the slot resolves empty instead.
      const design = await this.designRepo.findOne({
        where: {
          id: resolved.payload.designId,
          organizationId: screen.organizationId,
          disabledAt: IsNull(),
        },
      });
      return [design, null, null, null, activeSchedule];
    }
    if (resolved.payload.kind === 'sleep') {
      // Feature 8 — a SLEEP schedule has no content. The legacy HTTP poll
      // tuple carries no sleep slot, so every content slot is null (the
      // player shows nothing) while the activeSchedule metadata still
      // reports the winning rule + its nextBoundaryAt, letting a polling
      // player know when the sleep window ends. buildFromResolved also carries
      // the explicit blank state in lastContent, matching realtime delivery.
      return [null, null, null, null, activeSchedule];
    }
    return [null, resolved.payload.playlist, null, null, activeSchedule];
  }

  /**
   * Assemble the full `PlayerConfigDto` from a screen, its org, and the four
   * resolved content slots. Pure — no IO, no side effects.
   */
  /**
   * Resolve the Kiosk App bound to a screen (`Screen.currentKioskAppId`) into
   * the {@link PlayerKioskApp} the player runs as its interactive overlay, or
   * null. Org-scoped raw read of `kiosk_apps` (mirrors the `schedules` lookup in
   * {@link deriveConfigSlots}) so PlayerApiModule needs no dependency on
   * KioskModule. A dangling reference resolves to null (plain signage).
   *
   * Master kill-switch: with `KIOSK_ENABLED` off (the default — kiosk is
   * PARKED for launch per ADR 160) this always resolves null, so a device
   * with a bound kiosk app falls through to the existing "running plain
   * signage" path without touching the binding.
   */
  async resolveActiveKioskApp(screen: Screen): Promise<PlayerKioskApp | null> {
    if (!this.config.get('KIOSK_ENABLED', { infer: true })) return null;
    if (!screen.currentKioskAppId) return null;
    const rows = await this.screenRepo.manager.query<
      Array<{
        id: string;
        name: string;
        source: string;
        app_url: string | null;
        template_id: string | null;
        theme: KioskTheme | null;
        interactive: boolean;
        allow_forms: boolean;
        required_capabilities: ScreenCapabilities | null;
        catalog_id: string | null;
        idle_timeout_sec: number;
      }>
    >(
      `SELECT id, name, source, app_url, template_id, theme, interactive, allow_forms, required_capabilities, catalog_id, idle_timeout_sec
       FROM kiosk_apps WHERE id = $1 AND organization_id = $2 LIMIT 1`,
      [screen.currentKioskAppId, screen.organizationId],
    );
    const row = rows[0];
    if (!row) {
      this.logger.warn(
        'Screen ' +
          screen.id +
          ' references missing kiosk app ' +
          screen.currentKioskAppId +
          ' — running plain signage',
      );
      return null;
    }
    const source = row.source as KioskAppSource;
    const isTemplate = source === KioskAppSource.TEMPLATE;
    // A templated app's interactive surface IS the standalone kiosk runtime; the
    // app's own app_url is unused (null). Everything the runtime needs (template,
    // theme, menu) rides the bridge `init`, so resolve the catalog here too.
    const catalog =
      isTemplate && row.catalog_id
        ? await this.resolveKioskCatalog(row.catalog_id, screen.organizationId, screen.siteId)
        : null;
    return {
      id: row.id,
      name: row.name,
      source,
      // template → the kiosk runtime URL; url/hosted → the app's own URL (the
      // hosted bundle entrypoint is stored as app_url too); design → no url.
      appUrl: isTemplate ? kioskRuntimeUrl() : row.app_url,
      templateId: isTemplate ? row.template_id : null,
      theme: isTemplate ? row.theme : null,
      catalog,
      interactive: row.interactive,
      allowForms: row.allow_forms,
      requiredCapabilities: row.required_capabilities ?? {},
      catalogId: row.catalog_id,
      idleTimeoutSec: row.idle_timeout_sec,
    };
  }

  /**
   * Org-scoped raw read of one kiosk catalog → {@link KioskCatalog}, so the
   * templated runtime receives the full menu over the bridge with no API call of
   * its own (it is an unauthenticated device surface; the server still re-prices
   * every order on submit). Returns null on a dangling reference.
   */
  private async resolveKioskCatalog(
    catalogId: string,
    organizationId: string,
    siteId: string,
  ): Promise<KioskCatalog | null> {
    const rows = await this.screenRepo.manager.query<
      Array<{
        id: string;
        organization_id: string;
        site_id: string;
        name: string;
        currency: string;
        source: string;
        sections: KioskCatalogSection[] | null;
        items: KioskCatalogItem[] | null;
        updated_at: Date;
      }>
    >(
      // Multi-site: the catalog must belong to the screen's SITE as well as its
      // org — a per-location menu never bleeds across sites (kiosk_catalogs has a
      // site_id column; the kiosk module scopes by (org, site) too).
      `SELECT id, organization_id, site_id, name, currency, source, sections, items, updated_at
       FROM kiosk_catalogs WHERE id = $1 AND organization_id = $2 AND site_id = $3 LIMIT 1`,
      [catalogId, organizationId, siteId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      organizationId: row.organization_id,
      siteId: row.site_id,
      name: row.name,
      currency: row.currency,
      source: row.source as PosConnectorKind,
      sections: row.sections ?? [],
      items: row.items ?? [],
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  /**
   * ADR 179 — resolve the org's brand fonts for the config, best-effort. A
   * failure to list fonts must NEVER break pairing / config delivery, so this
   * swallows errors and returns `[]` (the player simply has no brand fonts to
   * register and falls back to system faces).
   */
  async resolveOrgFonts(orgId: string): Promise<OrgFont[]> {
    try {
      return await this.fonts.listOrgFonts(orgId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to resolve org fonts for ' + orgId + ' — serving none: ' + err.message,
      );
      return [];
    }
  }

  /**
   * ADR 183 — resolve the org's ACTIVE widget plugins for the config,
   * best-effort. Like {@link resolveOrgFonts}, a failure must NEVER break
   * pairing / config delivery, so this swallows errors and returns `[]` (the
   * player simply has no plugins to mount).
   */
  async resolveOrgWidgetPlugins(orgId: string): Promise<PlayerWidgetPlugin[]> {
    try {
      return await this.widgetPlugins.listForPlayer(orgId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to resolve org widget plugins for ' + orgId + ' — serving none: ' + err.message,
      );
      return [];
    }
  }

  buildConfig(
    screen: Screen,
    org: Organization,
    activeDesign: Design | null,
    activePlaylist: ResolvedPlaylist | null,
    activeLivestreamUrl: string | null,
    activeVideoWall: ResolvedVideoWall | null,
    activeSchedule: ActiveSchedule | null,
    activeKioskApp: PlayerKioskApp | null = null,
    orgFonts: OrgFont[] = [],
    orgWidgetPlugins: PlayerWidgetPlugin[] = [],
  ): PlayerConfigDto {
    // FREE plans carry the holographic Vewport mark; once the 1-month period
    // lapses, playback locks behind a holding screen (content preserved) —
    // but ONLY while checkout is purchasable (see checkoutPurchasable above):
    // an unpurchasable "upgrade to resume" card would be a dead end.
    const freeExpired = !this.softwareRights?.hasPurchasedVersion() && this.checkoutPurchasable && isFreeExpired(org);
    return {
      screen: this.toScreenResponse(screen),
      organization: this.toOrganizationResponse(org),
      heartbeatIntervalSeconds: this.heartbeatIntervalSeconds,
      wsNamespace: PLAYER_WS_NAMESPACE,
      // A wall payload wins exclusively — when activeVideoWall is set the
      // design/playlist/livestream slots are forced null (mutex contract).
      activeDesign: activeVideoWall ? null : this.toActiveDesign(activeDesign),
      activePlaylist: activeVideoWall ? null : activePlaylist,
      activeLivestreamUrl: activeVideoWall ? null : activeLivestreamUrl,
      activeVideoWall,
      activeSchedule,
      showWatermark: !this.softwareRights?.hasPurchasedVersion() && org.plan === OrgPlan.FREE,
      // P2.4 — presence flag only; the player gates its on-device disconnect
      // button on this and verifies the entered PIN via
      // POST /v1/player/verify-disconnect-pin. The PIN/hash never reach the
      // player. ADR 175 precedence: a per-screen PIN override wins; a screen
      // with no override falls back to the org PIN. The field stays
      // always-present (unlike forceFullscreen's omit-when-false) because it
      // predates that pattern: `disconnectPinRequired: false` is already in
      // every fleet payload, and PlayerConfig types it required — omitting it
      // would churn every no-PIN ETag for zero gain. A change in the effective
      // value changes this boolean, hence the payload + ETag, so the player's
      // next conditional refetch after config:updated gets a 200.
      disconnectPinRequired: Boolean(screen.disconnectPinHash ?? org.disconnectPinHash),
      playbackLock: freeExpired
        ? {
            reason: 'free_expired',
            title: 'Free period ended',
            message: 'Upgrade your Vewport plan to resume playback on this screen.',
          }
        : null,
      // A video-wall tile is never an interactive kiosk — force the overlay off
      // there, matching the other content slots above.
      activeKioskApp: activeVideoWall ? null : activeKioskApp,
      // ADR 179 — the org's brand fonts, registered by the player before first
      // paint. Present on every config (empty array when the org has none).
      orgFonts,
      // ADR 183 — the org's active widget plugins, mounted by the renderer in
      // sandboxed iframes. Empty array when the org has none.
      orgWidgetPlugins,
    };
  }

  /**
   * One-call helper: given an already-loaded screen + org and the
   * ScreensService resolved-content snapshot, build the full `PlayerConfigDto`.
   * Used by `ScreensService.bindDevice` so the new pairing path matches the
   * controller's `pair()` exactly.
   */
  async buildFromResolved(
    screen: Screen,
    org: Organization,
    resolved: {
      payload: ScreenContentPayload | null;
      scheduleId: string | null;
      nextBoundaryAt: Date | null;
    },
  ): Promise<PlayerConfigDto> {
    const [activeDesign, activePlaylist, activeLivestreamUrl, activeVideoWall, activeSchedule] =
      await this.deriveConfigSlots(screen, resolved);
    const activeKioskApp = await this.resolveActiveKioskApp(screen);
    const orgFonts = await this.resolveOrgFonts(org.id);
    const orgWidgetPlugins = await this.resolveOrgWidgetPlugins(org.id);
    const config = this.buildConfig(
      screen,
      org,
      activeDesign,
      activePlaylist,
      activeLivestreamUrl,
      activeVideoWall,
      activeSchedule,
      activeKioskApp,
      orgFonts,
      orgWidgetPlugins,
    );
    const payload = resolved.payload;
    // Preserve non-legacy arms without doubling ordinary design/playlist data.
    // Only a matching baked alert may bypass the regular-design row lookup;
    // an absent/disabled ordinary design must remain suppressed.
    const bakedAlert =
      payload?.kind === 'design' &&
      screen.emergencyOverrideAlertId != null &&
      payload.designId === screen.emergencyOverrideAlertId;
    if (
      payload &&
      (bakedAlert ||
        payload.kind === 'sleep' ||
        (payload.kind === 'livestream' && payload.withSound === true))
    ) {
      config.lastContent = payload;
    }
    return config;
  }

  // ===========================================================================
  // Video-wall full fork Phase 3 — wall-native TILE config
  //
  // A tile is a pure CSS-crop camera onto its wall. Its content is ALWAYS the
  // resolved wall (one playlist per content window) cropped to the tile's own
  // `viewport`; it can never carry a design / playlist / livestream / kiosk of
  // its own. So a tile config is just the video-wall arm, cropped by the
  // tile's own viewport, and every other content slot forced null.
  // ===========================================================================

  /**
   * Resolve the {@link ResolvedVideoWall} a tile renders. The tile's OWN
   * `viewport` column is the crop — there is no binding lookup (the legacy
   * screen-binding model resolved a per-screen viewport out of the wall's
   * binding list; that model was deleted in the P7 cutover). Returns null
   * (player falls back to placeholder) when the wall is missing — a
   * recoverable state, not an error.
   */
  private async resolveVideoWallForTile(tile: VideoWallTile): Promise<ResolvedVideoWall | null> {
    const videoWall = await this.screenRepo.manager.getRepository(VideoWall).findOne({
      where: { id: tile.videoWallId, organizationId: tile.organizationId },
    });
    if (!videoWall) {
      this.logger.warn('Tile ' + tile.id + ' references missing video wall ' + tile.videoWallId);
      return null;
    }

    const zones: ResolvedZone[] = [];
    for (const zone of videoWall.zones) {
      // A content window is purely spatial: every tile receives every window and
      // the player's viewport crop shows only those its viewport overlaps. A tile
      // is a viewport and is never assigned content per-tile (no scoping here) —
      // identical to the screen-side resolver.
      let resolvedPlaylist: ResolvedPlaylist | null = null;
      if (zone.playlistId) {
        resolvedPlaylist = await this.playlistsService.resolveForPlayer(
          videoWall.organizationId,
          zone.playlistId,
        );
        if (!resolvedPlaylist) {
          this.logger.warn(
            'VideoWall ' +
              videoWall.id +
              ' zone ' +
              zone.id +
              ' references missing playlist ' +
              zone.playlistId,
          );
        }
      }
      zones.push({
        id: zone.id,
        name: zone.name,
        rect: zone.rect,
        playlist: resolvedPlaylist,
      });
    }

    // Phase 8 clock sync — anchor every panel of the wall (screens AND tiles) to
    // the wall's immutable `createdAt` so adjacent panels advance items at the
    // same wall-clock instant. Off ⇒ null (panels free-run), same as screens.
    const syncEnabled = this.config.get('VIDEOWALL_CLOCK_SYNC', { infer: true });
    const syncEpochMs = syncEnabled ? videoWall.createdAt.getTime() : null;

    return {
      id: videoWall.id,
      name: videoWall.name,
      virtualW: videoWall.virtualW,
      virtualH: videoWall.virtualH,
      viewport: tile.viewport,
      zones,
      syncEpochMs,
    };
  }

  /**
   * Build the full {@link PlayerConfigDto} for a wall-native tile. Mirrors the
   * shape of a video-wall-owned screen's config exactly: the tile's wall fills
   * `activeVideoWall` and every other content slot is null (a tile is never a
   * design / playlist / livestream / kiosk surface). `disconnectPinRequired` is
   * false — the tile player has no disconnect-PIN flow. FREE-tier watermark +
   * lapsed-period playback lock apply identically to a screen.
   */
  async buildTileConfig(tile: VideoWallTile, org: Organization): Promise<PlayerConfigDto> {
    const activeVideoWall = await this.resolveVideoWallForTile(tile);
    // Same purchasability gate as the screen path in buildConfig above.
    const freeExpired = !this.softwareRights?.hasPurchasedVersion() && this.checkoutPurchasable && isFreeExpired(org);
    const orgFonts = await this.resolveOrgFonts(org.id);
    const orgWidgetPlugins = await this.resolveOrgWidgetPlugins(org.id);
    return {
      screen: this.toTileScreenResponse(tile),
      organization: this.toOrganizationResponse(org),
      heartbeatIntervalSeconds: this.heartbeatIntervalSeconds,
      wsNamespace: PLAYER_WS_NAMESPACE,
      activeDesign: null,
      activePlaylist: null,
      activeLivestreamUrl: null,
      activeVideoWall,
      activeSchedule: null,
      showWatermark: !this.softwareRights?.hasPurchasedVersion() && org.plan === OrgPlan.FREE,
      disconnectPinRequired: false,
      playbackLock: freeExpired
        ? {
            reason: 'free_expired',
            title: 'Free period ended',
            message: 'Upgrade your Vewport plan to resume playback on this screen.',
          }
        : null,
      activeKioskApp: null,
      // ADR 179 — a tile renders operator designs too, so it needs the org's
      // brand fonts registered before first paint exactly like a screen.
      orgFonts,
      // ADR 183 — a tile renders operator designs too, so it needs the org's
      // active widget plugins exactly like a screen.
      orgWidgetPlugins,
    };
  }
}
