import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  GripHorizontal,
  GripVertical,
  Lock,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Move,
  Play,
  Radio,
  RotateCcw,
  ScanText,
  Square,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { PanelConfig } from '@studytogether/shared';
import AnnotationCanvas from '../engine/AnnotationCanvas';
import CursorOverlay, { type RemoteCursorState } from '../engine/CursorOverlay';
import ImageSurface from '../engine/ImageSurface';
import { extractTextFromImageUrl } from '../engine/ocr-helper';
import PdfSurface from '../engine/PdfSurface';
import UniversalFileSurface, { type SyncedFileEditPayload } from '../engine/UniversalFileSurface';
import { getEphemeralDocEdit, getEphemeralScroll, subscribeEphemeralDocEdit } from '../engine/live-presence';
import { useSmoothScrollSync } from '../hooks/useSmoothScrollSync';
import {
  useRoomStore,
  type BoardTemplate,
  type BoardTheme,
  type DocCollabMode,
  type DocCollabState,
  type DocContentEdit,
  type LinePresenceState,
  type PresenterScrollState,
  type RoomDocument,
} from '../store/useRoomStore';

function getWhiteboardSurfaceStyle(theme: BoardTheme, template: BoardTemplate): React.CSSProperties {
  const isDark = theme === 'dark';
  const bg = isDark ? '#141417' : '#FFFFFF';
  const line = isDark ? 'rgba(255,255,255,0.09)' : 'rgba(24,24,27,0.08)';
  const dot = isDark ? 'rgba(255,255,255,0.22)' : 'rgba(24,24,27,0.18)';

  if (template === 'dot') {
    return {
      backgroundColor: bg,
      backgroundImage: `radial-gradient(${dot} 1.25px, transparent 1.25px)`,
      backgroundSize: '20px 20px',
    };
  }
  if (template === 'grid') {
    return {
      backgroundColor: bg,
      backgroundImage: `linear-gradient(to right, ${line} 1px, transparent 1px), linear-gradient(to bottom, ${line} 1px, transparent 1px)`,
      backgroundSize: '24px 24px',
    };
  }
  if (template === 'ruled' || template === 'cornell') {
    return {
      backgroundColor: bg,
      backgroundImage: `linear-gradient(to bottom, transparent 27px, ${line} 28px)`,
      backgroundSize: '100% 28px',
    };
  }
  return { backgroundColor: bg };
}

interface PanelGridProps {
  roomId: string;
  panelCount: number;
  panels: PanelConfig[];
  documents: RoomDocument[];
  docEdits?: Record<string, DocContentEdit>;
  stagedDocEdits?: Record<string, DocContentEdit>;
  docCollab?: Record<string, DocCollabState>;
  linePresence?: Record<string, LinePresenceState>;
  draftMode?: boolean;
  myParticipantId?: string;
  presenterScrolls?: Record<string, PresenterScrollState>;
  followPresenter?: boolean;
  remoteCursors?: RemoteCursorState[];
  isCreator: boolean;
  canEdit: boolean;
  focusedPanelId: string | null;
  onToggleFocus: (panelId: string | null) => void;
  onChangePanelDoc: (panelId: string, docId: string, page?: number) => void;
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
    docId: string,
    docVersion: number,
    page: number,
    kind: 'stroke' | 'highlighter' | 'rect' | 'arrow' | 'move' | 'clear',
    payload?: unknown
  ) => void;
  onCursorMove: (docId: string, page: number, x: number, y: number, isLaser: boolean) => void;
  onAskPin: (docId: string, docVersion: number, page: number, x: number, y: number) => void;
  onRequestFollow?: () => void;
  onSetDocCollabMode?: (docId: string, mode: DocCollabMode) => void;
  onDocTurnAction?: (docId: string, action: 'start' | 'stop' | 'force_release') => void;
  onLineFocus?: (docId: string, line: number) => void;
  onSyncDocEdit?: (
    docId: string,
    edit: Omit<SyncedFileEditPayload, 'updatedAt'>
  ) => void;
  onPresenterScroll?: (
    panelId: string,
    docId: string,
    scrollRatioY: number,
    scrollRatioX: number,
    zoom?: number
  ) => void;
  renderMediaPanel?: (panel: PanelConfig, doc: RoomDocument) => React.ReactNode;
}

function PanelBodyScrollContainer({
  panelId,
  docId,
  zoom,
  darkMode,
  isCreator,
  followPresenter,
  syncedScroll,
  onPresenterScroll,
  onWheelZoom,
  delegateInnerScroll = false,
  children,
}: {
  panelId: string;
  docId: string;
  zoom: number;
  darkMode: boolean;
  isCreator: boolean;
  followPresenter: boolean;
  syncedScroll?: PresenterScrollState;
  onPresenterScroll?: (
    panelId: string,
    docId: string,
    scrollRatioY: number,
    scrollRatioX: number,
    zoom?: number
  ) => void;
  onWheelZoom?: (delta: number) => void;
  delegateInnerScroll?: boolean;
  children: React.ReactNode;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pendingWheelDeltaRef = useRef(0);
  const wheelRafRef = useRef(0);

  useEffect(() => {
    return () => {
      if (wheelRafRef.current) cancelAnimationFrame(wheelRafRef.current);
    };
  }, []);

  useSmoothScrollSync({
    containerRef: bodyRef,
    isCreator: delegateInnerScroll ? false : isCreator,
    followPresenter: delegateInnerScroll ? false : followPresenter,
    panelId: delegateInnerScroll ? undefined : panelId,
    docId,
    syncedScroll:
      !delegateInnerScroll && syncedScroll && syncedScroll.docId === docId
        ? syncedScroll
        : undefined,
    onSendScroll:
      !delegateInnerScroll && onPresenterScroll
        ? (ratioY, ratioX) => onPresenterScroll(panelId, docId, ratioY, ratioX, zoomRef.current)
        : undefined,
    bindKey: `${docId}-${delegateInnerScroll}-${zoom}`,
  });

  return (
    <div
      ref={bodyRef}
      onWheel={(e) => {
        if ((e.ctrlKey || e.metaKey) && onWheelZoom) {
          e.preventDefault();
          pendingWheelDeltaRef.current += e.deltaY < 0 ? 0.15 : -0.15;
          if (!wheelRafRef.current) {
            wheelRafRef.current = requestAnimationFrame(() => {
              wheelRafRef.current = 0;
              const delta = pendingWheelDeltaRef.current;
              pendingWheelDeltaRef.current = 0;
              if (delta !== 0) onWheelZoom(delta);
            });
          }
        }
      }}
      className={`relative min-h-0 flex-1 ${
        delegateInnerScroll ? 'flex flex-col overflow-hidden' : 'overflow-auto'
      } ${darkMode ? 'bg-[#141417]' : 'bg-white'}`}
    >
      {children}
    </div>
  );
}

function PanelGrid({
  roomId,
  panelCount,
  panels,
  documents,
  docEdits = {},
  stagedDocEdits = {},
  docCollab = {},
  linePresence = {},
  draftMode = false,
  myParticipantId,
  presenterScrolls = {},
  followPresenter = true,
  remoteCursors = [],
  isCreator,
  canEdit,
  focusedPanelId,
  onToggleFocus,
  onChangePanelDoc,
  onCommitOp,
  onMoveOp,
  onLiveDraw,
  onCursorMove,
  onAskPin,
  onRequestFollow,
  onSetDocCollabMode,
  onDocTurnAction,
  onLineFocus,
  onSyncDocEdit,
  onPresenterScroll,
  renderMediaPanel,
}: PanelGridProps) {
  const boardTheme = useRoomStore((s) => s.boardTheme);
  const boardTemplate = useRoomStore((s) => s.boardTemplate);
  const [pdfPageCounts, setPdfPageCounts] = useState<Record<string, number>>({});
  const [localZooms, setLocalZooms] = useState<Record<string, number>>({});
  const [openMenuPanelId, setOpenMenuPanelId] = useState<string | null>(null);

  // Close panel options popover cleanly on Escape or clicking outside
  useEffect(() => {
    if (!openMenuPanelId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuPanelId(null);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && !target.closest('[data-panel-options-menu="true"]')) {
        setOpenMenuPanelId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [openMenuPanelId]);
  const [ocrProgressMap, setOcrProgressMap] = useState<Record<string, number>>({});
  const [ocrResults, setOcrResults] = useState<Record<string, string>>({});
  const [, setImageOcrTick] = useState(0);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    for (const p of panels.slice(0, panelCount)) {
      const d = documents.find((x) => x.id === p.docId);
      if (d?.kind === 'image') {
        unsubs.push(subscribeEphemeralDocEdit(d.id, () => setImageOcrTick((t) => t + 1)));
      }
    }
    return () => {
      for (const u of unsubs) u();
    };
  }, [panels, panelCount, documents]);

  const runPanelOcr = async (docId: string, r2Key: string) => {
    if (ocrProgressMap[docId] !== undefined) return;
    setOcrProgressMap((prev) => ({ ...prev, [docId]: 0 }));
    try {
      const url = `/api/rooms/${roomId}/media?key=${encodeURIComponent(r2Key)}`;
      const text = await extractTextFromImageUrl(url, (pct) =>
        setOcrProgressMap((prev) => ({ ...prev, [docId]: pct }))
      );
      const finalText = text || 'No readable text detected in this image.';
      setOcrResults((prev) => ({
        ...prev,
        [docId]: finalText,
      }));
      if (canEdit && onSyncDocEdit) {
        onSyncDocEdit(docId, { isTable: false, textContent: finalText });
      }
    } catch (err) {
      setOcrResults((prev) => ({
        ...prev,
        [docId]: err instanceof Error ? `OCR failed: ${err.message}` : 'OCR failed.',
      }));
    } finally {
      setOcrProgressMap((prev) => {
        const next = { ...prev };
        delete next[docId];
        return next;
      });
    }
  };
  const pageCountHandlersRef = useRef(new Map<string, (n: number) => void>());
  const getPageCountHandler = (docId: string) => {
    let fn = pageCountHandlersRef.current.get(docId);
    if (!fn) {
      fn = (n: number) =>
        setPdfPageCounts((prev) => (prev[docId] === n ? prev : { ...prev, [docId]: n }));
      pageCountHandlersRef.current.set(docId, fn);
    }
    return fn;
  };

  const visiblePanels = focusedPanelId
    ? panels.filter((p) => p.panelId === focusedPanelId)
    : panels.slice(0, panelCount);

  const isDark = boardTheme === 'dark';

  // --- 2D Resizable Grid State (Horizontal + Vertical + 2D Center + Smart Vertical Scroll) ---
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const [isDesktopGrid, setIsDesktopGrid] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [colRatio, setColRatio] = useState<number>(0.5);
  // Custom pixel heights per row (desktop: [row0, row1]; mobile: per-panel index)
  const [rowHeights, setRowHeights] = useState<Record<number, number>>({});
  const [activeDrag, setActiveDrag] = useState<'col' | 'row0' | 'row1' | 'both' | `mobile-${number}` | null>(null);
  const dragRafRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const sync = () => setIsDesktopGrid(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current);
    };
  }, []);

  // Clamp helpers: zero horizontal overflow (22%-78%) & comfortable vertical height (280px..1400px)
  const clampColRatio = (ratio: number) => Math.min(0.78, Math.max(0.22, Math.round(ratio * 1000) / 1000));
  const clampRowHeight = (px: number) => {
    const maxPx = typeof window !== 'undefined' ? Math.max(640, Math.round(window.innerHeight * 1.15)) : 960;
    return Math.min(maxPx, Math.max(280, Math.round(px)));
  };

  // Default comfortable row height for multi-row grids (3-4 panels) so rows NEVER get crushed into 100vh
  const getDefaultMultiRowHeight = useCallback(() => {
    const containerH = gridContainerRef.current?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight - 130 : 680);
    return Math.max(380, Math.round(containerH * 0.62));
  }, []);

  const isMultiRowDesktop = isDesktopGrid && !focusedPanelId && visiblePanels.length >= 3;
  const hasCustomLayout = Math.abs(colRatio - 0.5) > 0.005 || Object.keys(rowHeights).length > 0;

  const resetGridLayout = useCallback(() => {
    setColRatio(0.5);
    setRowHeights({});
  }, []);

  const startResizeDrag = useCallback(
    (
      mode: 'col' | 'row0' | 'row1' | 'both' | `mobile-${number}`,
      e: React.PointerEvent<HTMLDivElement>,
      initialRowPx?: number
    ) => {
      e.preventDefault();
      e.stopPropagation();
      const target = e.currentTarget;
      try {
        target.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failures on synthetic events
      }
      setActiveDrag(mode);

      const containerEl = gridContainerRef.current;
      const startY = e.clientY;
      const baseRowPx =
        initialRowPx ??
        (mode === 'row0' || mode === 'both'
          ? rowHeights[0] ?? (isMultiRowDesktop ? getDefaultMultiRowHeight() : containerEl?.clientHeight || 520)
          : mode === 'row1'
          ? rowHeights[1] ?? getDefaultMultiRowHeight()
          : 420);

      const onMove = (ev: PointerEvent) => {
        if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          if ((mode === 'col' || mode === 'both') && containerEl) {
            const rect = containerEl.getBoundingClientRect();
            if (rect.width > 120) {
              const nextRatio = clampColRatio((ev.clientX - rect.left) / rect.width);
              setColRatio(nextRatio);
            }
          }
          if (mode === 'row0' || mode === 'both') {
            const nextH = clampRowHeight(baseRowPx + (ev.clientY - startY));
            setRowHeights((prev) => (prev[0] === nextH ? prev : { ...prev, 0: nextH }));
          } else if (mode === 'row1') {
            const nextH = clampRowHeight(baseRowPx + (ev.clientY - startY));
            setRowHeights((prev) => (prev[1] === nextH ? prev : { ...prev, 1: nextH }));
          } else if (mode.startsWith('mobile-')) {
            const idx = Number(mode.replace('mobile-', ''));
            const nextH = clampRowHeight(baseRowPx + (ev.clientY - startY));
            setRowHeights((prev) => (prev[idx] === nextH ? prev : { ...prev, [idx]: nextH }));
          }
        });
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        try {
          if (target.hasPointerCapture(e.pointerId)) {
            target.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
        setActiveDrag(null);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [rowHeights, isMultiRowDesktop, getDefaultMultiRowHeight]
  );

  // Render a single panel card (shared across 1, 2, 3, 4 desktop & mobile layouts)
  const renderPanelCard = (panel: PanelConfig, idx: number, style?: React.CSSProperties) => {
        const doc = documents.find((d) => d.id === panel.docId) ?? documents[0];
        if (!doc) return null;
        const isMediaViewOnly =
          doc.kind === 'video' || doc.id.startsWith('__screen_share__:');
        const isPrimaryLiveGrid =
          panel.panelId === 'p1' || panels[0]?.panelId === panel.panelId;
        const collab = docCollab[doc.id] ?? {
          mode: 'turn_taking' as const,
          holderId: null,
          holderName: null,
          updatedAt: 0,
        };
        const isConcurrentMode = collab.mode === 'concurrent';
        const isHoldingTurn = Boolean(collab.holderId && collab.holderId === myParticipantId);
        const isBlockedByOtherTurn =
          !isConcurrentMode && Boolean(collab.holderId && collab.holderId !== myParticipantId);
        // Editors can always draft privately (even while following or while someone else holds the live turn);
        // direct live broadcast respects the turn-taking lock when "One After Another" is active.
        const canLiveEditOnPanel = canEdit && (Boolean(draftMode) || !isBlockedByOtherTurn);
        const effectiveDocEdit =
          stagedDocEdits[doc.id] ??
          (getEphemeralDocEdit(doc.id) as DocContentEdit | undefined) ??
          docEdits[doc.id];
        // Scroll & zoom sync rules:
        // - "At a Time" (concurrent): NO scroll sync so simultaneous editors aren't yanked around.
        // - "One After Another" (turn_taking): active turn holder (or creator when idle) drives scroll, zoom & viewport sync for EVERYONE (including creator)!
        const isScrollLeader =
          !isConcurrentMode &&
          isPrimaryLiveGrid &&
          (collab.holderId ? collab.holderId === myParticipantId : isCreator);
        const shouldFollowScroll =
          isPrimaryLiveGrid &&
          !isConcurrentMode &&
          !isScrollLeader &&
          (followPresenter || (isCreator && Boolean(collab.holderId && collab.holderId !== myParticipantId)));
        const isFocused = focusedPanelId === panel.panelId;
        const isInnerScrollDoc = doc.kind === 'other' && Boolean(doc.r2_key);
        const scrollSyncKey = isInnerScrollDoc ? `${panel.panelId}:inner` : panel.panelId;
        const syncedPanelScroll = presenterScrolls[scrollSyncKey] ?? presenterScrolls[panel.panelId];
        const presenterZoom =
          syncedPanelScroll?.docId === doc.id && typeof syncedPanelScroll.zoom === 'number'
            ? syncedPanelScroll.zoom
            : 1;
        const effectiveZoom = shouldFollowScroll
          ? presenterZoom
          : localZooms[panel.panelId] ?? 1;

        const updatePanelZoom = (nextRaw: number) => {
          const clamped = Math.round(Math.min(3, Math.max(0.5, nextRaw)) * 100) / 100;
          setLocalZooms((prev) => ({ ...prev, [panel.panelId]: clamped }));
          if (isScrollLeader && onPresenterScroll) {
            const live = getEphemeralScroll(scrollSyncKey) ?? getEphemeralScroll(panel.panelId);
            const prevRatioY =
              live?.docId === doc.id
                ? live.scrollRatioY
                : syncedPanelScroll?.docId === doc.id
                ? syncedPanelScroll.scrollRatioY
                : 0;
            const prevRatioX =
              live?.docId === doc.id
                ? live.scrollRatioX
                : syncedPanelScroll?.docId === doc.id
                ? syncedPanelScroll.scrollRatioX
                : 0;
            onPresenterScroll(scrollSyncKey, doc.id, prevRatioY, prevRatioX, clamped);
          }
        };

        return (
          <div
            key={panel.panelId}
            style={style}
            className={`study-panel @container flex h-full min-h-0 min-w-0 w-full flex-col overflow-hidden rounded-xl border shadow-xs transition-shadow ${
              isCreator && isPrimaryLiveGrid
                ? isDark
                  ? 'border-emerald-500/80 bg-[#141417] text-zinc-100 ring-2 ring-emerald-500/35'
                  : 'border-emerald-600 bg-white text-[#18181B] ring-2 ring-emerald-500/25'
                : isDark
                ? 'border-zinc-800 bg-[#141417] text-zinc-100'
                : 'border-[#E2DFD7] bg-white text-[#18181B]'
            }`}
          >
            {/* Clean Single-Row Panel Header (Never wraps or crushes in 1-4 grid layouts) */}
            <div
              className={`relative flex h-10 shrink-0 items-center justify-between gap-2 border-b px-2.5 text-xs ${
                isCreator && isPrimaryLiveGrid
                  ? isDark
                    ? 'border-emerald-500/40 bg-emerald-950/40'
                    : 'border-emerald-200 bg-emerald-50/70'
                  : isDark
                  ? 'border-zinc-800 bg-[#1B1B20]'
                  : 'border-[#E2DFD7] bg-[#F8F7F4]'
              }`}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {isCreator ? (
                  isPrimaryLiveGrid ? (
                    <span
                      title="1st Grid is the Shared Live Board — students & editors see what is placed here"
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white"
                    >
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-200" />
                      Live
                    </span>
                  ) : (
                    <span
                      title="Private creator reference grid (not broadcast to students)"
                      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        isDark
                          ? 'border-zinc-700 bg-zinc-800 text-zinc-300'
                          : 'border-[#E2DFD7] bg-white text-[#52525B]'
                      }`}
                    >
                      Grid {idx + 1}
                    </span>
                  )
                ) : isPrimaryLiveGrid && followPresenter ? (
                  <span
                    title="Grid 1 is following the Creator's Live Board"
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-600/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                  >
                    <Radio className="h-2.5 w-2.5" />
                    Live
                  </span>
                ) : !isPrimaryLiveGrid ? (
                  <span
                    title="Personal multitasking grid — open any file here without leaving Live Follow on Grid 1"
                    className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      isDark
                        ? 'border-zinc-700 bg-zinc-800 text-zinc-300'
                        : 'border-[#E2DFD7] bg-white text-[#52525B]'
                    }`}
                  >
                    Grid {idx + 1}
                  </span>
                ) : null}

                {isCreator || panelCount > 1 || !followPresenter ? (
                  <select
                    value={doc.id}
                    onChange={(e) => onChangePanelDoc(panel.panelId, e.target.value, 1)}
                    className={`min-w-0 max-w-[120px] @[420px]:max-w-[185px] @[640px]:max-w-[260px] truncate rounded-md border px-2 py-0.5 text-xs font-medium ${
                      isDark
                        ? 'border-zinc-700 bg-zinc-900 text-zinc-100 [color-scheme:dark]'
                        : 'border-[#E2DFD7] bg-white text-[#18181B] [color-scheme:light]'
                    }`}
                  >
                    {documents.map((d) => (
                      <option
                        key={d.id}
                        value={d.id}
                        className={isDark ? 'bg-zinc-900 text-zinc-100' : 'bg-white text-[#18181B]'}
                      >
                        {d.id === '__screen_share__' || d.id.startsWith('__screen_share__:')
                          ? `Live: ${d.title}`
                          : d.kind === 'whiteboard'
                          ? 'Whiteboard'
                          : `${d.kind.toUpperCase()} ${d.slot_index}: ${d.title}`}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="truncate font-medium">{doc.title}</span>
                )}

                {doc.kind === 'pdf' && (() => {
                  const totalPages = pdfPageCounts[doc.id] ?? Math.max(1, doc.page_count || 1);
                  return (
                    <div className={`flex shrink-0 items-center gap-0.5 ${isDark ? 'text-zinc-300' : 'text-[#52525B]'}`}>
                      <button
                        disabled={panel.page <= 1}
                        onClick={() =>
                          onChangePanelDoc(panel.panelId, doc.id, Math.max(1, panel.page - 1))
                        }
                        className={`cursor-pointer rounded p-0.5 disabled:opacity-40 ${
                          isDark ? 'hover:bg-zinc-800' : 'hover:bg-[#E2DFD7]'
                        }`}
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <span className="font-mono text-[11px]">
                        {panel.page}/{totalPages}
                      </span>
                      <button
                        disabled={panel.page >= totalPages}
                        onClick={() =>
                          onChangePanelDoc(
                            panel.panelId,
                            doc.id,
                            Math.min(totalPages, panel.page + 1)
                          )
                        }
                        className={`cursor-pointer rounded p-0.5 disabled:opacity-40 ${
                          isDark ? 'hover:bg-zinc-800' : 'hover:bg-[#E2DFD7]'
                        }`}
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })()}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {/* Turn-Taking Action Pill (only shown in "One After Another" mode) */}
                {!isConcurrentMode && (
                  <>
                    {isHoldingTurn ? (
                      <button
                        type="button"
                        onClick={() => onDocTurnAction?.(doc.id, 'stop')}
                        title="Finish your turn so the next person can edit"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-amber-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-amber-700"
                      >
                        <Square className="h-2.5 w-2.5 fill-current" />
                        Stop Turn
                      </button>
                    ) : collab.holderId ? (
                      <span
                        className={`inline-flex max-w-[120px] items-center gap-1 truncate rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                          isDark
                            ? 'border-amber-500/40 bg-amber-950/40 text-amber-300'
                            : 'border-amber-300 bg-amber-50 text-amber-800'
                        }`}
                      >
                        <Lock className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">{collab.holderName || 'Member'}</span>
                        {isCreator && onDocTurnAction && (
                          <button
                            type="button"
                            onClick={() => onDocTurnAction(doc.id, 'force_release')}
                            title="Release floor lock"
                            className="ml-0.5 shrink-0 cursor-pointer rounded hover:text-red-500"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </span>
                    ) : canEdit && onDocTurnAction ? (
                      <button
                        type="button"
                        onClick={() => onDocTurnAction(doc.id, 'start')}
                        title="Take the floor to work on this file"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-600/40 bg-emerald-600/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-600 hover:text-white dark:text-emerald-300"
                      >
                        <Play className="h-2.5 w-2.5" />
                        Take Turn
                      </button>
                    ) : null}
                  </>
                )}

                {/* Panel Options Popover (Mode, Zoom, OCR, Push to Live — keeps header clean!) */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenMenuPanelId((prev) => (prev === panel.panelId ? null : panel.panelId))
                    }
                    title="Panel options: Editing mode, Zoom & File tools"
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition ${
                      openMenuPanelId === panel.panelId
                        ? 'bg-[#2563EB] text-white'
                        : isDark
                        ? 'text-zinc-300 hover:bg-zinc-800'
                        : 'text-[#52525B] hover:bg-[#E2DFD7]'
                    }`}
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>

                  {openMenuPanelId === panel.panelId && (
                    <div
                      data-panel-options-menu="true"
                      className={`absolute right-0 top-8 z-30 w-60 space-y-2.5 rounded-xl border p-3 text-xs shadow-xl ${
                        isDark
                          ? 'border-zinc-700 bg-[#1B1B20] text-zinc-100'
                          : 'border-[#E2DFD7] bg-white text-[#18181B]'
                      }`}
                    >
                      {/* Per-File Collaboration Mode */}
                      <div>
                        <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider opacity-60">
                          Editing Mode (This File)
                        </p>
                        {isCreator && onSetDocCollabMode ? (
                          <div className="space-y-1">
                            <button
                              type="button"
                              onClick={() => {
                                onSetDocCollabMode(doc.id, 'concurrent');
                                setOpenMenuPanelId(null);
                              }}
                              className={`flex w-full cursor-pointer flex-col items-start rounded-lg border px-2.5 py-1.5 text-left transition ${
                                isConcurrentMode
                                  ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8] dark:bg-blue-950/50 dark:text-blue-300'
                                  : isDark
                                  ? 'border-zinc-800 hover:bg-zinc-800'
                                  : 'border-[#E2DFD7] hover:bg-[#F8F7F4]'
                              }`}
                            >
                              <span className="inline-flex items-center gap-1.5 font-semibold">
                                <Users className="h-3 w-3" />
                                At a Time
                              </span>
                              <span className="text-[10px] opacity-70">
                                Everyone edits together · scroll sync off
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                onSetDocCollabMode(doc.id, 'turn_taking');
                                setOpenMenuPanelId(null);
                              }}
                              className={`flex w-full cursor-pointer flex-col items-start rounded-lg border px-2.5 py-1.5 text-left transition ${
                                !isConcurrentMode
                                  ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8] dark:bg-blue-950/50 dark:text-blue-300'
                                  : isDark
                                  ? 'border-zinc-800 hover:bg-zinc-800'
                                  : 'border-[#E2DFD7] hover:bg-[#F8F7F4]'
                              }`}
                            >
                              <span className="font-semibold">One After Another</span>
                              <span className="text-[10px] opacity-70">
                                Turn-locked · live scroll sync on
                              </span>
                            </button>
                          </div>
                        ) : (
                          <div
                            className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                              isDark ? 'border-zinc-800 bg-zinc-900' : 'border-[#E2DFD7] bg-[#F8F7F4]'
                            }`}
                          >
                            <span className="font-semibold">
                              {isConcurrentMode ? 'At a Time' : 'One After Another'}
                            </span>
                            <p className="text-[10px] opacity-70">
                              {isConcurrentMode
                                ? 'Simultaneous editing · scroll sync off'
                                : 'Turn-based editing · live scroll sync on'}
                            </p>
                          </div>
                        )}
                      </div>

                      {/* Zoom Controls */}
                      {!shouldFollowScroll && (
                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <span className="text-[10px] font-semibold uppercase tracking-wider opacity-60">
                              Zoom
                            </span>
                            <span className="font-mono text-[11px] font-semibold">
                              {Math.round(effectiveZoom * 100)}%
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => updatePanelZoom(effectiveZoom - 0.25)}
                              disabled={effectiveZoom <= 0.5}
                              className={`flex h-7 flex-1 cursor-pointer items-center justify-center rounded-lg border disabled:opacity-35 ${
                                isDark
                                  ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                                  : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                              }`}
                            >
                              <ZoomOut className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => updatePanelZoom(1)}
                              className={`h-7 flex-1 cursor-pointer rounded-lg border text-[11px] font-semibold ${
                                isDark
                                  ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                                  : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                              }`}
                            >
                              Reset
                            </button>
                            <button
                              type="button"
                              onClick={() => updatePanelZoom(effectiveZoom + 0.25)}
                              disabled={effectiveZoom >= 3}
                              className={`flex h-7 flex-1 cursor-pointer items-center justify-center rounded-lg border disabled:opacity-35 ${
                                isDark
                                  ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                                  : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                              }`}
                            >
                              <ZoomIn className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Contextual File Actions */}
                      {(doc.kind === 'image' && doc.r2_key) || (isCreator && !isPrimaryLiveGrid) ? (
                        <div className="space-y-1 border-t pt-2 border-zinc-200 dark:border-zinc-800">
                          {doc.kind === 'image' && doc.r2_key && (
                            <button
                              onClick={() => {
                                setOpenMenuPanelId(null);
                                void runPanelOcr(doc.id, doc.r2_key!);
                              }}
                              disabled={ocrProgressMap[doc.id] !== undefined}
                              className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 font-medium text-[#2563EB] disabled:opacity-50 ${
                                isDark ? 'hover:bg-zinc-800' : 'hover:bg-[#EFF6FF]'
                              }`}
                            >
                              <ScanText className="h-3.5 w-3.5" />
                              {ocrProgressMap[doc.id] !== undefined
                                ? `Scanning OCR ${ocrProgressMap[doc.id]}%`
                                : 'Scan Text (OCR)'}
                            </button>
                          )}
                          {isCreator && !isPrimaryLiveGrid && (
                            <button
                              type="button"
                              onClick={() => {
                                onChangePanelDoc('p1', doc.id, panel.page);
                                setOpenMenuPanelId(null);
                              }}
                              className="flex w-full cursor-pointer items-center justify-center rounded-lg bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-700"
                            >
                              Push to 1st Grid (Live)
                            </button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>

                <button
                  onClick={() => onToggleFocus(isFocused ? null : panel.panelId)}
                  title={isFocused ? 'Restore grid' : 'Maximize panel'}
                  className={`cursor-pointer rounded-md p-1 ${
                    isDark ? 'text-zinc-300 hover:bg-zinc-800' : 'text-[#52525B] hover:bg-[#E2DFD7]'
                  }`}
                >
                  {isFocused ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {(() => {
              const displayedOcr =
                ocrResults[doc.id] ||
                (doc.kind === 'image' ? effectiveDocEdit?.textContent : undefined);
              if (!displayedOcr) return null;
              return (
                <div
                  className={`border-b px-3 py-2 text-xs ${
                    isDark
                      ? 'border-zinc-800 bg-blue-950/35 text-zinc-100'
                      : 'border-[#E2DFD7] bg-[#EFF6FF]/60 text-[#18181B]'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="truncate font-semibold">
                      Scanned Text ({doc.title})
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        onClick={() => void navigator.clipboard?.writeText(displayedOcr)}
                        className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] font-medium ${
                          isDark
                            ? 'border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800'
                            : 'border-[#E2DFD7] bg-white hover:bg-[#F1EFEA]'
                        }`}
                      >
                        Copy
                      </button>
                      <button
                        onClick={() => {
                          setOcrResults((prev) => {
                            const next = { ...prev };
                            delete next[doc.id];
                            return next;
                          });
                          if (canEdit && onSyncDocEdit) {
                            onSyncDocEdit(doc.id, { isTable: false, textContent: '' });
                          }
                        }}
                        className="cursor-pointer opacity-70 hover:opacity-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <pre className="max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[11px]">
                    {displayedOcr}
                  </pre>
                </div>
              );
            })()}

            {/* Panel Body */}
            <PanelBodyScrollContainer
              panelId={panel.panelId}
              docId={doc.id}
              zoom={effectiveZoom}
              darkMode={isDark}
              isCreator={isScrollLeader}
              followPresenter={shouldFollowScroll}
              delegateInnerScroll={doc.kind === 'other' && Boolean(doc.r2_key)}
              syncedScroll={presenterScrolls[panel.panelId]}
              onPresenterScroll={isScrollLeader ? onPresenterScroll : undefined}
              onWheelZoom={
                !shouldFollowScroll
                  ? (delta) => updatePanelZoom(effectiveZoom + delta)
                  : undefined
              }
            >
              {isMediaViewOnly && renderMediaPanel ? (
                renderMediaPanel(panel, doc)
              ) : (() => {
                  const overlayLayer = (
                    <>
                      <AnnotationCanvas
                        docId={doc.id}
                        docVersion={doc.version}
                        page={panel.page}
                        canEdit={canLiveEditOnPanel}
                        onCommitOp={onCommitOp}
                        onMoveOp={onMoveOp}
                        onLiveDraw={(kind, payload) =>
                          onLiveDraw?.(doc.id, doc.version, panel.page, kind, payload)
                        }
                        onCursorMove={(x, y, isLaser) =>
                          onCursorMove(doc.id, panel.page, x, y, isLaser)
                        }
                        onAskPin={(x, y) => onAskPin(doc.id, doc.version, panel.page, x, y)}
                      />
                      <CursorOverlay cursors={remoteCursors} docId={doc.id} page={panel.page} />
                    </>
                  );

                  if (doc.kind === 'other' && doc.r2_key) {
                    const activeLinesForDoc = Object.values(linePresence)
                      .filter((lp) => lp.docId === doc.id && lp.line > 0)
                      .map((lp) => ({
                        ...lp,
                        isMe: lp.participantId === myParticipantId,
                      }));
                    return (
                      <UniversalFileSurface
                        url={`/api/rooms/${roomId}/media?key=${encodeURIComponent(doc.r2_key)}`}
                        filename={doc.title}
                        pageNumber={panel.page}
                        zoom={effectiveZoom}
                        darkMode={isDark}
                        isCreator={isCreator}
                        followPresenter={followPresenter}
                        syncScrollSend={isScrollLeader}
                        syncScrollReceive={shouldFollowScroll}
                        isConcurrentMode={isConcurrentMode}
                        isSharedBoard={true}
                        canLiveEdit={canLiveEditOnPanel}
                        hasEditRole={canEdit}
                        onRequestFollow={onRequestFollow}
                        syncedScroll={
                          presenterScrolls[`${panel.panelId}:inner`]?.docId === doc.id
                            ? presenterScrolls[`${panel.panelId}:inner`]
                            : undefined
                        }
                        scrollPanelId={`${panel.panelId}:inner`}
                        docId={doc.id}
                        myParticipantId={myParticipantId}
                        onSendScroll={
                          isScrollLeader && onPresenterScroll
                            ? (ratioY, ratioX) =>
                                onPresenterScroll(`${panel.panelId}:inner`, doc.id, ratioY, ratioX, effectiveZoom)
                            : undefined
                        }
                        syncedEdit={stagedDocEdits[doc.id]}
                        onSyncEdit={
                          canLiveEditOnPanel && onSyncDocEdit
                            ? (edit) => onSyncDocEdit(doc.id, edit)
                            : undefined
                        }
                        annotationOverlay={overlayLayer}
                        canAnnotate={canLiveEditOnPanel}
                        activeLines={activeLinesForDoc}
                        onLineFocus={
                          canLiveEditOnPanel && onLineFocus
                            ? (line) => onLineFocus(doc.id, line)
                            : undefined
                        }
                      />
                    );
                  }

                  if (doc.kind === 'image' && doc.r2_key) {
                    return (
                      <ImageSurface
                        url={`/api/rooms/${roomId}/media?key=${encodeURIComponent(doc.r2_key)}`}
                        alt={doc.title}
                        darkMode={isDark}
                        zoom={effectiveZoom}
                      >
                        {overlayLayer}
                      </ImageSurface>
                    );
                  }

                  if (doc.kind === 'pdf' && doc.r2_key) {
                    return (
                      <div
                        className={`block min-h-full min-w-full p-2 ${
                          isDark ? 'bg-[#0F0F12]' : 'bg-[#F8F7F4]'
                        }`}
                      >
                        <div
                          className="relative mx-auto"
                          style={{ width: `${Math.round(effectiveZoom * 100)}%` }}
                        >
                          <PdfSurface
                            url={`/api/rooms/${roomId}/media?key=${encodeURIComponent(doc.r2_key)}`}
                            pageNumber={panel.page}
                            darkMode={isDark}
                            onPageCount={getPageCountHandler(doc.id)}
                          />
                          <div className="absolute inset-0 z-20">{overlayLayer}</div>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      className={`block min-h-full min-w-full p-1.5 ${
                        isDark ? 'bg-[#0F0F12]' : 'bg-[#F8F7F4]'
                      }`}
                    >
                      {/* Canonical 16:10 Virtual Whiteboard Stage — pixel-exact aspect ratio & full horizontal scroll when zoomed */}
                      <div
                        className="relative mx-auto h-auto rounded-lg shadow-xs transition-colors duration-200"
                        style={{
                          ...getWhiteboardSurfaceStyle(boardTheme, boardTemplate),
                          width: `${Math.round(effectiveZoom * 100)}%`,
                          aspectRatio: '16 / 10',
                        }}
                      >
                        {boardTemplate === 'cornell' && (
                          <>
                            <div
                              className={`pointer-events-none absolute inset-y-0 left-[24%] w-px ${
                                boardTheme === 'dark' ? 'bg-rose-400/35' : 'bg-rose-400/50'
                              }`}
                            />
                            <div
                              className={`pointer-events-none absolute inset-x-0 bottom-[18%] h-px ${
                                boardTheme === 'dark' ? 'bg-blue-400/35' : 'bg-blue-400/50'
                              }`}
                            />
                            <span
                              className={`pointer-events-none absolute left-3 top-2 text-[10px] font-semibold uppercase tracking-wider ${
                                boardTheme === 'dark' ? 'text-zinc-500' : 'text-zinc-400'
                              }`}
                            >
                              Cues
                            </span>
                            <span
                              className={`pointer-events-none absolute bottom-[12%] left-3 text-[10px] font-semibold uppercase tracking-wider ${
                                boardTheme === 'dark' ? 'text-zinc-500' : 'text-zinc-400'
                              }`}
                            >
                              Summary
                            </span>
                          </>
                        )}
                        <div className="absolute inset-0">{overlayLayer}</div>
                      </div>
                    </div>
                  );
                })()}
            </PanelBodyScrollContainer>
          </div>
        );
  };

  // Subtle Reset Layout bar (shown only when user customized column/row sizes)
  const resetBanner = hasCustomLayout && (
    <div className="mb-1.5 flex shrink-0 items-center justify-end gap-2 px-0.5 text-[11px]">
      <span className={isDark ? 'text-zinc-400' : 'text-[#71717A]'}>
        Custom grid size ({Math.round(colRatio * 100)}% / {Math.round((1 - colRatio) * 100)}%)
      </span>
      <button
        type="button"
        onClick={resetGridLayout}
        title="Reset all grid columns and heights to default"
        className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 font-medium transition ${
          isDark
            ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
            : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
        }`}
      >
        <RotateCcw className="h-3 w-3" />
        Reset Grid
      </button>
    </div>
  );

  // Shared tactile horizontal resize bar (changes row height & lets outer container scroll vertically)
  const renderHorizontalResizer = (
    mode: 'row0' | 'row1' | `mobile-${number}`,
    label: string,
    gridAreaStyle?: React.CSSProperties,
    initialRowPx?: number
  ) => (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      title={`${label} (double-click to reset height)`}
      onPointerDown={(e) => startResizeDrag(mode, e, initialRowPx)}
      onDoubleClick={() => {
        if (mode === 'row0') {
          setRowHeights((prev) => {
            const next = { ...prev };
            delete next[0];
            return next;
          });
        } else if (mode === 'row1') {
          setRowHeights((prev) => {
            const next = { ...prev };
            delete next[1];
            return next;
          });
        } else if (mode.startsWith('mobile-')) {
          const idx = Number(mode.replace('mobile-', ''));
          setRowHeights((prev) => {
            const next = { ...prev };
            delete next[idx];
            return next;
          });
        }
      }}
      style={gridAreaStyle}
      className={`group flex h-2.5 w-full shrink-0 touch-none cursor-row-resize items-center justify-center rounded-md transition-colors ${
        activeDrag === mode
          ? 'bg-blue-500/25'
          : isDark
          ? 'hover:bg-zinc-800/80'
          : 'hover:bg-blue-500/10'
      }`}
    >
      <div
        className={`flex h-1 w-14 items-center justify-center rounded-full transition-all ${
          activeDrag === mode
            ? 'w-20 bg-blue-500'
            : isDark
            ? 'bg-zinc-700 group-hover:w-20 group-hover:bg-blue-400'
            : 'bg-[#D4D0C7] group-hover:w-20 group-hover:bg-blue-500'
        }`}
      >
        <GripHorizontal className="h-2.5 w-2.5 opacity-0 transition-opacity group-hover:opacity-80" />
      </div>
    </div>
  );

  // Shared tactile vertical column splitter (resizes left & right columns proportionally with ZERO horizontal overflow)
  const renderVerticalResizer = (gridAreaStyle?: React.CSSProperties) => (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize columns horizontally"
      title="Drag left/right to resize columns (double-click to reset 50/50)"
      onPointerDown={(e) => startResizeDrag('col', e)}
      onDoubleClick={() => setColRatio(0.5)}
      style={gridAreaStyle}
      className={`group flex h-full w-2.5 shrink-0 touch-none cursor-col-resize items-center justify-center rounded-md transition-colors ${
        activeDrag === 'col' || activeDrag === 'both'
          ? 'bg-blue-500/25'
          : isDark
          ? 'hover:bg-zinc-800/80'
          : 'hover:bg-blue-500/10'
      }`}
    >
      <div
        className={`flex h-12 w-1 items-center justify-center rounded-full transition-all ${
          activeDrag === 'col' || activeDrag === 'both'
            ? 'h-20 bg-blue-500'
            : isDark
            ? 'bg-zinc-700 group-hover:h-20 group-hover:bg-blue-400'
            : 'bg-[#D4D0C7] group-hover:h-20 group-hover:bg-blue-500'
        }`}
      >
        <GripVertical className="h-2.5 w-2.5 opacity-0 transition-opacity group-hover:opacity-80" />
      </div>
    </div>
  );

  // --- Layout 1: Single Panel (or Focused Panel) ---
  if (focusedPanelId || visiblePanels.length <= 1) {
    const singlePanel = visiblePanels[0];
    const customH = rowHeights[0];
    return (
      <div
        ref={gridContainerRef}
        className={`flex h-full min-h-0 w-full max-w-full flex-1 flex-col overflow-y-auto overflow-x-hidden ${
          activeDrag ? 'select-none' : ''
        }`}
      >
        {resetBanner}
        {singlePanel && (
          <div
            className="min-w-0 w-full shrink-0"
            style={
              customH
                ? { height: `${customH}px` }
                : { height: '100%', minHeight: '360px', flex: '1 1 auto' }
            }
          >
            {renderPanelCard(singlePanel, 0)}
          </div>
        )}
        {singlePanel &&
          renderHorizontalResizer('row0', 'Drag vertically to resize panel height')}
      </div>
    );
  }

  // --- Layout 2: Mobile Stacked Multi-Grid (< 768px) — Zero Horizontal Scroll + Smooth Vertical Scroll + Per-Panel Height Resize ---
  if (!isDesktopGrid) {
    const defaultMobileH =
      typeof window !== 'undefined'
        ? Math.max(360, Math.round((window.innerHeight - 140) * 0.68))
        : 460;
    return (
      <div
        ref={gridContainerRef}
        className={`flex h-full min-h-0 w-full max-w-full flex-1 flex-col overflow-y-auto overflow-x-hidden pb-3 ${
          activeDrag ? 'select-none' : ''
        }`}
      >
        {resetBanner}
        <div className="flex w-full min-w-0 flex-col gap-1">
          {visiblePanels.map((panel, idx) => {
            const h = rowHeights[idx] ?? defaultMobileH;
            return (
              <div key={panel.panelId} className="flex w-full min-w-0 flex-col">
                <div className="w-full min-w-0" style={{ height: `${h}px` }}>
                  {renderPanelCard(panel, idx)}
                </div>
                {renderHorizontalResizer(
                  `mobile-${idx}`,
                  `Resize Grid ${idx + 1} height`,
                  undefined,
                  h
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // --- Layout 3: Desktop 2-Panel Side-by-Side (Horizontal Column Resize + Vertical Height Resize, Zero Horizontal Scroll) ---
  if (visiblePanels.length === 2) {
    const customRow0H = rowHeights[0];
    return (
      <div
        ref={gridContainerRef}
        className={`flex h-full min-h-0 w-full max-w-full flex-1 flex-col overflow-y-auto overflow-x-hidden ${
          activeDrag ? 'select-none' : ''
        }`}
      >
        {resetBanner}
        <div
          className="grid w-full min-w-0 max-w-full shrink-0"
          style={{
            gridTemplateColumns: `minmax(0, ${colRatio}fr) 10px minmax(0, ${1 - colRatio}fr)`,
            ...(customRow0H
              ? { height: `${customRow0H}px` }
              : { height: '100%', minHeight: '400px', flex: '1 1 auto' }),
          }}
        >
          {renderPanelCard(visiblePanels[0], 0)}
          {renderVerticalResizer()}
          {renderPanelCard(visiblePanels[1], 1)}
        </div>
        {renderHorizontalResizer('row0', 'Drag vertically to resize grid height')}
      </div>
    );
  }

  // --- Layout 4: Desktop 3-Panel or 4-Panel 2D Resizable Grid with Comfortable Row Heights & Smart Vertical Scroll ---
  // Notice: Rows are NEVER crammed into 100vh! Default height is ~62% of workspace (min 380px) so Row 1 is comfortable
  // and Row 2 is cleanly accessible via smooth vertical scrolling — with ZERO horizontal scrollbar.
  const row0Height = rowHeights[0] ?? getDefaultMultiRowHeight();
  const row1Height = rowHeights[1] ?? getDefaultMultiRowHeight();
  const isFourGrid = visiblePanels.length >= 4;

  return (
    <div
      ref={gridContainerRef}
      className={`flex h-full min-h-0 w-full max-w-full flex-1 flex-col overflow-y-auto overflow-x-hidden pb-3 ${
        activeDrag ? 'select-none' : ''
      }`}
    >
      {resetBanner}
      <div
        className="grid w-full min-w-0 max-w-full shrink-0"
        style={{
          gridTemplateColumns: `minmax(0, ${colRatio}fr) 10px minmax(0, ${1 - colRatio}fr)`,
          gridTemplateRows: `${row0Height}px 12px ${row1Height}px`,
        }}
      >
        {/* Row 1: Left & Right Panels + Column Resizer */}
        {renderPanelCard(visiblePanels[0], 0, { gridColumn: '1 / 2', gridRow: '1 / 2' })}
        {renderVerticalResizer({ gridColumn: '2 / 3', gridRow: '1 / 2' })}
        {renderPanelCard(visiblePanels[1], 1, { gridColumn: '3 / 4', gridRow: '1 / 2' })}

        {/* Row Splitter (Left & Right segments + 2D Center Crosshair Handle in 4-grid mode) */}
        {renderHorizontalResizer('row0', 'Drag vertically to resize top row height', {
          gridColumn: '1 / 2',
          gridRow: '2 / 3',
        })}
        {isFourGrid ? (
          <div
            role="separator"
            aria-label="Resize both columns and rows"
            title="Drag in any direction to resize width & height together (double-click to reset)"
            onPointerDown={(e) => startResizeDrag('both', e)}
            onDoubleClick={resetGridLayout}
            style={{ gridColumn: '2 / 3', gridRow: '2 / 3' }}
            className={`group flex h-full w-full touch-none cursor-move items-center justify-center rounded-full transition-colors ${
              activeDrag === 'both'
                ? 'bg-blue-500 text-white shadow-sm'
                : isDark
                ? 'bg-zinc-800 text-zinc-400 hover:bg-blue-500 hover:text-white'
                : 'bg-[#E2DFD7] text-[#52525B] hover:bg-blue-500 hover:text-white'
            }`}
          >
            <Move className="h-2.5 w-2.5" />
          </div>
        ) : (
          renderHorizontalResizer('row0', 'Drag vertically to resize top row height', {
            gridColumn: '2 / 3',
            gridRow: '2 / 3',
          })
        )}
        {renderHorizontalResizer('row0', 'Drag vertically to resize top row height', {
          gridColumn: '3 / 4',
          gridRow: '2 / 3',
        })}

        {/* Row 2: Panel 3 (full-width in 3-grid mode, or left + resizer + Panel 4 in 4-grid mode) */}
        {isFourGrid ? (
          <>
            {renderPanelCard(visiblePanels[2], 2, { gridColumn: '1 / 2', gridRow: '3 / 4' })}
            {renderVerticalResizer({ gridColumn: '2 / 3', gridRow: '3 / 4' })}
            {renderPanelCard(visiblePanels[3], 3, { gridColumn: '3 / 4', gridRow: '3 / 4' })}
          </>
        ) : (
          renderPanelCard(visiblePanels[2], 2, { gridColumn: '1 / 4', gridRow: '3 / 4' })
        )}
      </div>

      {/* Bottom Edge Resizer for Row 2 */}
      {renderHorizontalResizer('row1', 'Drag vertically to resize bottom row height')}
    </div>
  );
}

export default memo(PanelGrid);
