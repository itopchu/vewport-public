import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
} from '@vewport/shared-types';
import { CreateScheduleDto } from '../dto/create-schedule.dto';

/**
 * LIVESTREAM schedule DTO validation.
 *
 * A LIVESTREAM schedule carries the stream URL in `contentId` (the resolver
 * reads it back verbatim as the livestream payload `url`). The DTO validates
 * `contentId` as a 1..2048 character string — deliberately NOT a UUID — so a
 * URL is accepted here. This is the contract the physical column was widened
 * to `varchar(2048)` (migration 1724100000000) to honour. Guards that:
 *   - a LIVESTREAM body with a URL contentId validates,
 *   - an empty-string URL is rejected (Length(1, ...)),
 *   - a PLAYLIST body with a UUID contentId still validates.
 */
describe('CreateScheduleDto — LIVESTREAM contentId (stream URL) handling', () => {
  const TARGET_ID = '11111111-1111-4111-8111-111111111111';
  const PLAYLIST_ID = '22222222-2222-4222-8222-222222222222';
  const STREAM_URL = 'https://cdn.example.com/live/channel-1/stream.m3u8';

  function baseLivestream(): Record<string, unknown> {
    return {
      name: 'Lobby livestream',
      targetType: ScheduleTargetType.SCREEN,
      targetId: TARGET_ID,
      contentType: ScheduleContentType.LIVESTREAM,
      contentId: STREAM_URL,
      recurrence: ScheduleRecurrence.ALWAYS,
    };
  }

  it('accepts a LIVESTREAM schedule whose contentId is a stream URL', async () => {
    const dto = plainToInstance(CreateScheduleDto, baseLivestream());
    const errors = await validate(dto);
    expect(errors.filter((e) => e.property === 'contentId')).toHaveLength(0);
    expect(dto.contentId).toBe(STREAM_URL);
  });

  it('rejects a LIVESTREAM schedule with an empty-string contentId', async () => {
    const dto = plainToInstance(CreateScheduleDto, {
      ...baseLivestream(),
      contentId: '',
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'contentId')).toBe(true);
  });

  it('still accepts a PLAYLIST schedule with a UUID contentId', async () => {
    const dto = plainToInstance(CreateScheduleDto, {
      name: 'Playlist rotation',
      targetType: ScheduleTargetType.SCREEN,
      targetId: TARGET_ID,
      contentType: ScheduleContentType.PLAYLIST,
      contentId: PLAYLIST_ID,
      recurrence: ScheduleRecurrence.ALWAYS,
    });
    const errors = await validate(dto);
    expect(errors.filter((e) => e.property === 'contentId')).toHaveLength(0);
    expect(dto.contentId).toBe(PLAYLIST_ID);
  });
});
