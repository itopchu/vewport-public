import { Check, Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { MediaUploadGrantState } from '@vewport/shared-types';

/** Independent reservation/tombstone; no cascading source, creator or org FK. */
@Entity('media_upload_grants')
@Unique('UQ_media_upload_grants_nonce', ['organizationId', 'createdByUserId', 'clientNonce'])
@Index('IDX_media_upload_grants_org_state_expiry', ['organizationId', 'state', 'expiresAt'])
@Index('IDX_media_upload_grants_creator', ['organizationId', 'createdByUserId'])
@Index('IDX_media_upload_grants_cancellation', ['organizationId', 'cancellationRequestedAt'], { where: 'cancellation_requested_at IS NOT NULL' })
@Check('CK_media_upload_grants_cancellation', "cancellation_requested_at IS NULL OR (state IN ('creating','prepared','uncertain') AND cancellation_requested_at >= created_at AND cancellation_requested_at >= transport_started_at AND adopted_at IS NULL)")
@Index('UQ_media_upload_grants_adoption_receipt', ['adoptionReceiptId'], { unique: true })
@Index('UQ_media_upload_grants_staging_receipt', ['stagingCleanupReceiptId'], { unique: true })
@Check('CK_media_upload_grants_staging_closed', "((staging_cleanup_receipt_id IS NULL AND staging_closed_at IS NULL) OR (state = 'prepared' AND staging_cleanup_receipt_id IS NOT NULL AND staging_cleanup_receipt_id <> adoption_receipt_id AND staging_closed_at IS NOT NULL AND adopted_at IS NOT NULL AND staging_closed_at >= adopted_at AND adopted_content_id IS NOT NULL AND finish_verified_at IS NOT NULL AND finish_acknowledged_at IS NOT NULL AND write_acknowledged_at IS NOT NULL AND transport_offset = expected_bytes)) OR (state = 'prepared' AND staging_cleanup_receipt_id IS NOT NULL AND staging_cleanup_receipt_id IS DISTINCT FROM adoption_receipt_id AND staging_closed_at IS NOT NULL AND cancellation_requested_at IS NOT NULL AND staging_closed_at >= cancellation_requested_at AND adopted_at IS NULL AND adopted_content_id IS NULL AND transport_attempt_id IS NOT NULL AND multipart_upload_id IS NOT NULL AND transport_created_at IS NOT NULL AND (write_operation_id IS NULL OR write_acknowledged_at IS NOT NULL) AND (finish_operation_id IS NULL OR (finish_acknowledged_at IS NOT NULL AND finish_verified_at IS NOT NULL AND finish_sha256 IS NOT NULL)))")
@Check('CK_media_upload_grants_adoption', "(adoption_receipt_id IS NULL AND adoption_started_at IS NULL AND adopted_content_id IS NULL AND adopted_at IS NULL) OR (state = 'prepared' AND finish_verified_at IS NOT NULL AND adoption_receipt_id IS NOT NULL AND adoption_started_at IS NOT NULL AND adoption_started_at >= finish_verified_at AND ((adopted_content_id IS NULL AND adopted_at IS NULL) OR (adopted_content_id IS NOT NULL AND adopted_at IS NOT NULL AND adopted_at >= adoption_started_at)))")
@Check('CK_media_upload_grants_bytes', 'expected_bytes BETWEEN 1 AND 5368709120')
@Check('CK_media_upload_grants_fingerprint', "request_fingerprint ~ '^[a-f0-9]{64}$'")
@Check('CK_media_upload_grants_lifetime', 'expires_at > created_at')
@Check('CK_media_upload_grants_generation', 'generation = 1')
@Check('CK_media_upload_grants_prefix', "staging_prefix = 'uploads/' || organization_id::text || '/' || id::text || '/1/'")
@Check('CK_media_upload_grants_finish', "(finish_operation_id IS NULL AND finish_started_at IS NULL AND finish_acknowledged_at IS NULL AND finish_etag IS NULL AND finish_version_id IS NULL AND finish_sha256 IS NULL AND finish_verified_at IS NULL) OR (state = 'prepared' AND transport_offset = expected_bytes AND write_operation_id IS NOT NULL AND write_acknowledged_at IS NOT NULL AND finish_operation_id IS NOT NULL AND finish_started_at IS NOT NULL AND finish_started_at >= write_acknowledged_at AND ((finish_acknowledged_at IS NULL AND finish_etag IS NULL AND finish_version_id IS NULL AND finish_sha256 IS NULL AND finish_verified_at IS NULL) OR (finish_acknowledged_at IS NOT NULL AND finish_acknowledged_at >= finish_started_at AND finish_etag IS NOT NULL AND length(finish_etag) BETWEEN 1 AND 1024 AND finish_etag !~ '[[:cntrl:]]' AND (finish_version_id IS NULL OR (length(finish_version_id) BETWEEN 1 AND 2048 AND finish_version_id !~ '[[:cntrl:]]')) AND ((finish_sha256 IS NULL AND finish_verified_at IS NULL) OR (finish_sha256 IS NOT NULL AND finish_sha256 ~ '^[a-f0-9]{64}$' AND finish_verified_at IS NOT NULL AND finish_verified_at >= finish_acknowledged_at)))))")
@Check('CK_media_upload_grants_write', "transport_offset BETWEEN 0 AND expected_bytes AND ((transport_offset = 0 AND write_operation_id IS NULL AND write_offset IS NULL AND write_bytes IS NULL AND write_sha256 IS NULL AND write_started_at IS NULL AND write_acknowledged_at IS NULL AND write_etag IS NULL) OR (state = 'prepared' AND write_operation_id IS NOT NULL AND write_offset IS NOT NULL AND write_offset >= 0 AND write_offset < expected_bytes AND write_offset % 5242880 = 0 AND write_bytes IS NOT NULL AND write_bytes = LEAST(5242880, expected_bytes - write_offset) AND write_sha256 IS NOT NULL AND write_sha256 ~ '^[a-f0-9]{64}$' AND write_started_at IS NOT NULL AND write_started_at >= transport_created_at AND ((write_acknowledged_at IS NULL AND write_etag IS NULL AND transport_offset = write_offset) OR (write_acknowledged_at IS NOT NULL AND write_acknowledged_at >= write_started_at AND write_etag IS NOT NULL AND length(write_etag) BETWEEN 1 AND 1024 AND write_etag !~ '[[:cntrl:]]' AND transport_offset = write_offset + write_bytes))))")
@Check('CK_media_upload_grants_state', "(state = 'reserved' AND closed_at IS NULL) OR (state IN ('cancelled','expired') AND closed_at IS NOT NULL AND closed_at >= created_at) OR (state IN ('creating','prepared','uncertain') AND closed_at IS NULL)")
@Check('CK_media_upload_grants_transport', "(state IN ('reserved','cancelled','expired') AND transport_attempt_id IS NULL AND transport_reserved_bytes IS NULL AND multipart_upload_id IS NULL AND transport_started_at IS NULL AND transport_created_at IS NULL) OR (state IN ('creating','prepared','uncertain') AND transport_attempt_id IS NOT NULL AND transport_reserved_bytes IS NOT NULL AND transport_reserved_bytes > expected_bytes AND transport_reserved_bytes <= 9007199254740991 AND transport_started_at IS NOT NULL AND transport_started_at >= created_at AND (multipart_upload_id IS NULL OR length(multipart_upload_id) BETWEEN 1 AND 2048) AND ((state = 'prepared' AND multipart_upload_id IS NOT NULL AND transport_created_at IS NOT NULL AND transport_created_at >= transport_started_at) OR (state IN ('creating','uncertain') AND transport_created_at IS NULL)))")
export class MediaUploadGrant {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'organization_id', type: 'uuid' }) organizationId!: string;
  @Column({ name: 'created_by_user_id', type: 'uuid' }) createdByUserId!: string;
  @Column({ name: 'client_nonce', type: 'uuid' }) clientNonce!: string;
  @Column({ name: 'request_fingerprint', type: 'varchar', length: 64 }) requestFingerprint!: string;
  @Column({ type: 'varchar', length: 255 }) filename!: string;
  @Column({ name: 'mime_type', type: 'varchar', length: 128 }) mimeType!: string;
  @Column({ name: 'expected_bytes', type: 'bigint', transformer: {
    to: (value: number): number => value,
    from: (value: string | number): number => Number(value),
  } }) expectedBytes!: number;
  @Column({ type: 'integer', default: 1 }) generation!: 1;
  @Column({ name: 'staging_prefix', type: 'varchar', length: 128 }) stagingPrefix!: string;
  @Column({ type: 'varchar', length: 16 }) state!: MediaUploadGrantState;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true }) closedAt!: Date | null;
  @Column({ name: 'cancellation_requested_at', type: 'timestamptz', nullable: true }) cancellationRequestedAt!: Date | null;
  @Column({ name: 'transport_attempt_id', type: 'uuid', nullable: true }) transportAttemptId!: string | null;
  @Column({ name: 'transport_reserved_bytes', type: 'bigint', nullable: true, transformer: {
    to: (value: number | null): number | null => value,
    from: (value: string | number | null): number | null => value === null ? null : Number(value),
  } }) transportReservedBytes!: number | null;
  @Column({ name: 'multipart_upload_id', type: 'varchar', length: 2048, nullable: true }) multipartUploadId!: string | null;
  @Column({ name: 'transport_started_at', type: 'timestamptz', nullable: true }) transportStartedAt!: Date | null;
  @Column({ name: 'transport_created_at', type: 'timestamptz', nullable: true }) transportCreatedAt!: Date | null;
  @Column({ name: 'transport_offset', type: 'bigint', default: 0, transformer: {
    to: (value: number): number => value, from: (value: string | number): number => Number(value),
  } }) transportOffset!: number;
  @Column({ name: 'write_operation_id', type: 'uuid', nullable: true }) writeOperationId!: string | null;
  @Column({ name: 'write_offset', type: 'bigint', nullable: true, transformer: {
    to: (value: number | null): number | null => value, from: (value: string | number | null): number | null => value === null ? null : Number(value),
  } }) writeOffset!: number | null;
  @Column({ name: 'write_bytes', type: 'integer', nullable: true }) writeBytes!: number | null;
  @Column({ name: 'write_sha256', type: 'varchar', length: 64, nullable: true }) writeSha256!: string | null;
  @Column({ name: 'write_started_at', type: 'timestamptz', nullable: true }) writeStartedAt!: Date | null;
  @Column({ name: 'write_acknowledged_at', type: 'timestamptz', nullable: true }) writeAcknowledgedAt!: Date | null;
  @Column({ name: 'write_etag', type: 'varchar', length: 1024, nullable: true }) writeETag!: string | null;
  @Column({ name: 'finish_operation_id', type: 'uuid', nullable: true }) finishOperationId!: string | null;
  @Column({ name: 'finish_started_at', type: 'timestamptz', nullable: true }) finishStartedAt!: Date | null;
  @Column({ name: 'finish_acknowledged_at', type: 'timestamptz', nullable: true }) finishAcknowledgedAt!: Date | null;
  @Column({ name: 'finish_etag', type: 'varchar', length: 1024, nullable: true }) finishETag!: string | null;
  @Column({ name: 'finish_version_id', type: 'varchar', length: 2048, nullable: true }) finishVersionId!: string | null;
  @Column({ name: 'finish_sha256', type: 'varchar', length: 64, nullable: true }) finishSha256!: string | null;
  @Column({ name: 'finish_verified_at', type: 'timestamptz', nullable: true }) finishVerifiedAt!: Date | null;
  @Column({ name: 'adoption_receipt_id', type: 'uuid', nullable: true }) adoptionReceiptId!: string | null;
  @Column({ name: 'adoption_started_at', type: 'timestamptz', nullable: true }) adoptionStartedAt!: Date | null;
  @Column({ name: 'adopted_content_id', type: 'uuid', nullable: true }) adoptedContentId!: string | null;
  @Column({ name: 'adopted_at', type: 'timestamptz', nullable: true }) adoptedAt!: Date | null;
  /** Irreversible server-writer fence and pointer to the independent cleanup owner; no cascading FK. */
  @Column({ name: 'staging_cleanup_receipt_id', type: 'uuid', nullable: true }) stagingCleanupReceiptId!: string | null;
  @Column({ name: 'staging_closed_at', type: 'timestamptz', nullable: true }) stagingClosedAt!: Date | null;
}
