import { AwsClient } from 'aws4fetch';
import type { Env } from '../env.js';

/**
 * Unified Media Storage Layer:
 * - Primary (when configured): S3-Compatible Object Storage (Backblaze B2 / Oracle Garage S3 / R2 S3)
 *   using AWS SigV4 (`aws4fetch` via Web SubtleCrypto).
 *   - Uploads: Direct Browser -> S3 Presigned PUT (0 Worker RAM, bypasses 100 MB Worker body limit)
 *     plus Worker write-through fallback (`putOracleObject`).
 *   - Reads: Zero-copy Same-Origin Worker ReadableStream passthrough (`getOracleObjectStream`) with
 *     HTTP 206 Range forwarding & automatic fallback to R2 / RoomDO SQLite (eliminates cross-origin
 *     302 CORS failures with `credentials: 'include'`, PDF.js range errors, canvas tainting & download nav!).
 * - Automatic Zero-Downtime Fallback: Cloudflare R2 (`env.MEDIA_BUCKET`) -> RoomDO SQLite.
 */

export function isValidRoomMediaKey(roomId: string, key: string | null | undefined): key is string {
  if (typeof key !== 'string' || key.length === 0 || key.length > 320) return false;
  if (key.includes('..') || key.includes('\\')) return false;
  return key.startsWith(`rooms/${roomId}/`);
}

export function isOracleS3Enabled(env: Env): boolean {
  return Boolean(
    env.ORACLE_S3_ENDPOINT?.trim() &&
      env.ORACLE_S3_ACCESS_KEY?.trim() &&
      env.ORACLE_S3_SECRET_KEY?.trim()
  );
}

function normalizeEndpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

function getOracleClient(env: Env): {
  client: AwsClient;
  endpoint: string;
  bucket: string;
} | null {
  if (!isOracleS3Enabled(env)) return null;
  const endpoint = normalizeEndpoint(env.ORACLE_S3_ENDPOINT!);
  const bucket = (env.ORACLE_S3_BUCKET?.trim() || 'collab-media').replace(/^\/+|\/+$/g, '');

  let host = '';
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return null;
  }

  const explicitRegion = env.ORACLE_S3_REGION?.trim();
  const isKnownS3Host =
    host.includes('.backblazeb2.com') ||
    host.includes('.amazonaws.com') ||
    host.includes('.r2.cloudflarestorage.com');
  const region = explicitRegion || (isKnownS3Host ? undefined : 'garage');

  const client = new AwsClient({
    accessKeyId: env.ORACLE_S3_ACCESS_KEY!.trim(),
    secretAccessKey: env.ORACLE_S3_SECRET_KEY!.trim(),
    ...(region ? { region } : {}),
    service: 's3',
    retries: 2,
  });
  return { client, endpoint, bucket };
}

function buildPathStyleUrl(endpoint: string, bucket: string, key: string): string {
  const encodedKey = key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  // Avoid duplicating /bucket if endpoint already ends with /bucket
  if (endpoint.endsWith(`/${bucket}`)) {
    return `${endpoint}/${encodedKey}`;
  }
  return `${endpoint}/${encodeURIComponent(bucket)}/${encodedKey}`;
}

/**
 * Generates a short-lived AWS SigV4 Presigned PUT URL for direct Browser -> S3/B2 upload.
 * Signs only `host` (`signQuery: true` without `allHeaders: true`) so browser `Content-Type`
 * normalization (e.g. codec parameters) never causes `403 SignatureDoesNotMatch`.
 */
export async function createPresignedPutUrl(
  env: Env,
  key: string,
  _contentType?: string,
  expiresSec = 900
): Promise<string | null> {
  const ctx = getOracleClient(env);
  if (!ctx) return null;
  const url = `${buildPathStyleUrl(ctx.endpoint, ctx.bucket, key)}?X-Amz-Expires=${expiresSec}`;
  const req = new Request(url, { method: 'PUT' });
  const signed = await ctx.client.sign(req, {
    aws: { signQuery: true },
  });
  return signed.url;
}

/**
 * Generates a Presigned GET URL for S3/B2 (supports HTTP 206 Range and optional attachment disposition).
 */
export async function createPresignedGetUrl(
  env: Env,
  key: string,
  expiresSec = 3600,
  downloadFilename?: string
): Promise<string | null> {
  const ctx = getOracleClient(env);
  if (!ctx) return null;
  const params = new URLSearchParams({ 'X-Amz-Expires': String(expiresSec) });
  if (downloadFilename) {
    params.set(
      'response-content-disposition',
      `attachment; filename="${downloadFilename.replace(/"/g, '')}"`
    );
  }
  const url = `${buildPathStyleUrl(ctx.endpoint, ctx.bucket, key)}?${params.toString()}`;
  const req = new Request(url, { method: 'GET' });
  const signed = await ctx.client.sign(req, {
    aws: { signQuery: true },
  });
  return signed.url;
}

/**
 * Zero-copy Same-Origin Streaming GET from S3/Backblaze B2 with full HTTP 206 Range forwarding.
 * Returns the upstream Response when 200/206, or null on 404/error so caller can fall back to R2/DO.
 */
export async function getOracleObjectStream(
  env: Env,
  key: string,
  rangeHeader?: string | null
): Promise<Response | null> {
  const ctx = getOracleClient(env);
  if (!ctx) return null;
  const url = buildPathStyleUrl(ctx.endpoint, ctx.bucket, key);
  const headers: Record<string, string> = {};
  if (rangeHeader) {
    headers['Range'] = rangeHeader;
  }
  try {
    const res = await ctx.client.fetch(url, { method: 'GET', headers });
    if (res.status === 200 || res.status === 206 || res.status === 416) {
      return res;
    }
    // Consume/cancel body on 404/error so Workers don't leak sockets
    try {
      await res.body?.cancel();
    } catch {
      // ignore
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Server-side direct PUT to S3/Backblaze B2 with explicit Content-Length & UNSIGNED-PAYLOAD.
 */
export async function putOracleObject(
  env: Env,
  key: string,
  body: ArrayBuffer | Uint8Array,
  contentType: string
): Promise<boolean> {
  const ctx = getOracleClient(env);
  if (!ctx) return false;
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  const url = buildPathStyleUrl(ctx.endpoint, ctx.bucket, key);
  try {
    const res = await ctx.client.fetch(url, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType || 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
        'x-amz-content-sha256': 'UNSIGNED-PAYLOAD',
      },
      body: bytes as unknown as BodyInit,
    });
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Idempotent "Delete & Reuse" cleanup: deletes keys from BOTH S3/Backblaze B2 (when configured)
 * and Cloudflare R2 (when bound), returning the count of deleted keys.
 */
export async function deleteMediaObjects(env: Env, keys: string[]): Promise<number> {
  const uniqueKeys = Array.from(new Set(keys.filter((k) => typeof k === 'string' && k.length > 0)));
  if (uniqueKeys.length === 0) return 0;

  const ctx = getOracleClient(env);
  if (ctx) {
    for (let i = 0; i < uniqueKeys.length; i += 10) {
      const batch = uniqueKeys.slice(i, i + 10);
      await Promise.allSettled(
        batch.map(async (key) => {
          const url = buildPathStyleUrl(ctx.endpoint, ctx.bucket, key);
          const res = await ctx.client.fetch(url, { method: 'DELETE' });
          try {
            await res.body?.cancel();
          } catch {
            // ignore
          }
        })
      );
    }
  }

  if (env.MEDIA_BUCKET) {
    for (let i = 0; i < uniqueKeys.length; i += 500) {
      try {
        await env.MEDIA_BUCKET.delete(uniqueKeys.slice(i, i + 500));
      } catch {
        // Ignore individual R2 cleanup errors so purge stays idempotent
      }
    }
  }

  return uniqueKeys.length;
}
