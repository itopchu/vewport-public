import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { StreamAuthType } from '@vewport/shared-types';
import { MediaAsset } from './media-asset.entity';

/**
 * Authenticated-connection sidecar for an external-stream MediaAsset
 * (migration 1719100000000). One row per STREAM asset (the `media_asset_id`
 * UNIQUE constraint enforces 1:1). The auth **secret** lives ONLY here, and
 * ONLY in encrypted form (`secret_ciphertext`, an AES-256-GCM envelope) — it
 * is never stored on the media_assets row, never serialized to a client, and
 * never logged. A short, non-reversible `secret_hint` (last 4 chars) is the
 * only preview ever exposed.
 *
 * Deleting the parent MediaAsset cascades (`ON DELETE CASCADE`) so a stream's
 * credentials are removed with it.
 */
@Entity('stream_connections')
@Index('IDX_stream_connections_org', ['organizationId'])
@Unique('UQ_stream_connections_media_asset', ['mediaAssetId'])
export class StreamConnection {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'media_asset_id', type: 'uuid' })
  mediaAssetId!: string;

  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId!: string;

  @Column({
    name: 'auth_type',
    type: 'varchar',
    length: 16,
    default: StreamAuthType.NONE,
  })
  authType!: StreamAuthType;

  // Basic-auth username (NOT a secret). NULL unless authType === BASIC.
  @Column({ type: 'varchar', length: 256, nullable: true })
  username!: string | null;

  // Custom header name for HEADER auth (NOT a secret). NULL unless HEADER.
  @Column({ name: 'header_name', type: 'varchar', length: 128, nullable: true })
  headerName!: string | null;

  // SIGNED_URL: operator endpoint the API calls server-side to mint/refresh a
  // short-lived URL. NULL ⇒ the API signs the stored URL itself. NOT a secret.
  @Column({ name: 'refresh_endpoint', type: 'varchar', length: 2048, nullable: true })
  refreshEndpoint!: string | null;

  // The encrypted auth secret (AES-256-GCM `v1:` envelope). NULL when no
  // secret is configured (e.g. authType NONE / SIGNED_URL pass-through).
  // NEVER decrypted outside the player-payload resolver; NEVER serialized.
  @Column({ name: 'secret_ciphertext', type: 'text', nullable: true })
  secretCiphertext!: string | null;

  // Non-reversible preview (last 4 chars or '••••'). The ONLY secret-derived
  // value ever returned to a client. NULL when no secret is stored.
  @Column({ name: 'secret_hint', type: 'varchar', length: 8, nullable: true })
  secretHint!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => MediaAsset, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'media_asset_id' })
  mediaAsset!: MediaAsset;
}
