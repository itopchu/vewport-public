import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { ApiSuccessResponse } from '@vewport/shared-types';
import { ScreenTokenGuard } from '../player-api/guards/screen-token.guard';
import { CurrentScreen } from '../player-api/decorators/current-screen.decorator';
import { Screen } from '../screens/entities/screen.entity';
import { SnapshotCommitDto, SnapshotCommitResponseDto } from './dto/snapshot-commit.dto';
import { SnapshotUploadUrlResponseDto } from './dto/snapshot-upload-url-response.dto';
import { SnapshotUploadUrlDto } from './dto/snapshot-upload-url.dto';
import { ScreenSnapshotsService } from './screen-snapshots.service';

@ApiTags('Player snapshots')
@Controller('player/screens/:screenId/snapshot')
@UseGuards(ScreenTokenGuard)
export class ScreenSnapshotsController {
  constructor(private readonly service: ScreenSnapshotsService) {}

  /**
   * Mint a short-lived signed PUT URL the player can use to upload the
   * encoded JPEG bytes directly to object storage. Per-screen throttle
   * (3 every 30 s) so a misbehaving capture loop can't burn signatures
   * or storage cost.
   */
  @Post('upload-url')
  @Throttle({ default: { limit: 3, ttl: 30_000 } })
  @ApiOperation({ summary: 'Request a signed upload URL for an exact-size JPEG snapshot' })
  @ApiResponse({ status: 200, type: SnapshotUploadUrlResponseDto })
  async issueUploadUrl(
    @CurrentScreen() screen: Screen,
    @Param('screenId', new ParseUUIDPipe()) screenId: string,
    @Body() dto: SnapshotUploadUrlDto,
  ): Promise<ApiSuccessResponse<SnapshotUploadUrlResponseDto>> {
    this.assertOwnership(screen, screenId);
    const bundle = await this.service.issueUploadUrl(screen, dto.byteSize);
    return { success: true, data: bundle };
  }

  /**
   * Confirm an upload landed. Idempotent on contentHash. The dashboard
   * is invalidated only when a new hash is committed.
   */
  @Post('commit')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 30_000 } })
  @ApiOperation({ summary: 'Confirm a snapshot upload and persist its metadata' })
  @ApiResponse({ status: 200, type: SnapshotCommitResponseDto })
  async commit(
    @CurrentScreen() screen: Screen,
    @Param('screenId', new ParseUUIDPipe()) screenId: string,
    @Body() body: SnapshotCommitDto,
  ): Promise<ApiSuccessResponse<SnapshotCommitResponseDto>> {
    this.assertOwnership(screen, screenId);
    const result = await this.service.commit(screen, body);
    return { success: true, data: result };
  }

  /**
   * Defence-in-depth: the player token only authenticates `screen`; the
   * URL path is attacker-controllable. Reject any URL whose `:screenId`
   * doesn't match the bearer-token's screen so a compromised player
   * for screen A cannot poison screen B's snapshot slot.
   */
  private assertOwnership(screen: Screen, screenId: string): void {
    if (screen.id !== screenId) {
      throw new BadRequestException('Screen token does not match URL path');
    }
  }
}
