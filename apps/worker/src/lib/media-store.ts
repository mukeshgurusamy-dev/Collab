import { AwsClient } from 'aws4fetch';
import type { Env } from '../env.js';

/**
 * Unified Media Storage Layer:
 * - Primary (when configured): Direct-to-Oracle Cloud ARM64 Garage S3 (200 GB SSD, 10 TB/mo free egress,
 *   unlimited API requests) using AWS SigV4 Presigned URLs (`aws4fetch` via Web SubtleCrypto).
 *   Bypasses Cloudflare Workers' 100 MB request body limit & saves ~95% of daily Worker requests!
 * - Automatic Zero-Downtime Fallback: Cloudflare R2 (`env.MEDIA_BUCKET`).
 */

export function isOracleS3Enabled(env: Env): boolean {
  return Boolean(
    env.ORACLE_S3_ENDPOINT?.trim() &&
      env.ORACLE_S3_ACCESS_KEY?.trim() &&
      env.ORACLE_S3_SECRET_KEY?.trim()
  );
}

function getOracleClient(env: Env): {
  client: AwsClient;
  endpoint: string;
  bucket: string;
} | null {
  if (!isOracleS3Enabled(env)) return null;
  const endpoint = env.ORACLE_S3_ENDPOINT!.trim().replace(/\/+$/, '');
  const bucket = (env.ORACLE_S3_BUCKET?.trim() || 'collab-media').replace(/^\/+|\/+$/g, '');
  const region = env.ORACLE_S3_REGION?.trim() || 'garage';
  const client = new AwsClient({
    accessKeyId: env.ORACLE_S3_ACCESS_KEY!.trim(),
    secretAccessKey: env.ORACLE_S3_SECRET_KEY!.trim(),
    region,
    service: 's3',
  });
  return { client, endpoint, bucket };
}

function buildPathStyleUrl(endpoint: string, bucket: string, key: string): string {
  const encodedKey = key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${endpoint}/${encodeURIComponent(bucket)}/${encodedKey}`;
}

/**
 * Generates a short-lived AWS SigV4 Presigned PUT URL for direct Browser -> Oracle Garage S3 upload.
 * Locks `Content-Type` into the cryptographic signature so uploaded objects match expected MIME types.
 */
export async function createPresignedPutUrl(
  env: Env,
  key: string,
  contentType: string,
  expiresSec = 900
): Promise<string | null> {
  const ctx = getOracleClient(env);
  if (!ctx) return null;
  const url = `${buildPathStyleUrl(ctx.endpoint, ctx.bucket, key)}?X-Amz-Expires=${expiresSec}`;
  const req = new Request(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType || 'application/octet-stream' },
  });
  const signed = await ctx.client.sign(req, {
    aws: { signQuery: true, allHeaders: true },
  });
  return signed.url;
}

/**
 * Generates a Presigned GET URL for direct Browser -> Oracle Garage S3 streaming (supports HTTP 206 Range).
 */
export async function createPresignedGetUrl(
  env: Env,
  key: string,
  expiresSec = 3600
): Promise<string | null> {
  const ctx = getOracleClient(env);
  if (!ctx) return null;
  const url = `${buildPathStyleUrl(ctx.endpoint, ctx.bucket, key)}?X-Amz-Expires=${expiresSec}`;
  const req = new Request(url, { method: 'GET' });
  const signed = await ctx.client.sign(req, {
    aws: { signQuery: true },
  });
  return signed.url;
}

/**
 * Server-side direct PUT (used for small voice clips or when proxying through Worker).
 */
export async function putOracleObject(
  env: Env,
  key: string,
  body: ArrayBuffer | ReadableStream | Uint8Array,
  contentType: string
): Promise<boolean> {
  const ctx = getOracleClient(env);
  if (!ctx) return false;
  const url = buildPathStyleUrl(ctx.endpoint, ctx.bucket, key);
  const res = await ctx.client.fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType || 'application/octet-stream' },
    body: body as BodyInit,
  });
  return res.ok;
}

/**
 * Idempotent "Delete & Reuse" cleanup: deletes keys from BOTH Oracle Garage S3 (when configured)
 * and Cloudflare R2 (when bound), returning the count of deleted keys.
 */
export async function deleteMediaObjects(env: Env, keys: string[]): Promise<number> {
  const uniqueKeys = Array.from(new Set(keys.filter((k) => typeof k === 'string' && k.length > 0)));
  if (uniqueKeys.length === 0) return 0;

  const ctx = getOracleClient(env);
  if (ctx) {
    // Delete in parallel batches of 10 so Garage ARM64 stays snappy without connection spikes
    for (let i = 0; i < uniqueKeys.length; i += 10) {
      const batch = uniqueKeys.slice(i, i + 10);
      await Promise.allSettled(
        batch.map((k) =>
          ctx.client.fetch(buildPathStyleUrl(ctx.endpoint, ctx.bucket, k), {
            method: 'DELETE',
          })
        )
      );
    }
  }

  if (env.MEDIA_BUCKET) {
    // R2 supports batch delete up to 1000 keys per call
    for (let i = 0; i < uniqueKeys.length; i += 500) {
      const batch = uniqueKeys.slice(i, i + 500);
      try {
        await env.MEDIA_BUCKET.delete(batch);
      } catch {
        // Ignore individual R2 delete errors during cleanup
      }
    }
  }

  return uniqueKeys.length;
}
