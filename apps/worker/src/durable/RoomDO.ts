import { DurableObject } from 'cloudflare:workers';
import {
  ClientWsMessageSchema,
  ROOM_LIMITS,
  type PanelConfig,
  type VoiceTargetMode,
} from '@studytogether/shared';
import type { Env } from '../env.js';
import { deleteMediaObjects, isValidRoomMediaKey } from '../lib/media-store.js';
import {
  deleteLiveKitRoomsForClass,
  removeLiveKitParticipantFromRoom,
} from '../lib/livekit.js';

const WARN_AFTER_MS = 170 * 60 * 1000; // 2h 50m (10-minute warning before 3h auto-end)
const AUTO_END_AFTER_MS = 180 * 60 * 1000; // 3h 00m
const EXTEND_BY_MS = 60 * 60 * 1000; // +1 hour when Creator clicks "Extend +1 hr"
const DOWNLOAD_WINDOW_MS = 20 * 60 * 1000; // Exact 20-minute post-class Download Window

export interface RoomLifecycleState {
  phase: 'active' | 'warned' | 'ended' | 'purged';
  warnAt: number;
  autoEndAt: number;
  endedAt: number | null;
  mediaExpiresAt: number | null;
  mediaPurgedAt: number | null;
  extendedCount: number;
}

interface WsAttachment {
  participantId: string;
  displayName: string;
  role: 'creator' | 'editor' | 'viewer';
}

interface StoredPoll {
  id: string;
  question: string;
  options: string[];
  votes: Record<string, number>;
  revealed: boolean;
  correctIndex: number | null;
  closed: boolean;
  createdAt: number;
}

export class RoomDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private slowDownSet = new Set<string>();
  private speakingQueue: Array<{ participantId: string; displayName: string; skipped: boolean }> = [];
  private questionCooldowns = new Map<string, number>();
  private mutedSenders = new Set<string>();
  private questionFlags = new Map<string, Set<string>>();
  private bookmarkHeat = new Map<string, Set<string>>();
  private presenterDocCache: { docId: string; page: number } | null = null;
  private voiceAllowStudentsAll = true;
  private fileActivityMap = new Map<
    string,
    {
      participantId: string;
      displayName: string;
      role: 'creator' | 'editor' | 'viewer';
      docId: string;
      page: number;
      isEditing: boolean;
      updatedAt: number;
    }
  >();
  private voicePeers = new Map<
    string,
    {
      participantId: string;
      displayName: string;
      role: 'creator' | 'editor' | 'viewer';
      isMuted: boolean;
      isSpeaking: boolean;
      targetMode: VoiceTargetMode;
      targetIds: string[];
      joinedAt: number;
    }
  >();
  private docCollabMap: Record<
    string,
    {
      mode: 'concurrent' | 'turn_taking';
      holderId: string | null;
      holderName: string | null;
      updatedAt: number;
    }
  > = {};
  private participantCache = new Map<
    string,
    {
      id: string;
      display_name: string;
      status: string;
      role: string;
      can_edit: number;
      removed_reason: string | null;
    } | null
  >();
  private admittedIdsCache: Set<string> | null = null;
  private presenterScrollsMap: Record<
    string,
    { docId: string; scrollRatioY: number; scrollRatioX: number; zoom?: number; updatedAt: number }
  > = {};
  private lastScrollPersistAt = 0;
  private scrollFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReplayEditAt = new Map<string, number>();
  private docEditsMap: Record<string, Record<string, unknown>> = {};
  private lastDocEditPersistAt = new Map<string, number>();
  private docEditFlushTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private invalidateParticipantsCache() {
    this.participantCache.clear();
    this.admittedIdsCache = null;
  }

  private getAdmittedIdsSet(): Set<string> {
    if (!this.admittedIdsCache) {
      this.admittedIdsCache = new Set(
        this.sql
          .exec<{ id: string }>("SELECT id FROM participants WHERE status = 'admitted'")
          .toArray()
          .map((r) => r.id)
      );
    }
    return this.admittedIdsCache;
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
      this.hydrateEphemeralState();
    });
  }

  private loadJsonMeta<T>(key: string, fallback: T): T {
    const raw = this.getMeta(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private saveJsonMeta(key: string, value: unknown) {
    this.setMeta(key, JSON.stringify(value));
  }

  private hydrateEphemeralState() {
    this.slowDownSet = new Set(this.loadJsonMeta<string[]>('state:slowDown', []));
    this.speakingQueue = this.loadJsonMeta<
      Array<{ participantId: string; displayName: string; skipped: boolean }>
    >('state:speakingQueue', []);
    this.mutedSenders = new Set(this.loadJsonMeta<string[]>('state:mutedSenders', []));
    this.presenterScrollsMap = this.loadJsonMeta<
      Record<
        string,
        { docId: string; scrollRatioY: number; scrollRatioX: number; zoom?: number; updatedAt: number }
      >
    >('state:presenterScrolls', {});
    const flagsObj = this.loadJsonMeta<Record<string, string[]>>('state:questionFlags', {});
    this.questionFlags = new Map(
      Object.entries(flagsObj).map(([k, arr]) => [k, new Set(arr)])
    );
    const heatObj = this.loadJsonMeta<Record<string, string[]>>('state:bookmarkHeat', {});
    this.bookmarkHeat = new Map(
      Object.entries(heatObj).map(([k, arr]) => [k, new Set(arr)])
    );
    this.docCollabMap = this.loadJsonMeta('state:docCollab', {});
    this.voiceAllowStudentsAll = this.loadJsonMeta<boolean>('state:voiceAllowStudentsAll', true);
    const savedVoicePeers = this.loadJsonMeta<
      Array<{
        participantId: string;
        displayName: string;
        role: 'creator' | 'editor' | 'viewer';
        isMuted: boolean;
        isSpeaking: boolean;
        targetMode: VoiceTargetMode;
        targetIds: string[];
        joinedAt: number;
      }>
    >('state:voicePeers', []);
    const connectedIds = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att?.participantId) connectedIds.add(att.participantId);
    }
    this.voicePeers.clear();
    for (const peer of savedVoicePeers) {
      if (connectedIds.has(peer.participantId)) {
        this.voicePeers.set(peer.participantId, peer);
      }
    }
    const rawPresenter = this.getMeta('presenterDoc');
    if (rawPresenter) {
      try {
        const parsed = JSON.parse(rawPresenter);
        if (typeof parsed?.docId === 'string') {
          this.presenterDocCache = { docId: parsed.docId, page: Number(parsed.page) || 1 };
        }
      } catch {
        // ignore
      }
    }
    try {
      this.sql.exec('ALTER TABLE question_replies ADD COLUMN parent_reply_id TEXT');
    } catch {
      // Column already exists on fresh or migrated DOs
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS replay_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        page INTEGER NOT NULL DEFAULT 1,
        actor_name TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_replay_events_seq ON replay_events(seq);
      CREATE TABLE IF NOT EXISTS voice_audio_clips (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        r2_key TEXT NOT NULL,
        recorded_up_to_seq INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    try {
      this.sql.exec(
        'ALTER TABLE voice_audio_clips ADD COLUMN recorded_up_to_seq INTEGER NOT NULL DEFAULT 0'
      );
    } catch {
      // Column already exists
    }
    try {
      this.sql.exec(
        "ALTER TABLE recording_chunks ADD COLUMN presenter_id TEXT NOT NULL DEFAULT ''"
      );
    } catch {
      // Column already exists
    }
    const editRows = this.sql
      .exec<{ key: string; value: string }>("SELECT key, value FROM room_meta WHERE key LIKE 'doc_edit:%'")
      .toArray();
    this.docEditsMap = {};
    for (const row of editRows) {
      try {
        this.docEditsMap[row.key.slice('doc_edit:'.length)] = JSON.parse(row.value);
      } catch {
        // ignore malformed entry
      }
    }
  }

  private getDocCollab(docId: string) {
    return (
      this.docCollabMap[docId] ?? {
        mode: 'turn_taking' as const,
        holderId: null,
        holderName: null,
        updatedAt: 0,
      }
    );
  }

  private acquireOrCheckTurn(docId: string, senderId: string, senderName: string): boolean {
    const cur = this.getDocCollab(docId);
    if (cur.mode === 'concurrent') return true;
    if (!cur.holderId) {
      const next = {
        mode: 'turn_taking' as const,
        holderId: senderId,
        holderName: senderName,
        updatedAt: Date.now(),
      };
      this.docCollabMap[docId] = next;
      this.saveJsonMeta('state:docCollab', this.docCollabMap);
      this.broadcastAdmitted({ type: 'DOC_COLLAB_UPDATED', docId, collab: next });
      return true;
    }
    return cur.holderId === senderId;
  }

  private releaseTurnsHeldBy(participantId: string) {
    let changed = false;
    for (const [docId, st] of Object.entries(this.docCollabMap)) {
      if (st.holderId === participantId) {
        const next = { ...st, holderId: null, holderName: null, updatedAt: Date.now() };
        this.docCollabMap[docId] = next;
        changed = true;
        this.broadcastAdmitted({ type: 'DOC_COLLAB_UPDATED', docId, collab: next });
      }
    }
    if (changed) {
      this.saveJsonMeta('state:docCollab', this.docCollabMap);
    }
  }

  private persistVoiceRoomState() {
    this.saveJsonMeta('state:voiceAllowStudentsAll', this.voiceAllowStudentsAll);
    this.saveJsonMeta('state:voicePeers', Array.from(this.voicePeers.values()));
  }

  private removeActiveScreenShare(participantId: string) {
    const shares = this.getActiveScreenShares();
    const next = shares.filter((s) => s.participantId !== participantId);
    if (next.length === shares.length) return;
    this.setMeta('screenShares', JSON.stringify(next));
    const primary = next[0];
    const primaryState = primary
      ? {
          active: true,
          presenterId: primary.participantId,
          presenterName: primary.displayName,
          startedAt: primary.startedAt,
          startChunkIndex: primary.startChunkIndex,
        }
      : { active: false };
    this.setMeta('screenShare', JSON.stringify(primaryState));
    this.broadcastAdmitted({
      type: 'SCREEN_SHARE_UPDATED',
      screenShare: primaryState,
      screenShares: next,
    });
  }

  private cleanupDepartedParticipant(participantId: string, closeSockets: boolean) {
    this.releaseTurnsHeldBy(participantId);
    this.removeActiveScreenShare(participantId);
    if (this.fileActivityMap.delete(participantId)) {
      this.broadcastAdmitted({
        type: 'FILE_ACTIVITY_UPDATED',
        fileActivity: Array.from(this.fileActivityMap.values()),
      });
    }
    if (this.voicePeers.delete(participantId)) {
      this.persistVoiceRoomState();
      this.broadcastAdmitted({
        type: 'VOICE_ROOM_STATE',
        voiceRoom: this.serializeVoiceRoom(),
      });
    }
    if (this.speakingQueue.some((q) => q.participantId === participantId)) {
      this.speakingQueue = this.speakingQueue.filter((q) => q.participantId !== participantId);
      this.saveJsonMeta('state:speakingQueue', this.speakingQueue);
      this.broadcastAdmitted({ type: 'SPEAKING_QUEUE_UPDATED', queue: this.speakingQueue });
    }
    if (this.slowDownSet.delete(participantId)) {
      this.saveJsonMeta('state:slowDown', Array.from(this.slowDownSet));
      this.broadcastAdmitted({ type: 'SLOW_DOWN_COUNT', count: this.slowDownSet.size });
    }
    this.broadcastAdmitted({
      type: 'LINE_FOCUS_BROADCAST',
      participantId,
      displayName: '',
      role: 'viewer',
      docId: '',
      line: 0,
    });
    if (closeSockets) {
      for (const s of this.ctx.getWebSockets()) {
        const att = s.deserializeAttachment() as WsAttachment | null;
        if (att?.participantId === participantId) {
          try {
            s.close(1000, 'Participant departed');
          } catch {
            // ignore
          }
        }
      }
    }
  }

  private persistMapOfSets(key: string, map: Map<string, Set<string>>) {
    const obj: Record<string, string[]> = {};
    for (const [k, s] of map.entries()) {
      obj[k] = Array.from(s);
    }
    this.saveJsonMeta(key, obj);
  }

  private initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS room_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS participants (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL,
        status TEXT NOT NULL,
        can_edit INTEGER NOT NULL DEFAULT 0,
        removed_reason TEXT,
        joined_at INTEGER NOT NULL,
        left_seq INTEGER,
        left_chunk_index INTEGER
      );
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        slot_index INTEGER NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        title TEXT NOT NULL,
        r2_key TEXT,
        page_count INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_seq INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS operations (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT NOT NULL UNIQUE,
        author_id TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        doc_version INTEGER NOT NULL,
        page INTEGER NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS questions (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        author_id TEXT NOT NULL,
        author_display TEXT NOT NULL,
        is_anonymous INTEGER NOT NULL DEFAULT 0,
        doc_id TEXT NOT NULL,
        doc_version INTEGER NOT NULL,
        page INTEGER NOT NULL,
        anchor_x REAL,
        anchor_y REAL,
        video_timestamp REAL,
        body TEXT NOT NULL,
        attachment_r2_key TEXT,
        resolution_status TEXT NOT NULL DEFAULT 'open',
        supporter_count INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS question_replies (
        id TEXT PRIMARY KEY,
        question_id TEXT NOT NULL,
        parent_reply_id TEXT,
        seq INTEGER NOT NULL,
        author_id TEXT NOT NULL,
        author_display TEXT NOT NULL,
        is_anonymous INTEGER NOT NULL DEFAULT 0,
        body TEXT NOT NULL,
        attachment_r2_key TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS recording_chunks (
        chunk_index INTEGER PRIMARY KEY,
        r2_key TEXT NOT NULL,
        recorded_up_to_seq INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS captions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        seq INTEGER NOT NULL,
        doc_id TEXT NOT NULL,
        page INTEGER NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS question_supporters (
        question_id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        PRIMARY KEY (question_id, participant_id)
      );
    `);
    try {
      this.sql.exec('ALTER TABLE documents ADD COLUMN created_seq INTEGER NOT NULL DEFAULT 0');
    } catch {
      // column already exists
    }
    try {
      this.sql.exec("ALTER TABLE recording_chunks ADD COLUMN mime_type TEXT NOT NULL DEFAULT 'video/webm;codecs=vp8,opus'");
    } catch {
      // column already exists
    }
    try {
      this.sql.exec('ALTER TABLE participants ADD COLUMN left_at INTEGER');
    } catch {
      // column already exists
    }
    try {
      this.sql.exec('ALTER TABLE documents ADD COLUMN created_seq_noop_guard INTEGER');
    } catch {
      // Column already exists
    }
  }

  private getCurrentSeq(): number {
    const row = this.sql
      .exec<{ max_seq: number | null }>('SELECT MAX(seq) as max_seq FROM operations')
      .one();
    return row.max_seq ?? 0;
  }

  private getMeta(key: string): string | null {
    const rows = this.sql
      .exec<{ value: string }>('SELECT value FROM room_meta WHERE key = ?', key)
      .toArray();
    return rows.length > 0 ? rows[0].value : null;
  }

  private setMeta(key: string, value: string) {
    this.sql.exec(
      'INSERT INTO room_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value
    );
  }

  async initRoom(params: {
    roomId: string;
    title: string;
    creatorId: string;
    creatorName: string;
    defaultCanEdit: boolean;
    passcode?: string;
  }) {
    this.setMeta('roomId', params.roomId);
    this.setMeta('title', params.title);
    this.setMeta('creatorId', params.creatorId);
    this.setMeta('defaultCanEdit', params.defaultCanEdit ? '1' : '0');
    this.setMeta('status', 'active');
    if (params.passcode) {
      this.setMeta('passcode', params.passcode);
    }

    const now = Date.now();
    this.sql.exec(
      `INSERT OR IGNORE INTO participants (id, display_name, role, status, can_edit, joined_at)
       VALUES (?, ?, 'creator', 'admitted', 1, ?)`,
      params.creatorId,
      params.creatorName,
      now
    );
    this.invalidateParticipantsCache();

    const wbId = 'wb-default';
    this.sql.exec(
      `INSERT OR IGNORE INTO documents (id, kind, slot_index, version, title, page_count, is_active, created_at)
       VALUES (?, 'whiteboard', 1, 1, 'Shared Whiteboard', 1, 1, ?)`,
      wbId,
      now
    );

    const defaultLayout: PanelConfig[] = [
      { panelId: 'p1', docId: wbId, page: 1, videoTime: 0, isPlaying: false },
    ];
    this.setMeta('layout', JSON.stringify({ panelCount: 1, panels: defaultLayout }));
    this.setMeta('presenterDoc', JSON.stringify({ docId: wbId, page: 1 }));

    // Initialize 3-hour safety-net lifecycle (2h 50m warning -> 3h auto-end -> 20m download & auto-wipe)
    const lifecycle: RoomLifecycleState = {
      phase: 'active',
      warnAt: now + WARN_AFTER_MS,
      autoEndAt: now + AUTO_END_AFTER_MS,
      endedAt: null,
      mediaExpiresAt: null,
      mediaPurgedAt: null,
      extendedCount: 0,
    };
    this.saveLifecycle(lifecycle);
    try {
      await this.ctx.storage.setAlarm(lifecycle.warnAt);
    } catch {
      // Ignore if alarms unsupported in isolated unit test stub
    }
  }

  private getLifecycle(): RoomLifecycleState {
    const raw = this.getMeta('lifecycle');
    if (raw) {
      try {
        return JSON.parse(raw) as RoomLifecycleState;
      } catch {
        // fall through
      }
    }
    const now = Date.now();
    const status = this.getMeta('status') ?? 'active';
    return {
      phase: status === 'ended' ? 'ended' : 'active',
      warnAt: now + WARN_AFTER_MS,
      autoEndAt: now + AUTO_END_AFTER_MS,
      endedAt: null,
      mediaExpiresAt: null,
      mediaPurgedAt: null,
      extendedCount: 0,
    };
  }

  async getRoomLifecycleInfo(): Promise<{
    roomStatus: string;
    phase: RoomLifecycleState['phase'];
  }> {
    const lc = this.getLifecycle();
    return {
      roomStatus: this.getMeta('status') ?? 'active',
      phase: lc.phase,
    };
  }

  async recordMediaBytes(bytes: number): Promise<void> {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    const prev = Number(this.getMeta('mediaBytesTotal') ?? '0') || 0;
    this.setMeta('mediaBytesTotal', String(prev + Math.round(bytes)));
  }

  private saveLifecycle(lc: RoomLifecycleState) {
    this.setMeta('lifecycle', JSON.stringify(lc));
  }

  private async endRoomInternal(reason: 'creator' | 'timeout') {
    const now = Date.now();
    const lc = this.getLifecycle();
    if (lc.phase === 'ended' || lc.phase === 'purged') return;

    this.setMeta('status', 'ended');
    this.setMeta('screenShares', '[]');
    this.setMeta('screenShare', JSON.stringify({ active: false }));
    this.voicePeers.clear();
    this.persistVoiceRoomState();

    const roomId = this.getMeta('roomId');
    if (roomId) {
      try {
        await this.env.DB.prepare("UPDATE rooms SET status = 'ended' WHERE id = ?")
          .bind(roomId)
          .run();
      } catch {
        // Ignore D1 error in isolated tests
      }
      // Best-effort close LiveKit SFU rooms so kicked/ended calls terminate cleanly
      void deleteLiveKitRoomsForClass({
        livekitUrl: this.env.LIVEKIT_URL,
        apiKey: this.env.LIVEKIT_API_KEY,
        apiSecret: this.env.LIVEKIT_API_SECRET,
        roomId,
      });
    }

    const nextLc: RoomLifecycleState = {
      ...lc,
      phase: 'ended',
      endedAt: now,
      mediaExpiresAt: now + DOWNLOAD_WINDOW_MS,
    };
    this.saveLifecycle(nextLc);

    try {
      await this.ctx.storage.setAlarm(nextLc.mediaExpiresAt!);
    } catch {
      // Ignore in unit tests
    }

    // Broadcast ROOM_ENDED to ALL open sockets (including waiting room users so they never hang!)
    const endPayload = JSON.stringify({
      type: 'ROOM_ENDED',
      reason,
      endedAt: nextLc.endedAt,
      mediaExpiresAt: nextLc.mediaExpiresAt,
    });
    for (const sock of this.ctx.getWebSockets()) {
      try {
        sock.send(endPayload);
      } catch {
        // ignore closed sockets
      }
    }
  }

  /**
   * Idempotent "Delete & Reuse" cleanup:
   * Deletes all room media objects from Backblaze B2 / Oracle S3 / Cloudflare R2,
   * wipes DO SQLite media_chunks/media_meta, clears heavy SQLite rows, and decrements D1 storage_quota.
   */
  async purgeRoomMedia(requesterId?: string) {
    if (requesterId) {
      const p = await this.getParticipantStatus(requesterId);
      if (!p || p.role !== 'creator') {
        return { ok: false as const, error: 'Creator only' };
      }
    }

    const lc = this.getLifecycle();
    if (lc.phase === 'purged') {
      return { ok: true as const, alreadyPurged: true, deletedCount: 0, purgedAt: lc.mediaPurgedAt };
    }

    const roomId = this.getMeta('roomId') ?? '';
    const keys: string[] = [];
    const pushIfValid = (k: string | null | undefined) => {
      if (roomId ? isValidRoomMediaKey(roomId, k) : typeof k === 'string' && k.length > 0) {
        keys.push(k as string);
      }
    };
    try {
      for (const r of this.sql.exec<{ r2_key: string | null }>('SELECT r2_key FROM documents WHERE r2_key IS NOT NULL').toArray()) {
        pushIfValid(r.r2_key);
      }
      for (const r of this.sql.exec<{ r2_key: string }>('SELECT r2_key FROM recording_chunks').toArray()) {
        pushIfValid(r.r2_key);
      }
      for (const r of this.sql.exec<{ r2_key: string }>('SELECT r2_key FROM voice_audio_clips').toArray()) {
        pushIfValid(r.r2_key);
      }
      for (const r of this.sql.exec<{ attachment_r2_key: string | null }>('SELECT attachment_r2_key FROM questions WHERE attachment_r2_key IS NOT NULL').toArray()) {
        pushIfValid(r.attachment_r2_key);
      }
      for (const r of this.sql.exec<{ attachment_r2_key: string | null }>('SELECT attachment_r2_key FROM question_replies WHERE attachment_r2_key IS NOT NULL').toArray()) {
        pushIfValid(r.attachment_r2_key);
      }
    } catch {
      // Ignore missing columns on legacy DOs
    }

    const deletedCount = await deleteMediaObjects(this.env, keys);
    const localPurge = await this.purgeAllMedia();

    const trackedBytes = Number(this.getMeta('mediaBytesTotal') ?? '0') || 0;
    const freedBytes = Math.max(trackedBytes, localPurge.freedBytes);
    this.setMeta('mediaBytesTotal', '0');
    if (freedBytes > 0) {
      try {
        await this.env.DB.prepare(
          "UPDATE storage_quota SET total_bytes = MAX(0, total_bytes - ?), updated_at = ? WHERE id = 'global'"
        )
          .bind(freedBytes, Date.now())
          .run();
      } catch {
        // Ignore if table absent in tests
      }
    }

    // Clear heavy SQLite tables so RoomDO stays tiny & fast forever
    try {
      this.sql.exec('UPDATE documents SET r2_key = NULL');
      this.sql.exec('UPDATE questions SET attachment_r2_key = NULL');
      this.sql.exec('UPDATE question_replies SET attachment_r2_key = NULL');
      this.sql.exec('DELETE FROM recording_chunks');
      this.sql.exec('DELETE FROM voice_audio_clips');
      this.sql.exec('DELETE FROM replay_events');
    } catch {
      // ignore
    }

    const purgedAt = Date.now();
    const nextLc: RoomLifecycleState = {
      ...lc,
      phase: 'purged',
      endedAt: lc.endedAt ?? purgedAt,
      mediaPurgedAt: purgedAt,
    };
    this.saveLifecycle(nextLc);
    this.setMeta('status', 'ended');
    try {
      await this.ctx.storage.deleteAlarm();
    } catch {
      // ignore
    }

    this.broadcastAdmitted({
      type: 'ROOM_MEDIA_PURGED',
      purgedAt,
      deletedCount,
    });

    return { ok: true as const, alreadyPurged: false, deletedCount, purgedAt };
  }

  /**
   * Cloudflare Durable Object Single-Alarm State Machine:
   * - 2h 50m -> warn Creator, Editors & Students (10-min heads-up + Creator Extend +1 hr)
   * - 3h 00m -> auto-end room & start exact 20-minute Download Window
   * - +20m 00s -> auto-wipe all room media from Backblaze B2 / Oracle S3 / Cloudflare R2 (Delete & Reuse)
   * Uses 250ms wake tolerance & guaranteed re-arming so an early wake can NEVER kill the alarm chain!
   */
  async alarm() {
    const now = Date.now();
    const lc = this.getLifecycle();
    const TOLERANCE_MS = 250;

    if (lc.phase === 'purged') return;

    if (lc.phase === 'ended') {
      if (lc.mediaExpiresAt && now + TOLERANCE_MS >= lc.mediaExpiresAt) {
        await this.purgeRoomMedia();
      } else if (lc.mediaExpiresAt) {
        await this.ctx.storage.setAlarm(lc.mediaExpiresAt);
      }
      return;
    }

    if (now + TOLERANCE_MS >= lc.autoEndAt) {
      await this.endRoomInternal('timeout');
      return;
    }

    if (lc.phase === 'active') {
      if (now + TOLERANCE_MS >= lc.warnAt) {
        const nextLc: RoomLifecycleState = { ...lc, phase: 'warned' };
        this.saveLifecycle(nextLc);
        this.broadcastAdmitted({
          type: 'ROOM_EXPIRY_WARNING',
          autoEndAt: nextLc.autoEndAt,
          remainingMs: Math.max(0, nextLc.autoEndAt - now),
        });
        await this.ctx.storage.setAlarm(nextLc.autoEndAt);
      } else {
        await this.ctx.storage.setAlarm(lc.warnAt);
      }
      return;
    }

    // phase === 'warned' and autoEndAt still in future
    await this.ctx.storage.setAlarm(lc.autoEndAt);
  }

  async requestJoin(params: { participantId: string; displayName: string }) {
    const status = this.getMeta('status');
    if (status === 'ended') {
      return { ok: false as const, error: 'Classroom has already ended' };
    }

    const admittedCount = this.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) as cnt FROM participants WHERE status = 'admitted'"
      )
      .one().cnt;

    if (admittedCount >= ROOM_LIMITS.MAX_PARTICIPANTS) {
      return { ok: false as const, error: 'Classroom is at full capacity' };
    }

    const existing = this.sql
      .exec<{ id: string; status: string; can_edit: number }>(
        'SELECT id, status, can_edit FROM participants WHERE id = ?',
        params.participantId
      )
      .toArray();

    if (existing.length > 0) {
      return {
        ok: true as const,
        status: existing[0].status,
        canEdit: Boolean(existing[0].can_edit),
      };
    }

    const defaultCanEdit = this.getMeta('defaultCanEdit') === '1';
    const autoAdmit = this.getMeta('autoAdmit') === '1';
    const initialStatus = autoAdmit ? 'admitted' : 'waiting';
    this.sql.exec(
      `INSERT INTO participants (id, display_name, role, status, can_edit, joined_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      params.participantId,
      params.displayName,
      defaultCanEdit ? 'editor' : 'viewer',
      initialStatus,
      defaultCanEdit ? 1 : 0,
      Date.now()
    );
    this.invalidateParticipantsCache();

    if (initialStatus === 'waiting') {
      this.broadcastToRole('creator', {
        type: 'PARTICIPANT_WAITING',
        participant: {
          id: params.participantId,
          displayName: params.displayName,
          status: 'waiting',
        },
      });
    } else {
      this.broadcastAdmitted({
        type: 'PARTICIPANTS_UPDATED',
        participants: this.sql
          .exec('SELECT id, display_name, role, status, can_edit FROM participants ORDER BY joined_at ASC')
          .toArray(),
      });
    }

    return { ok: true as const, status: initialStatus, canEdit: defaultCanEdit };
  }

  async setPasscode(passcode: string) {
    this.setMeta('passcode', passcode);
  }

  async getParticipantStatus(participantId: string) {
    if (this.participantCache.has(participantId)) {
      return this.participantCache.get(participantId) ?? null;
    }
    const rows = this.sql
      .exec<{ id: string; display_name: string; status: string; role: string; can_edit: number; removed_reason: string | null }>(
        'SELECT id, display_name, status, role, can_edit, removed_reason FROM participants WHERE id = ?',
        participantId
      )
      .toArray();
    const row = rows[0] ?? null;
    this.participantCache.set(participantId, row);
    return row;
  }

  async registerDocument(params: {
    participantId: string;
    kind: 'pdf' | 'image' | 'video' | 'other';
    slotIndex: number;
    title: string;
    r2Key: string;
    pageCount: number;
  }) {
    const p = await this.getParticipantStatus(params.participantId);
    if (!p || p.status !== 'admitted' || !p.can_edit) {
      return { ok: false as const, error: 'Editing permission required' };
    }

    // Enforce room total cap (50 files) & per-category cap cleanly server-side
    const totalActive = this.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM documents WHERE is_active = 1 AND kind != 'whiteboard'"
      )
      .one().cnt;
    const isReplacingExistingSlot =
      this.sql
        .exec<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM documents WHERE is_active = 1 AND kind = ? AND slot_index = ?',
          params.kind,
          params.slotIndex
        )
        .one().cnt > 0;
    if (!isReplacingExistingSlot && totalActive >= ROOM_LIMITS.MAX_TOTAL_FILES) {
      return {
        ok: false as const,
        error: `Room limit reached (${ROOM_LIMITS.MAX_TOTAL_FILES} files max). Delete a file first.`,
      };
    }
    const maxKindSlots =
      params.kind === 'pdf'
        ? ROOM_LIMITS.MAX_PDF_SLOTS
        : params.kind === 'image'
        ? ROOM_LIMITS.MAX_IMAGE_SLOTS
        : params.kind === 'video'
        ? ROOM_LIMITS.MAX_VIDEO_SLOTS
        : ROOM_LIMITS.MAX_OTHER_SLOTS;
    if (params.slotIndex < 1 || params.slotIndex > maxKindSlots) {
      return {
        ok: false as const,
        error: `Maximum ${maxKindSlots} ${params.kind.toUpperCase()} files allowed per room.`,
      };
    }

    const prev = this.sql
      .exec<{ version: number }>(
        'SELECT MAX(version) as version FROM documents WHERE kind = ? AND slot_index = ?',
        params.kind,
        params.slotIndex
      )
      .one();

    const nextVersion = (prev.version ?? 0) + 1;
    const docId = `${params.kind}-${params.slotIndex}-v${nextVersion}`;
    const seq = this.getCurrentSeq();

    this.sql.exec(
      'UPDATE documents SET is_active = 0 WHERE kind = ? AND slot_index = ?',
      params.kind,
      params.slotIndex
    );

    this.sql.exec(
      `INSERT INTO documents (id, kind, slot_index, version, title, r2_key, page_count, is_active, created_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      docId,
      params.kind,
      params.slotIndex,
      nextVersion,
      params.title,
      params.r2Key,
      params.pageCount,
      seq,
      Date.now()
    );

    const doc = {
      id: docId,
      kind: params.kind,
      slotIndex: params.slotIndex,
      version: nextVersion,
      title: params.title,
      r2Key: params.r2Key,
      pageCount: params.pageCount,
      isActive: true,
    };

    this.broadcastAdmitted({
      type: 'DOCUMENT_ADDED',
      document: doc,
      actorId: params.participantId,
      actorName: p.display_name,
      actorRole: p.role,
    });
    this.recordReplayEvent('navigate', docId, 1, p.display_name, { docId, page: 1 });
    return { ok: true as const, document: doc };
  }

  async canParticipantScreenShare(participantId: string): Promise<boolean> {
    const p = await this.getParticipantStatus(participantId);
    if (!p || p.status !== 'admitted') return false;
    if (p.role === 'creator' || p.can_edit === 1) return true;
    const approved = this.getApprovedScreenSharers();
    return approved.includes(participantId);
  }

  private getApprovedScreenSharers(): string[] {
    const raw = this.getMeta('approvedScreenSharers');
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  private getActiveScreenShares(): Array<{
    participantId: string;
    displayName: string;
    role: string;
    transport: 'livekit' | 'p2p';
    startChunkIndex: number;
    startedAt: number;
  }> {
    const raw = this.getMeta('screenShares');
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async registerRecordingChunk(params: {
    participantId: string;
    chunkIndex: number;
    r2Key: string;
    durationMs: number;
    mimeType?: string;
  }) {
    if (this.getMeta('status') === 'ended') {
      return { ok: false as const, error: 'Classroom has ended' };
    }
    const allowed = await this.canParticipantScreenShare(params.participantId);
    if (!allowed) {
      return { ok: false as const, error: 'Screen share recording requires creator, editor, or approved student access' };
    }
    const seq = this.getCurrentSeq();
    const mimeType = params.mimeType || 'video/webm;codecs=vp8,opus';
    // Server-monotonic chunk_index guarantees ZERO collisions when multiple users screen share & record simultaneously!
    const maxRow = this.sql
      .exec<{ max_idx: number | null }>('SELECT MAX(chunk_index) as max_idx FROM recording_chunks')
      .one();
    const assignedChunkIndex = (maxRow.max_idx ?? -1) + 1;
    this.sql.exec(
      `INSERT INTO recording_chunks (chunk_index, r2_key, recorded_up_to_seq, duration_ms, created_at, presenter_id, mime_type)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      assignedChunkIndex,
      params.r2Key,
      seq,
      params.durationMs,
      Date.now(),
      params.participantId,
      mimeType
    );
    // Push chunk immediately over WebSocket so viewers' MSE DVR buffer updates with zero polling lag!
    this.broadcastAdmitted({
      type: 'RECORDING_CHUNK_ADDED',
      chunk: {
        chunk_index: assignedChunkIndex,
        r2_key: params.r2Key,
        duration_ms: params.durationMs,
        mime_type: mimeType,
        presenter_id: params.participantId,
      },
    });
    return { ok: true as const, chunkIndex: assignedChunkIndex };
  }

  async getExportSnapshot(participantId: string) {
    const p = await this.getParticipantStatus(participantId);
    if (!p || (p.status !== 'admitted' && p.status !== 'left' && p.status !== 'removed')) {
      return null;
    }

    const row = this.sql
      .exec<{ left_seq: number | null; left_chunk_index: number | null; left_at: number | null }>(
        'SELECT left_seq, left_chunk_index, left_at FROM participants WHERE id = ?',
        participantId
      )
      .one();

    const maxSeq = row.left_seq ?? this.getCurrentSeq();
    const maxTime = row.left_at ?? Number.MAX_SAFE_INTEGER;

    const docs = this.sql
      .exec(
        'SELECT * FROM documents WHERE created_seq <= ? AND created_at <= ? AND is_active = 1 ORDER BY created_at ASC',
        maxSeq,
        maxTime
      )
      .toArray();

    const ops = this.sql
      .exec(
        'SELECT seq, op_id, doc_id, doc_version, page, kind, payload_json, undone, created_at FROM operations WHERE seq <= ? AND created_at <= ? AND undone = 0 ORDER BY seq ASC',
        maxSeq,
        maxTime
      )
      .toArray();

    const replayEvents = this.sql
      .exec(
        'SELECT id, seq, kind, doc_id, page, actor_name, payload_json, created_at FROM replay_events WHERE seq <= ? AND created_at <= ? ORDER BY id ASC LIMIT 10000',
        maxSeq,
        maxTime
      )
      .toArray();

    const rawQuestions = this.sql
      .exec(
        'SELECT id, seq, author_id, author_display, is_anonymous, doc_id, doc_version, page, anchor_x, anchor_y, video_timestamp, body, attachment_r2_key, resolution_status, supporter_count, created_at FROM questions WHERE seq <= ? AND created_at <= ? ORDER BY seq ASC',
        maxSeq,
        maxTime
      )
      .toArray();

    const rawReplies = this.sql
      .exec(
        'SELECT id, question_id, parent_reply_id, seq, author_id, author_display, is_anonymous, body, attachment_r2_key, created_at FROM question_replies WHERE seq <= ? AND created_at <= ? ORDER BY seq ASC',
        maxSeq,
        maxTime
      )
      .toArray();

    const chunks =
      row.left_chunk_index !== null
        ? this.sql
            .exec(
              'SELECT chunk_index, r2_key, duration_ms, created_at, presenter_id, mime_type FROM recording_chunks WHERE chunk_index <= ? AND created_at <= ? ORDER BY chunk_index ASC',
              row.left_chunk_index,
              maxTime
            )
            .toArray()
        : this.sql
            .exec('SELECT chunk_index, r2_key, duration_ms, created_at, presenter_id, mime_type FROM recording_chunks ORDER BY chunk_index ASC')
            .toArray();

    const captions = this.sql
      .exec(
        'SELECT seq, doc_id, page, text, created_at FROM captions WHERE seq <= ? AND created_at <= ? ORDER BY id ASC',
        maxSeq,
        maxTime
      )
      .toArray();

    const audioClips =
      row.left_seq !== null
        ? this.sql
            .exec(
              'SELECT id, r2_key, started_at, duration_ms FROM voice_audio_clips WHERE recorded_up_to_seq <= ? AND started_at <= ? ORDER BY started_at ASC',
              maxSeq,
              maxTime
            )
            .toArray()
        : this.sql
            .exec('SELECT id, r2_key, started_at, duration_ms FROM voice_audio_clips ORDER BY started_at ASC')
            .toArray();

    const lc = this.getLifecycle();
    return {
      roomTitle: this.getMeta('title') ?? 'StudyTogether Session',
      roomStatus: this.getMeta('status') ?? 'active',
      isCreator: p.role === 'creator',
      endedAt: lc.endedAt,
      mediaExpiresAt: lc.mediaExpiresAt,
      mediaPurgedAt: lc.mediaPurgedAt,
      snapshotSeq: maxSeq,
      documents: docs,
      docEdits: this.buildScopedDocEdits(row.left_seq, maxTime, replayEvents as any),
      operations: ops,
      replayEvents,
      questions: rawQuestions.map((q) => ({
        ...q,
        author_id: q.is_anonymous ? undefined : q.author_id,
      })),
      replies: rawReplies.map((r) => ({
        ...r,
        author_id: r.is_anonymous ? undefined : r.author_id,
      })),
      recordingChunks: chunks,
      audioClips,
      captions,
    };
  }

  private buildScopedDocEdits(
    leftSeq: number | null,
    maxTime: number,
    replayEvents: Array<{ kind: string; doc_id: string; payload_json: string; created_at: number }>
  ): Record<string, Record<string, unknown>> {
    if (leftSeq === null) {
      return this.docEditsMap;
    }
    const scoped: Record<string, Record<string, unknown>> = {};
    // Query latest doc_edit / code_run per doc_id directly so truncation can never drop edits
    try {
      const latestEdits = this.sql
        .exec<{ kind: string; doc_id: string; payload_json: string; created_at: number }>(
          `SELECT kind, doc_id, payload_json, created_at FROM replay_events
           WHERE kind IN ('doc_edit', 'code_run') AND seq <= ? AND created_at <= ?
           ORDER BY id ASC`,
          leftSeq,
          maxTime
        )
        .toArray();
      for (const ev of latestEdits) {
        try {
          const parsed = JSON.parse(ev.payload_json);
          if (parsed && typeof parsed === 'object') {
            scoped[ev.doc_id] = {
              ...(scoped[ev.doc_id] ?? {}),
              ...parsed,
              updatedAt: ev.created_at,
            };
          }
        } catch {
          // ignore malformed replay payload
        }
      }
      return scoped;
    } catch {
      for (const ev of replayEvents) {
        if (ev.kind !== 'doc_edit' && ev.kind !== 'code_run') continue;
        try {
          const parsed = JSON.parse(ev.payload_json);
          if (parsed && typeof parsed === 'object') {
            scoped[ev.doc_id] = {
              ...(scoped[ev.doc_id] ?? {}),
              ...parsed,
              updatedAt: ev.created_at,
            };
          }
        } catch {
          // ignore malformed replay payload
        }
      }
      return scoped;
    }
  }

  private flushUnrecordedDocEditsForDeparture(actorName: string) {
    const now = Date.now();
    for (const [docId, editPayload] of Object.entries(this.docEditsMap)) {
      const updatedAt = Number(editPayload?.updatedAt ?? 0);
      const lastRecorded = this.lastReplayEditAt.get(docId) ?? 0;
      if (updatedAt > lastRecorded) {
        this.lastReplayEditAt.set(docId, now);
        this.recordReplayEvent('doc_edit', docId, 1, actorName, {
          isTable: Boolean(editPayload.isTable),
          textContent: typeof editPayload.textContent === 'string' ? editPayload.textContent : undefined,
          tableRows: Array.isArray(editPayload.tableRows) ? editPayload.tableRows.slice(0, 120) : undefined,
        });
      }
    }
  }

  async registerVoiceAudioClip(params: { r2Key: string; startedAt: number; durationMs: number }) {
    const seq = this.getCurrentSeq();
    this.sql.exec(
      'INSERT INTO voice_audio_clips (r2_key, recorded_up_to_seq, started_at, duration_ms, created_at) VALUES (?, ?, ?, ?, ?)',
      params.r2Key,
      seq,
      params.startedAt,
      params.durationMs,
      Date.now()
    );
    return { ok: true as const };
  }

  private recordReplayEvent(
    kind: 'navigate' | 'doc_edit' | 'code_run' | 'video_sync' | 'screen_share' | 'scroll',
    docId: string,
    page: number,
    actorName: string,
    payload: unknown
  ) {
    try {
      const seq = this.getCurrentSeq();
      this.sql.exec(
        'INSERT INTO replay_events (seq, kind, doc_id, page, actor_name, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        seq,
        kind,
        docId,
        page,
        actorName,
        JSON.stringify(payload),
        Date.now()
      );
    } catch {
      // Non-critical telemetry; never block live room flow
    }
  }

  async getReplaySnapshot(participantId: string) {
    const p = await this.getParticipantStatus(participantId);
    if (!p || (p.status !== 'admitted' && p.status !== 'left' && p.status !== 'removed')) {
      return null;
    }

    const row = this.sql
      .exec<{ left_seq: number | null; left_chunk_index: number | null; left_at: number | null }>(
        'SELECT left_seq, left_chunk_index, left_at FROM participants WHERE id = ?',
        participantId
      )
      .one();

    const maxSeq = row.left_seq ?? this.getCurrentSeq();
    const maxTime = row.left_at ?? Number.MAX_SAFE_INTEGER;

    const docs = this.sql
      .exec(
        'SELECT id, kind, slot_index, version, title, r2_key, page_count, created_at FROM documents WHERE created_seq <= ? AND created_at <= ? AND is_active = 1 ORDER BY created_at ASC',
        maxSeq,
        maxTime
      )
      .toArray();

    const ops = this.sql
      .exec(
        'SELECT seq, op_id, author_id, doc_id, doc_version, page, kind, payload_json, undone, created_at FROM operations WHERE seq <= ? AND created_at <= ? AND undone = 0 ORDER BY seq ASC',
        maxSeq,
        maxTime
      )
      .toArray();

    const replayEvents = this.sql
      .exec(
        'SELECT id, seq, kind, doc_id, page, actor_name, payload_json, created_at FROM replay_events WHERE seq <= ? AND created_at <= ? ORDER BY id ASC LIMIT 10000',
        maxSeq,
        maxTime
      )
      .toArray();

    const rawQuestions = this.sql
      .exec(
        'SELECT id, seq, author_display, is_anonymous, doc_id, page, video_timestamp, body, created_at FROM questions WHERE seq <= ? AND created_at <= ? ORDER BY seq ASC',
        maxSeq,
        maxTime
      )
      .toArray();

    const audioClips =
      row.left_seq !== null
        ? this.sql
            .exec(
              'SELECT id, r2_key, started_at, duration_ms FROM voice_audio_clips WHERE recorded_up_to_seq <= ? AND started_at <= ? ORDER BY started_at ASC',
              maxSeq,
              maxTime
            )
            .toArray()
        : this.sql
            .exec('SELECT id, r2_key, started_at, duration_ms FROM voice_audio_clips ORDER BY started_at ASC')
            .toArray();

    const recordingChunks =
      row.left_chunk_index !== null
        ? this.sql
            .exec(
              'SELECT chunk_index, r2_key, recorded_up_to_seq, duration_ms, created_at, presenter_id, mime_type FROM recording_chunks WHERE chunk_index <= ? AND created_at <= ? ORDER BY chunk_index ASC',
              row.left_chunk_index,
              maxTime
            )
            .toArray()
        : this.sql
            .exec(
              'SELECT chunk_index, r2_key, recorded_up_to_seq, duration_ms, created_at, presenter_id, mime_type FROM recording_chunks ORDER BY chunk_index ASC'
            )
            .toArray();

    const lc = this.getLifecycle();
    return {
      roomTitle: this.getMeta('title') ?? 'Collab Session',
      roomStatus: this.getMeta('status') ?? 'active',
      isCreator: p.role === 'creator',
      endedAt: lc.endedAt,
      mediaExpiresAt: lc.mediaExpiresAt,
      mediaPurgedAt: lc.mediaPurgedAt,
      snapshotSeq: maxSeq,
      documents: docs,
      docEdits: this.buildScopedDocEdits(row.left_seq, maxTime, replayEvents as any),
      operations: ops,
      replayEvents,
      audioClips,
      recordingChunks,
      questions: rawQuestions,
    };
  }

  async rejoinParticipant(participantId: string) {
    if (this.getMeta('status') === 'ended') {
      return { ok: false as const, error: 'Classroom has ended' };
    }
    const p = await this.getParticipantStatus(participantId);
    if (!p || p.status === 'declined' || p.status === 'removed') {
      return { ok: false as const, error: 'Re-entry not permitted' };
    }
    if (p.status === 'left') {
      if (p.role !== 'creator') {
        const admittedCount = this.sql
          .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM participants WHERE status = 'admitted'")
          .one().cnt;
        if (admittedCount >= ROOM_LIMITS.MAX_PARTICIPANTS) {
          return { ok: false as const, error: 'Classroom is currently full' };
        }
      }
      const restoredCanEdit =
        p.role === 'creator' || p.role === 'editor' ? 1 : p.can_edit;
      this.sql.exec(
        "UPDATE participants SET status = 'admitted', can_edit = ?, left_seq = NULL, left_chunk_index = NULL, left_at = NULL WHERE id = ?",
        restoredCanEdit,
        participantId
      );
      this.invalidateParticipantsCache();
      this.broadcastAdmitted({
        type: 'PARTICIPANTS_UPDATED',
        participants: this.sql
          .exec('SELECT id, display_name, role, status, can_edit FROM participants ORDER BY joined_at ASC')
          .toArray(),
      });
      return {
        ok: true as const,
        status: 'admitted' as const,
        role: p.role,
        displayName: p.display_name,
        canEdit: Boolean(restoredCanEdit),
      };
    }
    return {
      ok: true as const,
      status: p.status as 'admitted' | 'waiting',
      role: p.role,
      displayName: p.display_name,
      canEdit: Boolean(p.can_edit),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const participantId = url.searchParams.get('participantId');
    if (!participantId) {
      return new Response('Missing participantId', { status: 400 });
    }

    let participant = await this.getParticipantStatus(participantId);
    if (participant && participant.status === 'left' && this.getMeta('status') !== 'ended') {
      await this.rejoinParticipant(participantId);
      participant = await this.getParticipantStatus(participantId);
    }
    if (
      !participant ||
      participant.status === 'declined' ||
      participant.status === 'removed' ||
      participant.status === 'left'
    ) {
      return new Response('Forbidden', { status: 403 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const attachment: WsAttachment = {
      participantId,
      displayName: url.searchParams.get('displayName') ?? 'Student',
      role: participant.role as 'creator' | 'editor' | 'viewer',
    };
    server.serializeAttachment(attachment);
    this.ctx.acceptWebSocket(server);

    if (participant.status === 'admitted') {
      this.sendRoomStateSafely(server, participantId);
    } else {
      server.send(JSON.stringify({ type: 'WAITING_ROOM', status: participant.status }));
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Sends ROOM_STATE safely within Cloudflare's 1 MiB WebSocket frame limit.
   * If heavy docEdits push the serialized JSON over 750 KB, streams each docEdit separately right after ROOM_STATE.
   */
  private sendRoomStateSafely(sock: WebSocket, viewerId: string) {
    const state = this.buildRoomState(viewerId);
    const full = JSON.stringify({ type: 'ROOM_STATE', state });
    if (full.length <= 750_000) {
      try {
        sock.send(full);
      } catch {
        // ignore closed socket
      }
      return;
    }
    const deferredEdits = state.docEdits ?? {};
    const slimState = { ...state, docEdits: {} };
    try {
      sock.send(JSON.stringify({ type: 'ROOM_STATE', state: slimState }));
      for (const [docId, edit] of Object.entries(deferredEdits)) {
        sock.send(JSON.stringify({ type: 'DOC_CONTENT_UPDATED', docId, edit }));
      }
    } catch {
      // ignore closed socket
    }
  }

  private buildRoomState(viewerId: string) {
    const participants = this.sql
      .exec('SELECT id, display_name, role, status, can_edit FROM participants ORDER BY joined_at ASC')
      .toArray();
    const documents = this.sql
      .exec('SELECT * FROM documents WHERE is_active = 1 ORDER BY kind ASC, slot_index ASC')
      .toArray();
    const operations = this.sql
      .exec('SELECT seq, op_id, author_id, doc_id, doc_version, page, kind, payload_json, undone FROM operations WHERE undone = 0 ORDER BY seq ASC')
      .toArray();
    const questions = this.sql
      .exec('SELECT id, seq, author_id, author_display, is_anonymous, doc_id, doc_version, page, anchor_x, anchor_y, video_timestamp, body, attachment_r2_key, resolution_status, supporter_count, created_at FROM questions ORDER BY seq ASC')
      .toArray();
    const replies = this.sql
      .exec('SELECT id, question_id, parent_reply_id, seq, author_id, author_display, is_anonymous, body, attachment_r2_key, created_at FROM question_replies ORDER BY seq ASC')
      .toArray();

    const layoutRaw = this.getMeta('layout');
    const presenterRaw = this.getMeta('presenterDoc');
    const screenShareRaw = this.getMeta('screenShare');
    const timerRaw = this.getMeta('state:timer');
    const isCreatorViewer = viewerId === this.getMeta('creatorId');

    return {
      roomId: this.getMeta('roomId'),
      title: this.getMeta('title'),
      status: this.getMeta('status'),
      lifecycle: this.getLifecycle(),
      ...(isCreatorViewer ? { passcode: this.getMeta('passcode') ?? '' } : {}),
      me: participants.find((p) => p.id === viewerId) ?? null,
      participants,
      documents,
      docEdits: this.docEditsMap,
      docCollab: this.docCollabMap,
      layout: layoutRaw ? JSON.parse(layoutRaw) : { panelCount: 1, panels: [] },
      boardTemplate: this.getMeta('state:boardTemplate') ?? 'blank',
      presenter: presenterRaw ? JSON.parse(presenterRaw) : null,
      presenterScrolls: this.presenterScrollsMap,
      screenShare: screenShareRaw ? JSON.parse(screenShareRaw) : { active: false },
      screenShares: this.getActiveScreenShares(),
      approvedScreenSharers: this.getApprovedScreenSharers(),
      timer: timerRaw
        ? JSON.parse(timerRaw)
        : { mode: 'focus', running: false, remainingSec: 25 * 60, durationSec: 25 * 60, updatedAt: Date.now() },
      polls: this.serializePolls(viewerId),
      voiceRoom: this.serializeVoiceRoom(),
      fileActivity: Array.from(this.fileActivityMap.values()),
      operations,
      questions: questions.map((q) => ({
        ...q,
        isMine: q.author_id === viewerId,
        author_id: q.is_anonymous ? undefined : q.author_id,
      })),
      replies: replies.map((r) => ({
        ...r,
        author_id: r.is_anonymous ? undefined : r.author_id,
      })),
    };
  }

  async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer) {
    if (typeof rawMessage !== 'string') return;
    const attachment = ws.deserializeAttachment() as WsAttachment | null;
    if (!attachment) return;

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMessage);
    } catch {
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Invalid JSON' }));
      return;
    }

    const parsed = ClientWsMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Invalid message payload' }));
      return;
    }

    const msg = parsed.data;
    const sender = await this.getParticipantStatus(attachment.participantId);
    if (!sender || sender.status !== 'admitted') {
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Not admitted to classroom' }));
      return;
    }

    const roomStatus = this.getMeta('status');
    if (roomStatus === 'ended' && msg.type !== 'LEAVE_EARLY') {
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Classroom has ended' }));
      return;
    }

    // Defense-in-depth: never accept or broadcast any client-local Private File (`private:*`) over room WS
    if ('docId' in msg && typeof msg.docId === 'string' && msg.docId.startsWith('private:')) {
      return;
    }

    switch (msg.type) {
      case 'ADMIT_PARTICIPANT': {
        if (sender.role !== 'creator') return;
        const admittedCount = this.sql
          .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM participants WHERE status = 'admitted'")
          .one().cnt;
        if (admittedCount >= ROOM_LIMITS.MAX_PARTICIPANTS) {
          ws.send(JSON.stringify({ type: 'ERROR', message: `Classroom is full (max ${ROOM_LIMITS.MAX_PARTICIPANTS} participants).` }));
          return;
        }
        this.sql.exec(
          "UPDATE participants SET status = 'admitted' WHERE id = ? AND status = 'waiting'",
          msg.participantId
        );
        this.invalidateParticipantsCache();
        this.releaseTurnsHeldBy(msg.participantId);
        for (const s of this.ctx.getWebSockets()) {
          const att = s.deserializeAttachment() as WsAttachment | null;
          if (att?.participantId === msg.participantId) {
            this.sendRoomStateSafely(s, msg.participantId);
          }
        }
        this.broadcastAdmitted({
          type: 'PARTICIPANTS_UPDATED',
          participants: this.sql
            .exec('SELECT id, display_name, role, status, can_edit FROM participants ORDER BY joined_at ASC')
            .toArray(),
        });
        break;
      }
      case 'DECLINE_PARTICIPANT': {
        if (sender.role !== 'creator') return;
        this.sql.exec(
          "UPDATE participants SET status = 'declined' WHERE id = ? AND status = 'waiting'",
          msg.participantId
        );
        this.invalidateParticipantsCache();
        this.sendToParticipant(msg.participantId, { type: 'ADMISSION_DECLINED' });
        this.cleanupDepartedParticipant(msg.participantId, true);
        break;
      }
      case 'TOGGLE_EDIT': {
        if (sender.role !== 'creator') return;
        const nextRole: 'editor' | 'viewer' = msg.canEdit ? 'editor' : 'viewer';
        this.sql.exec(
          "UPDATE participants SET can_edit = ?, role = ? WHERE id = ? AND role != 'creator'",
          msg.canEdit ? 1 : 0,
          nextRole,
          msg.participantId
        );
        this.invalidateParticipantsCache();
        for (const s of this.ctx.getWebSockets()) {
          const att = s.deserializeAttachment() as WsAttachment | null;
          if (att?.participantId === msg.participantId && att.role !== 'creator') {
            s.serializeAttachment({ ...att, role: nextRole });
          }
        }
        if (!msg.canEdit) {
          this.releaseTurnsHeldBy(msg.participantId);
          if (!this.getApprovedScreenSharers().includes(msg.participantId)) {
            this.removeActiveScreenShare(msg.participantId);
          }
        }
        const vPeer = this.voicePeers.get(msg.participantId);
        if (vPeer && vPeer.role !== 'creator') {
          const clampedTarget: VoiceTargetMode =
            nextRole === 'viewer' && vPeer.targetMode === 'all' && !this.voiceAllowStudentsAll
              ? 'staff'
              : vPeer.targetMode;
          this.voicePeers.set(msg.participantId, {
            ...vPeer,
            role: nextRole,
            targetMode: clampedTarget,
          });
          this.persistVoiceRoomState();
          this.broadcastAdmitted({
            type: 'VOICE_ROOM_STATE',
            voiceRoom: this.serializeVoiceRoom(),
          });
        }
        this.broadcastAdmitted({
          type: 'PERMISSION_CHANGED',
          participantId: msg.participantId,
          canEdit: msg.canEdit,
        });
        break;
      }
      case 'REMOVE_PARTICIPANT': {
        if (sender.role !== 'creator') return;
        this.flushUnrecordedDocEditsForDeparture(attachment.displayName);
        const seq = this.getCurrentSeq();
        const maxChunk =
          this.sql
            .exec<{ idx: number | null }>('SELECT MAX(chunk_index) as idx FROM recording_chunks')
            .one().idx ?? -1;
        // Never grant 'removed' export/replay access to a waiting (never-admitted) participant!
        this.sql.exec(
          "UPDATE participants SET status = 'declined', can_edit = 0, removed_reason = ? WHERE id = ? AND status = 'waiting' AND role != 'creator'",
          msg.reason,
          msg.participantId
        );
        this.sql.exec(
          "UPDATE participants SET status = 'removed', can_edit = 0, removed_reason = ?, left_seq = ?, left_chunk_index = ?, left_at = ? WHERE id = ? AND status != 'waiting' AND role != 'creator'",
          msg.reason,
          seq,
          maxChunk,
          Date.now(),
          msg.participantId
        );
        this.invalidateParticipantsCache();
        this.sendToParticipant(msg.participantId, {
          type: 'REMOVED_FROM_ROOM',
          reason: msg.reason,
        });
        this.cleanupDepartedParticipant(msg.participantId, true);
        const kickRoomId = this.getMeta('roomId');
        if (kickRoomId) {
          void removeLiveKitParticipantFromRoom({
            livekitUrl: this.env.LIVEKIT_URL,
            apiKey: this.env.LIVEKIT_API_KEY,
            apiSecret: this.env.LIVEKIT_API_SECRET,
            roomId: kickRoomId,
            identity: msg.participantId,
          });
        }
        this.broadcastAdmitted({
          type: 'PARTICIPANTS_UPDATED',
          participants: this.sql
            .exec('SELECT id, display_name, role, status, can_edit FROM participants ORDER BY joined_at ASC')
            .toArray(),
        });
        break;
      }
      case 'OP_COMMIT': {
        if (!sender.can_edit) {
          ws.send(
            JSON.stringify({
              type: 'ERROR_PERMISSION_REVOKED',
              opId: msg.opId,
              message: 'Editing permission was removed; kept as local draft.',
            })
          );
          return;
        }
        if (!this.acquireOrCheckTurn(msg.docId, sender.id, attachment.displayName)) {
          const cur = this.getDocCollab(msg.docId);
          ws.send(
            JSON.stringify({
              type: 'ERROR_PERMISSION_REVOKED',
              opId: msg.opId,
              message: `${cur.holderName || 'Another member'} is currently working (One After Another mode). Wait until they click Stop.`,
            })
          );
          return;
        }
        // Starting a new edit clears this author's redo branch for THIS document only (never wipes other files!)
        this.sql.exec(
          'DELETE FROM operations WHERE author_id = ? AND doc_id = ? AND undone = 1',
          sender.id,
          msg.docId
        );
        const now = Date.now();
        const res = this.sql.exec(
          `INSERT OR IGNORE INTO operations (op_id, author_id, doc_id, doc_version, page, kind, payload_json, undone, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          msg.opId,
          sender.id,
          msg.docId,
          msg.docVersion,
          msg.page,
          msg.kind,
          JSON.stringify(msg.payload),
          now
        );
        const inserted = this.sql
          .exec<{ seq: number }>('SELECT seq FROM operations WHERE op_id = ?', msg.opId)
          .toArray();
        if (inserted.length > 0 && res.rowsWritten > 0) {
          this.broadcastAdmitted({
            type: 'OP_BROADCAST',
            op: {
              seq: inserted[0].seq,
              opId: msg.opId,
              authorId: sender.id,
              docId: msg.docId,
              docVersion: msg.docVersion,
              page: msg.page,
              kind: msg.kind,
              payload: msg.payload,
            },
          });
        }
        break;
      }
      case 'OP_UNDO': {
        if (!sender.can_edit) return;
        const lastOp = msg.docId
          ? this.sql
              .exec<{ seq: number; op_id: string }>(
                'SELECT seq, op_id FROM operations WHERE author_id = ? AND doc_id = ? AND undone = 0 ORDER BY seq DESC LIMIT 1',
                sender.id,
                msg.docId
              )
              .toArray()
          : this.sql
              .exec<{ seq: number; op_id: string }>(
                'SELECT seq, op_id FROM operations WHERE author_id = ? AND undone = 0 ORDER BY seq DESC LIMIT 1',
                sender.id
              )
              .toArray();
        if (lastOp.length > 0) {
          this.sql.exec('UPDATE operations SET undone = 1 WHERE seq = ?', lastOp[0].seq);
          this.broadcastAdmitted({
            type: 'OP_UNDONE',
            opId: lastOp[0].op_id,
            seq: lastOp[0].seq,
          });
        }
        break;
      }
      case 'OP_REDO': {
        if (!sender.can_edit) return;
        const nextRedo = msg.docId
          ? this.sql
              .exec<{
                seq: number;
                op_id: string;
                author_id: string;
                doc_id: string;
                doc_version: number;
                page: number;
                kind: string;
                payload_json: string;
              }>(
                'SELECT seq, op_id, author_id, doc_id, doc_version, page, kind, payload_json FROM operations WHERE author_id = ? AND doc_id = ? AND undone = 1 ORDER BY seq ASC LIMIT 1',
                sender.id,
                msg.docId
              )
              .toArray()
          : this.sql
              .exec<{
                seq: number;
                op_id: string;
                author_id: string;
                doc_id: string;
                doc_version: number;
                page: number;
                kind: string;
                payload_json: string;
              }>(
                'SELECT seq, op_id, author_id, doc_id, doc_version, page, kind, payload_json FROM operations WHERE author_id = ? AND undone = 1 ORDER BY seq ASC LIMIT 1',
                sender.id
              )
              .toArray();
        if (nextRedo.length > 0) {
          const row = nextRedo[0];
          this.sql.exec('UPDATE operations SET undone = 0 WHERE seq = ?', row.seq);
          let payload: unknown = {};
          try {
            payload = JSON.parse(row.payload_json);
          } catch {
            // ignore
          }
          this.broadcastAdmitted({
            type: 'OP_REDONE',
            op: {
              seq: row.seq,
              opId: row.op_id,
              authorId: row.author_id,
              docId: row.doc_id,
              docVersion: row.doc_version,
              page: row.page,
              kind: row.kind,
              payload,
            },
          });
        }
        break;
      }
      case 'OP_MOVE': {
        if (!sender.can_edit) return;
        const rows = this.sql
          .exec<{ kind: string; payload_json: string }>(
            'SELECT kind, payload_json FROM operations WHERE op_id = ? AND undone = 0 LIMIT 1',
            msg.opId
          )
          .toArray();
        if (rows.length === 0) return;
        const row = rows[0];
        const clamp = (v: number) => Math.min(1, Math.max(0, v));
        let payload: any;
        try {
          payload = JSON.parse(row.payload_json);
        } catch {
          return;
        }
        if ((row.kind === 'stroke' || row.kind === 'highlighter') && Array.isArray(payload?.points)) {
          payload = {
            ...payload,
            points: payload.points.map((pt: number[]) => [
              clamp((pt[0] ?? 0) + msg.dx),
              clamp((pt[1] ?? 0) + msg.dy),
              pt[2] ?? 0.5,
            ]),
          };
        } else if (row.kind === 'shape' && typeof payload?.x1 === 'number') {
          payload = {
            ...payload,
            x1: clamp(payload.x1 + msg.dx),
            y1: clamp(payload.y1 + msg.dy),
            x2: clamp(payload.x2 + msg.dx),
            y2: clamp(payload.y2 + msg.dy),
          };
        } else if (row.kind === 'text' && typeof payload?.x === 'number') {
          payload = {
            ...payload,
            x: clamp(payload.x + msg.dx),
            y: clamp(payload.y + msg.dy),
          };
        } else {
          return;
        }
        this.sql.exec(
          'UPDATE operations SET payload_json = ? WHERE op_id = ?',
          JSON.stringify(payload),
          msg.opId
        );
        this.broadcastAdmitted({
          type: 'OP_MOVED',
          opId: msg.opId,
          payload,
        });
        break;
      }
      case 'CURSOR_MOVE': {
        if (!sender.can_edit && !msg.isLaser) return;
        this.broadcastAdmitted(
          {
            type: 'CURSOR_BROADCAST',
            participantId: sender.id,
            displayName: attachment.displayName,
            docId: msg.docId,
            page: msg.page,
            x: msg.x,
            y: msg.y,
            isLaser: msg.isLaser,
          },
          sender.id
        );
        break;
      }
      case 'LINE_FOCUS': {
        if (!sender.can_edit) return;
        this.broadcastAdmitted(
          {
            type: 'LINE_FOCUS_BROADCAST',
            participantId: sender.id,
            displayName: attachment.displayName,
            role: sender.role,
            docId: msg.docId,
            line: msg.line,
          },
          sender.id
        );
        break;
      }
      case 'VOICE_JOIN': {
        const defaultMode: VoiceTargetMode =
          sender.role === 'viewer' && !this.voiceAllowStudentsAll ? 'staff' : 'all';
        const requestedMode = msg.targetMode ?? defaultMode;
        const clampedMode: VoiceTargetMode =
          sender.role === 'viewer' && requestedMode === 'all' && !this.voiceAllowStudentsAll
            ? 'staff'
            : requestedMode;
        const targetIds = Array.isArray(msg.targetIds)
          ? msg.targetIds.filter((id) => id !== sender.id)
          : [];
        this.voicePeers.set(sender.id, {
          participantId: sender.id,
          displayName: attachment.displayName,
          role: sender.role as 'creator' | 'editor' | 'viewer',
          isMuted: typeof (msg as { isMuted?: boolean }).isMuted === 'boolean'
            ? Boolean((msg as { isMuted?: boolean }).isMuted)
            : false,
          isSpeaking: false,
          targetMode: clampedMode,
          targetIds,
          joinedAt: Date.now(),
        });
        this.persistVoiceRoomState();
        this.broadcastAdmitted({
          type: 'VOICE_ROOM_STATE',
          voiceRoom: this.serializeVoiceRoom(),
        });
        break;
      }
      case 'VOICE_LEAVE': {
        if (this.voicePeers.delete(sender.id)) {
          this.persistVoiceRoomState();
          this.broadcastAdmitted({
            type: 'VOICE_ROOM_STATE',
            voiceRoom: this.serializeVoiceRoom(),
          });
        }
        break;
      }
      case 'VOICE_STATE_UPDATE': {
        const existing = this.voicePeers.get(sender.id);
        if (!existing) return;
        let nextMode = msg.targetMode ?? existing.targetMode;
        if (sender.role === 'viewer' && nextMode === 'all' && !this.voiceAllowStudentsAll) {
          nextMode = 'staff';
        }
        const nextTargetIds =
          msg.targetIds !== undefined
            ? msg.targetIds.filter((id) => id !== sender.id)
            : existing.targetIds;
        const nextMuted = msg.isMuted !== undefined ? msg.isMuted : existing.isMuted;
        const nextSpeaking = nextMuted
          ? false
          : msg.isSpeaking !== undefined
          ? msg.isSpeaking
          : existing.isSpeaking;
        this.voicePeers.set(sender.id, {
          ...existing,
          isMuted: nextMuted,
          isSpeaking: nextSpeaking,
          targetMode: nextMode,
          targetIds: nextTargetIds,
        });
        this.persistVoiceRoomState();
        this.broadcastAdmitted({
          type: 'VOICE_ROOM_STATE',
          voiceRoom: this.serializeVoiceRoom(),
        });
        break;
      }
      case 'VOICE_SIGNAL': {
        if (!this.voicePeers.has(sender.id) || !this.voicePeers.has(msg.targetParticipantId)) {
          return;
        }
        this.sendToParticipant(msg.targetParticipantId, {
          type: 'VOICE_SIGNAL_RELAY',
          fromParticipantId: sender.id,
          signalType: msg.signalType,
          payload: msg.payload,
        });
        break;
      }
      case 'VOICE_MODERATE': {
        if (sender.role !== 'creator') return;
        if (msg.action === 'mute_peer' && msg.targetParticipantId) {
          const target = this.voicePeers.get(msg.targetParticipantId);
          if (target) {
            this.voicePeers.set(msg.targetParticipantId, {
              ...target,
              isMuted: true,
              isSpeaking: false,
            });
            this.persistVoiceRoomState();
            this.sendToParticipant(msg.targetParticipantId, {
              type: 'VOICE_FORCE_MUTE',
              by: attachment.displayName,
            });
            this.broadcastAdmitted({
              type: 'VOICE_ROOM_STATE',
              voiceRoom: this.serializeVoiceRoom(),
            });
          }
        } else if (msg.action === 'allow_students_all' && typeof msg.enabled === 'boolean') {
          this.voiceAllowStudentsAll = msg.enabled;
          if (!msg.enabled) {
            for (const [pid, peer] of this.voicePeers.entries()) {
              if (peer.role === 'viewer' && peer.targetMode === 'all') {
                this.voicePeers.set(pid, { ...peer, targetMode: 'staff' });
              }
            }
          }
          this.persistVoiceRoomState();
          this.broadcastAdmitted({
            type: 'VOICE_ROOM_STATE',
            voiceRoom: this.serializeVoiceRoom(),
          });
        }
        break;
      }
      case 'LIVE_DRAW': {
        if (!sender.can_edit) return;
        const curCollab = this.getDocCollab(msg.docId);
        if (
          curCollab.mode === 'turn_taking' &&
          curCollab.holderId &&
          curCollab.holderId !== sender.id
        ) {
          return;
        }
        this.broadcastAdmitted(
          {
            type: 'LIVE_DRAW_BROADCAST',
            participantId: sender.id,
            docId: msg.docId,
            docVersion: msg.docVersion,
            page: msg.page,
            kind: msg.kind,
            payload: msg.payload,
          },
          sender.id
        );
        break;
      }
      case 'LAYOUT_UPDATE': {
        if (sender.role !== 'creator') return;
        const layout = { panelCount: msg.panelCount, panels: msg.panels };
        this.broadcastAdmitted({ type: 'LAYOUT_UPDATED', layout });
        this.setMeta('layout', JSON.stringify(layout));
        const lead = msg.panels[0];
        if (lead?.docId) {
          const presenter = { docId: lead.docId, page: lead.page ?? 1 };
          this.presenterDocCache = presenter;
          this.setMeta('presenterDoc', JSON.stringify(presenter));
          this.recordReplayEvent('navigate', lead.docId, lead.page ?? 1, attachment.displayName, {
            docId: lead.docId,
            page: lead.page ?? 1,
          });
        }
        break;
      }
      case 'BOARD_TEMPLATE_SET': {
        if (sender.role === 'creator') {
          this.setMeta('state:boardTemplate', msg.template);
          this.broadcastAdmitted({
            type: 'BOARD_TEMPLATE_UPDATED',
            template: msg.template,
            actorName: attachment.displayName,
          });
        } else if (sender.can_edit) {
          this.broadcastToRole('creator', {
            type: 'BOARD_TEMPLATE_REQUESTED',
            template: msg.template,
            requesterId: sender.id,
            requesterName: attachment.displayName,
          });
          ws.send(
            JSON.stringify({
              type: 'BOARD_TEMPLATE_PENDING',
              template: msg.template,
            })
          );
        }
        break;
      }
      case 'BOARD_TEMPLATE_DECIDE': {
        if (sender.role !== 'creator') return;
        if (msg.approved) {
          this.setMeta('state:boardTemplate', msg.template);
          this.broadcastAdmitted({
            type: 'BOARD_TEMPLATE_UPDATED',
            template: msg.template,
            actorName: attachment.displayName,
          });
        } else {
          this.sendToParticipant(msg.requesterId, {
            type: 'BOARD_TEMPLATE_DECLINED',
            template: msg.template,
          });
        }
        break;
      }
      case 'DOC_COLLAB_MODE_SET': {
        if (sender.role !== 'creator') return;
        const next = {
          mode: msg.mode,
          holderId: null,
          holderName: null,
          updatedAt: Date.now(),
        };
        this.docCollabMap[msg.docId] = next;
        this.saveJsonMeta('state:docCollab', this.docCollabMap);
        this.broadcastAdmitted({ type: 'DOC_COLLAB_UPDATED', docId: msg.docId, collab: next });
        break;
      }
      case 'DOC_TURN_ACTION': {
        if (!sender.can_edit) return;
        const cur = this.getDocCollab(msg.docId);
        if (cur.mode !== 'turn_taking') return;
        if (msg.action === 'start') {
          if (!cur.holderId || cur.holderId === sender.id) {
            const next = {
              mode: 'turn_taking' as const,
              holderId: sender.id,
              holderName: attachment.displayName,
              updatedAt: Date.now(),
            };
            this.docCollabMap[msg.docId] = next;
            this.broadcastAdmitted({ type: 'DOC_COLLAB_UPDATED', docId: msg.docId, collab: next });
            this.saveJsonMeta('state:docCollab', this.docCollabMap);
          }
        } else if (msg.action === 'stop') {
          if (cur.holderId === sender.id || sender.role === 'creator') {
            const next = {
              mode: 'turn_taking' as const,
              holderId: null,
              holderName: null,
              updatedAt: Date.now(),
            };
            this.docCollabMap[msg.docId] = next;
            this.broadcastAdmitted({ type: 'DOC_COLLAB_UPDATED', docId: msg.docId, collab: next });
            this.saveJsonMeta('state:docCollab', this.docCollabMap);
          }
        } else if (msg.action === 'force_release') {
          if (sender.role === 'creator') {
            const next = {
              mode: 'turn_taking' as const,
              holderId: null,
              holderName: null,
              updatedAt: Date.now(),
            };
            this.docCollabMap[msg.docId] = next;
            this.broadcastAdmitted({ type: 'DOC_COLLAB_UPDATED', docId: msg.docId, collab: next });
            this.saveJsonMeta('state:docCollab', this.docCollabMap);
          }
        }
        break;
      }
      case 'DELETE_DOCUMENT': {
        if (!sender.can_edit) return;
        if (msg.docId === 'wb-default') return;
        const docRow = this.sql
          .exec<{ title: string }>(
            "SELECT title FROM documents WHERE id = ? AND is_active = 1 AND kind != 'whiteboard' LIMIT 1",
            msg.docId
          )
          .toArray()[0];
        if (!docRow) return;

        // Editors cannot delete directly — send deletion approval request to the Creator!
        if (sender.role !== 'creator') {
          this.broadcastToRole('creator', {
            type: 'DELETE_DOC_REQUESTED',
            docId: msg.docId,
            docTitle: docRow.title,
            requesterId: sender.id,
            requesterName: attachment.displayName,
          });
          ws.send(
            JSON.stringify({
              type: 'DELETE_DOC_REQUEST_SENT',
              docId: msg.docId,
              docTitle: docRow.title,
            })
          );
          return;
        }

        this.performDocumentDelete(msg.docId, docRow.title, sender.id, attachment.displayName);
        break;
      }
      case 'DELETE_DOC_DECISION': {
        if (sender.role !== 'creator') return;
        if (msg.docId === 'wb-default') return;
        const docRow = this.sql
          .exec<{ title: string }>(
            "SELECT title FROM documents WHERE id = ? AND is_active = 1 AND kind != 'whiteboard' LIMIT 1",
            msg.docId
          )
          .toArray()[0];
        const docTitle = docRow?.title ?? 'file';
        if (msg.approve) {
          if (docRow) {
            this.performDocumentDelete(msg.docId, docTitle, msg.requesterId, msg.requesterName);
          }
        } else {
          this.sendToParticipant(msg.requesterId, {
            type: 'DELETE_DOC_DECLINED',
            docId: msg.docId,
            docTitle,
          });
        }
        break;
      }
      case 'DOC_CONTENT_SYNC': {
        if (!sender.can_edit) return;
        if (!this.acquireOrCheckTurn(msg.docId, sender.id, attachment.displayName)) {
          return;
        }
        const now = Date.now();
        const prevEdit = this.docEditsMap[msg.docId] ?? {};
        const editPayload: Record<string, unknown> = {
          ...prevEdit,
          isTable: msg.isTable,
          ...(msg.textContent !== undefined ? { textContent: msg.textContent } : {}),
          ...(msg.tableRows !== undefined ? { tableRows: msg.tableRows } : {}),
          ...(msg.isEditing !== undefined ? { isEditing: msg.isEditing } : {}),
          ...(msg.showWebPreview !== undefined ? { showWebPreview: msg.showWebPreview } : {}),
          ...(msg.renderMarkdown !== undefined ? { renderMarkdown: msg.renderMarkdown } : {}),
          ...(msg.showStdin !== undefined ? { showStdin: msg.showStdin } : {}),
          ...(msg.stdinText !== undefined ? { stdinText: msg.stdinText } : {}),
          ...(msg.isRunning !== undefined ? { isRunning: msg.isRunning } : {}),
          ...(msg.runResult !== undefined ? { runResult: msg.runResult } : {}),
          updatedAt: now,
        };
        this.docEditsMap[msg.docId] = editPayload;
        // Broadcast IMMEDIATELY FIRST (0ms hot-path relay, zero SQLite SELECT/JSON.parse blocking!)
        this.broadcastAdmitted(
          {
            type: 'DOC_CONTENT_UPDATED',
            docId: msg.docId,
            edit: editPayload,
          },
          sender.id
        );
        // Persist lazily (every 450ms or immediately on run results/edit-toggle) so continuous concurrent typing never stalls
        const lastSaved = this.lastDocEditPersistAt.get(msg.docId) ?? 0;
        const isMilestone =
          msg.runResult !== undefined ||
          msg.isRunning !== undefined ||
          msg.isEditing === false;
        if (isMilestone || now - lastSaved >= 450) {
          const prevTimer = this.docEditFlushTimers.get(msg.docId);
          if (prevTimer) {
            clearTimeout(prevTimer);
            this.docEditFlushTimers.delete(msg.docId);
          }
          this.lastDocEditPersistAt.set(msg.docId, now);
          this.setMeta(`doc_edit:${msg.docId}`, JSON.stringify(editPayload));
        } else if (!this.docEditFlushTimers.has(msg.docId)) {
          const docIdToFlush = msg.docId;
          const timer = setTimeout(() => {
            this.docEditFlushTimers.delete(docIdToFlush);
            const latest = this.docEditsMap[docIdToFlush];
            if (latest) {
              this.lastDocEditPersistAt.set(docIdToFlush, Date.now());
              this.setMeta(`doc_edit:${docIdToFlush}`, JSON.stringify(latest));
            }
          }, 480);
          this.docEditFlushTimers.set(docIdToFlush, timer);
        }
        // Record lightweight replay timeline milestone (debounced 1.2s or immediately on code run)
        const lastReplayAt = this.lastReplayEditAt.get(msg.docId) ?? 0;
        if (msg.runResult !== undefined && msg.runResult !== null) {
          this.lastReplayEditAt.set(msg.docId, now);
          this.recordReplayEvent('code_run', msg.docId, 1, attachment.displayName, {
            textContent: typeof editPayload.textContent === 'string' ? editPayload.textContent : undefined,
            runResult: msg.runResult,
            stdinText: typeof editPayload.stdinText === 'string' ? editPayload.stdinText : undefined,
          });
        } else if (now - lastReplayAt >= 1200) {
          this.lastReplayEditAt.set(msg.docId, now);
          this.recordReplayEvent('doc_edit', msg.docId, 1, attachment.displayName, {
            isTable: Boolean(editPayload.isTable),
            textContent: typeof editPayload.textContent === 'string' ? editPayload.textContent : undefined,
            tableRows: Array.isArray(editPayload.tableRows) ? editPayload.tableRows.slice(0, 120) : undefined,
          });
        }
        break;
      }
      case 'PRESENTER_NAVIGATE': {
        const curCollab = this.getDocCollab(msg.docId);
        const isTurnHolder =
          curCollab.mode === 'turn_taking' && curCollab.holderId === sender.id;
        if (sender.role !== 'creator' && !isTurnHolder) return;

        // An editor holding a turn may navigate pages ONLY on the file currently on the shared live board
        if (sender.role !== 'creator') {
          if (!this.presenterDocCache) {
            const rawPresenter = this.getMeta('presenterDoc');
            if (rawPresenter) {
              try {
                const parsed = JSON.parse(rawPresenter);
                if (typeof parsed?.docId === 'string') {
                  this.presenterDocCache = { docId: parsed.docId, page: Number(parsed.page) || 1 };
                }
              } catch {
                // ignore
              }
            }
          }
          const liveDocId = this.presenterDocCache?.docId ?? 'wb-default';
          if (msg.docId !== liveDocId) return;
        }

        const presenter = { docId: msg.docId, page: msg.page };
        this.presenterDocCache = presenter;
        // Broadcast IMMEDIATELY FIRST (0ms hot-path relay, zero SQLite blocking!)
        this.broadcastAdmitted({ type: 'PRESENTER_NAVIGATED', presenter }, sender.id);

        // Persist metadata after broadcast for late joiners & refresh recovery
        this.setMeta('presenterDoc', JSON.stringify(presenter));
        this.recordReplayEvent('navigate', msg.docId, msg.page, attachment.displayName, {
          docId: msg.docId,
          page: msg.page,
        });
        const layoutRaw = this.getMeta('layout');
        if (layoutRaw) {
          try {
            const layout = JSON.parse(layoutRaw);
            if (Array.isArray(layout?.panels) && layout.panels[0]?.docId === msg.docId) {
              layout.panels[0] = { ...layout.panels[0], page: msg.page };
              this.setMeta('layout', JSON.stringify(layout));
            }
          } catch {
            // ignore
          }
        }
        break;
      }
      case 'PRESENTER_SCROLL': {
        const curCollab = this.getDocCollab(msg.docId);
        // In "At a Time" (concurrent) mode, scroll sync is disabled so simultaneous workers aren't yanked around.
        if (curCollab.mode === 'concurrent') return;
        // In "One After Another" (turn_taking) mode, the active turn holder (or creator when idle) drives scroll sync!
        const allowedScroller = curCollab.holderId
          ? curCollab.holderId === sender.id
          : sender.role === 'creator';
        if (!allowedScroller) return;
        const now = Date.now();
        const prevEntry = this.presenterScrollsMap[msg.panelId];
        const zoomChanged =
          typeof msg.zoom === 'number' && msg.zoom !== prevEntry?.zoom;
        this.presenterScrollsMap[msg.panelId] = {
          docId: msg.docId,
          scrollRatioY: msg.scrollRatioY,
          scrollRatioX: msg.scrollRatioX,
          ...(typeof msg.zoom === 'number'
            ? { zoom: msg.zoom }
            : prevEntry?.docId === msg.docId && typeof prevEntry?.zoom === 'number'
            ? { zoom: prevEntry.zoom }
            : {}),
          updatedAt: now,
        };
        // Broadcast IMMEDIATELY FIRST (0ms hot-path relay, zero SQLite I/O blocking!)
        this.broadcastAdmitted(
          {
            type: 'PRESENTER_SCROLLED',
            panelId: msg.panelId,
            docId: msg.docId,
            scrollRatioY: msg.scrollRatioY,
            scrollRatioX: msg.scrollRatioX,
            ...(typeof msg.zoom === 'number' ? { zoom: msg.zoom } : {}),
          },
          sender.id
        );
        // Persist lazily (only on zoom change or every 600ms) so late joiners still get latest scroll without slowing live frames
        if (zoomChanged || now - this.lastScrollPersistAt >= 600) {
          if (this.scrollFlushTimer) {
            clearTimeout(this.scrollFlushTimer);
            this.scrollFlushTimer = null;
          }
          this.lastScrollPersistAt = now;
          this.setMeta('state:presenterScrolls', JSON.stringify(this.presenterScrollsMap));
          if (zoomChanged || now - (this.lastReplayEditAt.get(`scroll:${msg.docId}`) ?? 0) >= 1200) {
            this.lastReplayEditAt.set(`scroll:${msg.docId}`, now);
            this.recordReplayEvent('scroll', msg.docId, 1, attachment.displayName, {
              scrollRatioY: msg.scrollRatioY,
              scrollRatioX: msg.scrollRatioX ?? 0,
              zoom: typeof msg.zoom === 'number' ? msg.zoom : undefined,
            });
          }
        } else if (!this.scrollFlushTimer) {
          this.scrollFlushTimer = setTimeout(() => {
            this.scrollFlushTimer = null;
            this.lastScrollPersistAt = Date.now();
            this.setMeta('state:presenterScrolls', JSON.stringify(this.presenterScrollsMap));
          }, 620);
        }
        break;
      }
      case 'CLOCK_SYNC_PING': {
        ws.send(
          JSON.stringify({
            type: 'CLOCK_SYNC_PONG',
            t0: msg.t0,
            serverTime: Date.now(),
          })
        );
        break;
      }
      case 'VIDEO_SYNC': {
        if (sender.role !== 'creator') return;
        const playbackRate = msg.playbackRate ?? 1;
        const serverTime = Date.now();
        this.broadcastAdmitted(
          {
            type: 'VIDEO_SYNCED',
            docId: msg.docId,
            isPlaying: msg.isPlaying,
            currentTime: msg.currentTime,
            playbackRate,
            serverTime,
          },
          sender.id
        );
        const now = serverTime;
        const vidKey = `video:${msg.docId}`;
        if (!msg.isPlaying || now - (this.lastReplayEditAt.get(vidKey) ?? 0) >= 1200) {
          this.lastReplayEditAt.set(vidKey, now);
          this.recordReplayEvent('video_sync', msg.docId, 1, attachment.displayName, {
            isPlaying: msg.isPlaying,
            currentTime: msg.currentTime,
            playbackRate,
          });
        }
        break;
      }
      case 'SCREEN_SHARE_STATE': {
        const canShare = await this.canParticipantScreenShare(sender.id);
        if (!canShare) {
          ws.send(
            JSON.stringify({
              type: 'ERROR',
              message: 'Ask the creator to approve your screen share first.',
            })
          );
          return;
        }
        const transport = msg.transport ?? 'livekit';
        const maxChunkRow = this.sql
          .exec<{ max_idx: number | null }>('SELECT MAX(chunk_index) as max_idx FROM recording_chunks')
          .one();
        const startChunkIndex = msg.active ? (maxChunkRow.max_idx ?? -1) + 1 : 0;

        // Enforce 1 active screen share per participant, while allowing multiple participants to share simultaneously!
        const currentShares = this.getActiveScreenShares().filter(
          (s) => s.participantId !== sender.id
        );
        if (msg.active) {
          currentShares.push({
            participantId: sender.id,
            displayName: attachment.displayName || sender.display_name || 'Participant',
            role: sender.role,
            transport,
            startChunkIndex,
            startedAt: Date.now(),
          });
        }
        this.setMeta('screenShares', JSON.stringify(currentShares));

        // Maintain backward-compatible `screenShare` meta pointing to Creator's share (or first active share)
        const primaryShare =
          currentShares.find((s) => s.role === 'creator') ?? currentShares[0] ?? null;
        this.setMeta(
          'screenShare',
          JSON.stringify(
            primaryShare
              ? {
                  active: true,
                  creatorId: primaryShare.participantId,
                  transport: primaryShare.transport,
                  startChunkIndex: primaryShare.startChunkIndex,
                }
              : { active: false, creatorId: sender.id, transport, startChunkIndex: 0 }
          )
        );

        this.broadcastAdmitted({
          type: 'SCREEN_SHARE_UPDATED',
          active: currentShares.length > 0,
          creatorId: primaryShare?.participantId ?? sender.id,
          actorId: sender.id,
          actorName: attachment.displayName || sender.display_name || 'Participant',
          actorActive: msg.active,
          transport,
          startChunkIndex,
          shares: currentShares,
        });
        this.recordReplayEvent(
          'screen_share',
          `__screen_share__:${sender.id}`,
          1,
          attachment.displayName,
          {
            active: msg.active,
            participantId: sender.id,
            displayName: attachment.displayName,
          }
        );
        break;
      }
      case 'REQUEST_SCREEN_SHARE': {
        if (sender.role === 'creator' || sender.can_edit === 1) {
          return;
        }
        const creatorId = this.getMeta('creatorId');
        if (creatorId) {
          this.sendToParticipant(creatorId, {
            type: 'SCREEN_SHARE_REQUESTED',
            participantId: sender.id,
            displayName: attachment.displayName || sender.display_name || 'Student',
          });
        }
        break;
      }
      case 'DECIDE_SCREEN_SHARE': {
        if (sender.role !== 'creator') return;
        const current = new Set(this.getApprovedScreenSharers());
        if (msg.approve) {
          current.add(msg.participantId);
        } else {
          current.delete(msg.participantId);
        }
        const nextList = Array.from(current);
        this.setMeta('approvedScreenSharers', JSON.stringify(nextList));
        if (!msg.approve) {
          this.removeActiveScreenShare(msg.participantId);
        }
        this.broadcastAdmitted({
          type: 'SCREEN_SHARE_PERMISSIONS_UPDATED',
          approvedScreenSharers: nextList,
          targetParticipantId: msg.participantId,
          approved: msg.approve,
        });
        break;
      }
      case 'RTC_SIGNAL': {
        if (!this.getAdmittedIdsSet().has(msg.targetParticipantId)) return;
        this.sendToParticipant(msg.targetParticipantId, {
          type: 'RTC_SIGNALED',
          fromParticipantId: sender.id,
          signalType: msg.signalType,
          payload: msg.payload,
        });
        break;
      }
      case 'QUESTION_ADD': {
        if (this.mutedSenders.has(sender.id)) {
          ws.send(JSON.stringify({ type: 'ERROR', message: 'Posting temporarily muted by host.' }));
          return;
        }
        const now = Date.now();
        const lastPosted = this.questionCooldowns.get(sender.id) ?? 0;
        if (now - lastPosted < 10_000 && sender.role !== 'creator') {
          ws.send(
            JSON.stringify({
              type: 'ERROR',
              message: 'Please wait 10 seconds between questions.',
            })
          );
          return;
        }
        this.questionCooldowns.set(sender.id, now);
        const qId = crypto.randomUUID();
        const seq = this.getCurrentSeq();
        const authorDisplay = msg.isAnonymous ? 'Anonymous' : attachment.displayName;
        const roomIdForQ = this.getMeta('roomId') ?? '';
        const safeQAttachment =
          msg.attachmentR2Key && roomIdForQ && isValidRoomMediaKey(roomIdForQ, msg.attachmentR2Key)
            ? msg.attachmentR2Key
            : null;
        this.sql.exec(
          `INSERT INTO questions (id, seq, author_id, author_display, is_anonymous, doc_id, doc_version, page, anchor_x, anchor_y, video_timestamp, body, attachment_r2_key, resolution_status, supporter_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?)`,
          qId,
          seq,
          sender.id,
          authorDisplay,
          msg.isAnonymous ? 1 : 0,
          msg.docId,
          msg.docVersion,
          msg.page,
          msg.anchorX,
          msg.anchorY,
          msg.videoTimestamp,
          msg.body,
          safeQAttachment,
          now
        );
        this.broadcastAdmitted({
          type: 'QUESTION_ADDED',
          clientTempId: msg.clientTempId,
          question: {
            id: qId,
            seq,
            author_id: msg.isAnonymous ? undefined : sender.id,
            author_display: authorDisplay,
            is_anonymous: msg.isAnonymous ? 1 : 0,
            doc_id: msg.docId,
            doc_version: msg.docVersion,
            page: msg.page,
            anchor_x: msg.anchorX,
            anchor_y: msg.anchorY,
            video_timestamp: msg.videoTimestamp,
            body: msg.body,
            attachment_r2_key: safeQAttachment,
            resolution_status: 'open',
            supporter_count: 1,
            created_at: now,
          },
        });
        break;
      }
      case 'QUESTION_REPLY': {
        if (this.mutedSenders.has(sender.id)) {
          ws.send(JSON.stringify({ type: 'ERROR', message: 'Posting temporarily muted by host.' }));
          return;
        }
        const existsQ = this.sql
          .exec<{ id: string }>('SELECT id FROM questions WHERE id = ?', msg.questionId)
          .toArray();
        if (existsQ.length === 0) return;
        const rId = crypto.randomUUID();
        const seq = this.getCurrentSeq();
        const now = Date.now();
        const authorDisplay = msg.isAnonymous ? 'Anonymous' : attachment.displayName;
        const parentReplyId = msg.parentReplyId ?? null;
        const roomIdForR = this.getMeta('roomId') ?? '';
        const safeRAttachment =
          msg.attachmentR2Key && roomIdForR && isValidRoomMediaKey(roomIdForR, msg.attachmentR2Key)
            ? msg.attachmentR2Key
            : null;
        this.sql.exec(
          `INSERT INTO question_replies (id, question_id, parent_reply_id, seq, author_id, author_display, is_anonymous, body, attachment_r2_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          rId,
          msg.questionId,
          parentReplyId,
          seq,
          sender.id,
          authorDisplay,
          msg.isAnonymous ? 1 : 0,
          msg.body,
          safeRAttachment,
          now
        );
        this.broadcastAdmitted({
          type: 'QUESTION_REPLIED',
          reply: {
            id: rId,
            question_id: msg.questionId,
            parent_reply_id: parentReplyId,
            seq,
            author_id: msg.isAnonymous ? undefined : sender.id,
            author_display: authorDisplay,
            is_anonymous: msg.isAnonymous ? 1 : 0,
            body: msg.body,
            attachment_r2_key: safeRAttachment,
            created_at: now,
          },
        });
        break;
      }
      case 'QUESTION_SUPPORT': {
        const res = this.sql.exec(
          'INSERT OR IGNORE INTO question_supporters (question_id, participant_id) VALUES (?, ?)',
          msg.questionId,
          sender.id
        );
        if (res.rowsWritten > 0) {
          this.sql.exec(
            'UPDATE questions SET supporter_count = supporter_count + 1 WHERE id = ?',
            msg.questionId
          );
        }
        const updated = this.sql
          .exec<{ supporter_count: number }>(
            'SELECT supporter_count FROM questions WHERE id = ?',
            msg.questionId
          )
          .toArray();
        if (updated.length > 0 && res.rowsWritten > 0) {
          this.broadcastAdmitted({
            type: 'QUESTION_SUPPORTED',
            questionId: msg.questionId,
            supporterCount: updated[0].supporter_count,
          });
        }
        break;
      }
      case 'QUESTION_RESOLVE': {
        const q = this.sql
          .exec<{ author_id: string }>('SELECT author_id FROM questions WHERE id = ?', msg.questionId)
          .toArray();
        if (q.length === 0 || q[0].author_id !== sender.id) {
          ws.send(JSON.stringify({ type: 'ERROR', message: 'Only the asker can change resolution' }));
          return;
        }
        this.sql.exec(
          'UPDATE questions SET resolution_status = ? WHERE id = ?',
          msg.status,
          msg.questionId
        );
        this.broadcastAdmitted({
          type: 'QUESTION_RESOLVED',
          questionId: msg.questionId,
          status: msg.status,
        });
        break;
      }
      case 'FILE_ACTIVITY': {
        this.recordFileActivity(
          sender.id,
          attachment.displayName,
          sender.role as 'creator' | 'editor' | 'viewer',
          msg.docId,
          msg.page ?? 1,
          Boolean(msg.isEditing)
        );
        break;
      }
      case 'LEAVE_EARLY': {
        this.flushUnrecordedDocEditsForDeparture(attachment.displayName);
        const seq = this.getCurrentSeq();
        const maxChunk =
          this.sql
            .exec<{ idx: number | null }>('SELECT MAX(chunk_index) as idx FROM recording_chunks')
            .one().idx ?? -1;
        // Preserve can_edit for Creator & Editors so seamless re-entry keeps their exact role!
        this.sql.exec(
          "UPDATE participants SET status = 'left', left_seq = ?, left_chunk_index = ?, left_at = ? WHERE id = ?",
          seq,
          maxChunk,
          Date.now(),
          sender.id
        );
        this.invalidateParticipantsCache();
        ws.send(JSON.stringify({ type: 'LEFT_SNAPSHOT_READY', leftSeq: seq }));
        this.cleanupDepartedParticipant(sender.id, false);
        this.broadcastAdmitted(
          {
            type: 'PARTICIPANTS_UPDATED',
            participants: this.sql
              .exec('SELECT id, display_name, role, status, can_edit FROM participants ORDER BY joined_at ASC')
              .toArray(),
          },
          sender.id
        );
        break;
      }
      case 'END_ROOM': {
        if (sender.role !== 'creator') return;
        await this.endRoomInternal('creator');
        break;
      }
      case 'EXTEND_ROOM': {
        if (sender.role !== 'creator') return;
        const lc = this.getLifecycle();
        if (lc.phase === 'ended' || lc.phase === 'purged') return;
        const base = Math.max(Date.now(), lc.autoEndAt);
        const nextAutoEnd = base + EXTEND_BY_MS;
        const nextWarn = Math.max(Date.now() + 60_000, nextAutoEnd - 10 * 60 * 1000);
        const nextLc: RoomLifecycleState = {
          ...lc,
          phase: 'active',
          warnAt: nextWarn,
          autoEndAt: nextAutoEnd,
          extendedCount: lc.extendedCount + 1,
        };
        this.saveLifecycle(nextLc);
        try {
          await this.ctx.storage.setAlarm(nextWarn);
        } catch {
          // ignore
        }
        this.broadcastAdmitted({
          type: 'ROOM_EXTENDED',
          autoEndAt: nextAutoEnd,
          extendedCount: nextLc.extendedCount,
        });
        break;
      }
      case 'PURGE_ROOM_MEDIA': {
        if (sender.role !== 'creator') return;
        await this.purgeRoomMedia(sender.id);
        break;
      }
      case 'SLOW_DOWN': {
        this.slowDownSet.add(sender.id);
        this.saveJsonMeta('state:slowDown', Array.from(this.slowDownSet));
        this.broadcastAdmitted({ type: 'SLOW_DOWN_COUNT', count: this.slowDownSet.size });
        break;
      }
      case 'SLOW_DOWN_CLEAR': {
        if (sender.role !== 'creator') return;
        this.slowDownSet.clear();
        this.saveJsonMeta('state:slowDown', []);
        this.broadcastAdmitted({ type: 'SLOW_DOWN_COUNT', count: 0 });
        break;
      }
      case 'REQUEST_EDIT': {
        this.broadcastToRole('creator', {
          type: 'EDIT_REQUESTED',
          participantId: sender.id,
          displayName: attachment.displayName,
        });
        break;
      }
      case 'VOICE_QUEUE_JOIN': {
        if (!this.speakingQueue.some((q) => q.participantId === sender.id && !q.skipped)) {
          this.speakingQueue.push({
            participantId: sender.id,
            displayName: attachment.displayName,
            skipped: false,
          });
          this.saveJsonMeta('state:speakingQueue', this.speakingQueue);
          this.broadcastAdmitted({ type: 'SPEAKING_QUEUE_UPDATED', queue: this.speakingQueue });
        }
        break;
      }
      case 'VOICE_QUEUE_LEAVE': {
        this.speakingQueue = this.speakingQueue.filter((q) => q.participantId !== sender.id);
        this.saveJsonMeta('state:speakingQueue', this.speakingQueue);
        this.broadcastAdmitted({ type: 'SPEAKING_QUEUE_UPDATED', queue: this.speakingQueue });
        break;
      }
      case 'VOICE_QUEUE_SKIP': {
        if (sender.role !== 'creator') return;
        this.speakingQueue = this.speakingQueue.map((q) =>
          q.participantId === msg.participantId ? { ...q, skipped: true } : q
        );
        this.saveJsonMeta('state:speakingQueue', this.speakingQueue);
        this.broadcastAdmitted({ type: 'SPEAKING_QUEUE_UPDATED', queue: this.speakingQueue });
        break;
      }
      case 'FLAG_QUESTION': {
        let set = this.questionFlags.get(msg.questionId);
        if (!set) {
          set = new Set();
          this.questionFlags.set(msg.questionId, set);
        }
        set.add(sender.id);
        this.persistMapOfSets('state:questionFlags', this.questionFlags);
        this.broadcastAdmitted({
          type: 'QUESTION_FLAGGED',
          questionId: msg.questionId,
          flagCount: set.size,
        });
        break;
      }
      case 'MUTE_QUESTION_AUTHOR': {
        if (sender.role !== 'creator') return;
        const row = this.sql
          .exec<{ author_id: string }>('SELECT author_id FROM questions WHERE id = ?', msg.questionId)
          .toArray();
        if (row.length > 0 && row[0].author_id !== sender.id) {
          // Mutes the anonymous author in DO storage without ever unmasking identity
          this.mutedSenders.add(row[0].author_id);
          this.saveJsonMeta('state:mutedSenders', Array.from(this.mutedSenders));
          ws.send(
            JSON.stringify({
              type: 'BANNER_NOTICE',
              message: 'Anonymous author muted for this session (identity kept private).',
            })
          );
        }
        break;
      }
      case 'TOGGLE_AUTO_ADMIT': {
        if (sender.role !== 'creator') return;
        this.setMeta('autoAdmit', msg.enabled ? '1' : '0');
        this.broadcastToRole('creator', { type: 'AUTO_ADMIT_UPDATED', enabled: msg.enabled });
        break;
      }
      case 'BOOKMARK_SIGNAL': {
        // Anonymous passive confusion counter (Chen & Kizilcec, L@S 2020) — zero note text or identity exposed
        const key = `${msg.docId}:${msg.page}`;
        let set = this.bookmarkHeat.get(key);
        if (!set) {
          set = new Set();
          this.bookmarkHeat.set(key, set);
        }
        set.add(sender.id);
        this.persistMapOfSets('state:bookmarkHeat', this.bookmarkHeat);
        const heatmap: Record<string, number> = {};
        for (const [k, s] of this.bookmarkHeat.entries()) {
          if (s.size >= 2) heatmap[k] = s.size;
        }
        this.broadcastToRole('creator', { type: 'CONFUSION_HEATMAP_UPDATED', heatmap });
        break;
      }
      case 'CAPTION_LINE': {
        if (sender.role !== 'creator') return;
        const seq = this.getCurrentSeq();
        const now = Date.now();
        this.sql.exec(
          'INSERT INTO captions (seq, doc_id, page, text, created_at) VALUES (?, ?, ?, ?, ?)',
          seq,
          msg.docId,
          msg.page,
          msg.text,
          now
        );
        this.broadcastAdmitted({
          type: 'CAPTION_BROADCAST',
          caption: { seq, docId: msg.docId, page: msg.page, text: msg.text, createdAt: now },
        });
        break;
      }
      case 'TIMER_UPDATE': {
        if (sender.role !== 'creator' && !sender.can_edit) return;
        const timer = {
          mode: msg.mode,
          running: msg.running,
          remainingSec: msg.remainingSec,
          durationSec: msg.durationSec,
          updatedAt: Date.now(),
        };
        this.saveJsonMeta('state:timer', timer);
        this.broadcastAdmitted({ type: 'TIMER_UPDATED', timer });
        break;
      }
      case 'POLL_CREATE': {
        if (sender.role !== 'creator' && !sender.can_edit) return;
        const polls = this.loadJsonMeta<StoredPoll[]>('state:polls', []);
        const nextPoll: StoredPoll = {
          id: crypto.randomUUID(),
          question: msg.question,
          options: msg.options,
          votes: {},
          revealed: false,
          correctIndex: null,
          closed: false,
          createdAt: Date.now(),
        };
        polls.unshift(nextPoll);
        this.saveJsonMeta('state:polls', polls.slice(0, 20));
        this.broadcastPolls('created');
        break;
      }
      case 'POLL_VOTE': {
        const polls = this.loadJsonMeta<StoredPoll[]>('state:polls', []);
        const target = polls.find((p) => p.id === msg.pollId && !p.closed);
        if (!target || msg.optionIndex >= target.options.length) return;
        // WhatsApp-style toggle: clicking your already-selected option un-votes; clicking another switches vote
        if (target.votes[sender.id] === msg.optionIndex) {
          delete target.votes[sender.id];
        } else {
          target.votes[sender.id] = msg.optionIndex;
        }
        this.saveJsonMeta('state:polls', polls);
        this.broadcastPolls('voted');
        break;
      }
      case 'POLL_REVEAL': {
        if (sender.role !== 'creator' && !sender.can_edit) return;
        const polls = this.loadJsonMeta<StoredPoll[]>('state:polls', []);
        const target = polls.find((p) => p.id === msg.pollId);
        if (!target) return;
        target.revealed = true;
        target.correctIndex = msg.correctIndex ?? null;
        this.saveJsonMeta('state:polls', polls);
        this.broadcastPolls('revealed');
        break;
      }
      case 'POLL_CLOSE': {
        if (sender.role !== 'creator' && !sender.can_edit) return;
        const polls = this.loadJsonMeta<StoredPoll[]>('state:polls', []);
        const target = polls.find((p) => p.id === msg.pollId);
        if (!target) return;
        target.closed = true;
        this.saveJsonMeta('state:polls', polls);
        this.broadcastPolls('closed');
        break;
      }
    }
  }

  private serializePolls(viewerId: string) {
    const polls = this.loadJsonMeta<StoredPoll[]>('state:polls', []);
    const participantRows = this.sql
      .exec('SELECT id, display_name FROM participants')
      .toArray() as Array<{ id: string; display_name: string }>;
    const nameById = new Map(participantRows.map((r) => [r.id, r.display_name]));

    return polls.map((p) => {
      const counts = p.options.map(() => 0);
      const votersByOption: string[][] = p.options.map(() => []);
      let totalVotes = 0;
      for (const [voterId, optIdx] of Object.entries(p.votes)) {
        if (optIdx >= 0 && optIdx < counts.length) {
          counts[optIdx]++;
          votersByOption[optIdx].push(nameById.get(voterId) ?? 'Participant');
          totalVotes++;
        }
      }
      const myVote = typeof p.votes[viewerId] === 'number' ? p.votes[viewerId] : null;
      return {
        id: p.id,
        question: p.question,
        options: p.options,
        counts,
        votersByOption,
        totalVotes,
        myVote,
        revealed: p.revealed,
        correctIndex: p.revealed ? p.correctIndex : null,
        closed: p.closed,
        createdAt: p.createdAt,
      };
    });
  }

  private broadcastPolls(event: string) {
    const admittedIds = this.getAdmittedIdsSet();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att && admittedIds.has(att.participantId)) {
        try {
          ws.send(
            JSON.stringify({
              type: 'POLLS_UPDATED',
              event,
              polls: this.serializePolls(att.participantId),
            })
          );
        } catch {
          // ignore
        }
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    const closingAtt = ws.deserializeAttachment() as WsAttachment | null;
    try {
      const safeCode = code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000;
      ws.close(safeCode, reason);
    } catch {
      // Socket already closed
    }
    if (closingAtt?.participantId) {
      const stillConnected = this.ctx.getWebSockets().some((s) => {
        if (s === ws) return false;
        const att = s.deserializeAttachment() as WsAttachment | null;
        return att?.participantId === closingAtt.participantId;
      });
      if (!stillConnected) {
        for (const [docId, timer] of this.docEditFlushTimers.entries()) {
          clearTimeout(timer);
          this.docEditFlushTimers.delete(docId);
          const latest = this.docEditsMap[docId];
          if (latest) {
            this.setMeta(`doc_edit:${docId}`, JSON.stringify(latest));
          }
        }
        if (this.scrollFlushTimer) {
          clearTimeout(this.scrollFlushTimer);
          this.scrollFlushTimer = null;
          this.setMeta('state:presenterScrolls', JSON.stringify(this.presenterScrollsMap));
        }
        this.releaseTurnsHeldBy(closingAtt.participantId);
        if (this.fileActivityMap.delete(closingAtt.participantId)) {
          this.broadcastAdmitted({
            type: 'FILE_ACTIVITY_UPDATED',
            fileActivity: Array.from(this.fileActivityMap.values()),
          });
        }
        if (this.voicePeers.delete(closingAtt.participantId)) {
          this.persistVoiceRoomState();
          this.broadcastAdmitted({
            type: 'VOICE_ROOM_STATE',
            voiceRoom: this.serializeVoiceRoom(),
          });
        }
        this.removeActiveScreenShare(closingAtt.participantId);
        this.broadcastAdmitted({
          type: 'LINE_FOCUS_BROADCAST',
          participantId: closingAtt.participantId,
          displayName: closingAtt.displayName,
          role: closingAtt.role,
          docId: '',
          line: 0,
        });
      }
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1006, 'WebSocket error');
  }

  private recordFileActivity(
    participantId: string,
    displayName: string,
    role: 'creator' | 'editor' | 'viewer',
    docId: string,
    page: number,
    isEditing: boolean
  ) {
    const prev = this.fileActivityMap.get(participantId);
    const now = Date.now();
    if (
      prev &&
      prev.docId === docId &&
      prev.page === page &&
      prev.isEditing === isEditing &&
      now - prev.updatedAt < 4000
    ) {
      return;
    }
    this.fileActivityMap.set(participantId, {
      participantId,
      displayName,
      role,
      docId,
      page,
      isEditing,
      updatedAt: now,
    });
    this.broadcastAdmitted({
      type: 'FILE_ACTIVITY_UPDATED',
      fileActivity: Array.from(this.fileActivityMap.values()),
    });
  }

  private serializeVoiceRoom() {
    return {
      allowStudentsAll: this.voiceAllowStudentsAll,
      peers: Array.from(this.voicePeers.values()),
    };
  }

  private performDocumentDelete(
    docId: string,
    docTitle: string,
    actorId: string,
    actorName: string
  ) {
    const res = this.sql.exec(
      "UPDATE documents SET is_active = 0 WHERE id = ? AND kind != 'whiteboard'",
      docId
    );
    if (res.rowsWritten <= 0) return;

    if (docId in this.docCollabMap) {
      delete this.docCollabMap[docId];
      this.saveJsonMeta('state:docCollab', this.docCollabMap);
    }
    const pendingTimer = this.docEditFlushTimers.get(docId);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      this.docEditFlushTimers.delete(docId);
    }
    delete this.docEditsMap[docId];
    this.lastDocEditPersistAt.delete(docId);
    this.sql.exec('DELETE FROM room_meta WHERE key = ?', `doc_edit:${docId}`);

    if (this.presenterDocCache?.docId === docId) {
      const fallbackPresenter = { docId: 'wb-default', page: 1 };
      this.presenterDocCache = fallbackPresenter;
      this.setMeta('presenterDoc', JSON.stringify(fallbackPresenter));
      this.broadcastAdmitted({ type: 'PRESENTER_NAVIGATED', presenter: fallbackPresenter });
    }

    const layoutRaw = this.getMeta('layout');
    if (layoutRaw) {
      try {
        const layout = JSON.parse(layoutRaw);
        if (Array.isArray(layout?.panels)) {
          let changed = false;
          layout.panels = layout.panels.map((p: any) => {
            if (p.docId === docId) {
              changed = true;
              return { ...p, docId: 'wb-default', page: 1 };
            }
            return p;
          });
          if (changed) {
            this.setMeta('layout', JSON.stringify(layout));
            this.broadcastAdmitted({ type: 'LAYOUT_UPDATED', layout });
          }
        }
      } catch {
        // ignore malformed layout
      }
    }

    // Notify EVERYONE in the room (Creator, Editor, and Students) who deleted the file
    this.broadcastAdmitted({
      type: 'DOCUMENT_DELETED',
      docId,
      docTitle: docTitle || 'file',
      actorId,
      actorName,
    });
  }

  private sendToParticipant(participantId: string, payload: unknown) {
    const json = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att?.participantId === participantId) {
        try {
          ws.send(json);
        } catch {
          // ignore closed socket
        }
      }
    }
  }

  private broadcastToRole(role: 'creator' | 'editor' | 'viewer', payload: unknown) {
    const json = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att?.role === role) {
        try {
          ws.send(json);
        } catch {
          // ignore
        }
      }
    }
  }

  private ensureMediaTables() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS media_meta (
        r2_key TEXT PRIMARY KEY,
        content_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        chunk_count INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS media_chunks (
        r2_key TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (r2_key, chunk_index)
      );
    `);
  }

  async putMedia(
    r2Key: string,
    contentType: string,
    data: ArrayBuffer
  ): Promise<{ size: number }> {
    this.ensureMediaTables();
    const bytes = new Uint8Array(data);
    const CHUNK_SIZE = 512 * 1024; // 512 KB per SQLite row (well under 2 MB DO row limit)
    const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / CHUNK_SIZE));
    const now = Date.now();

    this.sql.exec('DELETE FROM media_chunks WHERE r2_key = ?', r2Key);
    this.sql.exec(
      `INSERT OR REPLACE INTO media_meta (r2_key, content_type, size, chunk_count, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      r2Key,
      contentType || 'application/octet-stream',
      bytes.byteLength,
      chunkCount,
      now
    );

    for (let i = 0; i < chunkCount; i++) {
      const start = i * CHUNK_SIZE;
      const end = Math.min(bytes.byteLength, start + CHUNK_SIZE);
      const slice = bytes.slice(start, end);
      this.sql.exec(
        'INSERT INTO media_chunks (r2_key, chunk_index, data) VALUES (?, ?, ?)',
        r2Key,
        i,
        slice
      );
    }

    return { size: bytes.byteLength };
  }

  async putMediaPart(
    r2Key: string,
    partOffsetBytes: number,
    data: ArrayBuffer
  ): Promise<{ ok: boolean; written: number; error?: string }> {
    this.ensureMediaTables();
    const existingMeta = this.sql
      .exec<{ r2_key: string }>('SELECT r2_key FROM media_meta WHERE r2_key = ?', r2Key)
      .toArray();
    if (existingMeta.length > 0) {
      return { ok: false, written: 0, error: 'Media key already finalized' };
    }
    const bytes = new Uint8Array(data);
    const CHUNK_SIZE = 512 * 1024;
    if (partOffsetBytes % CHUNK_SIZE !== 0) {
      return { ok: false, written: 0, error: 'Unaligned chunk offset' };
    }
    if (partOffsetBytes === 0) {
      this.sql.exec('DELETE FROM media_chunks WHERE r2_key = ?', r2Key);
    }
    const baseChunkIdx = Math.floor(partOffsetBytes / CHUNK_SIZE);
    const subChunks = Math.max(1, Math.ceil(bytes.byteLength / CHUNK_SIZE));
    for (let i = 0; i < subChunks; i++) {
      const start = i * CHUNK_SIZE;
      const end = Math.min(bytes.byteLength, start + CHUNK_SIZE);
      const slice = bytes.slice(start, end);
      this.sql.exec(
        'INSERT OR REPLACE INTO media_chunks (r2_key, chunk_index, data) VALUES (?, ?, ?)',
        r2Key,
        baseChunkIdx + i,
        slice
      );
    }
    return { ok: true, written: bytes.byteLength };
  }

  async finalizeMedia(
    r2Key: string,
    contentType: string,
    totalSize: number
  ): Promise<{ size: number }> {
    this.ensureMediaTables();
    const CHUNK_SIZE = 512 * 1024;
    const chunkCount = Math.max(1, Math.ceil(totalSize / CHUNK_SIZE));
    this.sql.exec(
      `INSERT OR REPLACE INTO media_meta (r2_key, content_type, size, chunk_count, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      r2Key,
      contentType || 'application/octet-stream',
      totalSize,
      chunkCount,
      Date.now()
    );
    return { size: totalSize };
  }

  async getMediaMeta(
    r2Key: string
  ): Promise<{ contentType: string; size: number; chunkCount: number } | null> {
    this.ensureMediaTables();
    const meta = this.sql
      .exec(
        'SELECT content_type, size, chunk_count FROM media_meta WHERE r2_key = ?',
        r2Key
      )
      .toArray()[0] as { content_type: string; size: number; chunk_count: number } | undefined;
    if (!meta) return null;
    return {
      contentType: meta.content_type,
      size: meta.size,
      chunkCount: meta.chunk_count,
    };
  }

  async getMediaChunkSlice(r2Key: string, chunkIndex: number): Promise<ArrayBuffer | null> {
    this.ensureMediaTables();
    const row = this.sql
      .exec(
        'SELECT data FROM media_chunks WHERE r2_key = ? AND chunk_index = ?',
        r2Key,
        chunkIndex
      )
      .toArray()[0] as { data: ArrayBuffer | Uint8Array } | undefined;
    if (!row) return null;
    if (row.data instanceof Uint8Array) {
      return row.data.slice().buffer;
    }
    return row.data;
  }

  async getMediaRange(
    r2Key: string,
    startByte: number,
    endByteInclusive: number
  ): Promise<ArrayBuffer | null> {
    this.ensureMediaTables();
    const CHUNK_SIZE = 512 * 1024;
    const firstChunk = Math.floor(startByte / CHUNK_SIZE);
    const lastChunk = Math.floor(endByteInclusive / CHUNK_SIZE);
    const length = endByteInclusive - startByte + 1;
    if (length <= 0) return new ArrayBuffer(0);

    const rows = this.sql
      .exec(
        'SELECT chunk_index, data FROM media_chunks WHERE r2_key = ? AND chunk_index >= ? AND chunk_index <= ? ORDER BY chunk_index ASC',
        r2Key,
        firstChunk,
        lastChunk
      )
      .toArray() as Array<{ chunk_index: number; data: ArrayBuffer | Uint8Array }>;

    if (rows.length === 0) return null;
    const out = new Uint8Array(length);
    for (const row of rows) {
      const chunkBytes =
        row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
      const chunkStart = row.chunk_index * CHUNK_SIZE;
      const chunkEnd = chunkStart + chunkBytes.byteLength - 1;
      const copyStart = Math.max(startByte, chunkStart);
      const copyEnd = Math.min(endByteInclusive, chunkEnd);
      if (copyEnd >= copyStart) {
        const srcOffset = copyStart - chunkStart;
        const dstOffset = copyStart - startByte;
        const copyLen = copyEnd - copyStart + 1;
        out.set(chunkBytes.subarray(srcOffset, srcOffset + copyLen), dstOffset);
      }
    }
    return out.buffer;
  }

  async getMedia(
    r2Key: string
  ): Promise<{ contentType: string; data: ArrayBuffer } | null> {
    this.ensureMediaTables();
    const meta = this.sql
      .exec(
        'SELECT content_type, size, chunk_count FROM media_meta WHERE r2_key = ?',
        r2Key
      )
      .toArray()[0] as { content_type: string; size: number; chunk_count: number } | undefined;
    if (!meta) return null;

    const rows = this.sql
      .exec(
        'SELECT chunk_index, data FROM media_chunks WHERE r2_key = ? ORDER BY chunk_index ASC',
        r2Key
      )
      .toArray() as Array<{ chunk_index: number; data: ArrayBuffer | Uint8Array }>;

    const out = new Uint8Array(meta.size);
    let offset = 0;
    for (const row of rows) {
      const chunk =
        row.data instanceof Uint8Array
          ? row.data
          : new Uint8Array(row.data);
      const len = Math.min(chunk.byteLength, out.byteLength - offset);
      if (len > 0) {
        out.set(chunk.subarray(0, len), offset);
        offset += len;
      }
    }

    return { contentType: meta.content_type, data: out.buffer };
  }

  async purgeAllMedia(): Promise<{ freedBytes: number }> {
    this.ensureMediaTables();
    const row = this.sql
      .exec('SELECT COALESCE(SUM(size), 0) AS total FROM media_meta')
      .toArray()[0] as { total?: number } | undefined;
    const freedBytes = Number(row?.total ?? 0);
    this.sql.exec('DELETE FROM media_chunks');
    this.sql.exec('DELETE FROM media_meta');
    return { freedBytes };
  }

  private broadcastAdmitted(payload: unknown, excludeParticipantId?: string) {
    const admittedIds = this.getAdmittedIdsSet();
    const json = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att && admittedIds.has(att.participantId) && att.participantId !== excludeParticipantId) {
        try {
          ws.send(json);
        } catch {
          // ignore
        }
      }
    }
  }
}
