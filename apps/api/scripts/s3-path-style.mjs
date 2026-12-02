/** Preserve each script's legacy fallback only when the explicit flag is unset. */
export function s3PathStyle(value, legacyFallback) {
  if (value === undefined || value === '') return legacyFallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error('Invalid S3 addressing setting: expected true or false');
}
