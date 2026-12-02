import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';

@Entity('schedules')
@Index('IDX_schedules_org_target', ['organizationId', 'targetType', 'targetId'])
@Index('IDX_schedules_org_updated_at', ['organizationId', 'updatedAt'])
@Index('IDX_schedules_content', ['contentType', 'contentId'])
export class Schedule {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  @Column({ length: 255 })
  name!: string;

  @Column({ name: 'target_type', type: 'varchar', length: 20 })
  targetType!: ScheduleTargetType;

  @Column({ name: 'target_id', type: 'uuid' })
  targetId!: string;

  @Column({ name: 'content_type', type: 'varchar', length: 20 })
  contentType!: ScheduleContentType;

  /**
   * Polymorphic content reference, interpreted per `contentType`. For
   * PLAYLIST it is a playlist UUID; for LIVESTREAM it is the stream URL; for
   * SLEEP it is the all-zero sentinel UUID. The physical column is
   * `varchar(2048)` (migration 1724100000000) — NOT a `uuid` — precisely so a
   * livestream URL can be stored here per the `CreateScheduleDto` contract.
   */
  @Column({ name: 'content_id', type: 'varchar', length: 2048 })
  contentId!: string;

  @Column({ type: 'varchar', length: 20 })
  recurrence!: ScheduleRecurrence;

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt!: Date | null;

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt!: Date | null;

  @Column({ name: 'start_time_of_day', type: 'time', nullable: true })
  startTimeOfDay!: string | null;

  @Column({ name: 'end_time_of_day', type: 'time', nullable: true })
  endTimeOfDay!: string | null;

  @Column({
    name: 'days_of_week',
    type: 'int',
    array: true,
    default: () => "'{}'::int[]",
  })
  daysOfWeek!: number[];

  @Column({
    name: 'monthly_day_of_month',
    type: 'int',
    nullable: true,
  })
  monthlyDayOfMonth!: number | null;

  @Column({
    name: 'monthly_last_day_of_month',
    type: 'boolean',
    default: false,
  })
  monthlyLastDayOfMonth!: boolean;

  /**
   * Optional IANA timezone override (e.g. `'Europe/Amsterdam'`) for this
   * rule's recurring day-parting evaluation. NULL = inherit the owning org's
   * timezone (`Organization.settings.timezone`), falling back to `'UTC'`.
   * Absolute `startsAt`/`endsAt` instants are unaffected — they are always
   * stored and compared as UTC.
   */
  @Column({ name: 'timezone', type: 'varchar', length: 64, nullable: true })
  timezone!: string | null;

  @Column({ type: 'int', default: 50 })
  priority!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_user_id' })
  createdByUser!: User | null;
}
