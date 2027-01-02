import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { zValidator } from '@hono/zod-validator';
import { getCookie, setCookie } from 'hono/cookie';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import {
  CreatorLoginSchema,
  CreatorRegisterSchema,
  CreateRoomSchema,
  JoinRoomRequestSchema,
  RegisterDocumentSchema,
  ROOM_LIMITS,
} from '@studytogether/shared';
import { creators, rooms } from './db/d1-schema.js';
import { RoomDO } from './durable/RoomDO.js';
import type { Env } from './env.js';
import {
  generateRoomPasscode,
  hashSecret,
  signJwt,
  verifyJwt,
  verifySecret,
  type CreatorJwtPayload,
  type ParticipantJwtPayload,
} from './lib/crypto.js';
import { createLiveKitAccessToken } from './lib/livekit.js';
import {
  createPresignedPutUrl,
  getOracleObjectStream,
  isOracleS3Enabled,
  isValidRoomMediaKey,
  putOracleObject,
} from './lib/media-store.js';

function getEdgeCache(): Cache | null {
  if (typeof caches === 'undefined') return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

function parseByteRange(
  rangeHeader: string,
  totalSize: number,
  maxWindow?: number
): { ok: true; start: number; end: number } | { ok: false } {
  const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
  if (!match) return { ok: false };
  const rawStart = match[1];
  const rawEnd = match[2];
  if (!rawStart && !rawEnd) return { ok: false };

  let start = 0;
  let end = totalSize - 1;
  if (!rawStart && rawEnd) {
    // RFC 9110 suffix-byte-range-spec: bytes=-500 means last 500 bytes
    const suffixLen = parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { ok: false };
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = parseInt(rawStart, 10);
    if (!Number.isFinite(start) || start < 0 || start >= totalSize) return { ok: false };
    if (rawEnd) {
      const parsedEnd = parseInt(rawEnd, 10);
      if (!Number.isFinite(parsedEnd) || parsedEnd < start) return { ok: false };
      end = Math.min(totalSize - 1, parsedEnd);
    } else if (maxWindow) {
      end = Math.min(totalSize - 1, start + maxWindow - 1);
    }
  }
  if (maxWindow && end - start + 1 > maxWindow) {
    end = Math.min(totalSize - 1, start + maxWindow - 1);
  }
  if (start >= totalSize || end < start) return { ok: false };
  return { ok: true, start, end };
}

async function putBufferToDoMedia(
  stub: DurableObjectStub<RoomDO>,
  r2Key: string,
  contentType: string,
  buf: ArrayBuffer
): Promise<number> {
  const SLICE_SIZE = 2 * 1024 * 1024;
  if (buf.byteLength <= SLICE_SIZE) {
    const res = await stub.putMedia(r2Key, contentType, buf);
    return res.size;
  }
  for (let offset = 0; offset < buf.byteLength; offset += SLICE_SIZE) {
    const slice = buf.slice(offset, Math.min(buf.byteLength, offset + SLICE_SIZE));
    await stub.putMediaPart(r2Key, offset, slice);
  }
  await stub.finalizeMedia(r2Key, contentType, buf.byteLength);
  return buf.byteLength;
}

export { RoomDO };

const app = new Hono<{ Bindings: Env }>();

const ALLOWED_UPLOAD_KINDS = new Set([
  'pdf',
  'image',
  'video',
  'other',
  'attachment',
  'recording_chunk',
]);

function isLocalUrl(url?: string): boolean {
  if (!url) return false;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url);
}

function getJwtSecret(env: Env, requestUrl?: string): string {
  if (env.JWT_SECRET) return env.JWT_SECRET;
  if (
    !isLocalUrl(requestUrl) &&
    env.APP_ORIGIN &&
    !env.APP_ORIGIN.includes('localhost') &&
    !env.APP_ORIGIN.includes('127.0.0.1')
  ) {
    throw new Error('JWT_SECRET must be configured in non-local environments.');
  }
  return 'dev-only-change-in-production-studytogether';
}

function isHttps(url: string): boolean {
  return url.startsWith('https://');
}

// Self-healing D1 bootstrap: guarantees core tables exist even on a fresh local dev DB
let d1SchemaReady = false;
async function ensureD1Schema(db: D1Database): Promise<void> {
  if (d1SchemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS creators (
      id TEXT PRIMARY KEY NOT NULL,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      creator_id TEXT NOT NULL REFERENCES creators(id),
      creator_name TEXT NOT NULL,
      passcode_hash TEXT NOT NULL,
      passcode_salt TEXT NOT NULL,
      default_can_edit INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      retention_expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS storage_quota (
      id TEXT PRIMARY KEY NOT NULL,
      total_bytes INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    )`),
    db.prepare(`INSERT OR IGNORE INTO storage_quota (id, total_bytes, updated_at) VALUES ('global', 0, 0)`),
  ]);
  d1SchemaReady = true;
}

async function verifyRoomParticipant(
  token: string | undefined,
  roomId: string,
  env: Env,
  requestUrl?: string
): Promise<{ ok: true; participant: ParticipantJwtPayload } | { ok: false; res: Response }> {
  if (!token) {
    return {
      ok: false,
      res: new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }
  let participant: ParticipantJwtPayload;
  try {
    participant = await verifyJwt<ParticipantJwtPayload>(
      token,
      getJwtSecret(env, requestUrl),
      'participant'
    );
  } catch {
    return {
      ok: false,
      res: new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }
  if (participant.roomId !== roomId) {
    return {
      ok: false,
      res: new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }
  return { ok: true, participant };
}

function resolveAllowedOrigin(
  origin: string | undefined,
  env: Env,
  requestUrl?: string
): string {
  const configured = (env.APP_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');
  if (!origin) return configured;
  const normalized = origin.replace(/\/+$/, '');
  if (normalized === configured) return origin;
  const isLocalEnv =
    isLocalUrl(requestUrl) ||
    configured.includes('localhost') ||
    configured.includes('127.0.0.1');
  if (
    isLocalEnv &&
    /^http:\/\/(localhost|127\.0\.0\.1):(5173|4173|8787)$/.test(normalized)
  ) {
    return origin;
  }
  return configured;
}

app.use(
  '/api/*',
  cors({
    origin: (origin, c) => resolveAllowedOrigin(origin, c.env, c.req.url),
    credentials: true,
    exposeHeaders: ['Accept-Ranges', 'Content-Range', 'Content-Length', 'Content-Disposition'],
  })
);

app.onError((err, c) => {
  console.error('[collab-worker]', err);
  const message = isLocalUrl(c.req.url)
    ? err instanceof Error
      ? err.message
      : 'Internal Server Error'
    : 'Internal Server Error';
  return c.json({ error: message }, 500);
});

app.use('*', async (c, next) => {
  await next();
  if (c.res.status === 101) return;
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
});

// Per-isolate brute-force rate limiter for FAILED 6-char passcode attempts only
// (never penalizes valid joins from 40+ students sharing a school/campus NAT IP!)
const joinAttempts = new Map<string, { count: number; resetAt: number }>();

function pruneExpiredJoinAttempts(now: number) {
  if (joinAttempts.size < 128) return;
  for (const [k, v] of joinAttempts.entries()) {
    if (v.resetAt <= now) joinAttempts.delete(k);
  }
}

function isJoinRateLimited(key: string): boolean {
  const now = Date.now();
  pruneExpiredJoinAttempts(now);
  const entry = joinAttempts.get(key);
  if (!entry) return false;
  if (entry.resetAt <= now) {
    joinAttempts.delete(key);
    return false;
  }
  return entry.count >= 8;
}

function recordFailedJoinAttempt(key: string) {
  const now = Date.now();
  const entry = joinAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    joinAttempts.set(key, { count: 1, resetAt: now + 60_000 });
    return;
  }
  entry.count += 1;
}

const routes = app
  .get('/api/health', (c) => c.json({ ok: true, service: 'studytogether-worker' }))

  // --- Creator Auth ---
  .post('/api/auth/register', zValidator('json', CreatorRegisterSchema), async (c) => {
    const ip = c.req.header('CF-Connecting-IP') ?? 'local';
    if (isJoinRateLimited(`reg:${ip}`)) {
      return c.json({ error: 'Too many sign-up attempts. Please wait 1 minute.' }, 429);
    }
    const { email, displayName, password } = c.req.valid('json');
    await ensureD1Schema(c.env.DB);
    const db = drizzle(c.env.DB);
    const existing = await db.select().from(creators).where(eq(creators.email, email.toLowerCase()));
    if (existing.length > 0) {
      recordFailedJoinAttempt(`reg:${ip}`);
      return c.json({ error: 'Email already registered' }, 409);
    }

    const id = crypto.randomUUID();
    const { hash, salt } = await hashSecret(password);
    await db.insert(creators).values({
      id,
      email: email.toLowerCase(),
      displayName,
      passwordHash: hash,
      passwordSalt: salt,
      createdAt: Date.now(),
    });

    const token = await signJwt(
      { sub: id, email: email.toLowerCase(), displayName, kind: 'creator' },
      getJwtSecret(c.env, c.req.url)
    );
    setCookie(c, 'st_creator', token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttps(c.req.url),
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });
    return c.json({ creator: { id, email: email.toLowerCase(), displayName } }, 201);
  })

  .post('/api/auth/login', zValidator('json', CreatorLoginSchema), async (c) => {
    const ip = c.req.header('CF-Connecting-IP') ?? 'local';
    const loginKey = `login:${ip}`;
    if (isJoinRateLimited(loginKey)) {
      return c.json({ error: 'Too many failed login attempts. Please wait 1 minute.' }, 429);
    }
    const { email, password } = c.req.valid('json');
    await ensureD1Schema(c.env.DB);
    const db = drizzle(c.env.DB);
    const rows = await db.select().from(creators).where(eq(creators.email, email.toLowerCase()));
    if (rows.length === 0) {
      recordFailedJoinAttempt(loginKey);
      return c.json({ error: 'Invalid credentials' }, 401);
    }
    const creator = rows[0];
    const valid = await verifySecret(password, creator.passwordHash, creator.passwordSalt);
    if (!valid) {
      recordFailedJoinAttempt(loginKey);
      return c.json({ error: 'Invalid credentials' }, 401);
    }

    const token = await signJwt(
      {
        sub: creator.id,
        email: creator.email,
        displayName: creator.displayName,
        kind: 'creator',
      },
      getJwtSecret(c.env, c.req.url)
    );
    setCookie(c, 'st_creator', token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttps(c.req.url),
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });
    return c.json({
      creator: { id: creator.id, email: creator.email, displayName: creator.displayName },
    });
  })

  .post('/api/auth/logout', (c) => {
    setCookie(c, 'st_creator', '', {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttps(c.req.url),
      path: '/',
      maxAge: 0,
    });
    return c.json({ ok: true });
  })

  .get('/api/auth/me', async (c) => {
    const token = getCookie(c, 'st_creator');
    if (!token) return c.json({ creator: null });
    try {
      const payload = await verifyJwt<CreatorJwtPayload>(
        token,
        getJwtSecret(c.env, c.req.url),
        'creator'
      );
      return c.json({
        creator: { id: payload.sub, email: payload.email, displayName: payload.displayName },
      });
    } catch {
      return c.json({ creator: null });
    }
  })

  // --- Rooms ---
  .post('/api/rooms', zValidator('json', CreateRoomSchema), async (c) => {
    const token = getCookie(c, 'st_creator');
    if (!token) return c.json({ error: 'Creator sign-in required' }, 401);

    let creator: CreatorJwtPayload;
    try {
      creator = await verifyJwt<CreatorJwtPayload>(
        token,
        getJwtSecret(c.env, c.req.url),
        'creator'
      );
    } catch {
      return c.json({ error: 'Invalid session' }, 401);
    }

    await ensureD1Schema(c.env.DB);
    const { title, defaultCanEdit } = c.req.valid('json');
    const roomId = crypto.randomUUID().slice(0, 10);
    const passcode = generateRoomPasscode();
    const { hash, salt } = await hashSecret(passcode);
    const now = Date.now();
    const retentionExpiresAt = now + ROOM_LIMITS.RETENTION_DAYS * 86_400_000;

    const db = drizzle(c.env.DB);
    const existingCreator = await db.select({ id: creators.id }).from(creators).where(eq(creators.id, creator.sub));
    if (existingCreator.length === 0) {
      return c.json({ error: 'Session expired. Please sign in again.' }, 401);
    }
    await db.insert(rooms).values({
      id: roomId,
      title,
      creatorId: creator.sub,
      creatorName: creator.displayName,
      passcodeHash: hash,
      passcodeSalt: salt,
      defaultCanEdit,
      status: 'active',
      retentionExpiresAt,
      createdAt: now,
    });

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    await stub.initRoom({
      roomId,
      title,
      creatorId: creator.sub,
      creatorName: creator.displayName,
      defaultCanEdit,
      passcode,
    });

    const participantToken = await signJwt(
      {
        sub: creator.sub,
        roomId,
        displayName: creator.displayName,
        role: 'creator',
        kind: 'participant',
      },
      getJwtSecret(c.env, c.req.url)
    );
    setCookie(c, `st_room_${roomId}`, participantToken, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttps(c.req.url),
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });

    return c.json({ roomId, title, passcode, retentionExpiresAt }, 201);
  })

  .get('/api/rooms/:roomId', async (c) => {
    const roomId = c.req.param('roomId');
    await ensureD1Schema(c.env.DB);
    const db = drizzle(c.env.DB);
    const rows = await db.select().from(rooms).where(eq(rooms.id, roomId));
    if (rows.length === 0) return c.json({ error: 'Room not found' }, 404);
    const r = rows[0];
    return c.json({
      id: r.id,
      title: r.title,
      creatorName: r.creatorName,
      status: r.status,
      retentionExpiresAt: r.retentionExpiresAt,
    });
  })

  .post('/api/rooms/:roomId/join', zValidator('json', JoinRoomRequestSchema), async (c) => {
    const roomId = c.req.param('roomId');
    const ip = c.req.header('CF-Connecting-IP') ?? 'local';
    const rateKey = `${ip}:${roomId}`;
    if (isJoinRateLimited(rateKey)) {
      return c.json({ error: 'Too many failed passcode attempts. Wait 1 minute.' }, 429);
    }

    await ensureD1Schema(c.env.DB);
    const db = drizzle(c.env.DB);
    const rows = await db.select().from(rooms).where(eq(rooms.id, roomId));
    if (rows.length === 0) return c.json({ error: 'Room not found' }, 404);
    const room = rows[0];
    if (room.status === 'ended') {
      return c.json({ error: 'This classroom has already ended.' }, 410);
    }

    const { displayName, passcode } = c.req.valid('json');
    const valid = await verifySecret(passcode, room.passcodeHash, room.passcodeSalt);
    if (!valid) {
      recordFailedJoinAttempt(rateKey);
      return c.json({ error: 'Incorrect 6-character password' }, 401);
    }

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));

    // Reuse existing participant identity if user already has a valid room cookie (preserves role & skips waiting room!)
    const existingCookie = getCookie(c, `st_room_${roomId}`);
    if (existingCookie) {
      try {
        const prev = await verifyJwt<ParticipantJwtPayload>(
          existingCookie,
          getJwtSecret(c.env, c.req.url),
          'participant'
        );
        if (prev.roomId === roomId) {
          const rejoined = await stub.rejoinParticipant(prev.sub);
          if (rejoined.ok) {
            return c.json({ participantId: prev.sub, status: rejoined.status });
          }
        }
      } catch {
        // Invalid/expired cookie — proceed with normal join
      }
    }

    const participantId = crypto.randomUUID();
    const result = await stub.requestJoin({ participantId, displayName });
    if (!result.ok) {
      return c.json({ error: result.error }, 403);
    }

    const token = await signJwt(
      {
        sub: participantId,
        roomId,
        displayName,
        role: result.canEdit ? 'editor' : 'viewer',
        kind: 'participant',
      },
      getJwtSecret(c.env, c.req.url)
    );
    setCookie(c, `st_room_${roomId}`, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttps(c.req.url),
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });

    return c.json({ participantId, status: result.status });
  })

  // --- Seamless Re-Entry (Creator, Editors & Students can return without password or waiting room!) ---
  .post('/api/rooms/:roomId/rejoin', async (c) => {
    const roomId = c.req.param('roomId');
    await ensureD1Schema(c.env.DB);
    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));

    // 1. Check existing participant cookie for this room
    const roomCookie = getCookie(c, `st_room_${roomId}`);
    if (roomCookie) {
      try {
        const prev = await verifyJwt<ParticipantJwtPayload>(
          roomCookie,
          getJwtSecret(c.env, c.req.url),
          'participant'
        );
        if (prev.roomId === roomId) {
          const res = await stub.rejoinParticipant(prev.sub);
          if (res.ok) {
            return c.json({
              ok: true,
              participantId: prev.sub,
              status: res.status,
              role: res.role,
            });
          }
        }
      } catch {
        // Fall through to creator cookie check
      }
    }

    // 2. Check Creator session cookie (allows Creator to return even on another tab/cleared room cookie)
    const creatorCookie = getCookie(c, 'st_creator');
    if (creatorCookie) {
      try {
        const creator = await verifyJwt<CreatorJwtPayload>(
          creatorCookie,
          getJwtSecret(c.env, c.req.url),
          'creator'
        );
        const db = drizzle(c.env.DB);
        const roomRows = await db.select().from(rooms).where(eq(rooms.id, roomId));
        if (roomRows.length > 0 && roomRows[0].creatorId === creator.sub) {
          const res = await stub.rejoinParticipant(creator.sub);
          if (res.ok) {
            const participantToken = await signJwt(
              {
                sub: creator.sub,
                roomId,
                displayName: creator.displayName,
                role: 'creator',
                kind: 'participant',
              },
              getJwtSecret(c.env, c.req.url)
            );
            setCookie(c, `st_room_${roomId}`, participantToken, {
              httpOnly: true,
              sameSite: 'Lax',
              secure: isHttps(c.req.url),
              path: '/',
              maxAge: 60 * 60 * 24 * 7,
            });
            return c.json({
              ok: true,
              participantId: creator.sub,
              status: res.status,
              role: 'creator',
            });
          }
        }
      } catch {
        // ignore invalid creator cookie
      }
    }

    return c.json({ ok: false }, 401);
  })

  .get('/api/rooms/:roomId/status', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;
    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const statusRow = await stub.getParticipantStatus(auth.participant.sub);
    if (!statusRow) return c.json({ error: 'Not found' }, 404);
    return c.json({ status: statusRow.status, role: statusRow.role, canEdit: Boolean(statusRow.can_edit) });
  })

  .post('/api/rooms/:roomId/passcode', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;
    if (auth.participant.role !== 'creator') {
      return c.json({ error: 'Forbidden' }, 403);
    }

    await ensureD1Schema(c.env.DB);
    const db = drizzle(c.env.DB);
    const rows = await db.select().from(rooms).where(eq(rooms.id, roomId));
    if (rows.length === 0) return c.json({ error: 'Room not found' }, 404);
    if (rows[0].creatorId !== auth.participant.sub) {
      return c.json({ error: 'Forbidden' }, 403);
    }

    const passcode = generateRoomPasscode();
    const { hash, salt } = await hashSecret(passcode);
    await db
      .update(rooms)
      .set({ passcodeHash: hash, passcodeSalt: salt })
      .where(eq(rooms.id, roomId));

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    await stub.setPasscode(passcode);

    return c.json({ passcode });
  })

  // --- Direct R2 Media Upload & Download (Authorized) ---
  .put('/api/rooms/:roomId/media', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;
    const participant = auth.participant;

    const kind = c.req.query('kind') ?? 'pdf';
    if (!ALLOWED_UPLOAD_KINDS.has(kind)) {
      return c.json({ error: 'Invalid upload kind' }, 400);
    }
    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const statusRow = await stub.getParticipantStatus(participant.sub);
    if (!statusRow || statusRow.status !== 'admitted') {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const lifecycle = await stub.getRoomLifecycleInfo();
    if (lifecycle.roomStatus === 'ended' || lifecycle.phase === 'purged') {
      return c.json({ error: 'Classroom has ended; uploads are closed.' }, 409);
    }
    if (kind === 'recording_chunk') {
      const canShare = await stub.canParticipantScreenShare(participant.sub);
      if (!canShare) {
        return c.json({ error: 'Screen share permission required' }, 403);
      }
    } else if (kind !== 'attachment' && !statusRow.can_edit) {
      return c.json({ error: 'Editing permission required' }, 403);
    }

    const contentLength = Number(c.req.header('Content-Length') ?? '0');
    const maxFileBytes =
      kind === 'pdf'
        ? ROOM_LIMITS.MAX_PDF_BYTES
        : kind === 'image'
        ? ROOM_LIMITS.MAX_IMAGE_BYTES
        : kind === 'video' || kind === 'recording_chunk'
        ? ROOM_LIMITS.MAX_VIDEO_BYTES
        : ROOM_LIMITS.MAX_OTHER_BYTES;
    if (Number.isFinite(contentLength) && contentLength > maxFileBytes) {
      return c.json(
        { error: `File exceeds ${Math.round(maxFileBytes / (1024 * 1024))} MB limit.` },
        413
      );
    }

    const maxGlobalBytes =
      isOracleS3Enabled(c.env) || Boolean(c.env.MEDIA_BUCKET)
        ? ROOM_LIMITS.MAX_GLOBAL_R2_BYTES
        : 4.5 * 1024 * 1024 * 1024;

    const buf = await c.req.arrayBuffer();
    const actualSize = buf.byteLength;
    if (actualSize > maxFileBytes) {
      return c.json(
        { error: `File exceeds ${Math.round(maxFileBytes / (1024 * 1024))} MB limit.` },
        413
      );
    }

    try {
      const quotaRow = await c.env.DB.prepare(
        "SELECT total_bytes FROM storage_quota WHERE id = 'global'"
      ).first<{ total_bytes: number }>();
      const currentBytes = quotaRow?.total_bytes ?? 0;
      if (currentBytes + actualSize > maxGlobalBytes) {
        return c.json(
          { error: 'Free-tier storage limit reached. Download existing classes first.' },
          507
        );
      }
    } catch {
      // Table may not be migrated yet in isolated test envs
    }

    const filename = c.req.query('filename') ?? 'file';
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const r2Key = `rooms/${roomId}/${kind}/${crypto.randomUUID()}-${safeName}`;
    const contentType = c.req.header('Content-Type') ?? 'application/octet-stream';

    // Ultra-fast path for files <= 15 MB:
    // 1) Warm Cloudflare's local India Edge Cache immediately (~5ms) so same-POP students get instant HITs
    // 2) Mirror to Backblaze B2 in the background via waitUntil() so the uploader gets a ~100ms response instead of waiting 2s for US-East!
    const edgeCachePut = getEdgeCache();
    let written = actualSize;
    if (isOracleS3Enabled(c.env)) {
      if (actualSize <= 15 * 1024 * 1024 && edgeCachePut) {
        try {
          const edgeCacheUrl = new URL(`/edge-media-cache/${encodeURIComponent(r2Key)}`, c.req.url).toString();
          const cacheResp = new Response(buf.slice(0), {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(actualSize),
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'public, max-age=86400, immutable',
            },
          });
          await edgeCachePut.put(new Request(edgeCacheUrl), cacheResp);
        } catch {
          // Non-fatal edge cache warm failure
        }
        c.executionCtx.waitUntil(
          putOracleObject(c.env, r2Key, buf, contentType).then(async (ok) => {
            if (!ok) {
              if (c.env.MEDIA_BUCKET) {
                await c.env.MEDIA_BUCKET.put(r2Key, buf, { httpMetadata: { contentType } }).catch(() => {});
              } else {
                await putBufferToDoMedia(stub, r2Key, contentType, buf).catch(() => {});
              }
            }
          })
        );
      } else {
        const uploadedToS3 = await putOracleObject(c.env, r2Key, buf, contentType);
        if (!uploadedToS3) {
          if (c.env.MEDIA_BUCKET) {
            const putRes = await c.env.MEDIA_BUCKET.put(r2Key, buf, {
              httpMetadata: { contentType },
            });
            written = putRes?.size ?? actualSize;
          } else {
            written = await putBufferToDoMedia(stub, r2Key, contentType, buf);
          }
        }
      }
    } else if (c.env.MEDIA_BUCKET) {
      const putRes = await c.env.MEDIA_BUCKET.put(r2Key, buf, {
        httpMetadata: { contentType },
      });
      written = putRes?.size ?? actualSize;
    } else {
      written = await putBufferToDoMedia(stub, r2Key, contentType, buf);
    }

    await stub.recordMediaBytes(written).catch(() => {});
    try {
      await c.env.DB.prepare(
        "INSERT INTO storage_quota (id, total_bytes, updated_at) VALUES ('global', ?, ?) ON CONFLICT(id) DO UPDATE SET total_bytes = total_bytes + excluded.total_bytes, updated_at = excluded.updated_at"
      )
        .bind(written, Date.now())
        .run();
    } catch {
      // Ignore quota update failure if table missing
    }

    return c.json({ r2Key }, 201);
  })

  // Zero-OOM Chunked Upload endpoint (2 MB slices -> Worker RAM stays < 6 MB even for 150 MB videos!)
  .post('/api/rooms/:roomId/media/chunk', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;

    const kind = c.req.query('kind') ?? 'other';
    if (!ALLOWED_UPLOAD_KINDS.has(kind)) {
      return c.json({ error: 'Unsupported upload kind' }, 400);
    }

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const statusRow = await stub.getParticipantStatus(auth.participant.sub);
    if (!statusRow || statusRow.status !== 'admitted') {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const lifecycle = await stub.getRoomLifecycleInfo();
    if (lifecycle.roomStatus === 'ended' || lifecycle.phase === 'purged') {
      return c.json({ error: 'Classroom has ended; uploads are closed.' }, 409);
    }
    if (kind === 'recording_chunk') {
      const canShare = await stub.canParticipantScreenShare(auth.participant.sub);
      if (!canShare) return c.json({ error: 'Screen share permission required' }, 403);
    } else if (kind !== 'attachment' && !statusRow.can_edit) {
      return c.json({ error: 'Editing permission required to upload files' }, 403);
    }

    const offset = Number(c.req.query('offset') ?? '0');
    const totalSize = Number(c.req.query('totalSize') ?? '0');
    const isLast = c.req.query('isLast') === '1';
    const contentType = c.req.header('Content-Type') ?? 'application/octet-stream';

    if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(totalSize) || totalSize <= 0) {
      return c.json({ error: 'Invalid chunk parameters' }, 400);
    }

    const maxBytes =
      kind === 'pdf'
        ? ROOM_LIMITS.MAX_PDF_BYTES
        : kind === 'image'
        ? ROOM_LIMITS.MAX_IMAGE_BYTES
        : kind === 'video' || kind === 'recording_chunk'
        ? ROOM_LIMITS.MAX_VIDEO_BYTES
        : ROOM_LIMITS.MAX_OTHER_BYTES;
    if (totalSize > maxBytes) {
      return c.json({ error: `File exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit` }, 413);
    }

    let r2Key = c.req.query('key') ?? '';
    if (offset === 0) {
      const maxGlobalBytes =
        isOracleS3Enabled(c.env) || Boolean(c.env.MEDIA_BUCKET)
          ? ROOM_LIMITS.MAX_GLOBAL_R2_BYTES
          : 4.5 * 1024 * 1024 * 1024;
      try {
        const quotaRow = await c.env.DB.prepare(
          "SELECT total_bytes FROM storage_quota WHERE id = 'global'"
        ).first<{ total_bytes: number }>();
        const currentBytes = quotaRow?.total_bytes ?? 0;
        if (currentBytes + totalSize > maxGlobalBytes) {
          return c.json(
            { error: 'Free-tier storage limit reached. Download existing classes first.' },
            507
          );
        }
      } catch {
        // ignore if table absent
      }
      const filename = c.req.query('filename') ?? 'file';
      const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      r2Key = `rooms/${roomId}/${kind}/${crypto.randomUUID()}-${safeName}`;
    } else if (!isValidRoomMediaKey(roomId, r2Key)) {
      return c.json({ error: 'Invalid upload key' }, 400);
    }

    const buf = await c.req.arrayBuffer();
    if (buf.byteLength > 4 * 1024 * 1024) {
      return c.json({ error: 'Chunk too large (max 4 MB per chunk)' }, 413);
    }

    const partRes = await stub.putMediaPart(r2Key, offset, buf);
    if (!partRes.ok) {
      return c.json({ error: partRes.error ?? 'Could not write media chunk' }, 409);
    }

    if (isLast) {
      await stub.finalizeMedia(r2Key, contentType, totalSize);
      await stub.recordMediaBytes(totalSize).catch(() => {});
      try {
        await c.env.DB.prepare(
          "INSERT INTO storage_quota (id, total_bytes, updated_at) VALUES ('global', ?, ?) ON CONFLICT(id) DO UPDATE SET total_bytes = total_bytes + excluded.total_bytes, updated_at = excluded.updated_at"
        )
          .bind(totalSize, Date.now())
          .run();
      } catch {
        // ignore quota failure
      }
    }

    return c.json({ r2Key, offset, written: buf.byteLength, done: isLast }, isLast ? 201 : 200);
  })

  .post(
    '/api/rooms/:roomId/documents',
    zValidator('json', RegisterDocumentSchema),
    async (c) => {
      const roomId = c.req.param('roomId');
      const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
      if (!auth.ok) return auth.res;
      const body = c.req.valid('json');
      if (body.r2Key && !isValidRoomMediaKey(roomId, body.r2Key)) {
        return c.json({ error: 'Invalid document media key' }, 400);
      }
      const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
      const res = await stub.registerDocument({
        participantId: auth.participant.sub,
        ...body,
      });
      if (!res.ok) return c.json({ error: res.error }, 403);
      return c.json(res, 201);
    }
  )

  .post('/api/rooms/:roomId/recording-chunks', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;
    const body = (await c.req.json().catch(() => null)) as {
      chunkIndex?: unknown;
      r2Key?: unknown;
      durationMs?: unknown;
      mimeType?: unknown;
    } | null;
    const rawKey = typeof body?.r2Key === 'string' ? body.r2Key : null;
    if (
      !body ||
      typeof body.chunkIndex !== 'number' ||
      !Number.isInteger(body.chunkIndex) ||
      body.chunkIndex < 0 ||
      !isValidRoomMediaKey(roomId, rawKey)
    ) {
      return c.json({ error: 'Invalid recording chunk payload' }, 400);
    }
    const durationMs =
      typeof body.durationMs === 'number' && Number.isFinite(body.durationMs)
        ? Math.max(200, Math.min(600_000, Math.round(body.durationMs)))
        : 2500;
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.slice(0, 120) : undefined;

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const res = await stub.registerRecordingChunk({
      participantId: auth.participant.sub,
      chunkIndex: body.chunkIndex,
      r2Key: rawKey,
      durationMs,
      mimeType,
    });
    if (!res.ok) return c.json({ error: res.error }, 403);
    return c.json(res, 201);
  })

  // --- Presigned Direct-to-S3/Backblaze B2 Upload (Bypasses 100MB Worker limit & saves ~95% Worker requests!) ---
  .post('/api/rooms/:roomId/media/presign', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;

    if (!isOracleS3Enabled(c.env)) {
      return c.json({ mode: 'proxy' as const });
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      kind?: string;
      filename?: string;
      contentType?: string;
      sizeBytes?: number;
    };
    const kind = body.kind ?? 'other';
    if (!ALLOWED_UPLOAD_KINDS.has(kind)) {
      return c.json({ error: 'Invalid upload kind' }, 400);
    }

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const statusRow = await stub.getParticipantStatus(auth.participant.sub);
    if (!statusRow || statusRow.status !== 'admitted') {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const lifecycle = await stub.getRoomLifecycleInfo();
    if (lifecycle.roomStatus === 'ended' || lifecycle.phase === 'purged') {
      return c.json({ error: 'Classroom has ended; uploads are closed.' }, 409);
    }
    if (kind === 'recording_chunk') {
      const canShare = await stub.canParticipantScreenShare(auth.participant.sub);
      if (!canShare) return c.json({ error: 'Screen share permission required' }, 403);
    } else if (kind !== 'attachment' && !statusRow.can_edit) {
      return c.json({ error: 'Editing permission required' }, 403);
    }

    const sizeBytes =
      typeof body.sizeBytes === 'number' && Number.isFinite(body.sizeBytes) && body.sizeBytes > 0
        ? Math.round(body.sizeBytes)
        : 0;
    const maxFileBytes =
      kind === 'pdf'
        ? ROOM_LIMITS.MAX_PDF_BYTES
        : kind === 'image'
        ? ROOM_LIMITS.MAX_IMAGE_BYTES
        : kind === 'video' || kind === 'recording_chunk'
        ? ROOM_LIMITS.MAX_VIDEO_BYTES
        : ROOM_LIMITS.MAX_OTHER_BYTES;
    if (sizeBytes > maxFileBytes) {
      return c.json(
        { error: `File exceeds ${Math.round(maxFileBytes / (1024 * 1024))} MB limit.` },
        413
      );
    }
    if (sizeBytes > 0) {
      try {
        const quotaRow = await c.env.DB.prepare(
          "SELECT total_bytes FROM storage_quota WHERE id = 'global'"
        ).first<{ total_bytes: number }>();
        const currentBytes = quotaRow?.total_bytes ?? 0;
        if (currentBytes + sizeBytes > ROOM_LIMITS.MAX_GLOBAL_R2_BYTES) {
          return c.json(
            { error: 'Free-tier storage limit reached. Download existing classes first.' },
            507
          );
        }
      } catch {
        // ignore if table absent
      }
    }

    const rawName = (body.filename || 'file.bin').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
    const r2Key = `rooms/${roomId}/${kind}/${crypto.randomUUID()}-${rawName}`;
    const contentType = body.contentType || 'application/octet-stream';
    const uploadUrl = await createPresignedPutUrl(c.env, r2Key, contentType, 900);
    if (!uploadUrl) {
      return c.json({ mode: 'proxy' as const });
    }
    if (sizeBytes > 0) {
      await stub.recordMediaBytes(sizeBytes).catch(() => {});
      try {
        await c.env.DB.prepare(
          "INSERT INTO storage_quota (id, total_bytes, updated_at) VALUES ('global', ?, ?) ON CONFLICT(id) DO UPDATE SET total_bytes = total_bytes + excluded.total_bytes, updated_at = excluded.updated_at"
        )
          .bind(sizeBytes, Date.now())
          .run();
      } catch {
        // ignore
      }
    }
    return c.json({ mode: 'presigned' as const, uploadUrl, r2Key, contentType });
  })

  // --- Creator Immediate "Delete & Reuse" Room Media Wipe ---
  .post('/api/rooms/:roomId/purge-media', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;
    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const res = await stub.purgeRoomMedia(auth.participant.sub);
    if (!res.ok) return c.json({ error: res.error }, 403);
    return c.json(res);
  })

  .get('/api/rooms/:roomId/media', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const statusRow = await stub.getParticipantStatus(auth.participant.sub);
    if (
      !statusRow ||
      (statusRow.status !== 'admitted' &&
        statusRow.status !== 'left' &&
        statusRow.status !== 'removed')
    ) {
      return c.json({ error: 'Forbidden' }, 403);
    }

    const key = c.req.query('key');
    if (!isValidRoomMediaKey(roomId, key)) {
      return c.json({ error: 'Forbidden' }, 403);
    }

    const rangeHeader = c.req.header('Range');
    const headers = new Headers();
    headers.set('Accept-Ranges', 'bytes');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    headers.set('Cache-Control', 'private, max-age=3600');

    const applyDisposition = (ct: string) => {
      const isSafeInline =
        (ct.startsWith('image/') && !ct.includes('svg')) ||
        ct.startsWith('video/') ||
        ct.startsWith('audio/') ||
        ct === 'application/pdf';
      if (!isSafeInline || c.req.query('download') === '1') {
        const filename = (key.split('/').pop() ?? 'file').replace(/^[0-9a-f-]{36}-/i, '');
        headers.set('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
      }
    };

    // Tier 0: Cloudflare Local Edge Cache (serves immutable UUID-keyed files in ~25-70ms right from India POP,
    // avoiding 250-1650ms round-trips to Backblaze B2 us-east-005!)
    const edgeCacheUrl = new URL(`/edge-media-cache/${encodeURIComponent(key)}`, c.req.url).toString();
    const edgeCache = getEdgeCache();
    if (edgeCache) {
      try {
        const cacheReq = rangeHeader
          ? new Request(edgeCacheUrl, { headers: { Range: rangeHeader } })
          : new Request(edgeCacheUrl);
        const cached = await edgeCache.match(cacheReq);
        if (cached) {
          const ct = cached.headers.get('Content-Type') || 'application/octet-stream';
          headers.set('Content-Type', ct);
          applyDisposition(ct);
          const cl = cached.headers.get('Content-Length');
          if (cl) headers.set('Content-Length', cl);
          const cr = cached.headers.get('Content-Range');
          if (cr) headers.set('Content-Range', cr);
          headers.set('X-Collab-Cache', 'HIT');
          return new Response(cached.body, { status: cached.status, headers });
        }
      } catch {
        // Ignore edge cache read errors
      }
    }

    // Tier 1: Same-Origin Zero-Copy Stream Passthrough from Backblaze B2 / S3
    // (0 V8 RAM, full HTTP 206 Range support, $0 Bandwidth Alliance egress, ZERO cross-origin CORS bugs!)
    if (isOracleS3Enabled(c.env)) {
      let s3Res = await getOracleObjectStream(c.env, key, rangeHeader);
      // If a cross-city student hits a different POP <1s after upload while background B2 mirror is finishing, retry once
      if (!s3Res) {
        await new Promise((r) => setTimeout(r, 650));
        s3Res = await getOracleObjectStream(c.env, key, rangeHeader);
      }
      if (s3Res) {
        if (s3Res.status === 416) {
          const cr = s3Res.headers.get('Content-Range');
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: cr ? { 'Content-Range': cr } : undefined,
          });
        }
        const ct = s3Res.headers.get('Content-Type') || 'application/octet-stream';
        headers.set('Content-Type', ct);
        applyDisposition(ct);
        const cl = s3Res.headers.get('Content-Length');
        if (cl) headers.set('Content-Length', cl);
        const cr = s3Res.headers.get('Content-Range');
        if (cr) headers.set('Content-Range', cr);
        const etag = s3Res.headers.get('ETag');
        if (etag) headers.set('ETag', etag);

        // Populate Cloudflare India Edge Cache on full 200 OK responses <= 15 MB so every subsequent read is ~50ms!
        const sizeNum = cl ? Number(cl) : 0;
        if (
          s3Res.status === 200 &&
          sizeNum > 0 &&
          sizeNum <= 15 * 1024 * 1024 &&
          s3Res.body &&
          edgeCache
        ) {
          const [clientStream, cacheStream] = s3Res.body.tee();
          const cacheResp = new Response(cacheStream, {
            status: 200,
            headers: {
              'Content-Type': ct,
              'Content-Length': String(sizeNum),
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'public, max-age=86400, immutable',
            },
          });
          c.executionCtx.waitUntil(edgeCache.put(new Request(edgeCacheUrl), cacheResp));
          return new Response(clientStream, { status: 200, headers });
        }

        return new Response(s3Res.body, { status: s3Res.status, headers });
      }
    }

    // Tier 2: Cloudflare R2 fallback (if bound)
    if (c.env.MEDIA_BUCKET) {
      const head = await c.env.MEDIA_BUCKET.head(key);
      if (head) {
        const totalSize = head.size;
        const ct = head.httpMetadata?.contentType ?? 'application/octet-stream';
        headers.set('Content-Type', ct);
        applyDisposition(ct);

        if (rangeHeader && totalSize > 0) {
          const parsed = parseByteRange(rangeHeader, totalSize, 2 * 1024 * 1024);
          if (!parsed.ok) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { 'Content-Range': `bytes */${totalSize}` },
            });
          }
          const len = parsed.end - parsed.start + 1;
          const obj = await c.env.MEDIA_BUCKET.get(key, {
            range: { offset: parsed.start, length: len },
          });
          if (!obj) return c.json({ error: 'Not found' }, 404);
          headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${totalSize}`);
          headers.set('Content-Length', String(len));
          return new Response(obj.body, { status: 206, headers });
        }

        const obj = await c.env.MEDIA_BUCKET.get(key);
        if (!obj) return c.json({ error: 'Not found' }, 404);
        headers.set('Content-Length', String(totalSize));
        return new Response(obj.body, { status: 200, headers });
      }
    }

    // Tier 3: Zero-Card Durable Object SQLite Streaming + HTTP 206 Partial Content Range Engine
    const meta = await stub.getMediaMeta(key);
    if (!meta) return c.json({ error: 'Not found' }, 404);
    const totalSize = meta.size;
    headers.set('Content-Type', meta.contentType);
    applyDisposition(meta.contentType);

    if (rangeHeader && totalSize > 0) {
      const parsed = parseByteRange(rangeHeader, totalSize, 2 * 1024 * 1024);
      if (!parsed.ok) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${totalSize}` },
        });
      }
      const slice = await stub.getMediaRange(key, parsed.start, parsed.end);
      if (!slice) return c.json({ error: 'Not found' }, 404);
      headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${totalSize}`);
      headers.set('Content-Length', String(slice.byteLength));
      return new Response(slice, { status: 206, headers });
    }

    // Full 200 OK download: stream 512 KB chunks one-by-one (zero OOM even on 150 MB files!)
    headers.set('Content-Length', String(totalSize));
    let nextChunkIdx = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (nextChunkIdx >= meta.chunkCount) {
          controller.close();
          return;
        }
        const chunkBuf = await stub.getMediaChunkSlice(key, nextChunkIdx++);
        if (!chunkBuf) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(chunkBuf));
      },
    });
    return new Response(stream, { status: 200, headers });
  })

  .get('/api/rooms/:roomId/export', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;
    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const snapshot = await stub.getExportSnapshot(auth.participant.sub);
    if (!snapshot) return c.json({ error: 'Export unavailable' }, 403);
    return c.json(snapshot);
  })

  .get('/api/rooms/:roomId/replay', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;
    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const snapshot = await stub.getReplaySnapshot(auth.participant.sub);
    if (!snapshot) return c.json({ error: 'Replay unavailable' }, 403);
    return c.json(snapshot);
  })

  .post('/api/rooms/:roomId/voice-audio', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;
    if (auth.participant.role !== 'creator') {
      return c.json({ error: 'Only the creator can save class audio for replay' }, 403);
    }
    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const statusRow = await stub.getParticipantStatus(auth.participant.sub);
    if (!statusRow || (statusRow.status !== 'admitted' && statusRow.status !== 'left')) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const lifecycle = await stub.getRoomLifecycleInfo();
    if (lifecycle.phase === 'purged') {
      return c.json({ error: 'Classroom media has already been cleared.' }, 409);
    }
    const formData = await c.req.formData();
    const file = formData.get('audio');
    if (!(file instanceof File) || file.size === 0) {
      return c.json({ error: 'Audio clip missing' }, 400);
    }
    if (file.size > ROOM_LIMITS.MAX_VIDEO_BYTES) {
      return c.json({ error: 'Audio clip exceeds limit' }, 413);
    }
    const maxGlobalBytes =
      isOracleS3Enabled(c.env) || Boolean(c.env.MEDIA_BUCKET)
        ? ROOM_LIMITS.MAX_GLOBAL_R2_BYTES
        : 4.5 * 1024 * 1024 * 1024;
    try {
      const quotaRow = await c.env.DB.prepare(
        "SELECT total_bytes FROM storage_quota WHERE id = 'global'"
      ).first<{ total_bytes: number }>();
      const currentBytes = quotaRow?.total_bytes ?? 0;
      if (currentBytes + file.size > maxGlobalBytes) {
        return c.json(
          { error: 'Free-tier storage limit reached. Download existing classes first.' },
          507
        );
      }
    } catch {
      // Table may not be migrated yet in isolated test envs
    }
    const startedAt = Number(formData.get('startedAt') ?? Date.now()) || Date.now();
    const durationMs = Math.max(500, Number(formData.get('durationMs') ?? 1000) || 1000);
    const mime = file.type || 'audio/webm';
    const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
    const r2Key = `rooms/${roomId}/audio/${crypto.randomUUID()}.${ext}`;
    const buf = await file.arrayBuffer();
    let written = buf.byteLength;
    if (isOracleS3Enabled(c.env)) {
      const ok = await putOracleObject(c.env, r2Key, buf, mime);
      if (!ok) {
        if (c.env.MEDIA_BUCKET) {
          const putRes = await c.env.MEDIA_BUCKET.put(r2Key, buf, {
            httpMetadata: { contentType: mime },
          });
          written = putRes?.size ?? buf.byteLength;
        } else {
          written = await putBufferToDoMedia(stub, r2Key, mime, buf);
        }
      }
    } else if (c.env.MEDIA_BUCKET) {
      const putRes = await c.env.MEDIA_BUCKET.put(r2Key, buf, {
        httpMetadata: { contentType: mime },
      });
      written = putRes?.size ?? buf.byteLength;
    } else {
      written = await putBufferToDoMedia(stub, r2Key, mime, buf);
    }
    await stub.recordMediaBytes(written).catch(() => {});
    try {
      await c.env.DB.prepare(
        "INSERT INTO storage_quota (id, total_bytes, updated_at) VALUES ('global', ?, ?) ON CONFLICT(id) DO UPDATE SET total_bytes = total_bytes + excluded.total_bytes, updated_at = excluded.updated_at"
      )
        .bind(written, Date.now())
        .run();
    } catch {
      // Ignore quota update failure if table missing
    }
    await stub.registerVoiceAudioClip({ r2Key, startedAt, durationMs });
    return c.json({ ok: true, r2Key });
  })

  // --- Voice & Screen Share SFU Token (Open-Source LiveKit SFU primary, with resilient P2P WebRTC fallback) ---
  .post('/api/rooms/:roomId/voice-token', async (c) => {
    const roomId = c.req.param('roomId');
    const auth = await verifyRoomParticipant(getCookie(c, `st_room_${roomId}`), roomId, c.env, c.req.url);
    if (!auth.ok) return auth.res;

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const statusRow = await stub.getParticipantStatus(auth.participant.sub);
    if (!statusRow || statusRow.status !== 'admitted') {
      return c.json({ error: 'Forbidden' }, 403);
    }

    const scope = c.req.query('scope') === 'screen' ? 'screen' : 'voice';
    const lkUrl = c.env.LIVEKIT_URL?.trim();
    const lkKey = c.env.LIVEKIT_API_KEY?.trim();
    const lkSecret = c.env.LIVEKIT_API_SECRET?.trim();
    if (!lkUrl || !lkKey || !lkSecret) {
      return c.json({ mode: 'p2p' as const });
    }

    // Separate LiveKit rooms for Voice vs Screen Share so one participant joining both
    // never triggers a DUPLICATE_IDENTITY kick, and only the Creator can publish screen tracks!
    const roomName = scope === 'screen' ? `collab-${roomId}-screen` : `collab-${roomId}`;
    const canPublish =
      scope === 'screen'
        ? await stub.canParticipantScreenShare(auth.participant.sub)
        : true;

    const token = await createLiveKitAccessToken({
      apiKey: lkKey,
      apiSecret: lkSecret,
      roomName,
      identity: auth.participant.sub,
      name: statusRow.display_name || auth.participant.displayName,
      metadata: JSON.stringify({ role: statusRow.role }),
      canPublish,
      canSubscribe: true,
      canPublishSources:
        scope === 'screen' ? ['screen_share', 'screen_share_audio'] : ['microphone'],
    });

    return c.json({
      mode: 'livekit' as const,
      url: lkUrl,
      roomName,
      token,
    });
  })

  // --- WebSocket Upgrade ---
  .get('/ws/rooms/:roomId', async (c) => {
    const roomId = c.req.param('roomId');
    const token = getCookie(c, `st_room_${roomId}`);
    if (!token) return c.text('Unauthorized', 401);

    let participant: ParticipantJwtPayload;
    try {
      participant = await verifyJwt<ParticipantJwtPayload>(
        token,
        getJwtSecret(c.env, c.req.url),
        'participant'
      );
    } catch {
      return c.text('Unauthorized', 401);
    }
    if (participant.roomId !== roomId) return c.text('Forbidden', 403);

    const stub = c.env.ROOM_DO.get(c.env.ROOM_DO.idFromName(roomId));
    const wsUrl = new URL(c.req.url);
    wsUrl.searchParams.set('participantId', participant.sub);
    wsUrl.searchParams.set('displayName', participant.displayName);
    return stub.fetch(new Request(wsUrl.toString(), c.req.raw));
  });

async function purgeExpiredRooms(env: Env): Promise<void> {
  const now = Date.now();
  let expiredRows: Array<{ id: string }> = [];
  try {
    const res = await env.DB.prepare(
      'SELECT id FROM rooms WHERE retention_expires_at <= ? LIMIT 25'
    )
      .bind(now)
      .all<{ id: string }>();
    expiredRows = res.results ?? [];
  } catch {
    return;
  }

  for (const room of expiredRows) {
    try {
      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(room.id));
      await stub.purgeRoomMedia();
    } catch {
      // Ignore if DO already evicted
    }

    if (env.MEDIA_BUCKET) {
      let cursor: string | undefined;
      do {
        const listed = await env.MEDIA_BUCKET.list({
          prefix: `rooms/${room.id}/`,
          cursor,
        });
        if (listed.objects.length > 0) {
          await env.MEDIA_BUCKET.delete(listed.objects.map((o) => o.key));
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
    }

    await env.DB.prepare('DELETE FROM rooms WHERE id = ?').bind(room.id).run();
  }
}

export type AppType = typeof routes;
export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(purgeExpiredRooms(env));
  },
};
