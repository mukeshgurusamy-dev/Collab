import { z } from 'zod';
import { ROOM_LIMITS } from './limits.js';

export const CreatorRegisterSchema = z.object({
  email: z.string().email().max(254),
  displayName: z.string().trim().min(2).max(48),
  password: z.string().min(8).max(128),
});

export const CreatorLoginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
});

export const CreateRoomSchema = z.object({
  title: z.string().trim().min(2).max(120),
  defaultCanEdit: z.boolean().default(false),
  startSurface: z.enum(['whiteboard', 'pdf']).default('whiteboard'),
});

export const JoinRoomRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(48),
  passcode: z.string().length(ROOM_LIMITS.PASSCODE_LENGTH),
});

export const DocumentKindSchema = z.enum(['whiteboard', 'pdf', 'image', 'video', 'other']);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;

export const ParticipantRoleSchema = z.enum(['creator', 'editor', 'viewer']);
export type ParticipantRole = z.infer<typeof ParticipantRoleSchema>;

export const ParticipantStatusSchema = z.enum([
  'waiting',
  'admitted',
  'declined',
  'removed',
  'left',
]);
export type ParticipantStatus = z.infer<typeof ParticipantStatusSchema>;

export const ResolutionStatusSchema = z.enum([
  'open',
  'understood',
  'needs_help',
  'wants_example',
]);
export type ResolutionStatus = z.infer<typeof ResolutionStatusSchema>;

export const OperationKindSchema = z.enum([
  'stroke',
  'highlighter',
  'text',
  'shape',
  'erase',
  'move',
  'edit_text',
  'edit_style',
]);
export type OperationKind = z.infer<typeof OperationKindSchema>;

export const StrokePayloadSchema = z.object({
  points: z.array(z.tuple([z.number(), z.number(), z.number()])).min(1).max(8000),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  size: z.number().min(1).max(64),
});

export const TextPayloadSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  text: z.string().min(1).max(2000),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  fontSize: z.number().min(8).max(96),
});

export const ShapePayloadSchema = z.object({
  shape: z.enum(['rect', 'circle', 'arrow', 'line']),
  x1: z.number().min(0).max(1),
  y1: z.number().min(0).max(1),
  x2: z.number().min(0).max(1),
  y2: z.number().min(0).max(1),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  size: z.number().min(1).max(32),
});

export const ErasePayloadSchema = z.object({
  targetOpIds: z.array(z.string().uuid()).min(1).max(200),
});

export const PanelConfigSchema = z.object({
  panelId: z.string().min(1).max(16),
  docId: z.string().min(1),
  page: z.number().int().min(1).default(1),
  videoTime: z.number().min(0).default(0),
  isPlaying: z.boolean().default(false),
});
export type PanelConfig = z.infer<typeof PanelConfigSchema>;

export const RequestUploadUrlSchema = z.object({
  kind: z.enum(['pdf', 'image', 'video', 'other', 'attachment', 'recording_chunk']),
  slotIndex: z.number().int().min(1).max(ROOM_LIMITS.MAX_TOTAL_FILES).optional(),
  filename: z.string().trim().min(1).max(180),
  contentType: z.string().min(1).max(120),
  sizeBytes: z.number().int().positive(),
});

export const RegisterDocumentSchema = z.object({
  kind: z.enum(['pdf', 'image', 'video', 'other']),
  slotIndex: z.number().int().min(1).max(ROOM_LIMITS.MAX_TOTAL_FILES),
  title: z.string().trim().min(1).max(180),
  r2Key: z.string().min(1).max(300),
  pageCount: z.number().int().min(1).max(2000).default(1),
});
