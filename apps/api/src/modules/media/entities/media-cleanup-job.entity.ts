import { Check, Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';

/** An outbox row must outlive its source/blob/organization, so it has no cascading FK. */
@Entity('media_cleanup_jobs')
@Index('IDX_media_cleanup_jobs_org', ['organizationId'])
@Index('IDX_media_cleanup_jobs_due', ['nextAttemptAt'])
@Unique('UQ_media_cleanup_jobs_source', ['sourceKind', 'sourceId'])
@Check('CK_media_cleanup_verified_upload', "(verified_sha256 IS NULL AND verified_bytes IS NULL AND source_kind <> 'upload-verified') OR (source_kind IN ('upload-verified', 'upload-copy') AND verified_sha256 IS NOT NULL AND verified_sha256 ~ '^[a-f0-9]{64}$' AND verified_bytes IS NOT NULL AND verified_bytes BETWEEN 1 AND 9007199254740991)")
export class MediaCleanupJob {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'source_kind', type: 'varchar', length: 24 })
  sourceKind!: 'media-content' | 'legacy-widget' | 'widget-inventory' | 'bundle-inventory' | 'pending-upload' | 'upload-adoption' | 'upload-verified' | 'upload-copy' | 'upload-grant' | 'upload-transport';

  @Column({ name: 'source_id', type: 'uuid' })
  sourceId!: string;

  /** Remaining objects, checkpointed only after origin deletion and required CDN purge succeed. */
  @Column({ name: 'object_keys', type: 'jsonb' })
  objectKeys!: string[];

  /** Blob/widget bytes and unresolved pending-write holds; null is an unknown legacy footprint. */
  @Column({
    name: 'charged_bytes', type: 'bigint', nullable: true,
    transformer: {
      to: (value: number | null): number | null => value,
      from: (value: string | number | null): number | null => value === null ? null : Number(value),
    },
  })
  chargedBytes!: number | null;

  /** Written only after the copy ACK and exact destination verification; not inferred from object existence. */
  @Column({ name: 'verified_sha256', type: 'varchar', length: 64, nullable: true })
  verifiedSha256!: string | null;

  @Column({ name: 'verified_bytes', type: 'bigint', nullable: true, transformer: {
    to: (value: number | null): number | null => value,
    from: (value: string | number | null): number | null => value === null ? null : Number(value),
  } })
  verifiedBytes!: number | null;

  /** Inventory jobs checkpoint a bounded HEAD batch without publishing a partial size. */
  @Column({ name: 'inventory_bytes', type: 'bigint', default: 0, transformer: {
    to: (value: number): number => value,
    from: (value: string | number): number => Number(value),
  } })
  inventoryBytes!: number;

  @Column({ name: 'expected_revision', type: 'int', nullable: true })
  expectedRevision!: number | null;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ name: 'next_attempt_at', type: 'timestamptz', default: () => 'now()' })
  nextAttemptAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
