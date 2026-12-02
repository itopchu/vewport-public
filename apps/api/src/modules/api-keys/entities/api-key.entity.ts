import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * API key row. Full keys are NEVER stored — only the SHA-256 hex digest is
 * persisted in `keyHash`. The `prefix` column (first 12 chars of the full
 * key, e.g. `sc_live_Xk3f`) is safe to display in the UI so operators can
 * identify a key without ever exposing the secret half.
 *
 * Revocation is soft: we set `revokedAt` so audit trails and last-used
 * timestamps survive. The partial index `IDX_api_keys_active` (defined in
 * the migration) keeps the active-key lookup path hot.
 */
@Entity('api_keys')
@Index('IDX_api_keys_org', ['organizationId'])
export class ApiKey {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  @Column({ type: 'varchar', length: 128 })
  name!: string;

  @Index('UQ_api_keys_keyhash', { unique: true })
  @Column({ name: 'key_hash', type: 'varchar', length: 128 })
  keyHash!: string;

  @Column({ type: 'varchar', length: 16 })
  prefix!: string;

  @Column({ type: 'text', array: true, default: () => "'{}'::text[]" })
  scopes!: string[];

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId!: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'created_by_user_id' })
  createdByUser!: User;
}
