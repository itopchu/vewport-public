import { Module } from '@nestjs/common';
import { PlaylistChangedSignalService } from './playlist-changed-signal.service';
import { VideoWallWakeSignalService } from './video-wall-wake-signal.service';
import { WidgetPluginsChangedSignalService } from './widget-plugins-changed-signal.service';

/**
 * Leaf module for in-process cross-module signals. Imported by BOTH
 * `ScreensModule` (producer: tile-connect fires the wake) and
 * `VideoWallsModule` (consumer: the dormant ticker subscribes) so the two
 * can communicate without a circular module import; `PlaylistsModule` joins
 * as the producer of the playlist-changed signal the ticker's zone-playlist
 * cache consumes. Deliberately NOT `@Global()` — per the repo rule, only
 * Config/TypeOrm/Throttler are global.
 */
@Module({
  providers: [VideoWallWakeSignalService, PlaylistChangedSignalService, WidgetPluginsChangedSignalService],
  exports: [VideoWallWakeSignalService, PlaylistChangedSignalService, WidgetPluginsChangedSignalService],
})
export class SignalsModule {}
