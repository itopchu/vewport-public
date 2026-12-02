import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import {
  type ApiSuccessResponse,
  OrgRole,
  ScheduleContentType,
  ScheduleTargetType,
  type ScheduleRule,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CreateScheduleDto } from './dto/create-schedule.dto';
import { ListSchedulesQueryDto } from './dto/list-schedules-query.dto';
import { OccupancyQueryDto } from './dto/occupancy-query.dto';
import { ScheduleOccupancyDto } from './dto/occupancy-response.dto';
import { toScheduleResponse } from './dto/schedule-response.dto';
import { UpdateScheduleDto } from './dto/update-schedule.dto';
import { ScheduleIcalService } from './schedule-ical.service';
import { ScheduleOccupancyService } from './schedule-occupancy.service';
import { SchedulesService } from './schedules.service';

const ICS_MAX_BYTES = 512 * 1024; // 512 KiB is plenty for realistic feeds.

class ImportSchedulesQueryDto {
  @IsUUID()
  targetScreenId!: string;

  // Phase 7: schedules play a Playlist (the DESIGN content type was
  // removed). An iCal feed carries no Vewport linkage, so the operator
  // picks the target playlist on upload.
  @IsUUID()
  contentPlaylistId!: string;
}

@Controller('schedules')
@ApiTags('Schedules')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class SchedulesController {
  constructor(
    private readonly schedules: SchedulesService,
    private readonly ical: ScheduleIcalService,
    private readonly occupancy: ScheduleOccupancyService,
  ) {}

  @Post()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a schedule' })
  @ApiResponse({ status: 201, description: 'Schedule created' })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateScheduleDto,
  ): Promise<ApiSuccessResponse<ScheduleRule>> {
    const entity = await this.schedules.create(orgId, user.id, dto);
    return { success: true, data: toScheduleResponse(entity) };
  }

  @Get()
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'List schedules (keyset paged). Accepts either JWT bearer or X-API-Key.',
  })
  async list(
    @Org() orgId: string,
    @Query() query: ListSchedulesQueryDto,
  ): Promise<ApiSuccessResponse<{
    data: ScheduleRule[];
    meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
  }>> {
    const page = await this.schedules.findAll(orgId, query);
    return {
      success: true,
      data: {
        data: page.data.map(toScheduleResponse),
        meta: {
          nextCursor: page.nextCursor,
          hasMore: page.nextCursor !== null,
          pageSize: query.pageSize,
        },
      },
    };
  }

  /**
   * Resolved 7-day occupancy grid for one screen (ADR 181): the WINNING
   * schedule per interval across the week, computed by sampling the
   * authoritative resolver at each recurrence/day-part boundary in the org
   * timezone. Read-only; gaps are absent segments (default-content/blank).
   * Declared BEFORE `:id` so the static path is not captured by the UUID
   * param route.
   */
  @Get('occupancy')
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Resolved 7-day occupancy grid for a screen (the winner per interval). Accepts either JWT bearer or X-API-Key.',
  })
  @ApiResponse({ status: 200, description: 'Resolved occupancy grid', type: ScheduleOccupancyDto })
  async getOccupancy(
    @Org() orgId: string,
    @Query() query: OccupancyQueryDto,
  ): Promise<ApiSuccessResponse<ScheduleOccupancyDto>> {
    const data = await this.occupancy.getOccupancy(
      orgId,
      query.screenId,
      query.weekStart,
    );
    return { success: true, data };
  }

  @Get(':id')
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Get a schedule. Accepts either JWT bearer or X-API-Key.',
  })
  async findOne(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<ScheduleRule>> {
    const entity = await this.schedules.findOne(orgId, id);
    return { success: true, data: toScheduleResponse(entity) };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Update a schedule' })
  async update(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateScheduleDto,
  ): Promise<ApiSuccessResponse<ScheduleRule>> {
    const entity = await this.schedules.update(orgId, id, dto);
    return { success: true, data: toScheduleResponse(entity) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Delete a schedule' })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.schedules.remove(orgId, id);
  }

  /**
   * Bulk-create schedules from an uploaded .ics file. Every resulting
   * schedule targets the same screen + playlist — iCal feeds don't carry
   * Vewport-specific linkage, so we require the operator to pick
   * one via query params on upload.
   */
  @Post('import')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: ICS_MAX_BYTES } }),
  )
  @ApiOperation({
    summary: 'Import schedules from an uploaded iCalendar (.ics) feed',
  })
  @ApiConsumes('multipart/form-data')
  @ApiQuery({ name: 'targetScreenId', required: true, description: 'UUID of the screen every imported schedule targets' })
  @ApiQuery({ name: 'contentPlaylistId', required: true, description: 'UUID of the playlist every imported schedule plays' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Schedules imported' })
  @ApiResponse({ status: 400, description: 'ICAL_UNSUPPORTED_RRULE or ICAL_PARSE_FAILED' })
  async importIcs(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query() query: ImportSchedulesQueryDto,
  ): Promise<ApiSuccessResponse<{
    imported: number;
    ids: string[];
    skipped: Array<{ name: string; reason: string }>;
  }>> {
    if (!file || !file.buffer || file.size === 0) {
      throw new BadRequestException('File is required');
    }
    const text = file.buffer.toString('utf8');
    const { drafts, skipped } = this.ical.importFromIcs(text);
    // Every VEVENT was unmappable — nothing to create. Surface the precise
    // per-event reasons as a 400 rather than a silent "imported 0".
    if (drafts.length === 0) {
      throw new BadRequestException({
        code: 'ICAL_NO_IMPORTABLE_EVENTS',
        message:
          'No events in the .ics could be mapped to a schedule' +
          (skipped.length > 0
            ? ': ' + skipped.map((s) => s.name + ' — ' + s.reason).join('; ')
            : '.'),
        skipped,
      });
    }
    const dtos: CreateScheduleDto[] = drafts.map((draft) => {
      const dto = new CreateScheduleDto();
      dto.name = draft.name;
      dto.targetType = ScheduleTargetType.SCREEN;
      dto.targetId = query.targetScreenId;
      dto.contentType = ScheduleContentType.PLAYLIST;
      dto.contentId = query.contentPlaylistId;
      dto.recurrence = draft.recurrence;
      dto.startsAt = draft.startsAt ?? null;
      dto.endsAt = draft.endsAt ?? null;
      dto.startTimeOfDay = draft.startTimeOfDay ?? null;
      dto.endTimeOfDay = draft.endTimeOfDay ?? null;
      dto.daysOfWeek = draft.daysOfWeek ?? [];
      dto.monthlyDayOfMonth = draft.monthlyDayOfMonth ?? null;
      dto.monthlyLastDayOfMonth = draft.monthlyLastDayOfMonth ?? false;
      dto.priority = draft.priority ?? 50;
      return dto;
    });

    const saved = await this.schedules.createMany(orgId, user.id, dtos);
    return {
      success: true,
      data: { imported: saved.length, ids: saved.map((s) => s.id), skipped },
    };
  }

  /**
   * Stream a single schedule as a downloadable VCALENDAR document. The
   * browser honours `Content-Disposition: attachment` and saves the file
   * under a slugged filename.
   */
  @Get(':id.ics')
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @ApiOperation({ summary: 'Export a schedule as an iCalendar (.ics) document' })
  async exportIcs(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const schedule = await this.schedules.findOne(orgId, id);
    const body = this.ical.exportToIcs(schedule);
    const slug = this.slugify(schedule.name) || schedule.id;
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="schedule-' + slug + '.ics"',
    );
    return new StreamableFile(Readable.from([Buffer.from(body, 'utf8')]));
  }

  private slugify(name: string): string {
    return name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
  }
}
