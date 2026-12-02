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
import {
  KioskOrderStatus,
  KioskPaymentStatus,
  PaymentProviderKind,
  type KioskOrderItem,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Interactive-kiosk layer — a self-order assembled at a kiosk. Line items are
 * held as jsonb (priced server-side from the catalog — client prices are never
 * trusted). `paymentStatus` is NONE for the foreseeable future (payment is
 * handed to the store's till); the payment columns exist so a payment provider
 * attaches later with no schema change. Migration `1722100000000`. Maps to the
 * `KioskOrder` shared-type contract.
 */
@Entity('kiosk_orders')
@Index('IDX_kiosk_orders_org_status', ['organizationId', 'status'])
@Index('IDX_kiosk_orders_org_created', ['organizationId', 'createdAt'])
@Index('IDX_kiosk_orders_org_site', ['organizationId', 'siteId'])
@Index('IDX_kiosk_orders_screen', ['screenId'])
export class KioskOrderEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** The site (location) the order was placed at — derived from the ordering
   *  screen's site. Second-level tenant scope. */
  @Column({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  @Column({ name: 'screen_id', type: 'uuid' })
  screenId!: string;

  /** The interaction session this order belongs to (sessions land in a later phase), or null. */
  @Column({ name: 'session_id', type: 'uuid', nullable: true })
  sessionId!: string | null;

  @Column({
    name: 'status',
    type: 'varchar',
    length: 16,
    default: KioskOrderStatus.SUBMITTED,
  })
  status!: KioskOrderStatus;

  @Column({ name: 'items', type: 'jsonb', default: () => "'[]'::jsonb" })
  items!: KioskOrderItem[];

  @Column({ name: 'subtotal_minor', type: 'int', default: 0 })
  subtotalMinor!: number;

  @Column({ name: 'tax_minor', type: 'int', default: 0 })
  taxMinor!: number;

  @Column({ name: 'total_minor', type: 'int', default: 0 })
  totalMinor!: number;

  @Column({ name: 'currency', type: 'varchar', length: 3, default: 'EUR' })
  currency!: string;

  /** Now-serving number handed to the customer once submitted, or null. */
  @Column({ name: 'queue_number', type: 'int', nullable: true })
  queueNumber!: number | null;

  @Column({
    name: 'payment_status',
    type: 'varchar',
    length: 16,
    default: KioskPaymentStatus.NONE,
  })
  paymentStatus!: KioskPaymentStatus;

  @Column({
    name: 'payment_provider',
    type: 'varchar',
    length: 24,
    default: PaymentProviderKind.NONE,
  })
  paymentProvider!: PaymentProviderKind;

  /** Opaque provider reference (e.g. a Stripe PaymentIntent id), or null. */
  @Column({ name: 'payment_ref', type: 'text', nullable: true })
  paymentRef!: string | null;

  @Column({ name: 'note', type: 'text', nullable: true })
  note!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
