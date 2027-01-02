import { useEffect, useMemo, useRef, useState } from 'react';
import RBush from 'rbush';
import { ROOM_LIMITS } from '@studytogether/shared';
import { useRoomStore, type RoomOperation } from '../store/useRoomStore';
import { renderNormalizedStrokeToCanvas, type NormalizedPoint } from './ink-utils';
import {
  getEphemeralLiveDraws,
  getRemoteMovingOpIds,
  subscribeRemoteMovingOps,
} from './live-presence';
import { resolveDrawableOperations } from './op-resolver';

interface SpatialOpItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  opId: string;
}

interface AnnotationCanvasProps {
  docId: string;
  docVersion: number;
  page: number;
  canEdit: boolean;
  onCommitOp: (op: {
    opId: string;
    docId: string;
    docVersion: number;
    page: number;
    kind:
      | 'stroke'
      | 'highlighter'
      | 'shape'
      | 'text'
      | 'erase'
      | 'move'
      | 'edit_text'
      | 'edit_style';
    payload: unknown;
  }) => void;
  onMoveOp?: (opId: string, dx: number, dy: number) => void;
  onLiveDraw?: (
    kind: 'stroke' | 'highlighter' | 'rect' | 'arrow' | 'move' | 'clear',
    payload?: unknown
  ) => void;
  onCursorMove: (x: number, y: number, isLaser: boolean) => void;
  onAskPin: (x: number, y: number) => void;
}

interface DraggingOpState {
  op: RoomOperation;
  bbox: SpatialOpItem;
  startX: number;
  startY: number;
  dx: number;
  dy: number;
}

function drawShapeGeometry(
  ctx: CanvasRenderingContext2D,
  shape: 'rect' | 'circle' | 'line' | 'arrow',
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rawSize: number,
  scale: number
) {
  if (shape === 'rect') {
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (shape === 'circle') {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(1, Math.abs(x2 - x1) / 2);
    const ry = Math.max(1, Math.abs(y2 - y1) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (shape === 'line') {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = (10 + rawSize) * scale;
    ctx.lineTo(
      x2 - head * Math.cos(angle - Math.PI / 6),
      y2 - head * Math.sin(angle - Math.PI / 6)
    );
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - head * Math.cos(angle + Math.PI / 6),
      y2 - head * Math.sin(angle + Math.PI / 6)
    );
    ctx.stroke();
  }
}

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  while (cur) {
    const style = window.getComputedStyle(cur);
    if (
      style.overflowY === 'auto' ||
      style.overflowY === 'scroll' ||
      style.overflowX === 'auto' ||
      style.overflowX === 'scroll'
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

export default function AnnotationCanvas({
  docId,
  docVersion,
  page,
  canEdit,
  onCommitOp,
  onMoveOp,
  onLiveDraw,
  onCursorMove,
  onAskPin,
}: AnnotationCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const staticCanvasRef = useRef<HTMLCanvasElement>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement>(null);

  // Hot-path refs (zero React re-renders during 120Hz pointermove)
  const isDrawingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const currentPointsRef = useRef<NormalizedPoint[]>([]);
  const shapeStartRef = useRef<{ x: number; y: number } | null>(null);
  const shapeEndRef = useRef<{ x: number; y: number } | null>(null);
  const draggingOpRef = useRef<DraggingOpState | null>(null);
  const lastCursorSentRef = useRef(0);
  const lastLiveDrawSentRef = useRef(0);
  const rbushRef = useRef(new RBush<SpatialOpItem>());
  const pageOpsMapRef = useRef<Map<string, RoomOperation>>(new Map());

  const operations = useRoomStore((s) => s.operations);
  const stagedOps = useRoomStore((s) => s.stagedOps);
  const questions = useRoomStore((s) => s.questions);
  const activeTool = useRoomStore((s) => s.tool);
  const boardTheme = useRoomStore((s) => s.boardTheme);
  const [sizeVersion, setSizeVersion] = useState(0);
  const [remoteMoveVersion, setRemoteMoveVersion] = useState(0);
  const [localDraggingOpId, setLocalDraggingOpId] = useState<string | null>(null);
  const [selectedOpId, setSelectedOpId] = useState<string | null>(null);
  const [textEditor, setTextEditor] = useState<{
    mode: 'create' | 'edit';
    targetOpId?: string;
    x: number;
    y: number;
    value: string;
    color: string;
    fontSize: number;
  } | null>(null);
  const textEditorRef = useRef(textEditor);
  textEditorRef.current = textEditor;
  const stageSizeRef = useRef({ width: 0, height: 0 });
  const scrollParentRef = useRef<HTMLElement | null>(null);
  const redrawStaticRef = useRef<() => void>(() => {});
  const wasActiveCanvasDirtyRef = useRef(false);
  const [viewportBox, setViewportBox] = useState<{ vpW: number; vpH: number } | null>(null);
  const viewportBoxRef = useRef(viewportBox);
  viewportBoxRef.current = viewportBox;

  // Keep static & active canvases 1:1 pixel-exact whenever container or scroll viewport resizes.
  // For tall/large scrollable files (>2400px, e.g. 500-row CSV or 300-line code), switch to a
  // Viewport-Virtualized Sticky Retina Canvas (full 2x DPR on both X & Y, 0 blurring, 60x less VRAM!).
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const sp = findScrollParent(container);
    scrollParentRef.current = sp;

    const updateSizes = () => {
      const rect = container.getBoundingClientRect();
      const rw = Math.max(1, rect.width || container.clientWidth);
      const rh = Math.max(1, rect.height || container.clientHeight);
      stageSizeRef.current = { width: rw, height: rh };
      if (sp && (rw > 2400 || rh > 2400)) {
        const vpW = Math.min(rw, Math.max(1, sp.clientWidth));
        const vpH = Math.min(rh, Math.max(1, sp.clientHeight));
        setViewportBox((prev) =>
          prev && Math.abs(prev.vpW - vpW) < 1 && Math.abs(prev.vpH - vpH) < 1
            ? prev
            : { vpW, vpH }
        );
      } else {
        setViewportBox((prev) => (prev === null ? null : null));
      }
      setSizeVersion((v) => v + 1);
    };

    updateSizes();
    const ro = new ResizeObserver(updateSizes);
    ro.observe(container);
    if (sp) ro.observe(sp);

    let scrollRaf = 0;
    const onScroll = () => {
      if (!viewportBoxRef.current) return;
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        redrawStaticRef.current();
      });
    };
    sp?.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      ro.disconnect();
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      sp?.removeEventListener('scroll', onScroll);
    };
  }, [docId, page]);

  // Keep latest callbacks in refs so parent re-renders (e.g. remote cursor ticks)
  // never tear down the 120Hz rAF loop or wipe the active canvas.
  const onCommitOpRef = useRef(onCommitOp);
  const onMoveOpRef = useRef(onMoveOp);
  const onLiveDrawRef = useRef(onLiveDraw);
  const onCursorMoveRef = useRef(onCursorMove);
  const onAskPinRef = useRef(onAskPin);
  onCommitOpRef.current = onCommitOp;
  onMoveOpRef.current = onMoveOp;
  onLiveDrawRef.current = onLiveDraw;
  onCursorMoveRef.current = onCursorMove;
  onAskPinRef.current = onAskPin;

  const pageOps = useMemo(() => {
    const shared = operations.filter(
      (o) => o.docId === docId && o.docVersion === docVersion && o.page === page
    );
    const staged = stagedOps.filter(
      (o) => o.docId === docId && o.docVersion === docVersion && o.page === page
    );
    return staged.length > 0 ? [...shared, ...staged] : shared;
  }, [operations, stagedOps, docId, docVersion, page]);
  const resolvedOps = useMemo(() => resolveDrawableOperations(pageOps), [pageOps]);
  const pageQuestions = useMemo(
    () =>
      questions.filter(
        (q) =>
          q.doc_id === docId &&
          q.doc_version === docVersion &&
          q.page === page &&
          q.anchor_x !== null
      ),
    [questions, docId, docVersion, page]
  );

  useEffect(() => {
    return subscribeRemoteMovingOps(() => setRemoteMoveVersion((v) => v + 1));
  }, []);

  const hiddenDraggingOpIds = useMemo(() => {
    const ids = new Set<string>();
    if (localDraggingOpId) ids.add(localDraggingOpId);
    for (const opId of getRemoteMovingOpIds(docId, docVersion, page)) {
      ids.add(opId);
    }
    return ids;
  }, [localDraggingOpId, remoteMoveVersion, docId, docVersion, page]);

  // Redraw static layer & rebuild RBush spatial index only when committed ops change;
  // on tall scrollable files (>2400px), redraws ONLY the visible Retina viewport via ctx.translate(-sx, -sy)!
  useEffect(() => {
    const canvas = staticCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rect = {
      width: Math.max(1, container.clientWidth || container.getBoundingClientRect().width),
      height: Math.max(1, container.clientHeight || container.getBoundingClientRect().height),
    };
    stageSizeRef.current = rect;

    const tree = new RBush<SpatialOpItem>();
    const opMap = new Map<string, RoomOperation>();
    const isDarkSurface = boardTheme === 'dark';
    const adaptColor = (c: string) => {
      const upper = (c || '#18181B').toUpperCase();
      if (isDarkSurface && (upper === '#18181B' || upper === '#000000')) return '#F4F4F5';
      if (!isDarkSurface && (upper === '#F4F4F5' || upper === '#FFFFFF')) return '#18181B';
      return c;
    };
    const stageScale = Math.max(0.22, Math.min(2.0, rect.width / 900));

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // 1. Build spatial index once per op change
    for (const op of resolvedOps) {
      opMap.set(op.opId, op);
      if (op.kind === 'stroke' || op.kind === 'highlighter') {
        const p = op.payload as { points: NormalizedPoint[]; color: string; size: number };
        let minX = 1, minY = 1, maxX = 0, maxY = 0;
        for (const [x, y] of p.points) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        tree.insert({ minX, minY, maxX, maxY, opId: op.opId });
      } else if (op.kind === 'shape') {
        const s = op.payload as { x1: number; y1: number; x2: number; y2: number };
        tree.insert({
          minX: Math.min(s.x1, s.x2),
          minY: Math.min(s.y1, s.y2),
          maxX: Math.max(s.x1, s.x2),
          maxY: Math.max(s.y1, s.y2),
          opId: op.opId,
        });
      } else if (op.kind === 'text') {
        const t = op.payload as { x: number; y: number; text: string; fontSize: number };
        const scaledFont = Math.max(9, t.fontSize * stageScale);
        ctx.save();
        ctx.font = `600 ${scaledFont}px Inter, system-ui, sans-serif`;
        const measuredW = ctx.measureText(t.text).width;
        ctx.restore();
        const normW = Math.max(40 / rect.width, measuredW / rect.width);
        const normH = Math.max(20 / rect.height, (scaledFont * 1.25) / rect.height);
        const padX = 6 / rect.width;
        const padBottom = 6 / rect.height;
        tree.insert({
          minX: Math.max(0, t.x - padX),
          minY: Math.max(0, t.y - normH),
          maxX: Math.min(1, t.x + normW + padX),
          maxY: Math.min(1, t.y + padBottom),
          opId: op.opId,
        });
      }
    }
    rbushRef.current = tree;
    pageOpsMapRef.current = opMap;

    // 2. Render full Retina viewport (either full small stage OR scrolled viewport slice of tall file!)
    const drawStatic = () => {
      const vp = viewportBoxRef.current;
      const sp = scrollParentRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const drawW = vp ? vp.vpW : rect.width;
      const drawH = vp ? vp.vpH : rect.height;
      const sx = vp && sp ? sp.scrollLeft : 0;
      const sy = vp && sp ? sp.scrollTop : 0;

      const targetW = Math.max(1, Math.round(drawW * dpr));
      const targetH = Math.max(1, Math.round(drawH * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(
        canvas.width / drawW,
        0,
        0,
        canvas.height / drawH,
        -sx * (canvas.width / drawW),
        -sy * (canvas.height / drawH)
      );

      // Viewport culling via RBush on tall documents (only draw visible ops -> <0.2ms per scroll frame!)
      let opsToDraw = resolvedOps;
      if (vp) {
        const marginX = 60 / rect.width;
        const marginY = 60 / rect.height;
        const visibleIds = new Set(
          tree
            .search({
              minX: Math.max(0, sx / rect.width - marginX),
              minY: Math.max(0, sy / rect.height - marginY),
              maxX: Math.min(1, (sx + drawW) / rect.width + marginX),
              maxY: Math.min(1, (sy + drawH) / rect.height + marginY),
            })
            .map((h) => h.opId)
        );
        opsToDraw = resolvedOps.filter((o) => visibleIds.has(o.opId));
      }

      for (const op of opsToDraw) {
        const isHiddenDuringDrag =
          hiddenDraggingOpIds.has(op.opId) ||
          (textEditor?.mode === 'edit' && textEditor.targetOpId === op.opId);
        if (isHiddenDuringDrag) continue;

        if (op.kind === 'stroke' || op.kind === 'highlighter') {
          const p = op.payload as { points: NormalizedPoint[]; color: string; size: number };
          renderNormalizedStrokeToCanvas(
            ctx,
            p.points,
            rect.width,
            rect.height,
            adaptColor(p.color),
            p.size * stageScale,
            op.kind === 'highlighter'
          );
        } else if (op.kind === 'shape') {
          const s = op.payload as {
            shape: 'rect' | 'circle' | 'line' | 'arrow';
            x1: number;
            y1: number;
            x2: number;
            y2: number;
            color: string;
            size: number;
          };
          const x1 = s.x1 * rect.width;
          const y1 = s.y1 * rect.height;
          const x2 = s.x2 * rect.width;
          const y2 = s.y2 * rect.height;
          const scaledSize = s.size * stageScale;
          ctx.save();
          ctx.strokeStyle = adaptColor(s.color);
          ctx.lineWidth = scaledSize;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          drawShapeGeometry(ctx, s.shape, x1, y1, x2, y2, s.size, stageScale);
          ctx.restore();
        } else if (op.kind === 'text') {
          const t = op.payload as {
            x: number;
            y: number;
            text: string;
            color: string;
            fontSize: number;
          };
          const px = t.x * rect.width;
          const py = t.y * rect.height;
          const scaledFont = Math.max(9, t.fontSize * stageScale);
          const lineH = scaledFont * 1.28;
          ctx.save();
          ctx.font = `600 ${scaledFont}px Inter, system-ui, sans-serif`;
          ctx.fillStyle = adaptColor(t.color);
          const lines = String(t.text ?? '').split('\n');
          for (let li = 0; li < lines.length; li++) {
            ctx.fillText(lines[li], px, py + li * lineH);
          }
          ctx.restore();
        }
      }
    };

    redrawStaticRef.current = drawStatic;
    drawStatic();
  }, [resolvedOps, docId, docVersion, page, sizeVersion, viewportBox, boardTheme, hiddenDraggingOpIds, textEditor]);

  // Active 120Hz pointer loop
  useEffect(() => {
    const active = activeCanvasRef.current;
    const container = containerRef.current;
    if (!active || !container) return;

    const ctx = active.getContext('2d', { alpha: true });
    if (!ctx) return;

    let rafId = 0;
    const drawActiveFrame = () => {
      const nowMs = Date.now();
      let hasRemoteActive = false;
      for (const draw of getEphemeralLiveDraws()) {
        if (
          draw.docId === docId &&
          draw.docVersion === docVersion &&
          draw.page === page &&
          nowMs - draw.updatedAt <= 4000
        ) {
          hasRemoteActive = true;
          break;
        }
      }
      const hasLocalActive = isDrawingRef.current || Boolean(draggingOpRef.current);

      // Zero-CPU / Zero-GPU fast path when idle (e.g. while scrolling, reading, or typing code!):
      // Never call getBoundingClientRect() or clearRect() 120 times/sec when nothing is actively drawing!
      if (!hasLocalActive && !hasRemoteActive) {
        if (wasActiveCanvasDirtyRef.current) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, active.width, active.height);
          wasActiveCanvasDirtyRef.current = false;
        }
        rafId = requestAnimationFrame(drawActiveFrame);
        return;
      }

      wasActiveCanvasDirtyRef.current = true;
      const liveRect = container.getBoundingClientRect();
      const rw = Math.max(1, liveRect.width || stageSizeRef.current.width);
      const rh = Math.max(1, liveRect.height || stageSizeRef.current.height);
      const r = { width: rw, height: rh };
      const vp = viewportBoxRef.current;
      const sp = scrollParentRef.current;
      const drawW = vp ? vp.vpW : rw;
      const drawH = vp ? vp.vpH : rh;
      const sx = vp && sp ? sp.scrollLeft : 0;
      const sy = vp && sp ? sp.scrollTop : 0;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round(drawW * dpr));
      const targetH = Math.max(1, Math.round(drawH * dpr));
      if (active.width !== targetW || active.height !== targetH) {
        active.width = targetW;
        active.height = targetH;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, active.width, active.height);
      ctx.setTransform(
        active.width / drawW,
        0,
        0,
        active.height / drawH,
        -sx * (active.width / drawW),
        -sy * (active.height / drawH)
      );

      const { color, strokeSize, tool, boardTheme: curBoardTheme } = useRoomStore.getState();
      const liveDark = curBoardTheme === 'dark';
      const adaptLive = (c: string) => {
        const upper = (c || '#18181B').toUpperCase();
        if (liveDark && (upper === '#18181B' || upper === '#000000')) return '#F4F4F5';
        if (!liveDark && (upper === '#F4F4F5' || upper === '#FFFFFF')) return '#18181B';
        return c;
      };
      const liveScale = Math.max(0.22, Math.min(2.0, rw / 900));
      const liveColor = adaptLive(color);

      // Render peers' live in-progress drawings smoothly (zero React re-renders!)
      for (const draw of getEphemeralLiveDraws()) {
        if (
          draw.docId !== docId ||
          draw.docVersion !== docVersion ||
          draw.page !== page ||
          nowMs - draw.updatedAt > 4000
        ) {
          continue;
        }
        if (draw.kind === 'stroke' || draw.kind === 'highlighter') {
          const p = draw.payload as { points?: NormalizedPoint[]; color?: string; size?: number };
          if (p?.points && p.points.length > 0) {
            renderNormalizedStrokeToCanvas(
              ctx,
              p.points,
              r.width,
              r.height,
              adaptLive(p.color ?? '#18181B'),
              (p.size ?? 4) * liveScale,
              draw.kind === 'highlighter'
            );
          }
        } else if (draw.kind === 'rect' || draw.kind === 'arrow') {
          const s = draw.payload as {
            x1: number;
            y1: number;
            x2: number;
            y2: number;
            color: string;
            size: number;
          };
          if (typeof s?.x1 === 'number') {
            const x1 = s.x1 * r.width;
            const y1 = s.y1 * r.height;
            const x2 = s.x2 * r.width;
            const y2 = s.y2 * r.height;
            ctx.save();
            ctx.strokeStyle = adaptLive(s.color ?? '#18181B');
            ctx.lineWidth = (s.size ?? 4) * liveScale;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            if (draw.kind === 'rect') {
              ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
            } else {
              ctx.beginPath();
              ctx.moveTo(x1, y1);
              ctx.lineTo(x2, y2);
              const angle = Math.atan2(y2 - y1, x2 - x1);
              const head = (10 + (s.size ?? 4)) * liveScale;
              ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
              ctx.moveTo(x2, y2);
              ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
              ctx.stroke();
            }
            ctx.restore();
          }
        } else if (draw.kind === 'move') {
          const m = draw.payload as { opId?: string; dx?: number; dy?: number };
          const op = m?.opId ? pageOpsMapRef.current.get(m.opId) : undefined;
          if (op && typeof m.dx === 'number' && typeof m.dy === 'number') {
            ctx.save();
            ctx.globalAlpha = 0.72;
            if (op.kind === 'stroke' || op.kind === 'highlighter') {
              const p = op.payload as { points: NormalizedPoint[]; color: string; size: number };
              const shifted: NormalizedPoint[] = p.points.map(([x, y, pr]) => [
                x + m.dx!,
                y + m.dy!,
                pr,
              ]);
              renderNormalizedStrokeToCanvas(
                ctx,
                shifted,
                r.width,
                r.height,
                adaptLive(p.color),
                p.size * liveScale,
                op.kind === 'highlighter'
              );
            } else if (op.kind === 'shape') {
              const s = op.payload as {
                shape: 'rect' | 'circle' | 'line' | 'arrow';
                x1: number;
                y1: number;
                x2: number;
                y2: number;
                color: string;
                size: number;
              };
              const x1 = (s.x1 + m.dx) * r.width;
              const y1 = (s.y1 + m.dy) * r.height;
              const x2 = (s.x2 + m.dx) * r.width;
              const y2 = (s.y2 + m.dy) * r.height;
              ctx.strokeStyle = adaptLive(s.color);
              ctx.lineWidth = s.size * liveScale;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              drawShapeGeometry(ctx, s.shape, x1, y1, x2, y2, s.size, liveScale);
            } else if (op.kind === 'text') {
              const t = op.payload as { x: number; y: number; text: string; color: string; fontSize: number };
              ctx.fillStyle = adaptLive(t.color);
              ctx.font = `600 ${Math.max(9, t.fontSize * liveScale)}px Inter, system-ui, sans-serif`;
              ctx.fillText(t.text, (t.x + m.dx) * r.width, (t.y + m.dy) * r.height);
            }
            ctx.restore();
          }
        }
      }

      if (draggingOpRef.current) {
        const drag = draggingOpRef.current;
        const { op, bbox, dx, dy } = drag;
        const bx = (bbox.minX + dx) * r.width;
        const by = (bbox.minY + dy) * r.height;
        const bw = Math.max(24, (bbox.maxX - bbox.minX) * r.width);
        const bh = Math.max(20, (bbox.maxY - bbox.minY) * r.height);

        ctx.save();
        ctx.globalAlpha = 0.72;
        if (op.kind === 'stroke' || op.kind === 'highlighter') {
          const p = op.payload as { points: NormalizedPoint[]; color: string; size: number };
          const shifted: NormalizedPoint[] = p.points.map(([x, y, pr]) => [x + dx, y + dy, pr]);
          renderNormalizedStrokeToCanvas(
            ctx,
            shifted,
            r.width,
            r.height,
            adaptLive(p.color),
            p.size * liveScale,
            op.kind === 'highlighter'
          );
        } else if (op.kind === 'shape') {
          const s = op.payload as {
            shape: 'rect' | 'circle' | 'line' | 'arrow';
            x1: number;
            y1: number;
            x2: number;
            y2: number;
            color: string;
            size: number;
          };
          const x1 = (s.x1 + dx) * r.width;
          const y1 = (s.y1 + dy) * r.height;
          const x2 = (s.x2 + dx) * r.width;
          const y2 = (s.y2 + dy) * r.height;
          ctx.strokeStyle = adaptLive(s.color);
          ctx.lineWidth = s.size * liveScale;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          drawShapeGeometry(ctx, s.shape, x1, y1, x2, y2, s.size, liveScale);
        } else if (op.kind === 'text') {
          const t = op.payload as { x: number; y: number; text: string; color: string; fontSize: number };
          ctx.fillStyle = adaptLive(t.color);
          ctx.font = `600 ${Math.max(9, t.fontSize * liveScale)}px Inter, system-ui, sans-serif`;
          ctx.fillText(t.text, (t.x + dx) * r.width, (t.y + dy) * r.height);
        }
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(bx - 6, by - 6, bw + 12, bh + 12);
        ctx.setLineDash([]);
        ctx.fillStyle = '#2563EB';
        const corners = [
          [bx - 6, by - 6],
          [bx + bw + 6, by - 6],
          [bx - 6, by + bh + 6],
          [bx + bw + 6, by + bh + 6],
        ];
        for (const [cx, cy] of corners) {
          ctx.fillRect(cx - 3, cy - 3, 6, 6);
        }
        ctx.restore();
      } else if (isDrawingRef.current && currentPointsRef.current.length > 0) {
        renderNormalizedStrokeToCanvas(
          ctx,
          currentPointsRef.current,
          r.width,
          r.height,
          liveColor,
          strokeSize * liveScale,
          tool === 'highlighter'
        );
      } else if (isDrawingRef.current && shapeStartRef.current && shapeEndRef.current) {
        const x1 = shapeStartRef.current.x * r.width;
        const y1 = shapeStartRef.current.y * r.height;
        const x2 = shapeEndRef.current.x * r.width;
        const y2 = shapeEndRef.current.y * r.height;
        ctx.save();
        ctx.strokeStyle = liveColor;
        ctx.lineWidth = strokeSize * liveScale;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (tool === 'rect') {
          ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        } else if (tool === 'arrow') {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          const angle = Math.atan2(y2 - y1, x2 - x1);
          const head = (10 + strokeSize) * liveScale;
          ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
          ctx.stroke();
        }
        ctx.restore();
      }
      rafId = requestAnimationFrame(drawActiveFrame);
    };
    rafId = requestAnimationFrame(drawActiveFrame);

    const normalize = (clientX: number, clientY: number, pressure: number): NormalizedPoint => {
      const r = container.getBoundingClientRect();
      return [
        Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width))),
        Math.min(1, Math.max(0, (clientY - r.top) / Math.max(1, r.height))),
        pressure || 0.5,
      ];
    };

    const commitTextEditorNow = () => {
      const ed = textEditorRef.current;
      if (!ed) return;
      const trimmed = ed.value.trim();
      if (trimmed) {
        const { draftMode: _rawDraft, me } = useRoomStore.getState(); const isDraft = Boolean(_rawDraft && !docId.startsWith('private:'));
        if (ed.mode === 'create') {
          const opId = crypto.randomUUID();
          const payload = {
            x: ed.x,
            y: ed.y,
            text: trimmed,
            color: ed.color,
            fontSize: ed.fontSize,
          };
          const newOp = {
            seq: -1,
            opId,
            authorId: me?.id ?? 'me',
            docId,
            docVersion,
            page,
            kind: 'text',
            payload,
          };
          if (isDraft) {
            useRoomStore.getState().addStagedOperation(newOp);
          } else {
            useRoomStore.getState().addOperation(newOp);
            onCommitOpRef.current({
              opId,
              docId,
              docVersion,
              page,
              kind: 'text',
              payload,
            });
          }
        } else if (ed.targetOpId) {
          const opId = crypto.randomUUID();
          const payload = {
            targetOpId: ed.targetOpId,
            text: trimmed,
            color: ed.color,
            fontSize: ed.fontSize,
          };
          const newOp = {
            seq: -1,
            opId,
            authorId: me?.id ?? 'me',
            docId,
            docVersion,
            page,
            kind: 'edit_text',
            payload,
          };
          if (isDraft) {
            useRoomStore.getState().addStagedOperation(newOp);
          } else {
            useRoomStore.getState().addOperation(newOp);
            onCommitOpRef.current({
              opId,
              docId,
              docVersion,
              page,
              kind: 'edit_text',
              payload,
            });
          }
        }
      }
      setTextEditor(null);
    };

    const activePointers = new Set<number>();

    const onPointerDown = (e: PointerEvent) => {
      activePointers.add(e.pointerId);
      // 2-finger pinch/scroll: cancel active draw cleanly so mobile zoom/scroll feels natural
      if (activePointers.size >= 2) {
        if (isDrawingRef.current) {
          isDrawingRef.current = false;
          currentPointsRef.current = [];
          shapeStartRef.current = null;
          shapeEndRef.current = null;
          activePointerIdRef.current = null;
        }
        return;
      }
      if (!e.isPrimary || e.button > 0) return;
      const { tool } = useRoomStore.getState();
      const pt = normalize(e.clientX, e.clientY, e.pressure);

      if (tool === 'ask_pin') {
        onAskPinRef.current(pt[0], pt[1]);
        return;
      }
      if (!canEdit) return;
      activePointerIdRef.current = e.pointerId;
      // Lock pointer capture on touch/pen/mouse so mobile PDF & tall-file scroll containers NEVER hijack strokes!
      if (tool !== 'text') {
        try {
          active.setPointerCapture(e.pointerId);
        } catch {
          // ignore if synthetic pointer
        }
      }

      if (tool === 'select') {
        const hitW = 16 / Math.max(1, container.clientWidth || stageSizeRef.current.width || 900);
        const hitH = 16 / Math.max(1, container.clientHeight || stageSizeRef.current.height || 560);
        const hits = rbushRef.current.search({
          minX: pt[0] - hitW,
          minY: pt[1] - hitH,
          maxX: pt[0] + hitW,
          maxY: pt[1] + hitH,
        });
        if (hits.length > 0) {
          const targetHit = hits[hits.length - 1];
          const op = pageOpsMapRef.current.get(targetHit.opId);
          if (op) {
            setSelectedOpId(op.opId);
            draggingOpRef.current = {
              op,
              bbox: targetHit,
              startX: pt[0],
              startY: pt[1],
              dx: 0,
              dy: 0,
            };
            setLocalDraggingOpId(op.opId);
          }
        } else {
          setSelectedOpId(null);
          setTextEditor(null);
        }
        return;
      }

      if (tool === 'eraser') {
        const hitW = 14 / Math.max(1, container.clientWidth || stageSizeRef.current.width || 900);
        const hitH = 14 / Math.max(1, container.clientHeight || stageSizeRef.current.height || 560);
        const hits = rbushRef.current.search({
          minX: pt[0] - hitW,
          minY: pt[1] - hitH,
          maxX: pt[0] + hitW,
          maxY: pt[1] + hitH,
        });
        if (hits.length > 0) {
          const opId = crypto.randomUUID();
          const payload = { targetOpIds: hits.map((h) => h.opId) };
          const { draftMode: _rawDraft, me } = useRoomStore.getState(); const isDraft = Boolean(_rawDraft && !docId.startsWith('private:'));
          const newOp = {
            seq: -1,
            opId,
            authorId: me?.id ?? 'me',
            docId,
            docVersion,
            page,
            kind: 'erase',
            payload,
          };
          if (isDraft) {
            useRoomStore.getState().addStagedOperation(newOp);
          } else {
            useRoomStore.getState().addOperation(newOp);
            onCommitOpRef.current({
              opId,
              docId,
              docVersion,
              page,
              kind: 'erase',
              payload,
            });
          }
        }
        return;
      }

      if (tool === 'pen' || tool === 'highlighter') {
        isDrawingRef.current = true;
        currentPointsRef.current = [pt];
      } else if (tool === 'arrow' || tool === 'rect') {
        isDrawingRef.current = true;
        shapeStartRef.current = { x: pt[0], y: pt[1] };
        shapeEndRef.current = { x: pt[0], y: pt[1] };
      } else if (tool === 'text') {
        // First check if user clicked an existing text label so clicking it edits in-place instead of creating a duplicate!
        const hitW = 14 / Math.max(1, container.clientWidth || stageSizeRef.current.width || 900);
        const hitH = 14 / Math.max(1, container.clientHeight || stageSizeRef.current.height || 560);
        const hits = rbushRef.current.search({
          minX: pt[0] - hitW,
          minY: pt[1] - hitH,
          maxX: pt[0] + hitW,
          maxY: pt[1] + hitH,
        });
        for (let i = hits.length - 1; i >= 0; i--) {
          const candidate = pageOpsMapRef.current.get(hits[i].opId);
          if (candidate && candidate.kind === 'text') {
            const t = candidate.payload as {
              x: number;
              y: number;
              text: string;
              color: string;
              fontSize: number;
            };
            setSelectedOpId(candidate.opId);
            setTextEditor({
              mode: 'edit',
              targetOpId: candidate.opId,
              x: t.x,
              y: t.y,
              value: t.text,
              color: t.color,
              fontSize: t.fontSize,
            });
            return;
          }
        }
        if (textEditorRef.current) {
          // Auto-commit current inline text when tapping elsewhere instead of silently deleting it!
          commitTextEditorNow();
          return;
        }
        const { color, fontSize } = useRoomStore.getState();
        setTextEditor({
          mode: 'create',
          x: pt[0],
          y: pt[1],
          value: '',
          color,
          fontSize,
        });
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!e.isPrimary) return;
      if (
        (isDrawingRef.current || draggingOpRef.current) &&
        activePointerIdRef.current !== null &&
        e.pointerId !== activePointerIdRef.current
      ) {
        return;
      }
      const { tool } = useRoomStore.getState();
      const r = container.getBoundingClientRect();
      const inside =
        e.clientX >= r.left &&
        e.clientX <= r.right &&
        e.clientY >= r.top &&
        e.clientY <= r.bottom;
      const isActiveInteraction = isDrawingRef.current || Boolean(draggingOpRef.current);
      if (!inside && !isActiveInteraction) return;

      const now = performance.now();
      const pt = normalize(e.clientX, e.clientY, e.pressure);

      const isDraft = Boolean(useRoomStore.getState().draftMode && !docId.startsWith('private:'));

      if (
        (tool === 'laser' || (canEdit && !isDraft)) &&
        now - lastCursorSentRef.current >= ROOM_LIMITS.CURSOR_THROTTLE_MS
      ) {
        lastCursorSentRef.current = now;
        onCursorMoveRef.current(pt[0], pt[1], tool === 'laser');
      }

      if (draggingOpRef.current) {
        draggingOpRef.current.dx = pt[0] - draggingOpRef.current.startX;
        draggingOpRef.current.dy = pt[1] - draggingOpRef.current.startY;
        if (!isDraft && now - lastLiveDrawSentRef.current >= ROOM_LIMITS.CURSOR_THROTTLE_MS) {
          lastLiveDrawSentRef.current = now;
          onLiveDrawRef.current?.('move', {
            opId: draggingOpRef.current.op.opId,
            dx: draggingOpRef.current.dx,
            dy: draggingOpRef.current.dy,
          });
        }
        return;
      }

      if (!isDrawingRef.current) return;
      const { color, strokeSize } = useRoomStore.getState();
      if (tool === 'arrow' || tool === 'rect') {
        shapeEndRef.current = { x: pt[0], y: pt[1] };
        if (!isDraft && shapeStartRef.current && now - lastLiveDrawSentRef.current >= ROOM_LIMITS.CURSOR_THROTTLE_MS) {
          lastLiveDrawSentRef.current = now;
          onLiveDrawRef.current?.(tool, {
            x1: shapeStartRef.current.x,
            y1: shapeStartRef.current.y,
            x2: pt[0],
            y2: pt[1],
            color,
            size: strokeSize,
          });
        }
        return;
      }
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
      for (const ev of events) {
        currentPointsRef.current.push(normalize(ev.clientX, ev.clientY, ev.pressure));
      }
      if (!isDraft && now - lastLiveDrawSentRef.current >= ROOM_LIMITS.CURSOR_THROTTLE_MS) {
        lastLiveDrawSentRef.current = now;
        onLiveDrawRef.current?.(tool === 'highlighter' ? 'highlighter' : 'stroke', {
          points: currentPointsRef.current,
          color,
          size: strokeSize,
        });
      }
    };

    const emitOrStageOp = (
      kind: 'stroke' | 'highlighter' | 'shape' | 'text' | 'erase' | 'move' | 'edit_text' | 'edit_style',
      payload: unknown
    ) => {
      const opId = crypto.randomUUID();
      const { draftMode: _rawDraft, me } = useRoomStore.getState(); const isDraft = Boolean(_rawDraft && !docId.startsWith('private:'));
      const newOp = {
        seq: -1,
        opId,
        authorId: me?.id ?? 'me',
        docId,
        docVersion,
        page,
        kind,
        payload,
      };
      if (isDraft) {
        useRoomStore.getState().addStagedOperation(newOp);
      } else {
        useRoomStore.getState().addOperation(newOp);
        onCommitOpRef.current({
          opId,
          docId,
          docVersion,
          page,
          kind,
          payload,
        });
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (
        activePointerIdRef.current !== null &&
        e.pointerId !== activePointerIdRef.current
      ) {
        return;
      }
      activePointerIdRef.current = null;
      const isDraft = Boolean(useRoomStore.getState().draftMode && !docId.startsWith('private:'));
      if (draggingOpRef.current) {
        const { op, dx, dy } = draggingOpRef.current;
        draggingOpRef.current = null;
        setLocalDraggingOpId(null);
        if (!isDraft) onLiveDrawRef.current?.('clear');
        const rw = Math.max(1, container.clientWidth || stageSizeRef.current.width || 900);
        const rh = Math.max(1, container.clientHeight || stageSizeRef.current.height || 560);
        if (Math.hypot(dx * rw, dy * rh) > 6) {
          emitOrStageOp('move', { targetOpId: op.opId, dx, dy });
        } else if (op.kind === 'text') {
          const t = op.payload as {
            x: number;
            y: number;
            text: string;
            color: string;
            fontSize: number;
          };
          setTextEditor({
            mode: 'edit',
            targetOpId: op.opId,
            x: t.x,
            y: t.y,
            value: t.text,
            color: t.color,
            fontSize: t.fontSize,
          });
        }
        return;
      }

      if (!isDrawingRef.current) return;
      isDrawingRef.current = false;
      if (!isDraft) onLiveDrawRef.current?.('clear');
      const { tool, color, strokeSize } = useRoomStore.getState();

      if ((tool === 'arrow' || tool === 'rect') && shapeStartRef.current && shapeEndRef.current) {
        const s = shapeStartRef.current;
        const end = shapeEndRef.current;
        shapeStartRef.current = null;
        shapeEndRef.current = null;
        emitOrStageOp('shape', { shape: tool, x1: s.x, y1: s.y, x2: end.x, y2: end.y, color, size: strokeSize });
        return;
      }

      const pts = currentPointsRef.current;
      currentPointsRef.current = [];
      if (pts.length === 0) return;

      const kind = tool === 'highlighter' ? 'highlighter' : 'stroke';
      emitOrStageOp(kind, { points: pts, color, size: strokeSize });
    };

    const onPointerCancel = (e: PointerEvent) => {
      if (
        activePointerIdRef.current !== null &&
        e.pointerId !== activePointerIdRef.current
      ) {
        return;
      }
      activePointerIdRef.current = null;
      const hadActive = isDrawingRef.current || Boolean(draggingOpRef.current);
      isDrawingRef.current = false;
      draggingOpRef.current = null;
      currentPointsRef.current = [];
      shapeStartRef.current = null;
      shapeEndRef.current = null;
      setLocalDraggingOpId(null);
      if (hadActive && !useRoomStore.getState().draftMode) {
        onLiveDrawRef.current?.('clear');
      }
    };

    const onPointerUpWrapped = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      try {
        if (active.hasPointerCapture(e.pointerId)) {
          active.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      onPointerUp(e);
    };

    const onPointerCancelWrapped = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      try {
        if (active.hasPointerCapture(e.pointerId)) {
          active.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      onPointerCancel(e);
    };

    active.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUpWrapped);
    window.addEventListener('pointercancel', onPointerCancelWrapped);

    return () => {
      cancelAnimationFrame(rafId);
      active.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUpWrapped);
      window.removeEventListener('pointercancel', onPointerCancelWrapped);
    };
  }, [canEdit, docId, docVersion, page]);

  const cursorClass =
    activeTool === 'ask_pin'
      ? 'cursor-crosshair'
      : !canEdit
      ? 'cursor-default'
      : activeTool === 'select'
      ? 'cursor-grab active:cursor-grabbing'
      : activeTool === 'text'
      ? 'cursor-text'
      : activeTool === 'eraser'
      ? 'cursor-cell'
      : activeTool === 'laser'
      ? 'cursor-pointer'
      : 'cursor-crosshair';

  const canvasTouchAction =
    (canEdit && activeTool !== 'select') || activeTool === 'ask_pin'
      ? 'none'
      : 'pan-x pan-y pinch-zoom';

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full select-none"
      style={{ touchAction: canvasTouchAction }}
    >
      <div
        style={
          viewportBox
            ? {
                position: 'sticky',
                top: 0,
                left: 0,
                width: `${viewportBox.vpW}px`,
                height: `${viewportBox.vpH}px`,
                overflow: 'hidden',
                touchAction: canvasTouchAction,
              }
            : { position: 'absolute', inset: 0, touchAction: canvasTouchAction }
        }
      >
        <canvas ref={staticCanvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
        <canvas
          ref={activeCanvasRef}
          style={{ touchAction: canvasTouchAction }}
          className={`absolute inset-0 h-full w-full ${cursorClass}`}
        />
      </div>

      {/* Selected Element Quick-Style & Text Edit Pill (resize strokes/shapes/text or edit text) */}
      {canEdit &&
        activeTool === 'select' &&
        selectedOpId &&
        !textEditor &&
        !localDraggingOpId &&
        (() => {
          const selOp = resolvedOps.find((o) => o.opId === selectedOpId);
          if (!selOp) return null;
          const hitBox = rbushRef.current.all().find((b) => b.opId === selectedOpId);
          const anchorX = hitBox ? hitBox.minX : 0.1;
          const anchorY = hitBox ? hitBox.minY : 0.1;

          const commitStyleChange = (patch: { size?: number; fontSize?: number; color?: string }) => {
            const { draftMode: _rawDraft, me } = useRoomStore.getState(); const isDraft = Boolean(_rawDraft && !docId.startsWith('private:'));
            const opId = crypto.randomUUID();
            const payload = { targetOpId: selOp.opId, ...patch };
            const newOp = {
              seq: -1,
              opId,
              authorId: me?.id ?? 'me',
              docId,
              docVersion,
              page,
              kind: 'edit_style',
              payload,
            };
            if (isDraft) {
              useRoomStore.getState().addStagedOperation(newOp);
            } else {
              useRoomStore.getState().addOperation(newOp);
              onCommitOpRef.current({
                opId,
                docId,
                docVersion,
                page,
                kind: 'edit_style',
                payload,
              });
            }
          };

          if (selOp.kind === 'text') {
            const t = selOp.payload as {
              x: number;
              y: number;
              text: string;
              color: string;
              fontSize: number;
            };
            return (
              <div
                style={{
                  left: `${Math.min(72, Math.max(2, t.x * 100))}%`,
                  top: `max(36px, calc(${t.y * 100}% - 22px))`,
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className={`pointer-events-auto absolute z-30 flex max-w-[calc(100%-1rem)] -translate-y-full flex-wrap items-center gap-1.5 rounded-lg border border-[#2563EB] px-2 py-1 text-[11px] font-semibold shadow-md ${
                  boardTheme === 'dark' ? 'bg-zinc-900 text-zinc-100' : 'bg-white text-[#18181B]'
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    setTextEditor({
                      mode: 'edit',
                      targetOpId: selOp.opId,
                      x: t.x,
                      y: t.y,
                      value: t.text,
                      color: t.color,
                      fontSize: t.fontSize,
                    })
                  }
                  className="cursor-pointer rounded bg-[#2563EB] px-2 py-0.5 text-white hover:bg-[#1D4ED8]"
                >
                  Edit text
                </button>
                <button
                  type="button"
                  onClick={() => commitStyleChange({ fontSize: Math.max(10, t.fontSize - 2) })}
                  title="Decrease text size"
                  className="cursor-pointer rounded border border-current/20 px-1.5 py-0.5 hover:bg-blue-500/10"
                >
                  A-
                </button>
                <span className="font-mono text-[10px]">{t.fontSize}px</span>
                <button
                  type="button"
                  onClick={() => commitStyleChange({ fontSize: Math.min(64, t.fontSize + 2) })}
                  title="Increase text size"
                  className="cursor-pointer rounded border border-current/20 px-1.5 py-0.5 hover:bg-blue-500/10"
                >
                  A+
                </button>
              </div>
            );
          }

          if (selOp.kind === 'stroke' || selOp.kind === 'highlighter' || selOp.kind === 'shape') {
            const p = selOp.payload as { size: number; color: string };
            return (
              <div
                style={{
                  left: `${Math.min(78, Math.max(2, anchorX * 100))}%`,
                  top: `max(36px, calc(${anchorY * 100}% - 8px))`,
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className={`pointer-events-auto absolute z-30 flex -translate-y-full items-center gap-1.5 rounded-lg border border-[#2563EB] px-2 py-1 text-[11px] font-semibold shadow-md ${
                  boardTheme === 'dark' ? 'bg-zinc-900 text-zinc-100' : 'bg-white text-[#18181B]'
                }`}
              >
                <span className="text-[10px] opacity-75">Thickness</span>
                <button
                  type="button"
                  onClick={() => commitStyleChange({ size: Math.max(1, p.size - 1) })}
                  className="cursor-pointer rounded border border-current/20 px-1.5 py-0.5 hover:bg-blue-500/10"
                >
                  −
                </button>
                <span className="font-mono text-[10px]">{p.size}px</span>
                <button
                  type="button"
                  onClick={() => commitStyleChange({ size: Math.min(32, p.size + 1) })}
                  className="cursor-pointer rounded border border-current/20 px-1.5 py-0.5 hover:bg-blue-500/10"
                >
                  +
                </button>
              </div>
            );
          }
          return null;
        })()}

      {/* Inline Text Label Creator / Editor */}
      {textEditor && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const trimmed = textEditor.value.trim();
            if (trimmed) {
              const { draftMode: _rawDraft, me } = useRoomStore.getState(); const isDraft = Boolean(_rawDraft && !docId.startsWith('private:'));
              const opId = crypto.randomUUID();
              if (textEditor.mode === 'create') {
                const payload = {
                  x: textEditor.x,
                  y: textEditor.y,
                  text: trimmed,
                  color: textEditor.color,
                  fontSize: textEditor.fontSize,
                };
                const newOp = {
                  seq: -1,
                  opId,
                  authorId: me?.id ?? 'me',
                  docId,
                  docVersion,
                  page,
                  kind: 'text',
                  payload,
                };
                if (isDraft) {
                  useRoomStore.getState().addStagedOperation(newOp);
                } else {
                  useRoomStore.getState().addOperation(newOp);
                  onCommitOpRef.current({
                    opId,
                    docId,
                    docVersion,
                    page,
                    kind: 'text',
                    payload,
                  });
                }
              } else if (textEditor.targetOpId) {
                const payload = {
                  targetOpId: textEditor.targetOpId,
                  text: trimmed,
                  fontSize: textEditor.fontSize,
                  color: textEditor.color,
                };
                const newOp = {
                  seq: -1,
                  opId,
                  authorId: me?.id ?? 'me',
                  docId,
                  docVersion,
                  page,
                  kind: 'edit_text',
                  payload,
                };
                if (isDraft) {
                  useRoomStore.getState().addStagedOperation(newOp);
                } else {
                  useRoomStore.getState().addOperation(newOp);
                  onCommitOpRef.current({
                    opId,
                    docId,
                    docVersion,
                    page,
                    kind: 'edit_text',
                    payload,
                  });
                }
              }
            }
            setTextEditor(null);
          }}
          style={{
            left: `${Math.min(82, Math.max(2, textEditor.x * 100))}%`,
            top: `${Math.min(88, Math.max(6, textEditor.y * 100))}%`,
          }}
          className="pointer-events-auto absolute z-40 flex max-w-[calc(100%-1rem)] flex-col items-start gap-1"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Floating compact formatting pill above the inline text */}
          <div
            className={`flex items-center gap-1 rounded-lg border px-1.5 py-0.5 text-[10px] shadow-md ${
              boardTheme === 'dark'
                ? 'border-zinc-700 bg-zinc-900/95 text-zinc-100'
                : 'border-[#E2DFD7] bg-white/95 text-[#18181B]'
            }`}
          >
            <button
              type="button"
              title="Decrease font size"
              onClick={() =>
                setTextEditor((prev) =>
                  prev ? { ...prev, fontSize: Math.max(12, prev.fontSize - 2) } : null
                )
              }
              className="cursor-pointer rounded border border-current/20 px-1.5 py-0.5 font-bold hover:bg-blue-500/10"
            >
              A-
            </button>
            <span className="font-mono font-semibold">{textEditor.fontSize}px</span>
            <button
              type="button"
              title="Increase font size"
              onClick={() =>
                setTextEditor((prev) =>
                  prev ? { ...prev, fontSize: Math.min(64, prev.fontSize + 2) } : null
                )
              }
              className="cursor-pointer rounded border border-current/20 px-1.5 py-0.5 font-bold hover:bg-blue-500/10"
            >
              A+
            </button>
            <button
              type="submit"
              className="cursor-pointer rounded bg-[#2563EB] px-2 py-0.5 font-semibold text-white hover:bg-[#1D4ED8]"
            >
              Done
            </button>
            <button
              type="button"
              onClick={() => setTextEditor(null)}
              className={`cursor-pointer rounded px-1.5 py-0.5 ${
                boardTheme === 'dark'
                  ? 'text-zinc-300 hover:bg-zinc-800 hover:text-white'
                  : 'text-[#52525B] hover:bg-[#F1EFEA]'
              }`}
            >
              Cancel
            </button>
          </div>
          {/* Direct WYSIWYG transparent multi-line textarea (min 16px prevents iOS Safari auto-zoom) */}
          <textarea
            ref={(el) => {
              if (el && document.activeElement !== el) {
                el.focus();
                el.setSelectionRange(el.value.length, el.value.length);
              }
            }}
            rows={Math.max(1, textEditor.value.split('\n').length)}
            value={textEditor.value}
            onChange={(e) =>
              setTextEditor((prev) => (prev ? { ...prev, value: e.target.value } : null))
            }
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setTextEditor(null);
              } else if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={textEditor.mode === 'edit' ? 'Edit text...' : 'Type here...'}
            style={{
              color:
                boardTheme === 'dark' &&
                (textEditor.color.toLowerCase() === '#18181b' ||
                  textEditor.color.toLowerCase() === '#000000')
                  ? '#F4F4F5'
                  : textEditor.color,
              fontSize: `${Math.max(16, textEditor.fontSize)}px`,
              lineHeight: 1.28,
            }}
            className="min-w-[140px] max-w-[85vw] resize-none rounded border border-dashed border-[#2563EB]/80 bg-transparent px-1.5 py-0.5 font-sans font-semibold outline-none placeholder:opacity-50"
          />
        </form>
      )}

      {/* Spatial Question Pins */}
      {pageQuestions.map((q, idx) => (
        <div
          key={q.id}
          title={q.body}
          style={{
            left: `${(q.anchor_x ?? 0.5) * 100}%`,
            top: `${(q.anchor_y ?? 0.5) * 100}%`,
          }}
          className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-full border border-white bg-[#2563EB] text-[11px] font-bold text-white shadow-sm"
        >
          {idx + 1}
        </div>
      ))}
    </div>
  );
}
