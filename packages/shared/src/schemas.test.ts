import { describe, expect, it } from 'vitest';
import {
  ClientWsMessageSchema,
  CreateRoomSchema,
  JoinRoomRequestSchema,
  RequestUploadUrlSchema,
  ROOM_LIMITS,
} from './index.js';

describe('StudyTogether shared schemas', () => {
  it('enforces exact 6-character passcode on join', () => {
    expect(
      JoinRoomRequestSchema.safeParse({ displayName: 'Ajay', passcode: 'A9#kL2' }).success
    ).toBe(true);
    expect(
      JoinRoomRequestSchema.safeParse({ displayName: 'Ajay', passcode: 'short' }).success
    ).toBe(false);
    expect(
      JoinRoomRequestSchema.safeParse({ displayName: 'Ajay', passcode: 'too-long' }).success
    ).toBe(false);
  });

  it('defaults CreateRoomSchema to whiteboard and creator-only edit', () => {
    const parsed = CreateRoomSchema.parse({ title: 'Computer Networks' });
    expect(parsed.defaultCanEdit).toBe(false);
    expect(parsed.startSurface).toBe('whiteboard');
  });

  it('validates WebSocket discriminated union messages', () => {
    expect(
      ClientWsMessageSchema.safeParse({
        type: 'OP_COMMIT',
        opId: '550e8400-e29b-41d4-a716-446655440000',
        docId: 'wb-default',
        docVersion: 1,
        page: 1,
        kind: 'stroke',
        payload: { points: [[0.1, 0.2, 0.5]], color: '#18181B', size: 4 },
      }).success
    ).toBe(true);

    expect(
      ClientWsMessageSchema.safeParse({
        type: 'LAYOUT_UPDATE',
        panelCount: 5, // exceeds MAX_PANELS=4
        panels: [],
      }).success
    ).toBe(false);

    expect(ClientWsMessageSchema.safeParse({ type: 'SLOW_DOWN' }).success).toBe(true);
  });

  it('keeps free-tier room limits consistent and allows up to 10 code/other file slots', () => {
    expect(ROOM_LIMITS.MAX_TOTAL_FILES).toBe(50);
    expect(ROOM_LIMITS.MAX_PDF_SLOTS).toBe(50);
    expect(ROOM_LIMITS.MAX_IMAGE_SLOTS).toBe(40);
    expect(ROOM_LIMITS.MAX_VIDEO_SLOTS).toBe(20);
    expect(ROOM_LIMITS.MAX_OTHER_SLOTS).toBe(30);
    expect(ROOM_LIMITS.MAX_PANELS).toBe(4);
    expect(ROOM_LIMITS.PASSCODE_LENGTH).toBe(6);
    expect(
      RequestUploadUrlSchema.safeParse({
        kind: 'other',
        slotIndex: 10,
        filename: 'solution.py',
        contentType: 'text/x-python',
        sizeBytes: 2048,
      }).success
    ).toBe(true);
  });
});
