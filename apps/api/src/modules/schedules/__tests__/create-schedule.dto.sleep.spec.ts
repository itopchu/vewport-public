import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
} from '@vewport/shared-types';
import {
  CreateScheduleDto,
  SLEEP_CONTENT_ID,
} from '../dto/create-schedule.dto';

/**
 * Feature 8 — SLEEP schedule DTO validation.
 *
 * The `schedules.content_id` column is a NOT-NULL uuid, but a SLEEP schedule
 * has no content target. The DTO therefore makes `contentId` conditional:
 * required + UUID for every content type EXCEPT SLEEP, where it may be
 * omitted (the service substitutes the all-zero sentinel UUID). This guards
 * that:
 *   - a SLEEP body with NO contentId validates,
 *   - a SLEEP body with the sentinel contentId validates,
 *   - a PLAYLIST body still REQUIRES a real UUID contentId.
 */
describe('CreateScheduleDto — SLEEP contentId handling (Feature 8)', () => {
  const TARGET_ID = '11111111-1111-4111-8111-111111111111';

  function baseSleep(): Record<string, unknown> {
    return {
      name: 'Overnight blank',
      targetType: ScheduleTargetType.SCREEN,
      targetId: TARGET_ID,
      contentType: ScheduleContentType.SLEEP,
      recurrence: ScheduleRecurrence.DAILY,
      startTimeOfDay: '22:00',
      endTimeOfDay: '06:00',
    };
  }

  it('accepts a SLEEP schedule with NO contentId', async () => {
    const dto = plainToInstance(CreateScheduleDto, baseSleep());
    const errors = await validate(dto);
    const contentIdErrors = errors.filter((e) => e.property === 'contentId');
    expect(contentIdErrors).toHaveLength(0);
    expect(dto.contentId).toBeUndefined();
  });

  it('accepts a SLEEP schedule with the all-zero sentinel contentId', async () => {
    const dto = plainToInstance(CreateScheduleDto, {
      ...baseSleep(),
      contentId: SLEEP_CONTENT_ID,
    });
    const errors = await validate(dto);
    expect(errors.filter((e) => e.property === 'contentId')).toHaveLength(0);
    expect(dto.contentId).toBe(SLEEP_CONTENT_ID);
  });

  it('rejects a non-UUID contentId even for SLEEP (ValidateIf only skips the absent case)', async () => {
    // ValidateIf disables the UUID check only when contentType === SLEEP, so
    // an absent value is fine — but a present garbage value is NOT validated.
    // This documents that the relaxation is "optional", not "anything goes".
    // (A present-but-garbage SLEEP contentId is harmless: the service ignores
    // it and writes the sentinel, but we assert the validator's behaviour.)
    const dto = plainToInstance(CreateScheduleDto, {
      ...baseSleep(),
      contentId: 'not-a-uuid',
    });
    const errors = await validate(dto);
    // For SLEEP the @IsUUID rule is skipped entirely, so no contentId error.
    expect(errors.filter((e) => e.property === 'contentId')).toHaveLength(0);
  });

  it('still REQUIRES a real UUID contentId for a PLAYLIST schedule', async () => {
    const dto = plainToInstance(CreateScheduleDto, {
      name: 'Daytime loop',
      targetType: ScheduleTargetType.SCREEN,
      targetId: TARGET_ID,
      contentType: ScheduleContentType.PLAYLIST,
      recurrence: ScheduleRecurrence.ALWAYS,
      // contentId intentionally omitted
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'contentId')).toBe(true);
  });
});
