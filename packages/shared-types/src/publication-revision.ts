/** Persisted resource generations used by reviewed publication, separate from canvas versions. */
export const PUBLICATION_RESOURCE_KINDS = [
  'organization', 'screen', 'design', 'composition', 'playlist', 'schedule',
  'screen_group', 'media_asset', 'media_content', 'widget_plugin',
  'stream_connection', 'data_source', 'alert_broadcast',
] as const;

export type PublicationResourceKind = typeof PUBLICATION_RESOURCE_KINDS[number];

export interface PublicationResourceRef {
  kind: PublicationResourceKind;
  resourceId: string;
}

export interface PublicationRevisionRef extends PublicationResourceRef {
  /** Database-generated incarnation prevents deletion/recreation or tenant moves from reusing a review. */
  incarnationId: string;
  /** Positive PostgreSQL bigint encoded as decimal text; never converted to a JS number. */
  revision: string;
}

export function isPublicationRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
}
