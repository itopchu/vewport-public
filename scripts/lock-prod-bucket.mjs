#!/usr/bin/env node
/**
 * One-shot operation: remove any anonymous-read policy from the configured
 * media bucket so that direct CDN/MinIO/S3 GETs return 403. After this runs
 * the only legitimate way to fetch a media object is via a presigned URL
 * issued by the API.
 *
 * Driver-agnostic: works against MinIO, AWS S3, R2, Wasabi. Reads the same
 * STORAGE_* env vars the API uses. Idempotent: NoSuchBucketPolicy is success.
 *
 * Usage (from repo root):
 *   node scripts/lock-prod-bucket.mjs
 *   STORAGE_DRIVER=s3 STORAGE_BUCKET=vewport-prod ... node scripts/lock-prod-bucket.mjs
 *
 * The script does NOT touch object ACLs. If the bucket was created with
 * default-public objects (legacy AWS), those individual ACLs may still grant
 * read. Verify with a curl after running.
 */
import {
  DeleteBucketPolicyCommand,
  GetBucketPolicyCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { config as loadEnv } from 'dotenv';
import { resolve } from 'path';

loadEnv({ path: resolve(process.cwd(), '.env') });
loadEnv({ path: resolve(process.cwd(), 'apps', 'api', '.env') });

const endpoint = process.env.STORAGE_ENDPOINT;
const bucket = process.env.STORAGE_BUCKET;
const accessKeyId = process.env.STORAGE_ACCESS_KEY;
const secretAccessKey = process.env.STORAGE_SECRET_KEY;
const region = process.env.STORAGE_REGION ?? 'us-east-1';
const driver = process.env.STORAGE_DRIVER ?? 'minio';

if (!bucket || !accessKeyId || !secretAccessKey) {
  console.error('[lock-prod-bucket] Missing STORAGE_BUCKET / STORAGE_ACCESS_KEY / STORAGE_SECRET_KEY env vars');
  process.exit(1);
}

const clientConfig = {
  region,
  credentials: { accessKeyId, secretAccessKey },
};
if (endpoint) {
  clientConfig.endpoint = endpoint;
  clientConfig.forcePathStyle = driver !== 's3';
}
const client = new S3Client(clientConfig);

console.log('[lock-prod-bucket] Target: driver=' + driver + ' bucket=' + bucket + ' endpoint=' + (endpoint ?? '<aws default>'));

try {
  await client.send(new HeadBucketCommand({ Bucket: bucket }));
} catch (error) {
  console.error('[lock-prod-bucket] HeadBucket failed: ' + (error?.message ?? String(error)));
  console.error('[lock-prod-bucket] Cannot reach bucket — check STORAGE_* env vars and network');
  process.exit(1);
}

let previousPolicy = null;
try {
  const got = await client.send(new GetBucketPolicyCommand({ Bucket: bucket }));
  previousPolicy = got?.Policy ?? null;
} catch (error) {
  if (error?.name === 'NoSuchBucketPolicy' || error?.Code === 'NoSuchBucketPolicy') {
    console.log('[lock-prod-bucket] No bucket policy currently set — already private.');
    process.exit(0);
  }
  console.warn('[lock-prod-bucket] GetBucketPolicy failed (continuing to delete anyway): ' + (error?.message ?? String(error)));
}

if (previousPolicy) {
  console.log('[lock-prod-bucket] Existing policy (will be removed):');
  console.log(previousPolicy);
}

try {
  await client.send(new DeleteBucketPolicyCommand({ Bucket: bucket }));
  console.log('[lock-prod-bucket] Bucket policy removed — bucket is now private.');
  console.log('[lock-prod-bucket] Verify with: curl -I <one of your media URLs>  (should return 403)');
} catch (error) {
  console.error('[lock-prod-bucket] DeleteBucketPolicy failed: ' + (error?.message ?? String(error)));
  process.exit(1);
}
