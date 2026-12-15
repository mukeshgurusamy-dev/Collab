import { describe, expect, it } from 'vitest';
import {
  generateRoomPasscode,
  hashSecret,
  signJwt,
  verifyJwt,
  verifySecret,
  type CreatorJwtPayload,
} from './crypto.js';

describe('Worker crypto & passcode helpers', () => {
  it('generates 6-character passcodes containing upper, lower, digit, and symbol', () => {
    for (let i = 0; i < 20; i++) {
      const code = generateRoomPasscode();
      expect(code).toHaveLength(6);
      expect(/[A-Z]/.test(code)).toBe(true);
      expect(/[a-z]/.test(code)).toBe(true);
      expect(/[0-9]/.test(code)).toBe(true);
      expect(/[!@#$%&*?]/.test(code)).toBe(true);
    }
  });

  it('hashes and verifies secrets with PBKDF2', async () => {
    const { hash, salt } = await hashSecret('A9#kL2');
    expect(await verifySecret('A9#kL2', hash, salt)).toBe(true);
    expect(await verifySecret('a9#kL2', hash, salt)).toBe(false); // case-sensitive
  });

  it('signs and verifies HS256 JWT tokens and rejects cross-kind confusion', async () => {
    const secret = 'test-secret-key-at-least-32-chars-long';
    const token = await signJwt(
      { sub: 'u1', email: 'm@example.com', displayName: 'Mukesh', kind: 'creator' },
      secret
    );
    const decoded = await verifyJwt<CreatorJwtPayload>(token, secret, 'creator');
    expect(decoded.sub).toBe('u1');
    expect(decoded.displayName).toBe('Mukesh');
    await expect(verifyJwt(token, secret, 'participant')).rejects.toThrow(/Invalid JWT kind/);
  });
});
