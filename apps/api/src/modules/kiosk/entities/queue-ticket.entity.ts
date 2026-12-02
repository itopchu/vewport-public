import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { QueueTicketStatus } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Interactive-kiosk layer — a now-serving queue ticket (the "number terminal").
 * Issued when an order is submitted (or standalone for a pure queue, where
 * `orderId` is null). Live tickets are projected into QueueBoardRows that the
 * existing WIDGET_QUEUE board renders unchanged. Migration `1722100000000`.
 * Maps to the `QueueTicket` shared-type contract.
 */
@Entity('kiosk_queue_tickets')
@Index('IDX_kiosk_queue_org_status', ['organizationId', 'status'])
@Index('IDX_kiosk_queue_org_created', ['organizationId', 'createdAt'])
@Index('IDX_kiosk_queue_tickets_org_site', ['organizationId', 'siteId'])
@Index('IDX_kiosk_queue_screen', ['screenId'])
export class QueueTicketEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** The site (location) this ticket belongs to — derived from the issuing
   *  screen's site. Second-level tenant scope. */
  @Column({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  /** Screen the ticket was issued from, or null for a site-wide queue. */
  @Column({ name: 'screen_id', type: 'uuid', nullable: true })
  screenId!: string | null;

  @Column({ name: 'order_id', type: 'uuid', nullable: true })
  orderId!: string | null;

  /** The visible number on the now-serving board. */
  @Column({ name: 'number', type: 'int' })
  number!: number;

  @Column({ name: 'label', type: 'varchar', length: 64, nullable: true })
  label!: string | null;

  @Column({
    name: 'status',
    type: 'varchar',
    length: 16,
    default: QueueTicketStatus.WAITING,
  })
  status!: QueueTicketStatus;

  @Column({ name: 'called_at', type: 'timestamptz', nullable: true })
  calledAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
