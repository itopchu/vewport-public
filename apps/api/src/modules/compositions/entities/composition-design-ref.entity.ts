import { Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * Reverse-dependency index row: composition → design (Phase 6a).
 *
 * Materialized many-to-many between a Composition and each Design its
 * placements reference, recomputed transactionally on every
 * `savePlacements`. Drives the "which compositions show design X?"
 * fan-out (and the composition delete-guard). Queried via raw SQL on
 * the snake_case columns; this entity exists so the table is part of the
 * schema the test DataSource synchronizes (dev/prod create it through
 * migration `1717900000000`).
 *
 * Composite PK = the pair (idempotent re-inserts). The secondary index
 * on `design_id` drives the reverse lookup. Both columns set an explicit
 * snake_case `name:` so the entity maps onto the migrated table.
 */
@Entity('composition_design_refs')
@Index('IDX_cdr_design_id', ['designId'])
export class CompositionDesignRef {
  @PrimaryColumn({ name: 'composition_id', type: 'uuid' })
  compositionId!: string;

  @PrimaryColumn({ name: 'design_id', type: 'uuid' })
  designId!: string;
}
