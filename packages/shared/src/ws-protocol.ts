import { z } from 'zod';
import {
  OperationKindSchema,
  PanelConfigSchema,
  ResolutionStatusSchema,
} from './schemas.js';

export const VoiceTargetModeSchema = z.enum([
  'all',
  'staff',
  'editors',
  'creator',
  'selected',
]);
export type VoiceTargetMode = z.infer<typeof VoiceTargetModeSchema>;

export const ClientWsMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ADMIT_PARTICIPANT'),
    participantId: z.string().min(1),
  }),
  z.object({
    type: z.literal('DECLINE_PARTICIPANT'),
    participantId: z.string().min(1),
  }),
  z.object({
    type: z.literal('TOGGLE_EDIT'),
    participantId: z.string().min(1),
    canEdit: z.boolean(),
  }),
  z.object({
    type: z.literal('REMOVE_PARTICIPANT'),
    participantId: z.string().min(1),
    reason: z.string().trim().min(2).max(240),
  }),
  z.object({
    type: z.literal('OP_COMMIT'),
    opId: z.string().uuid(),
    docId: z.string().min(1),
    docVersion: z.number().int().min(1),
    page: z.number().int().min(1),
    kind: OperationKindSchema,
    payload: z.unknown(),
  }),
  z.object({
    type: z.literal('OP_UNDO'),
    docId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('OP_REDO'),
    docId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('OP_MOVE'),
    opId: z.string().min(1),
    dx: z.number().min(-1).max(1),
    dy: z.number().min(-1).max(1),
  }),
  z.object({
    type: z.literal('CURSOR_MOVE'),
    docId: z.string().min(1),
    page: z.number().int().min(1),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    isLaser: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('LIVE_DRAW'),
    docId: z.string().min(1),
    docVersion: z.number().int().min(1),
    page: z.number().int().min(1),
    kind: z.enum(['stroke', 'highlighter', 'rect', 'arrow', 'move', 'clear']),
    payload: z.unknown().optional(),
  }),
  z.object({
    type: z.literal('LAYOUT_UPDATE'),
    panelCount: z.number().int().min(1).max(4),
    panels: z.array(PanelConfigSchema).min(1).max(4),
  }),
  z.object({
    type: z.literal('PRESENTER_NAVIGATE'),
    docId: z.string().min(1),
    page: z.number().int().min(1),
  }),
  z.object({
    type: z.literal('PRESENTER_SCROLL'),
    panelId: z.string().min(1),
    docId: z.string().min(1),
    scrollRatioY: z.number().min(0).max(1),
    scrollRatioX: z.number().min(0).max(1),
    zoom: z.number().min(0.5).max(3).optional(),
  }),
  z.object({
    type: z.literal('VIDEO_SYNC'),
    docId: z.string().min(1),
    isPlaying: z.boolean(),
    currentTime: z.number().min(0),
    playbackRate: z.number().min(0.25).max(4).optional(),
  }),
  z.object({
    type: z.literal('CLOCK_SYNC_PING'),
    t0: z.number(),
  }),
  z.object({
    type: z.literal('SCREEN_SHARE_STATE'),
    active: z.boolean(),
    transport: z.enum(['livekit', 'p2p']).optional(),
  }),
  z.object({
    type: z.literal('REQUEST_SCREEN_SHARE'),
  }),
  z.object({
    type: z.literal('DECIDE_SCREEN_SHARE'),
    participantId: z.string().min(1),
    approve: z.boolean(),
  }),
  z.object({
    type: z.literal('RTC_SIGNAL'),
    targetParticipantId: z.string().min(1),
    signalType: z.enum(['offer', 'answer', 'ice', 'request']),
    payload: z.unknown(),
  }),
  z.object({
    type: z.literal('QUESTION_ADD'),
    clientTempId: z.string().optional(),
    docId: z.string().min(1),
    docVersion: z.number().int().min(1),
    page: z.number().int().min(1),
    anchorX: z.number().min(0).max(1).nullable(),
    anchorY: z.number().min(0).max(1).nullable(),
    videoTimestamp: z.number().min(0).nullable(),
    body: z.string().trim().min(1).max(2000),
    isAnonymous: z.boolean().default(false),
    attachmentR2Key: z.string().max(300).nullable().default(null),
  }),
  z.object({
    type: z.literal('QUESTION_REPLY'),
    questionId: z.string().min(1),
    parentReplyId: z.string().min(1).nullable().optional(),
    body: z.string().trim().min(1).max(2000),
    isAnonymous: z.boolean().default(false),
    attachmentR2Key: z.string().max(300).nullable().default(null),
  }),
  z.object({
    type: z.literal('QUESTION_SUPPORT'),
    questionId: z.string().min(1),
  }),
  z.object({
    type: z.literal('QUESTION_RESOLVE'),
    questionId: z.string().min(1),
    status: ResolutionStatusSchema,
  }),
  z.object({
    type: z.literal('LEAVE_EARLY'),
  }),
  z.object({
    type: z.literal('END_ROOM'),
  }),
  z.object({
    type: z.literal('EXTEND_ROOM'),
  }),
  z.object({
    type: z.literal('PURGE_ROOM_MEDIA'),
  }),
  z.object({
    type: z.literal('SLOW_DOWN'),
  }),
  z.object({
    type: z.literal('SLOW_DOWN_CLEAR'),
  }),
  z.object({
    type: z.literal('REQUEST_EDIT'),
  }),
  z.object({
    type: z.literal('VOICE_QUEUE_JOIN'),
  }),
  z.object({
    type: z.literal('VOICE_QUEUE_LEAVE'),
  }),
  z.object({
    type: z.literal('VOICE_QUEUE_SKIP'),
    participantId: z.string().min(1),
  }),
  z.object({
    type: z.literal('FLAG_QUESTION'),
    questionId: z.string().min(1),
  }),
  z.object({
    type: z.literal('MUTE_QUESTION_AUTHOR'),
    questionId: z.string().min(1),
  }),
  z.object({
    type: z.literal('TOGGLE_AUTO_ADMIT'),
    enabled: z.boolean(),
  }),
  z.object({
    type: z.literal('BOOKMARK_SIGNAL'),
    docId: z.string().min(1),
    page: z.number().int().min(1),
  }),
  z.object({
    type: z.literal('CAPTION_LINE'),
    docId: z.string().min(1),
    page: z.number().int().min(1),
    text: z.string().trim().min(1).max(500),
  }),
  z.object({
    type: z.literal('DELETE_DOCUMENT'),
    docId: z.string().min(1),
  }),
  z.object({
    type: z.literal('DELETE_DOC_DECISION'),
    docId: z.string().min(1),
    requesterId: z.string().min(1),
    requesterName: z.string().min(1),
    approve: z.boolean(),
  }),
  z.object({
    type: z.literal('DOC_CONTENT_SYNC'),
    docId: z.string().min(1),
    isTable: z.boolean(),
    textContent: z.string().max(400_000).optional(),
    tableRows: z.array(z.array(z.string())).max(600).optional(),
    isEditing: z.boolean().optional(),
    showWebPreview: z.boolean().optional(),
    renderMarkdown: z.boolean().optional(),
    showStdin: z.boolean().optional(),
    stdinText: z.string().max(50_000).optional(),
    isRunning: z.boolean().optional(),
    runResult: z
      .object({
        stdout: z.string().max(200_000),
        stderr: z.string().max(200_000),
        durationMs: z.number(),
        runtimeLabel: z.string().max(80).optional(),
      })
      .nullable()
      .optional(),
  }),
  z.object({
    type: z.literal('TIMER_UPDATE'),
    mode: z.enum(['focus', 'break']),
    running: z.boolean(),
    remainingSec: z.number().int().min(0).max(7200),
    durationSec: z.number().int().min(60).max(7200),
  }),
  z.object({
    type: z.literal('POLL_CREATE'),
    question: z.string().trim().min(2).max(300),
    options: z.array(z.string().trim().min(1).max(120)).min(2).max(5),
  }),
  z.object({
    type: z.literal('POLL_VOTE'),
    pollId: z.string().min(1),
    optionIndex: z.number().int().min(0).max(4),
  }),
  z.object({
    type: z.literal('POLL_REVEAL'),
    pollId: z.string().min(1),
    correctIndex: z.number().int().min(0).max(4).nullable().optional(),
  }),
  z.object({
    type: z.literal('POLL_CLOSE'),
    pollId: z.string().min(1),
  }),
  z.object({
    type: z.literal('BOARD_TEMPLATE_SET'),
    template: z.enum(['blank', 'dot', 'grid', 'ruled', 'cornell']),
  }),
  z.object({
    type: z.literal('BOARD_TEMPLATE_DECIDE'),
    template: z.enum(['blank', 'dot', 'grid', 'ruled', 'cornell']),
    requesterId: z.string().min(1),
    approved: z.boolean(),
  }),
  z.object({
    type: z.literal('DOC_COLLAB_MODE_SET'),
    docId: z.string().min(1),
    mode: z.enum(['concurrent', 'turn_taking']),
  }),
  z.object({
    type: z.literal('DOC_TURN_ACTION'),
    docId: z.string().min(1),
    action: z.enum(['start', 'stop', 'force_release']),
  }),
  z.object({
    type: z.literal('LINE_FOCUS'),
    docId: z.string().min(1),
    line: z.number().int().min(0).max(200_000),
  }),
  z.object({
    type: z.literal('VOICE_JOIN'),
    targetMode: VoiceTargetModeSchema.optional(),
    targetIds: z.array(z.string().min(1)).max(20).optional(),
    isMuted: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('VOICE_LEAVE'),
  }),
  z.object({
    type: z.literal('VOICE_STATE_UPDATE'),
    isMuted: z.boolean().optional(),
    isSpeaking: z.boolean().optional(),
    targetMode: VoiceTargetModeSchema.optional(),
    targetIds: z.array(z.string().min(1)).max(20).optional(),
  }),
  z.object({
    type: z.literal('VOICE_SIGNAL'),
    targetParticipantId: z.string().min(1),
    signalType: z.enum(['offer', 'answer', 'ice']),
    payload: z.unknown(),
  }),
  z.object({
    type: z.literal('VOICE_MODERATE'),
    action: z.enum(['mute_peer', 'allow_students_all']),
    targetParticipantId: z.string().min(1).optional(),
    enabled: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('FILE_ACTIVITY'),
    docId: z.string().min(1).max(80),
    page: z.number().int().min(1).default(1),
    isEditing: z.boolean().default(false),
  }),
]);

export type ClientWsMessage = z.infer<typeof ClientWsMessageSchema>;
