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
  const wasActiveCanvasDirtyRef = useRef(false);

  // Keep static & active canvases 1:1 pixel-exact whenever container resizes (e.g. image/PDF/code load)
  // and cache dimensions in stageSizeRef so rAF NEVER forces synchronous getBoundingClientRect() reflows during scrolling!
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const initialRect = container.getBoundingClientRect();
    stageSizeRef.current = { width: initialRect.width, height: initialRect.height };
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        stageSizeRef.current = {
          width: entry.contentRect.width || container.clientWidth,
          height: entry.contentRect.height || container.clientHeight,
        };
      }
      setSizeVersion((v) => v + 1);
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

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

  // Redraw static layer & rebuild RBush spatial index only when committed ops change
  useEffect(() => {
    const canvas = staticCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rawDpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = {
      width: Math.max(1, container.clientWidth || container.getBoundingClientRect().width),
      height: Math.max(1, container.clientHeight || container.getBoundingClientRect().height),
    };
    stageSizeRef.current = rect;
    // Scale X and Y DPR independently so wide/tall code files stay full Retina horizontally and sharp vertically within GPU texture limits!
    const dprX = Math.min(rawDpr, 8192 / Math.max(1, rect.width));
    const dprY = Math.min(rawDpr, 14000 / Math.max(1, rect.height));
    canvas.width = Math.max(1, Math.round(rect.width * dprX));
    canvas.height = Math.max(1, Math.round(rect.height * dprY));

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(canvas.width / rect.width, 0, 0, canvas.height / rect.height, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const tree = new RBush<SpatialOpItem>();
    const opMap = new Map<string, RoomOperation>();

    const isDarkSurface = boardTheme === 'dark';
    const adaptColor = (c: string) =>
      isDarkSurface && c.toUpperCase() === '#18181B' ? '#F4F4F5' : c;
    // Canonical 900px virtual reference width (clamped so zoomed/file stages never over-scale thickness or text)
    const stageScale = Math.max(0.5, Math.min(1.5, rect.width / 900));

    for (const op of resolvedOps) {
      opMap.set(op.opId, op);
      const isHiddenDuringDrag =
        hiddenDraggingOpIds.has(op.opId) ||
        (textEditor?.mode === 'edit' && textEditor.targetOpId === op.opId);
      if (op.kind === 'stroke' || op.kind === 'highlighter') {
        const p = op.payload as { points: NormalizedPoint[]; color: string; size: number };
        if (!isHiddenDuringDrag) {
          renderNormalizedStrokeToCanvas(
            ctx,
            p.points,
            rect.width,
            rect.height,
            adaptColor(p.color),
            p.size * stageScale,
            op.kind === 'highlighter'
          );
        }
        let minX = 1, minY = 1, maxX = 0, maxY = 0;
        for (const [x, y] of p.points) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        tree.insert({ minX, minY, maxX, maxY, opId: op.opId });
      } else if (op.kind === 'shape') {
        const s = op.payload as {
          shape: 'rect' | 'arrow';
          x1: number;
          y1: number;
          x2: number;
          y2: number;
          color: string;
          size: number;
        };
        if (!isHiddenDuringDrag) {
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
          if (s.shape === 'rect') {
            ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
          } else {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            const angle = Math.atan2(y2 - y1, x2 - x1);
            const head = (10 + s.size) * stageScale;
            ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
            ctx.stroke();
          }
          ctx.restore();
        }
        tree.insert({
          minX: Math.min(s.x1, s.x2),
          minY: Math.min(s.y1, s.y2),
          maxX: Math.max(s.x1, s.x2),
          maxY: Math.max(s.y1, s.y2),
          opId: op.opId,
        });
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
        ctx.save();
        ctx.font = `600 ${scaledFont}px Inter, system-ui, sans-serif`;
        const measuredW = ctx.measureText(t.text).width;
        if (!isHiddenDuringDrag) {
          ctx.fillStyle = adaptColor(t.color);
          ctx.fillText(t.text, px, py);
        }
        ctx.restore();
        const normW = Math.max(40 / Math.max(1, rect.width), measuredW / Math.max(1, rect.width));
        const normH = Math.max(20 / Math.max(1, rect.height), (scaledFont * 1.25) / Math.max(1, rect.height));
        const padX = 6 / Math.max(1, rect.width);
        const padBottom = 6 / Math.max(1, rect.height);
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
  }, [resolvedOps, docId, docVersion, page, sizeVersion, boardTheme, hiddenDraggingOpIds, textEditor]);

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
          const rw = stageSizeRef.current.width || container.clientWidth;
          const rh = stageSizeRef.current.height || container.clientHeight;
          ctx.clearRect(0, 0, rw + 2, rh + 2);
          wasActiveCanvasDirtyRef.current = false;
        }
        rafId = requestAnimationFrame(drawActiveFrame);
        return;
      }

      wasActiveCanvasDirtyRef.current = true;
      const rw = Math.max(1, container.clientWidth || stageSizeRef.current.width);
      const rh = Math.max(1, container.clientHeight || stageSizeRef.current.height);
      const r = { width: rw, height: rh };
      const rawDpr = Math.min(window.devicePixelRatio || 1, 2);
      const dprX = Math.min(rawDpr, 8192 / Math.max(1, rw));
      const dprY = Math.min(rawDpr, 14000 / Math.max(1, rh));
      const targetW = Math.max(1, Math.round(rw * dprX));
      const targetH = Math.max(1, Math.round(rh * dprY));
      if (active.width !== targetW || active.height !== targetH) {
        active.width = targetW;
        active.height = targetH;
      }
      ctx.setTransform(active.width / rw, 0, 0, active.height / rh, 0, 0);
      ctx.clearRect(0, 0, rw, rh);

      const { color, strokeSize, tool, boardTheme: curBoardTheme } = useRoomStore.getState();
      const liveDark = curBoardTheme === 'dark';
      const adaptLive = (c: string) =>
        liveDark && c.toUpperCase() === '#18181B' ? '#F4F4F5' : c;
      const liveScale = Math.max(0.5, Math.min(1.5, rw / 900));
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
                shape: 'rect' | 'arrow';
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
              if (s.shape === 'rect') {
                ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
              } else {
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                const angle = Math.atan2(y2 - y1, x2 - x1);
                const head = (10 + s.size) * liveScale;
                ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
                ctx.moveTo(x2, y2);
                ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
                ctx.stroke();
              }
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
            shape: 'rect' | 'arrow';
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
          if (s.shape === 'rect') {
            ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
          } else {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            const angle = Math.atan2(y2 - y1, x2 - x1);
            const head = (10 + s.size) * liveScale;
            ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
            ctx.stroke();
          }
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

    const onPointerDown = (e: PointerEvent) => {
      const { tool } = useRoomStore.getState();
      const pt = normalize(e.clientX, e.clientY, e.pressure);

      if (tool === 'ask_pin') {
        onAskPinRef.current(pt[0], pt[1]);
        return;
      }
      if (!canEdit) return;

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
          const { draftMode: isDraft, me } = useRoomStore.getState();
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
          setTextEditor(null);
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

      const isDraft = useRoomStore.getState().draftMode;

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
      const { draftMode: isDraft, me } = useRoomStore.getState();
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

    const onPointerUp = () => {
      const isDraft = useRoomStore.getState().draftMode;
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

    active.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    return () => {
      cancelAnimationFrame(rafId);
      active.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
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

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full select-none"
      style={{ touchAction: 'none' }}
    >
      <canvas ref={staticCanvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
      <canvas ref={activeCanvasRef} className={`absolute inset-0 h-full w-full ${cursorClass}`} />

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
            const { draftMode: isDraft, me } = useRoomStore.getState();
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
                  left: `${Math.min(78, Math.max(2, t.x * 100))}%`,
                  top: `max(36px, calc(${t.y * 100}% - 22px))`,
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className={`pointer-events-auto absolute z-30 flex -translate-y-full items-center gap-1.5 rounded-lg border border-[#2563EB] px-2 py-1 text-[11px] font-semibold shadow-md ${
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
              const { draftMode: isDraft, me } = useRoomStore.getState();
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
            top: `${Math.min(90, Math.max(4, textEditor.y * 100))}%`,
          }}
          className={`pointer-events-auto absolute z-40 flex -translate-y-1/2 items-center gap-1 rounded-lg border border-[#2563EB] p-1 shadow-lg ${
            boardTheme === 'dark' ? 'bg-zinc-900 text-zinc-100' : 'bg-white text-[#18181B]'
          }`}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            autoFocus
            value={textEditor.value}
            onChange={(e) =>
              setTextEditor((prev) => (prev ? { ...prev, value: e.target.value } : null))
            }
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setTextEditor(null);
              }
            }}
            placeholder={textEditor.mode === 'edit' ? 'Edit label...' : 'Type label...'}
            className={`w-44 rounded px-2 py-1 text-xs font-medium focus:outline-none ${
              boardTheme === 'dark' ? 'bg-zinc-800 text-zinc-100' : 'bg-white text-[#18181B]'
            }`}
          />
          <button
            type="button"
            title="Decrease font size"
            onClick={() =>
              setTextEditor((prev) =>
                prev ? { ...prev, fontSize: Math.max(10, prev.fontSize - 2) } : null
              )
            }
            className="cursor-pointer rounded border border-current/20 px-1.5 py-0.5 text-[10px] font-bold hover:bg-blue-500/10"
          >
            A-
          </button>
          <span className="font-mono text-[10px] font-semibold">{textEditor.fontSize}px</span>
          <button
            type="button"
            title="Increase font size"
            onClick={() =>
              setTextEditor((prev) =>
                prev ? { ...prev, fontSize: Math.min(64, prev.fontSize + 2) } : null
              )
            }
            className="cursor-pointer rounded border border-current/20 px-1.5 py-0.5 text-[10px] font-bold hover:bg-blue-500/10"
          >
            A+
          </button>
          <button
            type="submit"
            className="cursor-pointer rounded bg-[#2563EB] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8]"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setTextEditor(null)}
            className="cursor-pointer rounded px-1.5 py-1 text-[11px] text-[#52525B] hover:bg-[#F1EFEA]"
          >
            Cancel
          </button>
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
