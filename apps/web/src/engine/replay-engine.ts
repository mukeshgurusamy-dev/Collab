import type { BookmarkRecord } from '../lib/offline-db';
import { renderNormalizedStrokeToCanvas, type NormalizedPoint } from './ink-utils';
import { resolveDrawableOperations } from './op-resolver';

export type DrawableOp = ReturnType<typeof resolveDrawableOperations>[number];

export interface ReplayDoc {
  id: string;
  kind: string;
  slot_index: number;
  version: number;
  title: string;
  r2_key: string | null;
  page_count: number;
  created_at: number;
}

export interface ReplayOpRow {
  seq: number;
  op_id: string;
  author_id: string;
  doc_id: string;
  doc_version: number;
  page: number;
  kind: string;
  payload_json: string;
  undone: number;
  created_at: number;
}

export interface ReplayEventRow {
  id: number;
  seq: number;
  kind: 'navigate' | 'doc_edit' | 'code_run' | 'video_sync' | 'screen_share' | 'scroll';
  doc_id: string;
  page: number;
  actor_name: string;
  payload_json: string;
  created_at: number;
}

export interface ReplayQuestionRow {
  id: string;
  seq: number;
  author_display: string;
  is_anonymous: number;
  doc_id: string;
  page: number;
  body: string;
  created_at: number;
}

export interface ReplaySnapshot {
  roomTitle: string;
  snapshotSeq: number;
  documents: ReplayDoc[];
  docEdits?: Record<
    string,
    {
      isTable?: boolean;
      textContent?: string;
      tableRows?: string[][];
      stdinText?: string;
      runResult?: {
        stdout: string;
        stderr: string;
        durationMs: number;
        runtimeLabel?: string;
      } | null;
    }
  >;
  operations: ReplayOpRow[];
  replayEvents: ReplayEventRow[];
  audioClips?: Array<{
    id: number;
    r2_key: string;
    started_at: number;
    duration_ms: number;
  }>;
  recordingChunks?: Array<{
    chunk_index: number;
    r2_key: string;
    recorded_up_to_seq: number;
    duration_ms: number;
    created_at: number;
    presenter_id?: string;
    mime_type?: string;
  }>;
  questions: ReplayQuestionRow[];
}

export interface ReplayScreenSession {
  id: string;
  presenterId: string;
  startRawMs: number;
  endRawMs: number;
  startVirtualMs: number;
  endVirtualMs: number;
  durationMs: number;
  mimeType: string;
  chunks: Array<{
    chunk_index: number;
    r2_key: string;
    duration_ms: number;
    created_at: number;
    mime_type?: string;
  }>;
}

export interface ReplayAudioRange {
  id: number;
  r2_key: string;
  startRawMs: number;
  endRawMs: number;
  startVirtualMs: number;
  endVirtualMs: number;
  durationMs: number;
}

export interface TimelineEvent {
  index: number;
  id: string;
  type:
    | 'op'
    | 'navigate'
    | 'doc_edit'
    | 'code_run'
    | 'video_sync'
    | 'screen_share'
    | 'scroll'
    | 'comment'
    | 'bookmark';
  docId: string;
  page: number;
  rawCreatedAt: number;
  virtualMs: number;
  durationMs: number;
  op?: DrawableOp;
  editPayload?: {
    isTable?: boolean;
    textContent?: string;
    tableRows?: string[][];
    stdinText?: string;
    runResult?: {
      stdout: string;
      stderr: string;
      durationMs: number;
      runtimeLabel?: string;
    } | null;
  };
  videoSync?: {
    isPlaying: boolean;
    currentTime: number;
    playbackRate: number;
  };
  screenShare?: {
    active: boolean;
  };
  scrollState?: {
    scrollRatioY: number;
    scrollRatioX: number;
    zoom?: number;
  };
  comment?: {
    author: string;
    body: string;
  };
  bookmarkLabel?: string;
}

export interface ReplayChapter {
  id: string;
  label: string;
  kind: 'doc' | 'run' | 'video' | 'screen_share' | 'comment' | 'bookmark';
  virtualMs: number;
  eventIndex: number;
  docId: string;
  page: number;
}

export interface CompiledReplayTimeline {
  events: TimelineEvent[];
  chapters: ReplayChapter[];
  screenSessions: ReplayScreenSession[];
  audioRanges: ReplayAudioRange[];
  totalDurationMs: number;
  initialDocId: string;
  initialPage: number;
}

export interface ResolvedReplayFrame {
  cursorIndex: number;
  activeDocId: string;
  activePage: number;
  completedOps: DrawableOp[];
  animatingOp: { op: DrawableOp; progress: number } | null;
  codeState: {
    isTable?: boolean;
    textContent?: string;
    tableRows?: string[][];
    stdinText?: string;
    runResult?: {
      stdout: string;
      stderr: string;
      durationMs: number;
      runtimeLabel?: string;
    } | null;
  } | null;
  videoState: {
    docId: string;
    isPlaying: boolean;
    currentTime: number;
    playbackRate: number;
    eventVirtualMs: number;
  } | null;
  screenShareActive: boolean;
  screenShareSessionId: string | null;
  screenShareStartVirtualMs: number | null;
  scrollState: {
    scrollRatioY: number;
    scrollRatioX: number;
    zoom?: number;
  } | null;
  activeComment: { author: string; body: string } | null;
}

export function compileReplayTimeline(
  snapshot: ReplaySnapshot,
  bookmarks: BookmarkRecord[] = [],
  options: { skipPauses?: boolean; filterDocId?: string | null } = {}
): CompiledReplayTimeline {
  const { skipPauses = false, filterDocId = null } = options;
  const docMap = new Map(snapshot.documents.map((d) => [d.id, d]));

  interface RawItem {
    id: string;
    type: TimelineEvent['type'];
    docId: string;
    page: number;
    seq: number;
    rawCreatedAt: number;
    durationMs: number;
    op?: DrawableOp;
    editPayload?: TimelineEvent['editPayload'];
    videoSync?: TimelineEvent['videoSync'];
    screenShare?: TimelineEvent['screenShare'];
    scrollState?: TimelineEvent['scrollState'];
    comment?: TimelineEvent['comment'];
    bookmarkLabel?: string;
  }

  const raw: RawItem[] = [];

  for (const o of snapshot.operations) {
    if (filterDocId && o.doc_id !== filterDocId) continue;
    let payload: unknown = {};
    try {
      payload = JSON.parse(o.payload_json);
    } catch {
      // ignore malformed op
    }
    const durationMs =
      o.kind === 'stroke' || o.kind === 'highlighter'
        ? 650
        : o.kind === 'shape' || o.kind === 'text'
        ? 450
        : 0;
    raw.push({
      id: `op:${o.op_id}`,
      type: 'op',
      docId: o.doc_id,
      page: o.page || 1,
      seq: o.seq,
      rawCreatedAt: o.created_at || o.seq * 100,
      durationMs,
      op: {
        seq: o.seq,
        opId: o.op_id,
        authorId: o.author_id,
        docId: o.doc_id,
        docVersion: o.doc_version,
        page: o.page || 1,
        kind: o.kind,
        payload,
      },
    });
  }

  for (const ev of snapshot.replayEvents ?? []) {
    if (filterDocId && ev.doc_id !== filterDocId) continue;
    let parsed: Record<string, unknown> | undefined = undefined;
    try {
      parsed = JSON.parse(ev.payload_json) as Record<string, unknown>;
    } catch {
      // ignore
    }
    if (ev.kind === 'video_sync') {
      raw.push({
        id: `ev:${ev.id}`,
        type: 'video_sync',
        docId: ev.doc_id,
        page: 1,
        seq: ev.seq,
        rawCreatedAt: ev.created_at || ev.seq * 100,
        durationMs: 120,
        videoSync: {
          isPlaying: Boolean(parsed?.isPlaying),
          currentTime: typeof parsed?.currentTime === 'number' ? parsed.currentTime : 0,
          playbackRate: typeof parsed?.playbackRate === 'number' ? parsed.playbackRate : 1,
        },
      });
    } else if (ev.kind === 'screen_share') {
      raw.push({
        id: `ev:${ev.id}`,
        type: 'screen_share',
        docId: '__screen_share__',
        page: 1,
        seq: ev.seq,
        rawCreatedAt: ev.created_at || ev.seq * 100,
        durationMs: 120,
        screenShare: {
          active: Boolean(parsed?.active),
        },
      });
    } else if (ev.kind === 'scroll') {
      raw.push({
        id: `ev:${ev.id}`,
        type: 'scroll',
        docId: ev.doc_id,
        page: ev.page || 1,
        seq: ev.seq,
        rawCreatedAt: ev.created_at || ev.seq * 100,
        durationMs: 60,
        scrollState: {
          scrollRatioY: typeof parsed?.scrollRatioY === 'number' ? parsed.scrollRatioY : 0,
          scrollRatioX: typeof parsed?.scrollRatioX === 'number' ? parsed.scrollRatioX : 0,
          zoom: typeof parsed?.zoom === 'number' ? parsed.zoom : undefined,
        },
      });
    } else {
      raw.push({
        id: `ev:${ev.id}`,
        type: ev.kind,
        docId: ev.doc_id,
        page: ev.page || 1,
        seq: ev.seq,
        rawCreatedAt: ev.created_at || ev.seq * 100,
        durationMs: ev.kind === 'code_run' ? 200 : 80,
        editPayload: parsed as TimelineEvent['editPayload'],
      });
    }
  }

  for (const q of snapshot.questions ?? []) {
    if (filterDocId && q.doc_id !== filterDocId) continue;
    raw.push({
      id: `q:${q.id}`,
      type: 'comment',
      docId: q.doc_id,
      page: q.page || 1,
      seq: q.seq,
      rawCreatedAt: q.created_at || q.seq * 100,
      durationMs: 0,
      comment: {
        author: q.author_display,
        body: q.body,
      },
    });
  }

  for (const bm of bookmarks) {
    if (filterDocId && bm.docId !== filterDocId) continue;
    raw.push({
      id: `bm:${bm.id}`,
      type: 'bookmark',
      docId: bm.docId,
      page: bm.page || 1,
      seq: Number.MAX_SAFE_INTEGER,
      rawCreatedAt: bm.createdAt,
      durationMs: 0,
      bookmarkLabel: bm.label,
    });
  }

  // If a file has saved edits/code/CSV in snapshot.docEdits but no recorded timeline events yet,
  // synthesize a baseline milestone so the user can always view & inspect that file in Replay!
  if (snapshot.docEdits) {
    for (const [docId, edit] of Object.entries(snapshot.docEdits)) {
      if (filterDocId && docId !== filterDocId) continue;
      const hasEditEvent = raw.some(
        (r) => r.docId === docId && (r.type === 'doc_edit' || r.type === 'code_run')
      );
      if (!hasEditEvent && (edit.textContent || (edit.isTable && edit.tableRows?.length) || edit.runResult)) {
        const doc = docMap.get(docId);
        raw.push({
          id: `synth-edit:${docId}`,
          type: edit.runResult ? 'code_run' : 'doc_edit',
          docId,
          page: 1,
          seq: Number.MAX_SAFE_INTEGER - 1,
          rawCreatedAt: doc?.created_at || Date.now(),
          durationMs: 120,
          editPayload: edit,
        });
      }
    }
  }

  // Ensure EVERY uploaded room material (PDF, Image, Video, Code, CSV, Whiteboard) appears on the replay timeline
  // even if the teacher only explained it over Voice without drawing a stroke on it!
  for (const doc of snapshot.documents) {
    if (filterDocId && doc.id !== filterDocId) continue;
    const hasAnyEventForDoc = raw.some((r) => r.docId === doc.id);
    if (!hasAnyEventForDoc) {
      raw.push({
        id: `doc-intro:${doc.id}`,
        type: 'navigate',
        docId: doc.id,
        page: 1,
        seq: 0,
        rawCreatedAt: doc.created_at || 0,
        durationMs: doc.kind === 'video' ? 1000 : 120,
      });
    }
  }

  // Group recorded screen-share chunks into contiguous playable sessions (by presenter_id + >20s gap boundary)
  const rawRecChunks = [...(snapshot.recordingChunks ?? [])].sort(
    (a, b) => a.chunk_index - b.chunk_index
  );
  const rawScreenSessions: Array<{
    id: string;
    presenterId: string;
    startRawMs: number;
    endRawMs: number;
    durationMs: number;
    mimeType: string;
    chunks: typeof rawRecChunks;
  }> = [];

  if (rawRecChunks.length > 0 && (!filterDocId || filterDocId === '__screen_share__')) {
    for (const ch of rawRecChunks) {
      const pid = String(ch.presenter_id || 'presenter');
      const chDur = Math.max(500, ch.duration_ms || 2500);
      const chEnd = ch.created_at || Date.now();
      const chStart = Math.max(0, chEnd - chDur);
      const last = rawScreenSessions[rawScreenSessions.length - 1];
      if (
        last &&
        last.presenterId === pid &&
        chStart - last.endRawMs < 20_000
      ) {
        last.chunks.push(ch);
        last.endRawMs = Math.max(last.endRawMs, chEnd);
        last.durationMs += chDur;
      } else {
        const mime =
          ch.mime_type ||
          (ch.r2_key.toLowerCase().endsWith('.mp4') ? 'video/mp4' : 'video/webm');
        rawScreenSessions.push({
          id: `screen-${rawScreenSessions.length + 1}`,
          presenterId: pid,
          startRawMs: chStart,
          endRawMs: chEnd,
          durationMs: chDur,
          mimeType: mime,
          chunks: [ch],
        });
      }
    }

    // Ensure every real screen recording session has explicit start & end markers on the timeline!
    for (const sess of rawScreenSessions) {
      const hasStartNear = raw.some(
        (r) =>
          r.type === 'screen_share' &&
          r.screenShare?.active &&
          Math.abs(r.rawCreatedAt - sess.startRawMs) < 15_000
      );
      if (!hasStartNear) {
        raw.push({
          id: `rec-start:${sess.id}`,
          type: 'screen_share',
          docId: '__screen_share__',
          page: 1,
          seq: sess.chunks[0]?.recorded_up_to_seq || 0,
          rawCreatedAt: sess.startRawMs,
          durationMs: 0,
          screenShare: { active: true },
        });
      }
      const hasStopNear = raw.some(
        (r) =>
          r.type === 'screen_share' &&
          !r.screenShare?.active &&
          r.rawCreatedAt >= sess.startRawMs &&
          r.rawCreatedAt <= sess.endRawMs + 15_000
      );
      if (!hasStopNear) {
        raw.push({
          id: `rec-end:${sess.id}`,
          type: 'screen_share',
          docId: '__screen_share__',
          page: 1,
          seq: sess.chunks[sess.chunks.length - 1]?.recorded_up_to_seq || 0,
          rawCreatedAt: sess.endRawMs,
          durationMs: 0,
          screenShare: { active: false },
        });
      }
    }
  }

  raw.sort((a, b) => a.rawCreatedAt - b.rawCreatedAt || a.seq - b.seq);

  // Establish a unified wall-clock origin across ALL events, voice clips, and screen recordings
  const allStartCandidates: number[] = [];
  if (raw.length > 0 && raw[0].rawCreatedAt > 0) allStartCandidates.push(raw[0].rawCreatedAt);
  for (const clip of snapshot.audioClips ?? []) {
    if (clip.started_at > 0) allStartCandidates.push(clip.started_at);
  }
  for (const sess of rawScreenSessions) {
    if (sess.startRawMs > 0) allStartCandidates.push(sess.startRawMs);
  }
  const classOriginMs = allStartCandidates.length > 0 ? Math.min(...allStartCandidates) : 0;

  const isInsideMediaWindow = (rawMs: number): boolean => {
    for (const sess of rawScreenSessions) {
      if (rawMs >= sess.startRawMs && rawMs <= sess.endRawMs) return true;
    }
    for (const clip of snapshot.audioClips ?? []) {
      const s = clip.started_at || 0;
      const e = s + Math.max(500, clip.duration_ms || 1000);
      if (rawMs >= s && rawMs <= e) return true;
    }
    return false;
  };

  // True 1:1 sequential wall-clock timing by default (keeps strokes, files, voice audio & screen recordings
  // 100% locked together in exact real order!); optional Skip Pauses compresses ONLY silent idle gaps > 2.5s!
  const MAX_IDLE_GAP_MS = skipPauses ? 2500 : 60_000;
  const COMPRESSED_GAP_MS = skipPauses ? 900 : 60_000;

  const events: TimelineEvent[] = [];
  const chapters: ReplayChapter[] = [];
  const rawToVirtualAnchors: Array<{ rawMs: number; virtualMs: number }> = [
    { rawMs: classOriginMs, virtualMs: 0 },
  ];

  let virtualMs = 0;
  let lastRawMs = classOriginMs;
  let lastDocKey = '';

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const delta = Math.max(0, item.rawCreatedAt - lastRawMs);
    const mediaActive = isInsideMediaWindow(lastRawMs + delta / 2);
    const stepDelta =
      !mediaActive && delta > MAX_IDLE_GAP_MS ? COMPRESSED_GAP_MS : delta;
    virtualMs += stepDelta;
    lastRawMs = Math.max(lastRawMs, item.rawCreatedAt);
    rawToVirtualAnchors.push({ rawMs: lastRawMs, virtualMs });

    const ev: TimelineEvent = {
      index: i,
      id: item.id,
      type: item.type,
      docId: item.docId,
      page: item.page,
      rawCreatedAt: item.rawCreatedAt,
      virtualMs,
      durationMs: item.durationMs,
      op: item.op,
      editPayload: item.editPayload,
      videoSync: item.videoSync,
      screenShare: item.screenShare,
      scrollState: item.scrollState,
      comment: item.comment,
      bookmarkLabel: item.bookmarkLabel,
    };
    events.push(ev);

    // Semantic Chapter Marker extraction
    if (item.type === 'screen_share' && item.screenShare?.active) {
      lastDocKey = '__screen_share__:1';
      chapters.push({
        id: `ch-screen-${i}`,
        label: 'Screen Recording',
        kind: 'screen_share',
        virtualMs,
        eventIndex: i,
        docId: '__screen_share__',
        page: 1,
      });
    } else if (item.type !== 'screen_share' && item.type !== 'scroll') {
      const doc = docMap.get(item.docId);
      const docTitle = doc ? (doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title) : 'Board';
      const docKey = `${item.docId}:${item.page}`;
      if (item.type === 'comment' && item.comment) {
        chapters.push({
          id: `ch-q-${i}`,
          label: `${item.comment.author}: ${item.comment.body.slice(0, 26)}`,
          kind: 'comment',
          virtualMs,
          eventIndex: i,
          docId: item.docId,
          page: item.page,
        });
      } else if (item.type === 'bookmark') {
        chapters.push({
          id: `ch-bm-${i}`,
          label: item.bookmarkLabel ?? `Bookmark (${docTitle})`,
          kind: 'bookmark',
          virtualMs,
          eventIndex: i,
          docId: item.docId,
          page: item.page,
        });
      } else if (docKey !== lastDocKey) {
        lastDocKey = docKey;
        const pageSuffix = doc?.kind === 'pdf' ? ` p.${item.page}` : '';
        chapters.push({
          id: `ch-doc-${i}`,
          label: `${docTitle}${pageSuffix}`,
          kind: doc?.kind === 'video' ? 'video' : 'doc',
          virtualMs,
          eventIndex: i,
          docId: item.docId,
          page: item.page,
        });
      } else if (item.type === 'code_run') {
        chapters.push({
          id: `ch-run-${i}`,
          label: `Run ${docTitle}`,
          kind: 'run',
          virtualMs,
          eventIndex: i,
          docId: item.docId,
          page: item.page,
        });
      }
    }
  }

  // Helper to project any wall-clock timestamp (audio clip or screen session) cleanly onto virtualMs
  const mapRawToVirtual = (rawTs: number): number => {
    if (rawToVirtualAnchors.length === 0) return Math.max(0, rawTs - classOriginMs);
    let anchor = rawToVirtualAnchors[0];
    for (let i = 1; i < rawToVirtualAnchors.length; i++) {
      if (rawToVirtualAnchors[i].rawMs <= rawTs) {
        anchor = rawToVirtualAnchors[i];
      } else {
        break;
      }
    }
    return anchor.virtualMs + Math.max(0, rawTs - anchor.rawMs);
  };

  const screenSessions: ReplayScreenSession[] = rawScreenSessions.map((sess) => {
    const startVirtualMs = mapRawToVirtual(sess.startRawMs);
    const endVirtualMs = startVirtualMs + Math.max(1000, sess.durationMs);
    return {
      ...sess,
      startVirtualMs,
      endVirtualMs,
    };
  });

  const audioRanges: ReplayAudioRange[] = (snapshot.audioClips ?? [])
    .slice()
    .sort((a, b) => (a.started_at || 0) - (b.started_at || 0))
    .map((clip) => {
      const dur = Math.max(500, clip.duration_ms || 1000);
      const startRawMs = clip.started_at || classOriginMs;
      const startVirtualMs = mapRawToVirtual(startRawMs);
      return {
        id: clip.id,
        r2_key: clip.r2_key,
        startRawMs,
        endRawMs: startRawMs + dur,
        startVirtualMs,
        endVirtualMs: startVirtualMs + dur,
        durationMs: dur,
      };
    });

  const lastEv = events[events.length - 1];
  const eventsDurationMs = lastEv ? lastEv.virtualMs + lastEv.durationMs + 500 : 0;
  const maxAudioEndMs = audioRanges.reduce((m, r) => Math.max(m, r.endVirtualMs), 0);
  const maxScreenEndMs = screenSessions.reduce((m, s) => Math.max(m, s.endVirtualMs), 0);
  const totalDurationMs = Math.max(eventsDurationMs, maxAudioEndMs, maxScreenEndMs);
  const fallbackDoc =
    (filterDocId ? docMap.get(filterDocId) : undefined) ?? snapshot.documents[0];

  return {
    events,
    chapters,
    screenSessions,
    audioRanges,
    totalDurationMs,
    initialDocId: events[0]?.docId ?? fallbackDoc?.id ?? 'wb-default',
    initialPage: events[0]?.page ?? 1,
  };
}

/**
 * O(log N) binary-search frame resolver (rrweb pattern) — instant 60fps scrubbing across thousands of strokes.
 */
export function resolveReplayFrame(
  timeline: CompiledReplayTimeline,
  snapshot: ReplaySnapshot,
  virtualMs: number
): ResolvedReplayFrame {
  const { events, screenSessions } = timeline;

  // Check if playhead is currently inside a recorded Screen Share session window
  const activeScreenSess =
    screenSessions.find((s) => virtualMs >= s.startVirtualMs && virtualMs <= s.endVirtualMs) ??
    null;

  if (events.length === 0) {
    return {
      cursorIndex: -1,
      activeDocId: activeScreenSess ? '__screen_share__' : timeline.initialDocId,
      activePage: timeline.initialPage,
      completedOps: [],
      animatingOp: null,
      codeState: snapshot.docEdits?.[timeline.initialDocId] ?? null,
      videoState: null,
      screenShareActive: Boolean(activeScreenSess),
      screenShareSessionId: activeScreenSess?.id ?? null,
      screenShareStartVirtualMs: activeScreenSess?.startVirtualMs ?? null,
      scrollState: null,
      activeComment: null,
    };
  }

  // Binary search for the latest event with ev.virtualMs <= virtualMs
  let lo = 0;
  let hi = events.length - 1;
  let cursor = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].virtualMs <= virtualMs) {
      cursor = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (cursor < 0) {
    return {
      cursorIndex: -1,
      activeDocId: activeScreenSess ? '__screen_share__' : timeline.initialDocId,
      activePage: timeline.initialPage,
      completedOps: [],
      animatingOp: null,
      codeState: null,
      videoState: null,
      screenShareActive: Boolean(activeScreenSess),
      screenShareSessionId: activeScreenSess?.id ?? null,
      screenShareStartVirtualMs: activeScreenSess?.startVirtualMs ?? null,
      scrollState: null,
      activeComment: null,
    };
  }

  // Walk sequentially 0..cursor so comments & bookmarks NEVER hijack the active stage!
  let activeDocId = timeline.initialDocId;
  let activePage = timeline.initialPage;
  let screenShareFlag = false;
  let screenShareStartVirtualMs: number | null = null;
  let activeComment: ResolvedReplayFrame['activeComment'] = null;

  for (let i = 0; i <= cursor; i++) {
    const ev = events[i];
    if (ev.type === 'comment' && ev.comment) {
      if (virtualMs - ev.virtualMs <= 4000) {
        activeComment = ev.comment;
      }
      continue;
    }
    if (ev.type === 'bookmark') continue;
    if (ev.type === 'screen_share' && ev.screenShare) {
      screenShareFlag = ev.screenShare.active;
      if (ev.screenShare.active) {
        screenShareStartVirtualMs = ev.virtualMs;
        activeDocId = '__screen_share__';
        activePage = 1;
      }
      continue;
    }
    if (ev.docId && ev.docId !== '__screen_share__') {
      if (ev.type === 'navigate' || ev.type === 'op' || ev.type === 'doc_edit' || ev.type === 'code_run' || ev.type === 'video_sync') {
        activeDocId = ev.docId;
        activePage = ev.page || 1;
        if (ev.type === 'navigate') screenShareFlag = false;
      }
    }
  }

  const rawOpsForView: DrawableOp[] = [];
  let animatingOp: { op: DrawableOp; progress: number } | null = null;
  let latestCodeState: ResolvedReplayFrame['codeState'] = null;
  let latestVideoState: ResolvedReplayFrame['videoState'] = null;
  let latestScrollState: ResolvedReplayFrame['scrollState'] = null;

  for (let i = 0; i <= cursor; i++) {
    const ev = events[i];
    if (ev.docId === activeDocId && (ev.type === 'doc_edit' || ev.type === 'code_run') && ev.editPayload) {
      latestCodeState = {
        ...(latestCodeState ?? {}),
        ...ev.editPayload,
      };
    }
    if (ev.docId === activeDocId && ev.type === 'video_sync' && ev.videoSync) {
      const elapsedSec = ev.videoSync.isPlaying
        ? Math.max(0, (virtualMs - ev.virtualMs) / 1000) * (ev.videoSync.playbackRate || 1)
        : 0;
      latestVideoState = {
        docId: ev.docId,
        isPlaying: ev.videoSync.isPlaying,
        currentTime: ev.videoSync.currentTime + elapsedSec,
        playbackRate: ev.videoSync.playbackRate || 1,
        eventVirtualMs: ev.virtualMs,
      };
    }
    if (ev.docId === activeDocId && ev.type === 'scroll' && ev.scrollState) {
      latestScrollState = ev.scrollState;
    }
    if (ev.type === 'op' && ev.op && ev.docId === activeDocId && ev.page === activePage) {
      const endMs = ev.virtualMs + ev.durationMs;
      if (i === cursor && ev.durationMs > 0 && virtualMs < endMs) {
        const progress = Math.min(1, Math.max(0.04, (virtualMs - ev.virtualMs) / ev.durationMs));
        animatingOp = { op: ev.op, progress };
      } else {
        rawOpsForView.push(ev.op);
      }
    }
  }

  // Fallback to final snapshot code state if this file had no recorded edit milestones
  if (!latestCodeState && snapshot.docEdits?.[activeDocId]) {
    latestCodeState = snapshot.docEdits[activeDocId];
  }

  const showScreen = Boolean(activeScreenSess) || (screenShareFlag && screenSessions.length > 0);
  const resolvedScreenSess = activeScreenSess ?? (showScreen ? screenSessions[0] ?? null : null);

  return {
    cursorIndex: cursor,
    activeDocId,
    activePage,
    completedOps: resolveDrawableOperations(rawOpsForView),
    animatingOp,
    codeState: latestCodeState,
    videoState: latestVideoState,
    screenShareActive: showScreen,
    screenShareSessionId: resolvedScreenSess?.id ?? null,
    screenShareStartVirtualMs: resolvedScreenSess?.startVirtualMs ?? screenShareStartVirtualMs,
    scrollState: latestScrollState,
    activeComment,
  };
}

/**
 * Renders completed ops + progressive Khan-Academy stroke animation onto a 2D canvas.
 */
export function renderReplayInkToCanvas(
  ctx: CanvasRenderingContext2D,
  completedOps: DrawableOp[],
  animatingOp: { op: DrawableOp; progress: number } | null,
  width: number,
  height: number,
  darkMode = false
) {
  ctx.clearRect(0, 0, width, height);
  const stageScale = Math.max(0.5, Math.min(1.5, width / 900));

  const adaptColor = (hex?: string) => {
    const col = hex || '#18181B';
    if (!darkMode) return col;
    const low = col.toLowerCase();
    if (low === '#18181b' || low === '#000000' || low === '#111827') return '#F4F4F5';
    return col;
  };

  const drawSingleOp = (op: DrawableOp, progress = 1) => {
    try {
      if (op.kind === 'stroke' || op.kind === 'highlighter') {
        const p = op.payload as { points?: NormalizedPoint[]; color?: string; size?: number };
        if (!Array.isArray(p.points) || p.points.length === 0) return;
        const pts =
          progress < 1
            ? p.points.slice(0, Math.max(2, Math.ceil(p.points.length * progress)))
            : p.points;
        renderNormalizedStrokeToCanvas(
          ctx,
          pts,
          width,
          height,
          adaptColor(p.color),
          (Number(p.size) || 4) * stageScale,
          op.kind === 'highlighter'
        );
      } else if (op.kind === 'shape') {
        const s = op.payload as {
          shape?: 'rect' | 'circle' | 'line' | 'arrow';
          x1: number;
          y1: number;
          x2: number;
          y2: number;
          color?: string;
          size?: number;
        };
        const x1 = s.x1 * width;
        const y1 = s.y1 * height;
        const x2 = (s.x1 + (s.x2 - s.x1) * progress) * width;
        const y2 = (s.y1 + (s.y2 - s.y1) * progress) * height;
        const sw = (Number(s.size) || 4) * stageScale;
        ctx.save();
        ctx.strokeStyle = adaptColor(s.color);
        ctx.lineWidth = sw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (s.shape === 'rect') {
          ctx.strokeRect(
            Math.min(x1, x2),
            Math.min(y1, y2),
            Math.abs(x2 - x1),
            Math.abs(y2 - y1)
          );
        } else if (s.shape === 'circle') {
          ctx.beginPath();
          ctx.ellipse(
            (x1 + x2) / 2,
            (y1 + y2) / 2,
            Math.max(1, Math.abs(x2 - x1) / 2),
            Math.max(1, Math.abs(y2 - y1) / 2),
            0,
            0,
            Math.PI * 2
          );
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          if (s.shape !== 'line' && progress > 0.75) {
            const angle = Math.atan2(y2 - y1, x2 - x1);
            const head = (10 + (Number(s.size) || 4)) * stageScale;
            ctx.beginPath();
            ctx.moveTo(
              x2 - head * Math.cos(angle - Math.PI / 6),
              y2 - head * Math.sin(angle - Math.PI / 6)
            );
            ctx.lineTo(x2, y2);
            ctx.lineTo(
              x2 - head * Math.cos(angle + Math.PI / 6),
              y2 - head * Math.sin(angle + Math.PI / 6)
            );
            ctx.stroke();
          }
        }
        ctx.restore();
      } else if (op.kind === 'text') {
        const t = op.payload as {
          x: number;
          y: number;
          text?: string;
          color?: string;
          fontSize?: number;
        };
        if (!t.text) return;
        const shownText =
          progress < 1 ? t.text.slice(0, Math.max(1, Math.ceil(t.text.length * progress))) : t.text;
        const fs = Math.max(9, (Number(t.fontSize) || 18) * stageScale);
        const lineH = fs * 1.28;
        ctx.save();
        ctx.fillStyle = adaptColor(t.color);
        ctx.font = `600 ${fs}px Inter, system-ui, -apple-system, sans-serif`;
        const lines = shownText.split('\n');
        for (let li = 0; li < lines.length; li++) {
          ctx.fillText(lines[li], t.x * width, t.y * height + li * lineH);
        }
        ctx.restore();
      }
    } catch {
      // Skip malformed op cleanly
    }
  };

  for (const op of completedOps) {
    drawSingleOp(op, 1);
  }
  if (animatingOp) {
    drawSingleOp(animatingOp.op, animatingOp.progress);
  }
}
