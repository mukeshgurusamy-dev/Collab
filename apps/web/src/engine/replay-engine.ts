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
  kind: 'navigate' | 'doc_edit' | 'code_run';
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
  questions: ReplayQuestionRow[];
}

export interface TimelineEvent {
  index: number;
  id: string;
  type: 'op' | 'navigate' | 'doc_edit' | 'code_run' | 'comment' | 'bookmark';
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
  comment?: {
    author: string;
    body: string;
  };
  bookmarkLabel?: string;
}

export interface ReplayChapter {
  id: string;
  label: string;
  kind: 'doc' | 'run' | 'comment' | 'bookmark';
  virtualMs: number;
  eventIndex: number;
  docId: string;
  page: number;
}

export interface CompiledReplayTimeline {
  events: TimelineEvent[];
  chapters: ReplayChapter[];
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
  activeComment: { author: string; body: string } | null;
}

export function compileReplayTimeline(
  snapshot: ReplaySnapshot,
  bookmarks: BookmarkRecord[] = [],
  options: { skipPauses?: boolean; filterDocId?: string | null } = {}
): CompiledReplayTimeline {
  const { skipPauses = true, filterDocId = null } = options;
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
        ? 260
        : o.kind === 'shape' || o.kind === 'text'
        ? 140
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
    let parsed: TimelineEvent['editPayload'] = undefined;
    try {
      parsed = JSON.parse(ev.payload_json);
    } catch {
      // ignore
    }
    raw.push({
      id: `ev:${ev.id}`,
      type: ev.kind,
      docId: ev.doc_id,
      page: ev.page || 1,
      seq: ev.seq,
      rawCreatedAt: ev.created_at || ev.seq * 100,
      durationMs: ev.kind === 'code_run' ? 200 : 80,
      editPayload: parsed,
    });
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

  // Ensure EVERY uploaded room material (PDF, Image, Code, CSV, Whiteboard) appears on the replay timeline
  // even if the teacher only explained it over Voice without drawing a stroke on it!
  for (const doc of snapshot.documents) {
    if (doc.kind === 'video') continue;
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
        durationMs: 120,
      });
    }
  }

  raw.sort((a, b) => a.rawCreatedAt - b.rawCreatedAt || a.seq - b.seq);

  // asciinema-style Idle-Time Compression: clamp long silent pauses so revision feels crisp
  const MAX_IDLE_GAP_MS = skipPauses ? 1800 : 10000;
  const COMPRESSED_GAP_MS = skipPauses ? 620 : 10000;
  const MIN_STEP_GAP_MS = 180;

  const events: TimelineEvent[] = [];
  const chapters: ReplayChapter[] = [];
  let virtualMs = 250;
  let lastDocKey = '';

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (i > 0) {
      const prev = raw[i - 1];
      const delta = Math.max(0, item.rawCreatedAt - prev.rawCreatedAt);
      const clampedDelta =
        delta > MAX_IDLE_GAP_MS
          ? COMPRESSED_GAP_MS
          : Math.max(MIN_STEP_GAP_MS, delta);
      virtualMs += clampedDelta;
    }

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
      comment: item.comment,
      bookmarkLabel: item.bookmarkLabel,
    };
    events.push(ev);

    // Semantic Chapter Marker extraction (Sweller CLT chunking)
    const doc = docMap.get(item.docId);
    const docTitle = doc ? (doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title) : 'Board';
    const docKey = `${item.docId}:${item.page}`;
    if (docKey !== lastDocKey) {
      lastDocKey = docKey;
      const pageSuffix = doc?.kind === 'pdf' ? ` p.${item.page}` : '';
      chapters.push({
        id: `ch-doc-${i}`,
        label: `${docTitle}${pageSuffix}`,
        kind: 'doc',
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
    } else if (item.type === 'comment' && item.comment) {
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
    }
  }

  const lastEv = events[events.length - 1];
  const eventsDurationMs = lastEv ? lastEv.virtualMs + lastEv.durationMs + 500 : 0;
  const totalAudioDurationMs = (snapshot.audioClips ?? []).reduce(
    (acc, clip) => acc + Math.max(0, clip.duration_ms || 0),
    0
  );
  const totalDurationMs = Math.max(eventsDurationMs, totalAudioDurationMs);
  const fallbackDoc =
    (filterDocId ? docMap.get(filterDocId) : undefined) ?? snapshot.documents[0];

  return {
    events,
    chapters,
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
  const { events } = timeline;
  if (events.length === 0) {
    return {
      cursorIndex: -1,
      activeDocId: timeline.initialDocId,
      activePage: timeline.initialPage,
      completedOps: [],
      animatingOp: null,
      codeState: snapshot.docEdits?.[timeline.initialDocId] ?? null,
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
      activeDocId: timeline.initialDocId,
      activePage: timeline.initialPage,
      completedOps: [],
      animatingOp: null,
      codeState: null,
      activeComment: null,
    };
  }

  const currentEv = events[cursor];
  const activeDocId = currentEv.docId;
  const activePage = currentEv.page;

  const rawOpsForView: DrawableOp[] = [];
  let animatingOp: { op: DrawableOp; progress: number } | null = null;
  let latestCodeState: ResolvedReplayFrame['codeState'] = null;
  let activeComment: ResolvedReplayFrame['activeComment'] = null;

  for (let i = 0; i <= cursor; i++) {
    const ev = events[i];
    if (ev.docId === activeDocId && (ev.type === 'doc_edit' || ev.type === 'code_run') && ev.editPayload) {
      latestCodeState = {
        ...(latestCodeState ?? {}),
        ...ev.editPayload,
      };
    }
    if (ev.type === 'comment' && ev.comment && virtualMs - ev.virtualMs <= 3600) {
      activeComment = ev.comment;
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

  return {
    cursorIndex: cursor,
    activeDocId,
    activePage,
    completedOps: resolveDrawableOperations(rawOpsForView),
    animatingOp,
    codeState: latestCodeState,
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
        ctx.save();
        ctx.fillStyle = adaptColor(t.color);
        ctx.font = `600 ${fs}px Inter, system-ui, -apple-system, sans-serif`;
        ctx.fillText(shownText, t.x * width, t.y * height);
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
