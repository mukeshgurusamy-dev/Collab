import { SignJWT, jwtVerify } from 'jose';
import { PASSCODE_CHARSET, ROOM_LIMITS } from '@studytogether/shared';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashSecret(secret: string, saltHex?: string): Promise<{ hash: string; salt: string }> {
  const encoder = new TextEncoder();
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  return {
    hash: toHex(new Uint8Array(bits)),
    salt: toHex(salt),
  };
}

export async function verifySecret(secret: string, expectedHash: string, saltHex: string): Promise<boolean> {
  const { hash } = await hashSecret(secret, saltHex);
  return timingSafeEqual(hash, expectedHash);
}

/**
 * Generates a 6-character case-sensitive passcode containing uppercase,
 * lowercase, digits, and symbols using rejection-free CSPRNG indexing.
 */
export function generateRoomPasscode(): string {
  const sets = [
    PASSCODE_CHARSET.UPPER,
    PASSCODE_CHARSET.LOWER,
    PASSCODE_CHARSET.DIGITS,
    PASSCODE_CHARSET.SYMBOLS,
  ];
  const allChars = sets.join('');
  const chars: string[] = [];

  for (const set of sets) {
    const rand = crypto.getRandomValues(new Uint32Array(1))[0];
    chars.push(set[rand % set.length]);
  }
  while (chars.length < ROOM_LIMITS.PASSCODE_LENGTH) {
    const rand = crypto.getRandomValues(new Uint32Array(1))[0];
    chars.push(allChars[rand % allChars.length]);
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export interface CreatorJwtPayload {
  sub: string;
  email: string;
  displayName: string;
  kind: 'creator';
}

export interface ParticipantJwtPayload {
  sub: string;
  roomId: string;
  displayName: string;
  role: 'creator' | 'editor' | 'viewer';
  kind: 'participant';
}

export async function signJwt(
  payload: CreatorJwtPayload | ParticipantJwtPayload,
  secret: string,
  expiresIn = '7d'
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key);
}

export async function verifyJwt<T>(
  token: string,
  secret: string,
  expectedKind?: 'creator' | 'participant'
): Promise<T> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new Error('Invalid JWT subject');
  }
  if (expectedKind && payload.kind !== expectedKind) {
    throw new Error(`Invalid JWT kind: expected ${expectedKind}`);
  }
  return payload as unknown as T;
}
