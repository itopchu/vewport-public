import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * P1a — one per-org Canva Connect OAuth grant. The access + refresh tokens are
 * ENCRYPTED at rest (AES-256-GCM via SecretCipher — same posture as
 * `stream_connections.secret_ciphertext`); the plaintext never lands in a
 * column and is never logged. One row per organization (UQ_canva_connections_org)
 * so connecting again replaces the grant in place.
 *
 * The table is created by migration 1720500000000. The feature ships dark (no
 * CANVA_CLIENT_ID), so this table simply stays empty until an operator connects.
 */
@Entity('canva_connections')
@Unique('UQ_canva_connections_org', ['organizationId'])
export class CanvaConnection {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'connected_by_user_id', type: 'uuid', nullable: true })
  connectedByUserId!: string | null;

  @Column({ name: 'access_token_ciphertext', type: 'text' })
  accessTokenCiphertext!: string;

  @Column({ name: 'refresh_token_ciphertext', type: 'text', nullable: true })
  refreshTokenCiphertext!: string | null;

  /** Non-sensitive masked hint of the access token for the connection view. */
  @Column({ name: 'token_hint', type: 'varchar', length: 64, nullable: true })
  tokenHint!: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ type: 'text', nullable: true })
  scope!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
