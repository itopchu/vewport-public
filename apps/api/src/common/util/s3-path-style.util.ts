/** Explicit provider addressing wins; retain legacy MinIO environments. */
export function s3PathStyle(explicit: boolean | undefined, driver: 'minio' | 's3'): boolean {
  return explicit ?? driver === 'minio';
}
