/**
 * Edge-native LiveKit Access Token (HS256 JWT) & RoomService Admin Helper using Web Crypto API.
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

async function signHs256Jwt(payload: Record<string, unknown>, apiSecret: string): Promise<string> {
  const header = { alg: 'HS256', typ: 'JWT' };
  const signingInput = `${encodeJsonSegment(header)}.${encodeJsonSegment(payload)}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  const signature = toBase64Url(new Uint8Array(sigBuf));
  return `${signingInput}.${signature}`;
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
  const expSec = nowSec + (params.ttlSeconds ?? 3 * 3600);

  return signHs256Jwt(
    {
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
    },
    params.apiSecret
  );
}

async function callLiveKitRoomService(params: {
  livekitUrl?: string;
  apiKey?: string;
  apiSecret?: string;
  method: 'RemoveParticipant' | 'DeleteRoom';
  roomName: string;
  body: Record<string, unknown>;
}): Promise<void> {
  const rawUrl = params.livekitUrl?.trim();
  const apiKey = params.apiKey?.trim();
  const apiSecret = params.apiSecret?.trim();
  if (!rawUrl || !apiKey || !apiSecret) return;

  const httpBase = rawUrl.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://').replace(/\/+$/, '');
  const nowSec = Math.floor(Date.now() / 1000);
  const adminToken = await signHs256Jwt(
    {
      iss: apiKey,
      nbf: nowSec - 5,
      exp: nowSec + 60,
      video: {
        roomAdmin: true,
        roomCreate: true,
        room: params.roomName,
      },
    },
    apiSecret
  );

  try {
    const res = await fetch(`${httpBase}/twirp/livekit.RoomService/${params.method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params.body),
    });
    try {
      await res.body?.cancel();
    } catch {
      // ignore
    }
  } catch {
    // Best-effort revocation; never block room state transitions
  }
}

export async function removeLiveKitParticipantFromRoom(params: {
  livekitUrl?: string;
  apiKey?: string;
  apiSecret?: string;
  roomId: string;
  identity: string;
}): Promise<void> {
  await Promise.allSettled([
    callLiveKitRoomService({
      ...params,
      method: 'RemoveParticipant',
      roomName: `collab-${params.roomId}`,
      body: { room: `collab-${params.roomId}`, identity: params.identity },
    }),
    callLiveKitRoomService({
      ...params,
      method: 'RemoveParticipant',
      roomName: `collab-${params.roomId}-screen`,
      body: { room: `collab-${params.roomId}-screen`, identity: params.identity },
    }),
  ]);
}

export async function deleteLiveKitRoomsForClass(params: {
  livekitUrl?: string;
  apiKey?: string;
  apiSecret?: string;
  roomId: string;
}): Promise<void> {
  await Promise.allSettled([
    callLiveKitRoomService({
      ...params,
      method: 'DeleteRoom',
      roomName: `collab-${params.roomId}`,
      body: { room: `collab-${params.roomId}` },
    }),
    callLiveKitRoomService({
      ...params,
      method: 'DeleteRoom',
      roomName: `collab-${params.roomId}-screen`,
      body: { room: `collab-${params.roomId}-screen` },
    }),
  ]);
}
