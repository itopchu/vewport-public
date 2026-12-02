import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { JoinRequestStatus } from '@vewport/shared-types';
import { Organization } from './organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * ADR 182 (GitHub-model membership) — a user's request to join a DISCOVERABLE
 * organization (one whose VERIFIED domain matches the requester's VERIFIED email
 * domain). The row IS the pending state; no membership exists until an
 * OWNER/ADMIN approves. Mirrors `invitation.entity.ts` conventions (snake_case
 * columns, `@Index` on FKs, `ManyToOne` CASCADE).
 *
 * A partial UNIQUE index on `(organization_id, user_id) WHERE status = 'pending'`
 * (migration `1724300000000`) makes a duplicate pending request a DB conflict —
 * a denied/approved request never blocks a later re-request.
 */
@Entity('organization_join_requests')
export class OrganizationJoinRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'varchar', length: 255 })
  email!: string;

  @Column({
    type: 'enum',
    enum: JoinRequestStatus,
    default: JoinRequestStatus.PENDING,
  })
  status!: JoinRequestStatus;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decided_by_user_id', type: 'uuid', nullable: true })
  decidedByUserId!: string | null;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;
}
