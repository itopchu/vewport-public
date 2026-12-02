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
  KioskAppSource,
  type KioskTheme,
  type ScreenCapabilities,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Interactive-kiosk layer — an operator-managed Kiosk App: the interactive
 * surface assigned to a kiosk screen. Delivered as an uploaded HTML bundle
 * (`source: hosted`), an external URL (`source: url`), or a built-in Vewport
 * design (`source: design`). Migration `1722100000000`. Maps to the
 * `KioskApp` shared-type contract.
 */
@Entity('kiosk_apps')
@Index('IDX_kiosk_apps_org_created', ['organizationId', 'createdAt'])
@Index('IDX_kiosk_apps_org_site', ['organizationId', 'siteId'])
export class KioskAppEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** The site (location) this kiosk app belongs to. Second-level tenant scope. */
  @Column({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  @Column({ length: 120 })
  name!: string;

  @Column({ name: 'source', type: 'varchar', length: 16 })
  source!: KioskAppSource;

  /** External URL (source=url) or the CDN URL of the hosted bundle entrypoint. */
  @Column({ name: 'app_url', type: 'varchar', length: 2048, nullable: true })
  appUrl!: string | null;

  /** Storage key of the uploaded HTML bundle entrypoint (source=hosted). */
  @Column({ name: 'hosted_key', type: 'text', nullable: true })
  hostedKey!: string | null;

  /** Built-in Vewport design backing the app (source=design). */
  @Column({ name: 'design_id', type: 'uuid', nullable: true })
  designId!: string | null;

  /** First-party kiosk template id (source=template), referencing KIOSK_TEMPLATES. */
  @Column({ name: 'template_id', type: 'varchar', length: 64, nullable: true })
  templateId!: string | null;

  /** Brand/content theme for a templated app (source=template), or null. */
  @Column({ name: 'theme', type: 'jsonb', nullable: true })
  theme!: KioskTheme | null;

  @Column({ name: 'interactive', type: 'boolean', default: true })
  interactive!: boolean;

  @Column({ name: 'allow_forms', type: 'boolean', default: false })
  allowForms!: boolean;

  @Column({
    name: 'required_capabilities',
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  requiredCapabilities!: ScreenCapabilities;

  /** Catalog the app sells from (menu + order line items), or null. */
  @Column({ name: 'catalog_id', type: 'uuid', nullable: true })
  catalogId!: string | null;

  /** Seconds of no interaction before the player reverts to attract/idle. 0 = never. */
  @Column({ name: 'idle_timeout_sec', type: 'int', default: 60 })
  idleTimeoutSec!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
