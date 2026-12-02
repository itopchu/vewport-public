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
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Media folder — the "tree" half of the three-layer media model (RFC:
 * media-folders-content-addressed-storage §5.1). A file ({@link MediaAsset})
 * is a named node in exactly one folder; `(organizationId, parentId, name)` is
 * its identity and is unique. `parentId === null` is the org root.
 *
 * Phase 1 only persists the table (so the migration is complete and the
 * `media_assets.folder_id` FK has a target); the CRUD controller/service +
 * the self-FK delete policy (orphan-to-root) land in Phase 2 (RFC §6.5, §9).
 *
 * The self-FK `ON DELETE` is intentionally NOT a database cascade — folder
 * deletion is a service-level operation (orphan children to root / reparent),
 * never a silent cascade that would drop a subtree. The migration creates the
 * self-FK with `ON DELETE SET NULL` so a deleted parent simply reparents its
 * immediate children to root if the service path is ever bypassed.
 */
// NOTE: `(organizationId, parentId, name)` uniqueness is enforced by a COALESCE
// EXPRESSION unique index — `UQ_media_folders_org_parent_name_coalesce` —
// created in the migration, NOT a plain `@Unique` here. A plain unique would let
// Postgres treat NULL `parent_id` as distinct (root-level names would NOT be
// unique at the DB; finding #11). TypeORM decorators can't express the
// `COALESCE(parent_id, sentinel)` that makes root names unique, so the index
// lives in the migration and the service's `isFolderNameUniqueViolation()`
// matches its name.
@Entity('media_folders')
@Index('IDX_media_folders_org_parent', ['organizationId', 'parentId'])
export class MediaFolder {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  // Self-reference. NULL ⇒ root-level folder. Root-level name uniqueness is
  // enforced at the DB by the COALESCE expression index (see the class comment);
  // `assertNameFree()` is the friendly service-side pre-check.
  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId!: string | null;

  @Column({ type: 'varchar', length: 255 })
  name!: string;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  @ManyToOne(() => MediaFolder, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'parent_id' })
  parent!: MediaFolder | null;
}
