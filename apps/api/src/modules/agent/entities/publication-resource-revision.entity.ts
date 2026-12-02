import { Check, Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import type { PublicationResourceKind } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/** Database-maintained live-resource generation. Contains identifiers/counters only. */
@Entity('publication_resource_revisions')
@Check('CK_publication_resource_revision_positive', 'revision > 0')
@Check('CK_publication_resource_revision_kind', "resource_kind IN ('organization','screen','design','composition','playlist','schedule','screen_group','media_asset','media_content','widget_plugin','stream_connection','data_source','alert_broadcast')")
export class PublicationResourceRevision {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid', primaryKeyConstraintName: 'PK_publication_resource_revisions' })
  organizationId!: string;

  @PrimaryColumn({ name: 'resource_kind', type: 'varchar', length: 32, primaryKeyConstraintName: 'PK_publication_resource_revisions' })
  resourceKind!: PublicationResourceKind;

  @PrimaryColumn({ name: 'resource_id', type: 'uuid', primaryKeyConstraintName: 'PK_publication_resource_revisions' })
  resourceId!: string;

  @Column({ type: 'bigint', default: 1, insert: false, update: false })
  revision!: string;

  @Column({ name: 'incarnation_id', type: 'uuid', default: () => 'gen_random_uuid()', insert: false, update: false })
  incarnationId!: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_publication_resource_revision_org' })
  organization?: Organization;
}
