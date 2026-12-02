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
  DataSourceAuthType,
  type DataSourceFieldMapping,
  type DataSourceKind,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * P1c managed-auth — a saved data source. Referenced by a table/chart widget
 * via `DataSourceConfig.dataSourceId`; the widget proxy resolves it server-side
 * (URL + field mapping + the DECRYPTED auth header). The secret is encrypted at
 * rest (`secretCiphertext`) and never serialized to a client. Migration
 * `1720600000000`.
 */
@Entity('data_sources')
@Index('idx_data_sources_org_created', ['organizationId', 'createdAt'])
export class DataSource {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @Column({ length: 255 })
  name!: string;

  @Column({ type: 'varchar', length: 16 })
  kind!: DataSourceKind;

  @Column({ type: 'varchar', length: 2048 })
  url!: string;

  @Column({ name: 'rows_path', type: 'varchar', length: 256, nullable: true })
  rowsPath!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  fields!: DataSourceFieldMapping[] | null;

  @Column({ name: 'has_header', type: 'boolean', default: true })
  hasHeader!: boolean;

  @Column({ name: 'max_rows', type: 'int', default: 100 })
  maxRows!: number;

  @Column({
    name: 'auth_type',
    type: 'varchar',
    length: 16,
    default: DataSourceAuthType.NONE,
  })
  authType!: DataSourceAuthType;

  @Column({ name: 'auth_header_name', type: 'varchar', length: 128, nullable: true })
  authHeaderName!: string | null;

  // ENCRYPTED at rest (AES-256-GCM via SecretCipher). Never serialized.
  @Column({ name: 'secret_ciphertext', type: 'text', nullable: true })
  secretCiphertext!: string | null;

  // Non-sensitive masked preview for the management UI.
  @Column({ name: 'secret_hint', type: 'varchar', length: 64, nullable: true })
  secretHint!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
