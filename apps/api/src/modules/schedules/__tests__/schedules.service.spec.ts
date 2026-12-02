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
 * Unit tests for the DoS-hardened `SchedulesService.createMany` (the .ics
 * import fan-out). We mock the TypeORM repos, the DataSource transaction, the
 * ScreensService ticker, and the webhook dispatcher. The single-create
 * `create()` path is intentionally NOT exercised here — it is unchanged.
 */

/** All import rows share one target screen + one content playlist. */
function dto(name: string): CreateScheduleDto {
  return {
    name,
    targetType: ScheduleTargetType.SCREEN,
    targetId: 'screen-1',
    contentType: ScheduleContentType.PLAYLIST,
    contentId: 'playlist-1',
    recurrence: ScheduleRecurrence.DAILY,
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

interface Rig {
  service: SchedulesService;
  notifyMock: jest.Mock;
  dispatchMock: jest.Mock;
  transactionMock: jest.Mock;
  saveMock: jest.Mock;
  screenFindOne: jest.Mock;
  playlistFindOne: jest.Mock;
}

function makeService(opts: { saveMock?: jest.Mock } = {}): Rig {
  let idc = 0;
  const saveMock =
    opts.saveMock ??
    (jest.fn(async (entity: Partial<Schedule>): Promise<Schedule> => {
      idc += 1;
      return {
        ...entity,
        id: 'sch-' + idc,
        updatedAt: new Date(),
      } as Schedule;
    }) as jest.Mock);

  const managerRepo = {
    create: jest.fn((partial: Partial<Schedule>) => ({ ...partial })),
    save: saveMock,
  };
  const manager = { getRepository: jest.fn(() => managerRepo) };
  const transactionMock = jest.fn(
    async <T>(cb: (m: typeof manager) => Promise<T>): Promise<T> => cb(manager),
  );
  const dataSource = {
    transaction: transactionMock,
  } as unknown as DataSource;

  const screenFindOne = jest.fn(async () => ({ id: 'screen-1' }));
  const playlistFindOne = jest.fn(async () => ({ id: 'playlist-1' }));

  const scheduleRepo = {} as unknown as Repository<Schedule>;
  const screenRepo = {
    findOne: screenFindOne,
  } as unknown as Repository<Screen>;
  const groupRepo = {
    findOne: jest.fn(async () => null),
  } as unknown as Repository<ScreenGroup>;
  const designRepo = {} as unknown as Repository<Design>;
  const playlistRepo = {
    findOne: playlistFindOne,
  } as unknown as Repository<Playlist>;

  const notifyMock = jest.fn(async () => undefined);
  const screensService = {
    notifyScheduleMaybeChanged: notifyMock,
  } as unknown as ScreensService;

  const dispatchMock = jest.fn(async () => undefined);
  const webhooks = {
    dispatch: dispatchMock,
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
    notifyMock,
    dispatchMock,
    transactionMock,
    saveMock: saveMock as jest.Mock,
    screenFindOne: screenFindOne as unknown as jest.Mock,
    playlistFindOne: playlistFindOne as unknown as jest.Mock,
  };
}

describe('SchedulesService.createMany — atomic bulk import', () => {
  it('validates the shared target + content ONCE, inserts all rows in one transaction, and fires exactly one notify + one webhook per unique target', async () => {
    const rig = makeService();

    const result = await rig.service.createMany('org-1', 'user-1', [
      dto('A'),
      dto('B'),
      dto('C'),
    ]);

    expect(result).toHaveLength(3);
    // Shared target + content were validated ONCE each (deduped), not per row.
    expect(rig.screenFindOne).toHaveBeenCalledTimes(1);
    expect(rig.playlistFindOne).toHaveBeenCalledTimes(1);
    // Every row inserted inside a single transaction.
    expect(rig.transactionMock).toHaveBeenCalledTimes(1);
    expect(rig.saveMock).toHaveBeenCalledTimes(3);
    // ONE ticker nudge covering the single shared screen — not three.
    expect(rig.notifyMock).toHaveBeenCalledTimes(1);
    expect(rig.notifyMock).toHaveBeenCalledWith('org-1', ['screen-1']);
    // ONE webhook for the single unique target — not three.
    expect(rig.dispatchMock).toHaveBeenCalledTimes(1);
  });

  it('rolls back the whole batch on a mid-batch failure and fires NO notify / webhook', async () => {
    const saveMock = jest
      .fn()
      .mockImplementationOnce(async (e: Partial<Schedule>) => ({
        ...e,
        id: 'sch-1',
      }))
      .mockImplementationOnce(async () => {
        throw new Error('constraint violation');
      });
    const rig = makeService({ saveMock });

    await expect(
      rig.service.createMany('org-1', 'user-1', [dto('A'), dto('B'), dto('C')]),
    ).rejects.toThrow('constraint violation');

    // The throw propagated out of the transaction → post-commit side effects
    // never ran. No partial ticker nudge, no partial webhook fan-out.
    expect(rig.notifyMock).not.toHaveBeenCalled();
    expect(rig.dispatchMock).not.toHaveBeenCalled();
  });

  it('returns [] and does nothing for an empty batch', async () => {
    const rig = makeService();
    const result = await rig.service.createMany('org-1', 'user-1', []);
    expect(result).toEqual([]);
    expect(rig.transactionMock).not.toHaveBeenCalled();
    expect(rig.notifyMock).not.toHaveBeenCalled();
    expect(rig.dispatchMock).not.toHaveBeenCalled();
  });
});
