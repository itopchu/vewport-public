import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { forwardRef } from '@nestjs/common';
import { AuthPairModule } from '../../common/auth-pair/auth-pair.module';
import { AuthModule } from '../auth/auth.module';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { UsersModule } from '../users/users.module';
import { ScreensModule } from '../screens/screens.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { MediaModule } from '../media/media.module';
import { WorkersModule } from '../../workers/workers.module';
import { BillingModule } from '../billing/billing.module';
import { AdminController } from './admin.controller';
import { AdminContentController } from './admin-content.controller';
import { AdminContentService } from './admin-content.service';
import { AdminEditorService } from './admin-editor.service';
import { AdminModerationController } from './admin-moderation.controller';
import { AdminModerationService } from './admin-moderation.service';
import { AdminFontsController } from './admin-fonts.controller';
import { AdminFontsService } from './admin-fonts.service';
import { DesignsModule } from '../designs/designs.module';
import { PlaylistsModule } from '../playlists/playlists.module';
import { VideoWallsModule } from '../video-walls/video-walls.module';
import { PlatformSettingsService } from './platform-settings.service';
import { PlatformAuditModule } from './platform-audit.module';
import { AdminGrowthService } from './admin-growth.service';
import { PlatformSetting } from './entities/platform-setting.entity';
import { PlayEventEntity } from '../analytics/entities/play-event.entity';
import { CompositionsModule } from '../compositions/compositions.module';
import { PreviewRecordingsModule } from '../preview-recordings/preview-recordings.module';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { MediaContent } from '../media/entities/media-content.entity';
import { Design } from '../designs/entities/design.entity';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { Playlist } from '../playlists/entities/playlist.entity';
import { PlaylistItem } from '../playlists/entities/playlist-item.entity';
import { Screen } from '../screens/entities/screen.entity';
import { ScreenGroup } from '../screen-groups/entities/screen-group.entity';
import { Composition } from '../compositions/entities/composition.entity';
import { PreviewRecording } from '../preview-recordings/entities/preview-recording.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { User } from '../users/entities/user.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      PlatformSetting,
      PlayEventEntity,
      MediaAsset,
      // MediaContent repo: AdminFontsService mints the platform-owned blob a
      // global-font promotion copies the bytes into (ADR 186).
      MediaContent,
      Design,
      VideoWall,
      // VideoWallTile repo: AdminContentService computes the per-wall
      // tileCount for the cross-org listing + detail (grouped COUNT).
      VideoWallTile,
      Playlist,
      PlaylistItem,
      Screen,
      // ScreenGroup repo: the AdminEditorService resolves a screen-group's
      // display name for the ASSIGN_SCREEN_GROUP before/after audit snapshot
      // (the name is not a persisted column on the screen row).
      ScreenGroup,
      Composition,
      PreviewRecording,
      Organization,
      User,
    ]),
    AuthModule,
    // The platform-admin controllers below are gated by AdminAuthGuard +
    // CfAccessGuard (the SEPARATE admin identity), exported by AdminAuthModule.
    AdminAuthModule,
    // PlatformAuditService (records privileged actions) — shared with
    // AdminAuthModule via its own module to avoid a circular dependency.
    PlatformAuditModule,
    UsersModule,
    // Auth-pair cache (SECURITY.md I-32): org suspension flips DEL every
    // cached pair of the target org (AdminModerationService.setOrgSuspended).
    AuthPairModule,
    // Workstream E (moderation): ScreensModule for the blackout fan-out /
    // now-playing resolver, AnalyticsModule for the proof-of-play feed.
    // Increment 3a: ScreensModule also exports ScreensService — the admin
    // EDITOR write path delegates screen settings / group / playlist / emergency
    // -override edits to it (scoped to the target org with a SUPER_ADMIN
    // ownership bypass). Neither imports AdminModule, so no forwardRef is needed.
    ScreensModule,
    AnalyticsModule,
    // MediaModule exports MediaUrlSigner so the cross-org admin listings can
    // render working (signed) media thumbnails — the private bucket / token
    // gateway rejects the raw stored URLs.
    MediaModule,
    // WorkersModule binds MEDIA_STORAGE (the object-store client). MediaModule
    // imports it but does not re-export it, and AdminFontsService needs a direct
    // get/put to copy a promoted font's bytes into the platform org (ADR 186).
    WorkersModule,
    // CompositionsModule exports CompositionsService (full-tree resolveForPlayer
    // + media signing) and PreviewRecordingsModule exports
    // PreviewRecordingsService (signed playback URL) — the admin detail getters
    // reuse these org-spanning resolvers rather than re-implementing them.
    // Neither module imports AdminModule, so no forwardRef is needed.
    CompositionsModule,
    PreviewRecordingsModule,
    // DesignsModule exports DesignsService — the admin EDITOR write path
    // delegates to it (scoped to the target org with a SUPER_ADMIN ownership
    // bypass) so the tenant version check + live-binding screen fan-out still
    // fire on an admin save. DesignsModule does not import AdminModule.
    DesignsModule,
    // PlaylistsModule exports PlaylistsService — the admin EDITOR write path
    // (Increment 3b) delegates playlist metadata / item add/update/remove/
    // reorder edits to it (scoped to the target org with a SUPER_ADMIN
    // ownership bypass), so the tenant's two-phase reorder transaction +
    // screen fan-out still fire on an admin edit. PlaylistsModule does not
    // import AdminModule, so no forwardRef is needed.
    PlaylistsModule,
    // VideoWallsModule exports VideoWallsService + VideoWallTilesService — the
    // admin EDITOR write path (Increment 3d + the P7 tile cutover) delegates
    // wholesale video-wall PATCHes (name / virtual size / zones / elements) and
    // tile list/create/patch/delete to them (scoped to the target org with a
    // SUPER_ADMIN ownership bypass where applicable), so the wall-room tile
    // fan-out (`notifyWall`) still fires on an admin edit. Video walls have NO
    // version column — the save is last-writer-wins, like playlists. VideoWallsModule
    // does not import AdminModule, so no forwardRef is needed. The VideoWall repo
    // it edits is already registered in this module's `forFeature` for the bare-id
    // org-discovery + before/after snapshot.
    VideoWallsModule,
    // BillingModule exports StripeService so the org "downgrade to FREE"
    // governance action can best-effort cancel the Stripe subscription
    // (stub-safe). forwardRef: BillingModule's import graph (Screens/Auth/
    // Organizations/Users) reaches modules that can forwardRef back here.
    forwardRef(() => BillingModule),
  ],
  controllers: [
    AdminController,
    AdminContentController,
    AdminModerationController,
    AdminFontsController,
  ],
  providers: [
    PlatformSettingsService,
    AdminGrowthService,
    AdminContentService,
    AdminEditorService,
    AdminModerationService,
    AdminFontsService,
  ],
  exports: [PlatformSettingsService],
})
export class AdminModule {}
