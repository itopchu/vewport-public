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
  PosConnectorKind,
  type KioskCatalogItem,
  type KioskCatalogSection,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Interactive-kiosk layer — a priced catalog the kiosk orders from and the menu
 * board renders. `source` records its origin (MANUAL operator-entered today; a
 * POS connector syncs it later with no shape change). Sections + items are held
 * as jsonb so a catalog is a single row the operator edits wholesale. Migration
 * `1722100000000`. Maps to the `KioskCatalog` shared-type contract.
 */
@Entity('kiosk_catalogs')
@Index('IDX_kiosk_catalogs_org_created', ['organizationId', 'createdAt'])
@Index('IDX_kiosk_catalogs_org_site', ['organizationId', 'siteId'])
export class KioskCatalogEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** The site (location) this catalog/menu belongs to. Second-level tenant scope. */
  @Column({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  @Column({ length: 120 })
  name!: string;

  /** ISO-4217 currency code. */
  @Column({ name: 'currency', type: 'varchar', length: 3, default: 'EUR' })
  currency!: string;

  @Column({
    name: 'source',
    type: 'varchar',
    length: 16,
    default: PosConnectorKind.MANUAL,
  })
  source!: PosConnectorKind;

  @Column({ name: 'sections', type: 'jsonb', default: () => "'[]'::jsonb" })
  sections!: KioskCatalogSection[];

  @Column({ name: 'items', type: 'jsonb', default: () => "'[]'::jsonb" })
  items!: KioskCatalogItem[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
