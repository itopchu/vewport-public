import 'reflect-metadata';
import type { DataSource, Repository } from 'typeorm';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
} from '@vewport/shared-types';
import { SchedulesService } from '../schedules.service';
import type { CreateScheduleDto } from '../dto/create-schedule.dto';
import type { Schedule } from '../entities/schedule.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { ScreenGroup } from '../../screen-groups/entities/screen-group.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { Playlist } from '../../playlists/entities/playlist.entity';
import type { ScreensService } from '../../screens/screens.service';
import type { WebhookDeliveryService } from '../../webhooks/webhook-delivery.service';

/**
 * Single-create (`create()`) path for LIVESTREAM vs PLAYLIST content.
 *
 * A LIVESTREAM schedule stores its stream URL in `content_id`; a PLAYLIST
 * schedule stores a playlist UUID. Both must round-trip through the service
 * verbatim. The `schedules.content_id` column was `uuid` at table creation and
 * widened to `varchar(2048)` in migration 1724100000000 so the URL persists —
 * these unit tests assert the service hands the URL to `repo.save` unchanged
 * (the DB acceptance itself is proven against real Postgres). The repo is
 * mocked, so this locks the service contract; it does NOT exercise the column
 * type.
 */

const ORG = 'org-live-1';
const USER = 'user-1';
const SCREEN_ID = '33333333-3333-4333-8333-333333333333';
const PLAYLIST_ID = '44444444-4444-4444-8444-444444444444';
const STREAM_URL = 'https://cdn.example.com/live/lobby/stream.m3u8';

interface Rig {
  service: SchedulesService;
  saveMock: jest.Mock;
  playlistFindOne: jest.Mock;
  notifyMock: jest.Mock;
}

function makeService(): Rig {
  const saveMock = jest.fn(
    async (entity: Partial<Schedule>): Promise<Schedule> =>
      ({ ...entity, id: 'sch-1', updatedAt: new Date() }) as Schedule,
  );
  const scheduleRepo = {
    create: jest.fn((partial: Partial<Schedule>) => ({ ...partial })),
    save: saveMock,
  } as unknown as Repository<Schedule>;

  const screenRepo = {
    findOne: jest.fn(async () => ({ id: SCREEN_ID })),
  } as unknown as Repository<Screen>;
  const groupRepo = {
    findOne: jest.fn(async () => null),
  } as unknown as Repository<ScreenGroup>;
  const designRepo = {} as unknown as Repository<Design>;
  const playlistFindOne = jest.fn(async () => ({ id: PLAYLIST_ID }));
  const playlistRepo = {
    findOne: playlistFindOne,
  } as unknown as Repository<Playlist>;

  // create() never touches the DataSource for a SCREEN target (screenIdsForTarget
  // returns [targetId] directly, no query).
  const dataSource = {} as unknown as DataSource;

  const notifyMock = jest.fn(async () => undefined);
  const screensService = {
    notifyScheduleMaybeChanged: notifyMock,
  } as unknown as ScreensService;
  const webhooks = {
    dispatch: jest.fn(async () => undefined),
  } as unknown as WebhookDeliveryService;

  const service = new SchedulesService(
    scheduleRepo,
    screenRepo,
    groupRepo,
    designRepo,
    playlistRepo,
    dataSource,
    screensService,
    webhooks,
  );

  return {
    service,
    saveMock: saveMock as jest.Mock,
    playlistFindOne: playlistFindOne as unknown as jest.Mock,
    notifyMock: notifyMock as unknown as jest.Mock,
  };
}

function livestreamDto(): CreateScheduleDto {
  return {
    name: 'Lobby livestream',
    targetType: ScheduleTargetType.SCREEN,
    targetId: SCREEN_ID,
    contentType: ScheduleContentType.LIVESTREAM,
    contentId: STREAM_URL,
    recurrence: ScheduleRecurrence.ALWAYS,
    startsAt: null,
    endsAt: null,
    startTimeOfDay: null,
    endTimeOfDay: null,
    daysOfWeek: [],
    monthlyDayOfMonth: null,
    monthlyLastDayOfMonth: false,
    timezone: null,
    priority: 50,
  } as unknown as CreateScheduleDto;
}

describe('SchedulesService.create — LIVESTREAM vs PLAYLIST content_id', () => {
  it('persists a LIVESTREAM stream URL verbatim in content_id (no playlist lookup)', async () => {
    const rig = makeService();

    const saved = await rig.service.create(ORG, USER, livestreamDto());

    // The URL is handed to repo.save unchanged — this is what the widened
    // varchar(2048) column now accepts.
    expect(rig.saveMock).toHaveBeenCalledTimes(1);
    const persisted = rig.saveMock.mock.calls[0][0] as Partial<Schedule>;
    expect(persisted.contentType).toBe(ScheduleContentType.LIVESTREAM);
    expect(persisted.contentId).toBe(STREAM_URL);
    expect(saved.contentId).toBe(STREAM_URL);
    // LIVESTREAM has nothing to look up — the playlist existence check is skipped.
    expect(rig.playlistFindOne).not.toHaveBeenCalled();
    // Ticker was nudged for the target screen.
    expect(rig.notifyMock).toHaveBeenCalledWith(ORG, [SCREEN_ID]);
  });

  it('still persists a PLAYLIST schedule with its UUID content_id (validated against the playlist repo)', async () => {
    const rig = makeService();

    const dto = {
      ...livestreamDto(),
      contentType: ScheduleContentType.PLAYLIST,
      contentId: PLAYLIST_ID,
    } as CreateScheduleDto;

    const saved = await rig.service.create(ORG, USER, dto);

    expect(rig.playlistFindOne).toHaveBeenCalledTimes(1);
    const persisted = rig.saveMock.mock.calls[0][0] as Partial<Schedule>;
    expect(persisted.contentType).toBe(ScheduleContentType.PLAYLIST);
    expect(persisted.contentId).toBe(PLAYLIST_ID);
    expect(saved.contentId).toBe(PLAYLIST_ID);
  });
});
