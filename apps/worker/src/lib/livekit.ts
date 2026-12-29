/**
 * Edge-native LiveKit Access Token (HS256 JWT) generator using Web Crypto API.
 * Zero Node.js dependencies — runs in <1ms on Cloudflare Workers.
 * Spec: https://docs.livekit.io/home/get-started/authentication/
 */

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function encodeJsonSegment(obj: unknown): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
}

export async function createLiveKitAccessToken(params: {
  apiKey: string;
  apiSecret: string;
  roomName: string;
  identity: string;
  name: string;
  metadata?: string;
  canPublish?: boolean;
  canSubscribe?: boolean;
  canPublishSources?: string[];
  ttlSeconds?: number;
}): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + (params.ttlSeconds ?? 6 * 3600);

  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: params.apiKey,
    sub: params.identity,
    name: params.name,
    nbf: nowSec - 5,
    exp: expSec,
    jti: `${params.identity}-${nowSec}-${crypto.randomUUID().slice(0, 8)}`,
    ...(params.metadata ? { metadata: params.metadata } : {}),
    video: {
      roomJoin: true,
      room: params.roomName,
      canPublish: params.canPublish ?? true,
      canSubscribe: params.canSubscribe ?? true,
      ...(params.canPublishSources ? { canPublishSources: params.canPublishSources } : {}),
      canPublishData: false,
      canUpdateOwnMetadata: true,
    },
  };

  const signingInput = `${encodeJsonSegment(header)}.${encodeJsonSegment(payload)}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(params.apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  const signature = toBase64Url(new Uint8Array(sigBuf));
  return `${signingInput}.${signature}`;
}
