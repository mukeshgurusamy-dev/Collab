import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';

export const participants = sqliteTable('participants', {
  id: text('id').primaryKey(),
  displayName: text('display_name').notNull(),
  role: text('role', { enum: ['creator', 'editor', 'viewer'] }).notNull(),
  status: text('status', {
    enum: ['waiting', 'admitted', 'declined', 'removed', 'left'],
  }).notNull(),
  canEdit: integer('can_edit', { mode: 'boolean' }).notNull().default(false),
  removedReason: text('removed_reason'),
  joinedAt: integer('joined_at').notNull(),
  leftSeq: integer('left_seq'),
  leftChunkIndex: integer('left_chunk_index'),
});

export const documents = sqliteTable('documents', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['whiteboard', 'pdf', 'image', 'video', 'other'] }).notNull(),
  slotIndex: integer('slot_index').notNull(),
  version: integer('version').notNull().default(1),
  title: text('title').notNull(),
  r2Key: text('r2_key'),
  pageCount: integer('page_count').notNull().default(1),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdSeq: integer('created_seq').notNull().default(0),
  createdAt: integer('created_at').notNull(),
});

export const operations = sqliteTable('operations', {
  seq: integer('seq').primaryKey({ autoIncrement: true }),
  opId: text('op_id').notNull().unique(),
  authorId: text('author_id').notNull(),
  docId: text('doc_id').notNull(),
  docVersion: integer('doc_version').notNull(),
  page: integer('page').notNull(),
  kind: text('kind').notNull(),
  payloadJson: text('payload_json').notNull(),
  undone: integer('undone', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
});

export const questions = sqliteTable('questions', {
  id: text('id').primaryKey(),
  seq: integer('seq').notNull(),
  authorId: text('author_id').notNull(),
  authorDisplay: text('author_display').notNull(),
  isAnonymous: integer('is_anonymous', { mode: 'boolean' }).notNull().default(false),
  docId: text('doc_id').notNull(),
  docVersion: integer('doc_version').notNull(),
  page: integer('page').notNull(),
  anchorX: real('anchor_x'),
  anchorY: real('anchor_y'),
  videoTimestamp: real('video_timestamp'),
  body: text('body').notNull(),
  attachmentR2Key: text('attachment_r2_key'),
  resolutionStatus: text('resolution_status', {
    enum: ['open', 'understood', 'needs_help', 'wants_example'],
  })
    .notNull()
    .default('open'),
  supporterCount: integer('supporter_count').notNull().default(1),
  createdAt: integer('created_at').notNull(),
});

export const questionReplies = sqliteTable('question_replies', {
  id: text('id').primaryKey(),
  questionId: text('question_id').notNull(),
  parentReplyId: text('parent_reply_id'),
  seq: integer('seq').notNull(),
  authorId: text('author_id').notNull(),
  authorDisplay: text('author_display').notNull(),
  isAnonymous: integer('is_anonymous', { mode: 'boolean' }).notNull().default(false),
  body: text('body').notNull(),
  attachmentR2Key: text('attachment_r2_key'),
  createdAt: integer('created_at').notNull(),
});

export const recordingChunks = sqliteTable('recording_chunks', {
  chunkIndex: integer('chunk_index').primaryKey(),
  r2Key: text('r2_key').notNull(),
  recordedUpToSeq: integer('recorded_up_to_seq').notNull(),
  durationMs: integer('duration_ms').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const replayEvents = sqliteTable('replay_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  seq: integer('seq').notNull(),
  kind: text('kind').notNull(),
  docId: text('doc_id').notNull(),
  page: integer('page').notNull().default(1),
  actorName: text('actor_name').notNull().default(''),
  payloadJson: text('payload_json').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const voiceAudioClips = sqliteTable('voice_audio_clips', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  r2Key: text('r2_key').notNull(),
  recordedUpToSeq: integer('recorded_up_to_seq').notNull().default(0),
  startedAt: integer('started_at').notNull(),
  durationMs: integer('duration_ms').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const captions = sqliteTable('captions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  seq: integer('seq').notNull(),
  docId: text('doc_id').notNull(),
  page: integer('page').notNull(),
  text: text('text').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const questionSupporters = sqliteTable('question_supporters', {
  questionId: text('question_id').notNull(),
  participantId: text('participant_id').notNull(),
});
