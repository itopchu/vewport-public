import { Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * Reverse-dependency index row: composition → media asset (Phase 6a).
 *
 * Materialized many-to-many between a Composition and each MediaAsset its
 * placements reference, recomputed transactionally on every
 * `savePlacements`. Drives the "which compositions show media X?"
 * fan-out. Queried via raw SQL on the snake_case columns; this entity
 * exists so the table is part of the schema the test DataSource
 * synchronizes (dev/prod create it through migration `1717900000000`).
 *
 * Composite PK = the pair; the secondary index on `media_asset_id`
 * drives the reverse lookup. Explicit snake_case `name:` on both columns.
 */
@Entity('composition_media_refs')
@Index('IDX_cmr_media_asset_id', ['mediaAssetId'])
export class CompositionMediaRef {
  @PrimaryColumn({ name: 'composition_id', type: 'uuid' })
  compositionId!: string;

  @PrimaryColumn({ name: 'media_asset_id', type: 'uuid' })
  mediaAssetId!: string;
}
