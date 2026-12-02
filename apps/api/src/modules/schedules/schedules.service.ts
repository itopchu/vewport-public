import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
  WebhookEventType,
  type ScheduleCandidate,
} from '@vewport/shared-types';
import { WebhookDeliveryService } from '../webhooks/webhook-delivery.service';
import { likeContains } from '../../common/util/like-escape';
import { Design } from '../designs/entities/design.entity';
import { Playlist } from '../playlists/entities/playlist.entity';
import { Screen } from '../screens/entities/screen.entity';
import { ScreenGroup } from '../screen-groups/entities/screen-group.entity';
import { ScreensService } from '../screens/screens.service';
import { CreateScheduleDto, SLEEP_CONTENT_ID } from './dto/create-schedule.dto';
import { ListSchedulesQueryDto } from './dto/list-schedules-query.dto';
import { UpdateScheduleDto } from './dto/update-schedule.dto';
import { Schedule } from './entities/schedule.entity';

interface KeysetCursor {
  updatedAt: string;
  id: string;
}

function encodeCursor(c: KeysetCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}
function decodeCursor(raw: string): KeysetCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as Partial<KeysetCursor>;
    if (typeof parsed.updatedAt !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('malformed cursor payload');
    }
    return parsed as KeysetCursor;
  } catch {
    throw new ConflictException('Invalid pagination cursor');
  }
}

export interface SchedulesListPage {
  data: Schedule[];
  nextCursor: string | null;
}

@Injectable()
export class SchedulesService {
  private readonly logger = new Logger(SchedulesService.name);

  constructor(
    @InjectRepository(Schedule)
    private readonly repo: Repository<Schedule>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(ScreenGroup)
    private readonly groupRepo: Repository<ScreenGroup>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    private readonly dataSource: DataSource,
    @Inject(forwardRef(() => ScreensService))
    private readonly screensService: ScreensService,
    /**
     * Outbound-webhook fan-out. `@Optional()` so the schedules module
     * still constructs where `WebhooksModule` is absent (tests /
     * cut-down deployments); when unbound, a schedule mutation simply
     * isn't delivered as a webhook.
     */
    @Optional()
    private readonly webhooks: WebhookDeliveryService | undefined = undefined,
  ) {}

  /**
   * Best-effort outbound-webhook fan-out for a schedule mutation.
   * `dispatch` never throws, so this can never break the create /
   * update / delete that triggered it.
   *
   * @param action which mutation occurred — surfaced in the payload so
   *   a receiver can distinguish a created / updated / deleted schedule.
   */
  private emitScheduleChanged(
    orgId: string,
    schedule: Schedule,
    action: 'created' | 'updated' | 'deleted',
  ): void {
    if (!this.webhooks) {
      return;
    }
    void this.webhooks.dispatch(orgId, WebhookEventType.SCHEDULE_CHANGED, {
      action,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      targetType: schedule.targetType,
      targetId: schedule.targetId,
      contentType: schedule.contentType,
      contentId: schedule.contentId,
    });
  }

  async create(orgId: string, userId: string, dto: CreateScheduleDto): Promise<Schedule> {
    await this.validateScheduleDto(orgId, dto);
    const ldom = dto.monthlyLastDayOfMonth ?? false;
    const entity = this.repo.create({
      organizationId: orgId,
      name: dto.name,
      targetType: dto.targetType,
      targetId: dto.targetId,
      contentType: dto.contentType,
      contentId: this.resolveContentId(dto.contentType, dto.contentId),
      recurrence: dto.recurrence,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
      endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
      startTimeOfDay: dto.startTimeOfDay ?? null,
      endTimeOfDay: dto.endTimeOfDay ?? null,
      daysOfWeek: dto.daysOfWeek ?? [],
      monthlyDayOfMonth: ldom ? null : (dto.monthlyDayOfMonth ?? null),
      monthlyLastDayOfMonth: ldom,
      timezone: dto.timezone ?? null,
      priority: dto.priority ?? 50,
      createdByUserId: userId,
    });
    const saved = await this.repo.save(entity);
    this.logger.log(`Schedule ${saved.id} created for org ${orgId}`);
    await this.kickTicker(orgId, saved);
    this.emitScheduleChanged(orgId, saved, 'created');
    return saved;
  }

  /**
   * Bulk-create schedules for one org (the .ics import path). ATOMIC: every
   * row is inserted inside a single transaction, so a mid-batch failure rolls
   * the WHOLE import back rather than leaving a partial set behind.
   *
   * Validation of the (shared) target + content is done ONCE each, deduped —
   * the import controller stamps every row with the same targetScreenId /
   * contentPlaylistId — while per-row recurrence rules are checked for every
   * row, all BEFORE the transaction opens. Side effects fire AFTER commit,
   * deduped by unique target: ONE ticker nudge covering every affected screen
   * and ONE webhook per distinct target, instead of the per-row N ticker
   * nudges + N webhook fan-outs a huge feed would otherwise trigger.
   *
   * `create()` (single-create) is deliberately left untouched; this method
   * does NOT delegate to it.
   */
  async createMany(orgId: string, userId: string, dtos: CreateScheduleDto[]): Promise<Schedule[]> {
    if (dtos.length === 0) {
      return [];
    }

    // Validate shared targets + contents ONCE each (deduped) + per-row
    // recurrence rules, BEFORE opening the transaction. A bad row fails the
    // whole import here, before any write.
    const validatedTargets = new Set<string>();
    const validatedContents = new Set<string>();
    for (const dto of dtos) {
      const targetKey = dto.targetType + ':' + dto.targetId;
      if (!validatedTargets.has(targetKey)) {
        validatedTargets.add(targetKey);
        await this.assertTargetExists(orgId, dto.targetType, dto.targetId);
      }
      const contentKey = dto.contentType + ':' + (dto.contentId ?? '');
      if (!validatedContents.has(contentKey)) {
        validatedContents.add(contentKey);
        await this.assertContentExists(orgId, dto.contentType, dto.contentId);
      }
      this.assertRecurrenceValid(dto);
    }

    // Atomic insert — a failure on any row rolls the whole batch back.
    const saved = await this.dataSource.transaction(async (manager) => {
      const scheduleRepo = manager.getRepository(Schedule);
      const rows: Schedule[] = [];
      for (const dto of dtos) {
        const ldom = dto.monthlyLastDayOfMonth ?? false;
        const entity = scheduleRepo.create({
          organizationId: orgId,
          name: dto.name,
          targetType: dto.targetType,
          targetId: dto.targetId,
          contentType: dto.contentType,
          contentId: this.resolveContentId(dto.contentType, dto.contentId),
          recurrence: dto.recurrence,
          startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
          endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          startTimeOfDay: dto.startTimeOfDay ?? null,
          endTimeOfDay: dto.endTimeOfDay ?? null,
          daysOfWeek: dto.daysOfWeek ?? [],
          monthlyDayOfMonth: ldom ? null : (dto.monthlyDayOfMonth ?? null),
          monthlyLastDayOfMonth: ldom,
          timezone: dto.timezone ?? null,
          priority: dto.priority ?? 50,
          createdByUserId: userId,
        });
        rows.push(await scheduleRepo.save(entity));
      }
      return rows;
    });

    this.logger.log('Bulk created ' + saved.length + ' schedule(s) for org ' + orgId + ' (atomic)');

    // Post-commit side effects, deduped by unique target: ONE ticker nudge
    // covering every affected screen, and ONE webhook per distinct target.
    const affectedScreenIds = new Set<string>();
    const representativeByTarget = new Map<string, Schedule>();
    for (const rowEntity of saved) {
      const targetKey = rowEntity.targetType + ':' + rowEntity.targetId;
      if (representativeByTarget.has(targetKey)) {
        continue;
      }
      representativeByTarget.set(targetKey, rowEntity);
      for (const screenId of await this.screenIdsForTarget(
        rowEntity.targetType,
        rowEntity.targetId,
      )) {
        affectedScreenIds.add(screenId);
      }
    }

    if (affectedScreenIds.size > 0) {
      try {
        await this.screensService.notifyScheduleMaybeChanged(orgId, [...affectedScreenIds]);
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        this.logger.warn('notifyScheduleMaybeChanged failed: ' + err.message);
      }
    }
    for (const rowEntity of representativeByTarget.values()) {
      this.emitScheduleChanged(orgId, rowEntity, 'created');
    }

    return saved;
  }

  async findAll(orgId: string, query: ListSchedulesQueryDto): Promise<SchedulesListPage> {
    const qb = this.repo
      .createQueryBuilder('s')
      .where('s.organizationId = :orgId', { orgId })
      .orderBy('s.updatedAt', 'DESC')
      .addOrderBy('s.id', 'DESC')
      .take(query.pageSize + 1);

    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(s.name) LIKE :q ESCAPE '\\'", {
        q: likeContains(query.q),
      });
    }
    if (query.targetType !== undefined) {
      qb.andWhere('s.targetType = :targetType', { targetType: query.targetType });
    }
    if (query.targetId !== undefined) {
      qb.andWhere('s.targetId = :targetId', { targetId: query.targetId });
    }
    if (query.contentType !== undefined) {
      qb.andWhere('s.contentType = :contentType', { contentType: query.contentType });
    }
    if (query.contentId !== undefined) {
      qb.andWhere('s.contentId = :contentId', { contentId: query.contentId });
    }
    if (query.cursor !== undefined && query.cursor.length > 0) {
      const cursor = decodeCursor(query.cursor);
      qb.andWhere('(s.updatedAt < :cUpdatedAt OR (s.updatedAt = :cUpdatedAt AND s.id < :cId))', {
        cUpdatedAt: cursor.updatedAt,
        cId: cursor.id,
      });
    }

    const rows = await qb.getMany();
    let nextCursor: string | null = null;
    if (rows.length > query.pageSize) {
      const trimmed = rows.slice(0, query.pageSize);
      const last = trimmed[trimmed.length - 1]!;
      nextCursor = encodeCursor({
        updatedAt: last.updatedAt.toISOString(),
        id: last.id,
      });
      return { data: trimmed, nextCursor };
    }
    return { data: rows, nextCursor };
  }

  async findOne(orgId: string, id: string): Promise<Schedule> {
    const schedule = await this.repo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!schedule) {
      throw new NotFoundException('Schedule ' + id + ' not found');
    }
    return schedule;
  }

  async update(orgId: string, id: string, dto: UpdateScheduleDto): Promise<Schedule> {
    const schedule = await this.findOne(orgId, id);
    const merged: CreateScheduleDto = {
      name: dto.name ?? schedule.name,
      targetType: dto.targetType ?? schedule.targetType,
      targetId: dto.targetId ?? schedule.targetId,
      contentType: dto.contentType ?? schedule.contentType,
      contentId: dto.contentId ?? schedule.contentId,
      recurrence: dto.recurrence ?? schedule.recurrence,
      startsAt:
        dto.startsAt !== undefined
          ? dto.startsAt
          : schedule.startsAt
            ? schedule.startsAt.toISOString()
            : null,
      endsAt:
        dto.endsAt !== undefined
          ? dto.endsAt
          : schedule.endsAt
            ? schedule.endsAt.toISOString()
            : null,
      startTimeOfDay:
        dto.startTimeOfDay !== undefined ? dto.startTimeOfDay : schedule.startTimeOfDay,
      endTimeOfDay: dto.endTimeOfDay !== undefined ? dto.endTimeOfDay : schedule.endTimeOfDay,
      daysOfWeek: dto.daysOfWeek ?? schedule.daysOfWeek ?? [],
      monthlyDayOfMonth:
        dto.monthlyDayOfMonth !== undefined ? dto.monthlyDayOfMonth : schedule.monthlyDayOfMonth,
      monthlyLastDayOfMonth:
        dto.monthlyLastDayOfMonth !== undefined
          ? dto.monthlyLastDayOfMonth
          : schedule.monthlyLastDayOfMonth,
      timezone: dto.timezone !== undefined ? dto.timezone : schedule.timezone,
      priority: dto.priority ?? schedule.priority,
    };
    await this.validateScheduleDto(orgId, merged);

    schedule.name = merged.name;
    schedule.targetType = merged.targetType;
    schedule.targetId = merged.targetId;
    schedule.contentType = merged.contentType;
    schedule.contentId = this.resolveContentId(merged.contentType, merged.contentId);
    schedule.recurrence = merged.recurrence;
    schedule.startsAt = merged.startsAt ? new Date(merged.startsAt) : null;
    schedule.endsAt = merged.endsAt ? new Date(merged.endsAt) : null;
    schedule.startTimeOfDay = merged.startTimeOfDay ?? null;
    schedule.endTimeOfDay = merged.endTimeOfDay ?? null;
    schedule.daysOfWeek = merged.daysOfWeek ?? [];
    const mergedLdom = merged.monthlyLastDayOfMonth ?? false;
    schedule.monthlyDayOfMonth = mergedLdom ? null : (merged.monthlyDayOfMonth ?? null);
    schedule.monthlyLastDayOfMonth = mergedLdom;
    schedule.timezone = merged.timezone ?? null;
    schedule.priority = merged.priority ?? 50;
    const saved = await this.repo.save(schedule);
    this.logger.log(`Schedule ${saved.id} updated`);
    await this.kickTicker(orgId, saved);
    this.emitScheduleChanged(orgId, saved, 'updated');
    return saved;
  }

  async remove(orgId: string, id: string): Promise<void> {
    const schedule = await this.findOne(orgId, id);
    await this.repo.remove(schedule);
    this.logger.log(`Schedule ${id} removed`);
    // Schedule gone → screens that were being driven by it re-evaluate
    // immediately via the kicker. Pass the dead schedule's shape so the
    // helper can find affected screens even though it's no longer in the DB.
    await this.kickTickerForTarget(orgId, schedule.targetType, schedule.targetId);
    // `schedule` still carries the removed row's id/name/target — the
    // entity reference survives the DB delete, so the payload is intact.
    this.emitScheduleChanged(orgId, schedule, 'deleted');
  }

  /**
   * All schedules targeting a screen directly OR via any group the screen
   * belongs to. Returned as `ScheduleCandidate[]` (the narrow shape the
   * resolver consumes).
   */
  async findCandidatesForScreen(
    orgId: string,
    screenId: string,
    manager?: EntityManager,
  ): Promise<ScheduleCandidate[]> {
    if (!orgId) throw new BadRequestException('Organization is required');
    if (manager && !manager.queryRunner?.isTransactionActive) {
      throw new ConflictException('Schedule snapshot requires an active transaction');
    }
    // JOIN screen_group_members to find the groups this screen belongs to.
    const rows = await (manager ?? this.dataSource).query<Array<Record<string, unknown>>>(
      `SELECT s.id, s.target_type, s.recurrence, s.priority,
              s.starts_at, s.ends_at,
              s.start_time_of_day, s.end_time_of_day,
              s.days_of_week, s.monthly_day_of_month,
              s.monthly_last_day_of_month, s.timezone,
              s.content_type, s.content_id
         FROM schedules s
        WHERE s.organization_id = $1
          AND (
            (s.target_type = 'screen' AND s.target_id = $2)
            OR
            (s.target_type = 'screen_group' AND s.target_id IN (
              SELECT sgm.group_id
                FROM screen_group_members sgm
               WHERE sgm.screen_id = $2
            ))
          )`,
      [orgId, screenId],
    );

    return rows.map((r) => ({
      id: String(r['id']),
      targetType: String(r['target_type']) as ScheduleTargetType,
      recurrence: String(r['recurrence']) as ScheduleRecurrence,
      priority: Number(r['priority']),
      startsAt:
        r['starts_at'] instanceof Date
          ? (r['starts_at'] as Date).toISOString()
          : ((r['starts_at'] as string | null) ?? null),
      endsAt:
        r['ends_at'] instanceof Date
          ? (r['ends_at'] as Date).toISOString()
          : ((r['ends_at'] as string | null) ?? null),
      startTimeOfDay: (r['start_time_of_day'] as string | null) ?? null,
      endTimeOfDay: (r['end_time_of_day'] as string | null) ?? null,
      daysOfWeek: (r['days_of_week'] as number[] | null) ?? [],
      monthlyDayOfMonth: (r['monthly_day_of_month'] as number | null) ?? null,
      monthlyLastDayOfMonth: Boolean(r['monthly_last_day_of_month']),
      timezone: (r['timezone'] as string | null) ?? null,
      contentType: String(r['content_type']) as ScheduleContentType,
      contentId: String(r['content_id']),
    }));
  }

  async findSchedulesForScreen(orgId: string, screenId: string): Promise<Schedule[]> {
    const directs = await this.repo
      .createQueryBuilder('s')
      .where('s.organizationId = :orgId', { orgId })
      .andWhere('s.targetType = :t', { t: ScheduleTargetType.SCREEN })
      .andWhere('s.targetId = :sid', { sid: screenId })
      .orderBy('s.priority', 'DESC')
      .addOrderBy('s.updatedAt', 'DESC')
      .getMany();

    const groupIds = await this.dataSource
      .query<
        Array<{ group_id: string }>
      >('SELECT group_id FROM screen_group_members WHERE screen_id = $1', [screenId])
      .then((rows) => rows.map((r) => r.group_id));

    if (groupIds.length === 0) return directs;

    const groupTargets = await this.repo
      .createQueryBuilder('s')
      .where('s.organizationId = :orgId', { orgId })
      .andWhere('s.targetType = :t', { t: ScheduleTargetType.SCREEN_GROUP })
      .andWhere('s.targetId IN (:...ids)', { ids: groupIds })
      .orderBy('s.priority', 'DESC')
      .addOrderBy('s.updatedAt', 'DESC')
      .getMany();

    return [...directs, ...groupTargets];
  }

  // ---- Content-id resolution ----

  /**
   * Feature 8 — resolve the value persisted into the NOT-NULL
   * `schedules.content_id` column. SLEEP schedules carry no content target,
   * so the DTO allows an absent `contentId`; we store the all-zero sentinel
   * UUID ({@link SLEEP_CONTENT_ID}) for them so the column constraint is
   * satisfied without a migration. Every other content type passes its
   * `contentId` through verbatim (the DTO + `validateScheduleDto` guarantee
   * it is present and a real UUID by this point).
   */
  private resolveContentId(
    contentType: ScheduleContentType,
    contentId: string | undefined,
  ): string {
    if (contentType === ScheduleContentType.SLEEP) {
      return contentId ?? SLEEP_CONTENT_ID;
    }
    if (!contentId) {
      // Defensive — validateScheduleDto should already have rejected this.
      throw new BadRequestException(contentType + ' schedules require a contentId');
    }
    return contentId;
  }

  // ---- Validation ----

  private async validateScheduleDto(orgId: string, dto: CreateScheduleDto): Promise<void> {
    await this.assertTargetExists(orgId, dto.targetType, dto.targetId);
    await this.assertContentExists(orgId, dto.contentType, dto.contentId);
    this.assertRecurrenceValid(dto);
  }

  /**
   * Target existence + same-org. Extracted from {@link validateScheduleDto}
   * so `createMany` can validate a shared target ONCE instead of per row.
   */
  private async assertTargetExists(
    orgId: string,
    targetType: ScheduleTargetType,
    targetId: string,
  ): Promise<void> {
    if (targetType === ScheduleTargetType.SCREEN) {
      const screen = await this.screenRepo.findOne({
        where: { id: targetId, organizationId: orgId },
      });
      if (!screen) {
        throw new NotFoundException('Target screen ' + targetId + ' not found');
      }
    } else {
      const group = await this.groupRepo.findOne({
        where: { id: targetId, organizationId: orgId },
      });
      if (!group) {
        throw new NotFoundException('Target screen group ' + targetId + ' not found');
      }
    }
  }

  /**
   * Content existence + same-org. Phase 7: the DESIGN content type was
   * removed from the enum — a schedule resolves to either a LIVESTREAM
   * (the URL travels in contentId, nothing to look up) or a PLAYLIST.
   * Feature 8: SLEEP has no content target at all — skip the existence
   * check entirely (the DTO already allowed an absent contentId for it).
   * Extracted from {@link validateScheduleDto} so `createMany` can validate
   * a shared content target ONCE instead of per row.
   */
  private async assertContentExists(
    orgId: string,
    contentType: ScheduleContentType,
    contentId: string | undefined,
  ): Promise<void> {
    if (contentType === ScheduleContentType.PLAYLIST) {
      if (!contentId) {
        throw new BadRequestException('PLAYLIST schedules require a contentId');
      }
      const playlist = await this.playlistRepo.findOne({
        where: { id: contentId, organizationId: orgId },
      });
      if (!playlist) {
        throw new NotFoundException('Content playlist ' + contentId + ' not found');
      }
    }
  }

  /**
   * Recurrence cross-field rules — pure (no DB), so `createMany` runs it per
   * row for free. Extracted verbatim from {@link validateScheduleDto}.
   */
  private assertRecurrenceValid(dto: CreateScheduleDto): void {
    if (dto.recurrence === ScheduleRecurrence.ONCE) {
      if (!dto.startsAt || !dto.endsAt) {
        throw new BadRequestException('ONCE schedules require startsAt and endsAt');
      }
      if (Date.parse(dto.endsAt) <= Date.parse(dto.startsAt)) {
        throw new BadRequestException('endsAt must be after startsAt');
      }
    }
    if (dto.recurrence === ScheduleRecurrence.WEEKLY) {
      if (!dto.daysOfWeek || dto.daysOfWeek.length === 0) {
        throw new BadRequestException('WEEKLY schedules require at least one day of week');
      }
    }
    if (dto.recurrence === ScheduleRecurrence.MONTHLY) {
      const ldom = dto.monthlyLastDayOfMonth === true;
      if (!ldom && !dto.monthlyDayOfMonth) {
        throw new BadRequestException(
          'MONTHLY schedules require either monthlyDayOfMonth (1..31) or monthlyLastDayOfMonth=true',
        );
      }
      if (ldom && dto.monthlyDayOfMonth !== null && dto.monthlyDayOfMonth !== undefined) {
        throw new BadRequestException(
          'monthlyLastDayOfMonth and monthlyDayOfMonth are mutually exclusive',
        );
      }
    }
    if (dto.recurrence !== ScheduleRecurrence.MONTHLY && dto.monthlyLastDayOfMonth === true) {
      throw new BadRequestException('monthlyLastDayOfMonth may only be set on MONTHLY schedules');
    }

    // Time-of-day — don't strictly require start < end (overnight windows),
    // but reject equal-but-non-null strings because that collapses to all-day
    // without the user realising (we treat equal as all-day; warn only).
  }

  // ---- Ticker hooks ----

  private async kickTicker(orgId: string, schedule: Schedule): Promise<void> {
    await this.kickTickerForTarget(orgId, schedule.targetType, schedule.targetId);
  }

  private async kickTickerForTarget(
    orgId: string,
    targetType: ScheduleTargetType,
    targetId: string,
  ): Promise<void> {
    const screenIds = await this.screenIdsForTarget(targetType, targetId);
    if (screenIds.length === 0) return;
    try {
      await this.screensService.notifyScheduleMaybeChanged(orgId, screenIds);
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      this.logger.warn('notifyScheduleMaybeChanged failed: ' + err.message);
    }
  }

  /**
   * Resolve a schedule target (screen or screen-group) to the concrete list
   * of affected screen ids. Shared by the single-mutation ticker nudge and
   * the `createMany` post-commit fan-out so both compute "affected screens"
   * identically.
   */
  private async screenIdsForTarget(
    targetType: ScheduleTargetType,
    targetId: string,
  ): Promise<string[]> {
    return targetType === ScheduleTargetType.SCREEN
      ? [targetId]
      : this.findScreenIdsInGroup(targetId);
  }

  private async findScreenIdsInGroup(groupId: string): Promise<string[]> {
    const rows = await this.dataSource.query<Array<{ screen_id: string }>>(
      'SELECT screen_id FROM screen_group_members WHERE group_id = $1',
      [groupId],
    );
    return rows.map((r) => r.screen_id);
  }
}
