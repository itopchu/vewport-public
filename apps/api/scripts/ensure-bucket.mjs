#!/usr/bin/env node
/** Explicit local S3 bootstrap; external providers own their bucket policies. */
import { CreateBucketCommand, DeleteBucketPolicyCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { config as loadEnv } from 'dotenv';
import { resolve } from 'node:path';
import { s3PathStyle } from './s3-path-style.mjs';

// Compose injects a complete environment. Local predev can still load .env;
// complete injected configurations never consult an account's environment file.
if (!['STORAGE_BUCKET', 'STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY'].every(key => process.env[key])) {
  loadEnv({ path: resolve(process.cwd(), '.env'), quiet: true });
  loadEnv({ path: resolve(process.cwd(), '..', '..', '.env'), quiet: true });
}
const log = message => process.stdout.write('[ensure-bucket] ' + message + '\n');
let client;
try {
  const driver = process.env.STORAGE_DRIVER ?? 'minio';
  const rawAuto = process.env.STORAGE_AUTO_CREATE_BUCKET;
  if (rawAuto !== undefined && rawAuto !== '' && rawAuto !== 'true' && rawAuto !== 'false') throw new Error('Invalid bucket bootstrap flag');
  const autoCreate = rawAuto === undefined || rawAuto === '' ? driver === 'minio' : rawAuto === 'true';
  if (!autoCreate) {
    log('Bootstrap disabled; bucket provisioning and policy remain with the operator.');
  } else {
    const endpoint = process.env.STORAGE_ENDPOINT, bucket = process.env.STORAGE_BUCKET;
    const accessKeyId = process.env.STORAGE_ACCESS_KEY, secretAccessKey = process.env.STORAGE_SECRET_KEY;
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) throw new Error('Incomplete local storage configuration');
    const timeout = Number(process.env.STORAGE_BOOTSTRAP_TIMEOUT_MS ?? 5000);
    if (!Number.isInteger(timeout) || timeout < 100 || timeout > 30000) throw new Error('Invalid storage bootstrap timeout');
    client = new S3Client({ region: process.env.STORAGE_REGION ?? 'us-east-1', endpoint,
      forcePathStyle: s3PathStyle(process.env.STORAGE_FORCE_PATH_STYLE, driver === 'minio'),
      credentials: { accessKeyId, secretAccessKey }, maxAttempts: 1,
      requestHandler: { connectionTimeout: timeout, requestTimeout: timeout, throwOnRequestTimeout: true } });
    const send = command => client.send(command, { abortSignal: AbortSignal.timeout(timeout) });
    try {
      await send(new HeadBucketCommand({ Bucket: bucket }));
    } catch (error) {
      const missing = error?.$metadata?.httpStatusCode === 404 || error?.name === 'NotFound' || error?.name === 'NoSuchBucket';
      if (!missing) throw new Error('Local bucket unavailable');
      try { await send(new CreateBucketCommand({ Bucket: bucket })); }
      catch (createError) {
        // Another boot process may have created this same owned bucket.
        if (createError?.name !== 'BucketAlreadyOwnedByYou') throw new Error('Local bucket creation failed');
      }
    }
    // Only explicit local bootstrap may clear a legacy public-read policy.
    // No provider exception is swallowed: a privacy failure fails predev.
    try { await send(new DeleteBucketPolicyCommand({ Bucket: bucket })); }
    catch (error) {
      if (error?.name !== 'NoSuchBucketPolicy' && error?.Code !== 'NoSuchBucketPolicy') throw new Error('Local bucket privacy could not be enforced');
    }
    log('Local bucket is available and its anonymous-read policy is cleared.');
  }
} catch (error) {
  // Do not echo provider responses, endpoint URLs, credentials or object keys.
  const message = 'Local storage bootstrap failed; check the local settings and private origin readiness.';
  process.stderr.write('[ensure-bucket] ' + message + '\n');
  process.exitCode = 1;
} finally {
  client?.destroy();
}
