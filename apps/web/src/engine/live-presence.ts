export interface EphemeralCursor {
  participantId: string;
  displayName: string;
  docId: string;
  page: number;
  x: number;
  y: number;
  isLaser: boolean;
  updatedAt: number;
}

export interface EphemeralLiveDraw {
  participantId: string;
  docId: string;
  docVersion: number;
  page: number;
  kind: 'stroke' | 'highlighter' | 'rect' | 'arrow' | 'move';
  payload: unknown;
  updatedAt: number;
}

export interface EphemeralScroll {
  docId: string;
  scrollRatioY: number;
  scrollRatioX: number;
  zoom?: number;
  updatedAt: number;
}

export interface EphemeralLineFocus {
  participantId: string;
  displayName: string;
  role: 'creator' | 'editor' | 'viewer';
  docId: string;
  line: number;
  updatedAt: number;
}

export interface EphemeralDocEditEvent {
  docId: string;
  edit: Record<string, any>;
  fromSelf: boolean;
}

const cursorsMap = new Map<string, EphemeralCursor>();
const cursorListListeners = new Set<() => void>();

const liveDrawsMap = new Map<string, EphemeralLiveDraw>();
const movingOpListeners = new Set<() => void>();

const scrollMap = new Map<string, EphemeralScroll>();
const scrollListeners = new Map<string, Set<(scroll: EphemeralScroll) => void>>();

const lineFocusMap = new Map<string, EphemeralLineFocus>();
const lineFocusListeners = new Map<string, Set<() => void>>();

const docEditsBusMap = new Map<string, Record<string, any>>();
const docEditsBusListeners = new Map<string, Set<(ev: EphemeralDocEditEvent) => void>>();

function notifyCursorList() {
  for (const fn of cursorListListeners) fn();
}

function notifyMovingOps() {
  for (const fn of movingOpListeners) fn();
}

export function upsertEphemeralCursor(cursor: EphemeralCursor): void {
  const prev = cursorsMap.get(cursor.participantId);
  cursorsMap.set(cursor.participantId, cursor);
  // Only notify React when a participant appears or switches doc/page/laser mode;
  // pure (x, y) movements are read directly by CursorOverlay's 120-240Hz rAF loop with ZERO React re-renders!
  if (
    !prev ||
    prev.docId !== cursor.docId ||
    prev.page !== cursor.page ||
    prev.isLaser !== cursor.isLaser ||
    cursor.updatedAt - prev.updatedAt > 7500
  ) {
    notifyCursorList();
  }
}

export function getEphemeralCursor(participantId: string): EphemeralCursor | undefined {
  return cursorsMap.get(participantId);
}

export function getAllEphemeralCursors(): EphemeralCursor[] {
  return Array.from(cursorsMap.values());
}

export function subscribeCursorPresence(listener: () => void): () => void {
  cursorListListeners.add(listener);
  return () => {
    cursorListListeners.delete(listener);
  };
}

export function upsertEphemeralLiveDraw(draw: EphemeralLiveDraw): void {
  const prev = liveDrawsMap.get(draw.participantId);
  liveDrawsMap.set(draw.participantId, draw);
  const prevMoveOp =
    prev?.kind === 'move' ? (prev.payload as { opId?: string } | undefined)?.opId : undefined;
  const nextMoveOp =
    draw.kind === 'move' ? (draw.payload as { opId?: string } | undefined)?.opId : undefined;
  // Only notify static canvas when a drag-move target starts/changes; strokes/shapes run purely in 120Hz rAF!
  if (prevMoveOp !== nextMoveOp) {
    notifyMovingOps();
  }
}

export function clearEphemeralLiveDraw(participantId: string): void {
  const prev = liveDrawsMap.get(participantId);
  if (!prev) return;
  liveDrawsMap.delete(participantId);
  if (prev.kind === 'move') {
    notifyMovingOps();
  }
}

export function getEphemeralLiveDraws(): IterableIterator<EphemeralLiveDraw> {
  return liveDrawsMap.values();
}

export function getRemoteMovingOpIds(docId: string, docVersion: number, page: number): string[] {
  const now = Date.now();
  const out: string[] = [];
  for (const d of liveDrawsMap.values()) {
    if (
      d.kind === 'move' &&
      d.docId === docId &&
      d.docVersion === docVersion &&
      d.page === page &&
      now - d.updatedAt <= 4000
    ) {
      const opId = (d.payload as { opId?: string } | undefined)?.opId;
      if (opId) out.push(opId);
    }
  }
  return out;
}

export function subscribeRemoteMovingOps(listener: () => void): () => void {
  movingOpListeners.add(listener);
  return () => {
    movingOpListeners.delete(listener);
  };
}

export function upsertEphemeralScroll(panelId: string, scroll: EphemeralScroll): void {
  scrollMap.set(panelId, scroll);
  const listeners = scrollListeners.get(panelId);
  if (listeners) {
    for (const fn of listeners) fn(scroll);
  }
}

export function getEphemeralScroll(panelId: string): EphemeralScroll | undefined {
  return scrollMap.get(panelId);
}

export function subscribeEphemeralScroll(
  panelId: string,
  listener: (scroll: EphemeralScroll) => void
): () => void {
  let set = scrollListeners.get(panelId);
  if (!set) {
    set = new Set();
    scrollListeners.set(panelId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      scrollListeners.delete(panelId);
    }
  };
}

export function upsertEphemeralLineFocus(entry: EphemeralLineFocus): void {
  const prev = lineFocusMap.get(entry.participantId);
  if (!entry.docId || entry.line <= 0) {
    if (!prev) return;
    lineFocusMap.delete(entry.participantId);
    const prevListeners = lineFocusListeners.get(prev.docId);
    if (prevListeners) {
      for (const fn of prevListeners) fn();
    }
    return;
  }
  if (prev && prev.docId === entry.docId && prev.line === entry.line) {
    return;
  }
  lineFocusMap.set(entry.participantId, entry);
  if (prev && prev.docId !== entry.docId) {
    const oldListeners = lineFocusListeners.get(prev.docId);
    if (oldListeners) {
      for (const fn of oldListeners) fn();
    }
  }
  const nextListeners = lineFocusListeners.get(entry.docId);
  if (nextListeners) {
    for (const fn of nextListeners) fn();
  }
}

export function getEphemeralLineFocusForDoc(docId: string): EphemeralLineFocus[] {
  const out: EphemeralLineFocus[] = [];
  for (const v of lineFocusMap.values()) {
    if (v.docId === docId && v.line > 0) out.push(v);
  }
  return out;
}

export function subscribeEphemeralLineFocus(docId: string, listener: () => void): () => void {
  let set = lineFocusListeners.get(docId);
  if (!set) {
    set = new Set();
    lineFocusListeners.set(docId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      lineFocusListeners.delete(docId);
    }
  };
}

export function upsertEphemeralDocEdit(
  docId: string,
  edit: Record<string, any>,
  fromSelf = false
): void {
  const merged = { ...(docEditsBusMap.get(docId) ?? {}), ...edit };
  docEditsBusMap.set(docId, merged);
  const listeners = docEditsBusListeners.get(docId);
  if (listeners) {
    const ev: EphemeralDocEditEvent = { docId, edit: merged, fromSelf };
    for (const fn of listeners) fn(ev);
  }
}

export function getEphemeralDocEdit(docId: string): Record<string, any> | undefined {
  return docEditsBusMap.get(docId);
}

export function subscribeEphemeralDocEdit(
  docId: string,
  listener: (ev: EphemeralDocEditEvent) => void
): () => void {
  let set = docEditsBusListeners.get(docId);
  if (!set) {
    set = new Set();
    docEditsBusListeners.set(docId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      docEditsBusListeners.delete(docId);
    }
  };
}

export function resetEphemeralPresence(): void {
  cursorsMap.clear();
  liveDrawsMap.clear();
  scrollMap.clear();
  lineFocusMap.clear();
  docEditsBusMap.clear();
  notifyCursorList();
  notifyMovingOps();
}
