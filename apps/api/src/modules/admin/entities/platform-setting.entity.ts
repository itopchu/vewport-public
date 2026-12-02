import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Generic key→JSON store for super-admin-editable platform configuration
 * (the owner admin console). One row per setting key; `value` is opaque
 * JSON interpreted by the service that owns the key. Started with
 * `plan-limits`; extensible for future runtime config without a deploy.
 */
@Entity('platform_settings')
export class PlatformSetting {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  key!: string;

  @Column({ type: 'jsonb' })
  value!: unknown;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
