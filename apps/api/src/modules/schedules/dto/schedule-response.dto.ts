import type { ScheduleRule } from '@vewport/shared-types';
import { Schedule } from '../entities/schedule.entity';

export function toScheduleResponse(entity: Schedule): ScheduleRule {
  return {
    id: entity.id,
    organizationId: entity.organizationId,
    name: entity.name,
    targetType: entity.targetType,
    targetId: entity.targetId,
    contentType: entity.contentType,
    contentId: entity.contentId,
    recurrence: entity.recurrence,
    startsAt: entity.startsAt ? entity.startsAt.toISOString() : null,
    endsAt: entity.endsAt ? entity.endsAt.toISOString() : null,
    startTimeOfDay: entity.startTimeOfDay,
    endTimeOfDay: entity.endTimeOfDay,
    daysOfWeek: entity.daysOfWeek ?? [],
    monthlyDayOfMonth: entity.monthlyDayOfMonth,
    monthlyLastDayOfMonth: entity.monthlyLastDayOfMonth ?? false,
    timezone: entity.timezone ?? null,
    priority: entity.priority,
    createdAt: entity.createdAt.toISOString(),
    updatedAt: entity.updatedAt.toISOString(),
    createdByUserId: entity.createdByUserId,
  };
}
