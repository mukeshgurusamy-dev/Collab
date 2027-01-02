import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  FastForward,
  Film,
  MessageSquare,
  Monitor,
  Moon,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sun,
  Terminal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import PdfSurface from '../engine/PdfSurface';
import { resolveRoomMediaUrl } from '../lib/local-media-cache';
import { getBookmarksForRoom, type BookmarkRecord } from '../lib/offline-db';
import {
  compileReplayTimeline,
  renderReplayInkToCanvas,
  resolveReplayFrame,
  type ReplaySnapshot,
  type ResolvedReplayFrame,
} from '../engine/replay-engine';

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function ReplayInkOverlay({
  frame,
  darkMode,
}: {
  frame: ResolvedReplayFrame;
  darkMode: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const parent = canvas.parentElement;
    if (!parent) return;

    const paint = () => {
      const rect = parent.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderReplayInkToCanvas(
        ctx,
        frame.completedOps,
        frame.animatingOp,
        rect.width,
        rect.height,
        darkMode
      );
      ctx.restore();
    };

    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [frame, darkMode]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}

function parseCsvQuick(raw: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        cells.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur);
    rows.push(cells);
    if (rows.length >= 200) break;
  }
  return rows;
}

const SPEEDS = [0.5, 1, 1.5, 2, 4] as const;

export default function ReplayPage() {
  const { roomId = '' } = useParams();
  const [snapshot, setSnapshot] = useState<ReplaySnapshot | null>(null);
  const [bookmarks, setBookmarks] = useState<BookmarkRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isDark, setIsDark] = useState(false);

  const [skipPauses, setSkipPauses] = useState(false);
  const [filterDocId, setFilterDocId] = useState<string>('all');
  const [speed, setSpeed] = useState<number>(1);
  const [playing, setPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [copiedCode, setCopiedCode] = useState(false);
  const [baseFileCache, setBaseFileCache] = useState<
    Record<string, { text?: string; rows?: string[][]; html?: string; loaded?: boolean }>
  >({});
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const codeScrollRef = useRef<HTMLDivElement>(null);
  const [audioMuted, setAudioMuted] = useState(false);
  const [mergedScreenUrls, setMergedScreenUrls] = useState<Record<string, string>>({});
  const [loadingScreenId, setLoadingScreenId] = useState<string | null>(null);
  const mergedUrlsRef = useRef<Record<string, string>>({});
  const audioClips = snapshot?.audioClips ?? [];
  const recordingChunks = snapshot?.recordingChunks ?? [];

  useEffect(() => {
    fetch(`/api/rooms/${roomId}/replay`, { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) {
          setError('You do not have access to this session replay.');
          return;
        }
        const data = (await res.json()) as ReplaySnapshot;
        setSnapshot(data);
      })
      .catch(() => setError('Could not load session replay.'));
    void getBookmarksForRoom(roomId)
      .then((bms) => setBookmarks(bms))
      .catch(() => {});
    return () => {
      for (const u of Object.values(mergedUrlsRef.current)) {
        URL.revokeObjectURL(u);
      }
      mergedUrlsRef.current = {};
    };
  }, [roomId]);

  const timeline = useMemo(() => {
    if (!snapshot) return null;
    return compileReplayTimeline(snapshot, bookmarks, {
      skipPauses,
      filterDocId: filterDocId === 'all' ? null : filterDocId,
    });
  }, [snapshot, bookmarks, skipPauses, filterDocId]);

  const audioRanges = timeline?.audioRanges ?? [];
  const screenSessions = timeline?.screenSessions ?? [];

  // Match the exact voice audio clip active at currentMs (based on true wall-clock started_at!)
  const activeAudioRange = useMemo(() => {
    if (audioRanges.length === 0) return null;
    return (
      audioRanges.find((r) => currentMs >= r.startVirtualMs && currentMs < r.endVirtualMs) ??
      null
    );
  }, [audioRanges, currentMs]);
  const primaryAudioClip = activeAudioRange ?? audioRanges[0] ?? null;

  const seekAudioToMs = (targetMs: number) => {
    const audio = audioRef.current;
    if (!audio || audioRanges.length === 0) return;
    const matched = audioRanges.find(
      (r) => targetMs >= r.startVirtualMs && targetMs < r.endVirtualMs
    );
    if (!matched) {
      audio.pause();
      return;
    }
    const localSec = Math.max(0, (targetMs - matched.startVirtualMs) / 1000);
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = Math.min(localSec, Math.max(0, audio.duration - 0.05));
    }
  };

  // Reset playhead cleanly if filter changes
  useEffect(() => {
    setPlaying(false);
    setCurrentMs(0);
  }, [filterDocId]);

  // Sync optional recorded class audio track cleanly with currentMs (single source of truth!)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = Math.min(4, Math.max(0.5, speed));
    if (!playing || !activeAudioRange) {
      if (!audio.paused) audio.pause();
      return;
    }
    const targetSec = Math.max(0, (currentMs - activeAudioRange.startVirtualMs) / 1000);
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      if (Math.abs(audio.currentTime - targetSec) > 0.45) {
        audio.currentTime = Math.min(targetSec, Math.max(0, audio.duration - 0.05));
      }
    }
    if (audio.paused) {
      void audio.play().catch(() => {});
    }
  }, [playing, speed, activeAudioRange, currentMs]);

  const effectiveTotalMs = timeline?.totalDurationMs ?? 0;

  // Clean 60fps requestAnimationFrame playback loop (single source of truth — zero audio jump fights!)
  useEffect(() => {
    if (!playing || !timeline || effectiveTotalMs <= 0) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(80, Math.max(0, now - lastTs));
      lastTs = now;
      setCurrentMs((prev) => {
        const next = prev + dt * speed;
        if (next >= effectiveTotalMs) {
          setPlaying(false);
          return effectiveTotalMs;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, speed, timeline, effectiveTotalMs]);

  const frame = useMemo(() => {
    if (!timeline || !snapshot) return null;
    return resolveReplayFrame(timeline, snapshot, currentMs);
  }, [timeline, snapshot, currentMs]);

  const stepBy = (delta: -1 | 1) => {
    if (!timeline || timeline.events.length === 0 || !frame) return;
    setPlaying(false);
    const nextIdx = Math.min(
      timeline.events.length - 1,
      Math.max(0, frame.cursorIndex + delta)
    );
    const ev = timeline.events[nextIdx];
    const targetMs = ev.virtualMs + ev.durationMs;
    setCurrentMs(targetMs);
    seekAudioToMs(targetMs);
  };

  const keyStateRef = useRef({ currentMs, effectiveTotalMs, stepBy });
  keyStateRef.current = { currentMs, effectiveTotalMs, stepBy };

  // Keyboard shortcuts: Space = Play/Pause, Left/Right = Step Prev/Next (bound once!)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        const { currentMs: cur, effectiveTotalMs: total } = keyStateRef.current;
        if (total > 0 && cur >= total) {
          setCurrentMs(0);
          if (audioRef.current) audioRef.current.currentTime = 0;
        }
        setPlaying((p) => !p);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        keyStateRef.current.stepBy(1);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        keyStateRef.current.stepBy(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeDoc = useMemo(() => {
    if (!snapshot || !frame) return null;
    if (frame.activeDocId === '__screen_share__') return null;
    return snapshot.documents.find((d) => d.id === frame.activeDocId) ?? snapshot.documents[0] ?? null;
  }, [snapshot, frame]);

  const activeScreenSession = useMemo(() => {
    if (!frame?.screenShareActive || screenSessions.length === 0) return null;
    return (
      screenSessions.find((s) => s.id === frame.screenShareSessionId) ??
      screenSessions[0] ??
      null
    );
  }, [frame?.screenShareActive, frame?.screenShareSessionId, screenSessions]);

  const showScreenRecording = Boolean(activeScreenSession);
  const activeMergedScreenUrl = activeScreenSession
    ? mergedScreenUrls[activeScreenSession.id] ?? null
    : null;

  // Merge all chunks of the active screen-share session into ONE continuous playable Blob URL!
  // (Chunks 2..N are headerless fragments — merging with Chunk 0 plays 100% smoothly from 0:00 to end!)
  useEffect(() => {
    if (!activeScreenSession) return;
    if (mergedUrlsRef.current[activeScreenSession.id]) return;
    let cancelled = false;
    setLoadingScreenId(activeScreenSession.id);

    (async () => {
      try {
        const parts: Uint8Array[] = [];
        // Fetch chunks in parallel batches of 6 for ultra-fast assembly from Cloudflare Edge Cache!
        const chunks = activeScreenSession.chunks;
        for (let i = 0; i < chunks.length; i += 6) {
          if (cancelled) return;
          const batch = chunks.slice(i, i + 6);
          const fetched = await Promise.all(
            batch.map(async (ch) => {
              const url = resolveRoomMediaUrl(roomId, ch.r2_key);
              const res = await fetch(url, {
                credentials: url.startsWith('blob:') ? 'omit' : 'same-origin',
              });
              if (!res.ok) return null;
              return new Uint8Array(await res.arrayBuffer());
            })
          );
          for (const buf of fetched) {
            if (buf && buf.byteLength > 0) parts.push(buf);
          }
        }
        if (cancelled || parts.length === 0) return;
        const mime = activeScreenSession.mimeType || 'video/mp4';
        const blob = new Blob(parts as unknown as BlobPart[], { type: mime });
        const objUrl = URL.createObjectURL(blob);
        mergedUrlsRef.current[activeScreenSession.id] = objUrl;
        setMergedScreenUrls((prev) => ({ ...prev, [activeScreenSession.id]: objUrl }));
      } finally {
        if (!cancelled) {
          setLoadingScreenId((cur) => (cur === activeScreenSession.id ? null : cur));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeScreenSession, roomId]);

  // Sync class Video stage (<video>) with Replay playhead, speed & recorded VIDEO_SYNC state
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !activeDoc || activeDoc.kind !== 'video') return;
    const vs = frame?.videoState;
    const targetRate = Math.min(4, Math.max(0.25, (vs?.playbackRate ?? 1) * speed));
    if (Math.abs(vid.playbackRate - targetRate) > 0.05) {
      vid.playbackRate = targetRate;
    }
    if (vs && Number.isFinite(vid.duration) && vid.duration > 0) {
      const clampedTarget = Math.min(Math.max(0, vs.currentTime), Math.max(0, vid.duration - 0.1));
      if (Math.abs(vid.currentTime - clampedTarget) > 0.75) {
        vid.currentTime = clampedTarget;
      }
    }
    const shouldPlay = playing && (vs ? vs.isPlaying : true);
    if (shouldPlay && vid.paused) {
      void vid.play().catch(() => {});
    } else if (!shouldPlay && !vid.paused) {
      vid.pause();
    }
  }, [playing, speed, activeDoc, frame?.videoState]);

  // Sync Merged Screen Share Recording player cleanly with currentMs (0:00 to end, zero part glitches!)
  useEffect(() => {
    const vid = screenVideoRef.current;
    if (!vid || !showScreenRecording || !activeScreenSession || !activeMergedScreenUrl) return;
    vid.playbackRate = Math.min(4, Math.max(0.5, speed));

    const recElapsedSec = Math.max(0, (currentMs - activeScreenSession.startVirtualMs) / 1000);
    if (Number.isFinite(vid.duration) && vid.duration > 0) {
      const clamped = Math.min(recElapsedSec, Math.max(0, vid.duration - 0.1));
      if (Math.abs(vid.currentTime - clamped) > 0.75) {
        vid.currentTime = clamped;
      }
    }
    if (playing && vid.paused) {
      void vid.play().catch(() => {});
    } else if (!playing && !vid.paused) {
      vid.pause();
    }
  }, [playing, speed, showScreenRecording, activeScreenSession, activeMergedScreenUrl, currentMs]);

  // Smoothly mirror recorded presenter scroll position on long Code/CSV/DOCX stages
  useEffect(() => {
    const el = codeScrollRef.current;
    const sc = frame?.scrollState;
    if (!el || !sc) return;
    const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
    const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
    if (maxY > 0) {
      el.scrollTo({
        top: Math.round(sc.scrollRatioY * maxY),
        left: Math.round((sc.scrollRatioX ?? 0) * maxX),
        behavior: 'smooth',
      });
    }
  }, [frame?.scrollState?.scrollRatioY, frame?.scrollState?.scrollRatioX]);

  // Fetch & parse original Code / CSV / TSV / Excel (.xlsx) / Word (.docx) from storage so unedited files ALWAYS render cleanly!
  useEffect(() => {
    if (!activeDoc || activeDoc.kind !== 'other' || !activeDoc.r2_key) return;
    if (baseFileCache[activeDoc.id]?.loaded) return;
    let cancelled = false;
    const lowerTitle = activeDoc.title.toLowerCase();
    const isCsv = lowerTitle.endsWith('.csv');
    const isTsv = lowerTitle.endsWith('.tsv');
    const isExcel = lowerTitle.endsWith('.xlsx') || lowerTitle.endsWith('.xls');
    const isDocx = lowerTitle.endsWith('.docx');
    const url = `/api/rooms/${roomId}/media?key=${encodeURIComponent(activeDoc.r2_key)}`;

    (async () => {
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error('fetch failed');
        if (isExcel) {
          const blob = await res.blob();
          const { readSheet } = await import('read-excel-file/browser');
          const rawRows = await readSheet(blob);
          const rows = rawRows.slice(0, 200).map((r) =>
            r.map((cell) => (cell === null || cell === undefined ? '' : String(cell)))
          );
          if (!cancelled) {
            setBaseFileCache((prev) => ({
              ...prev,
              [activeDoc.id]: { rows, loaded: true },
            }));
          }
        } else if (isDocx) {
          const buf = await res.arrayBuffer();
          const mammoth = await import('mammoth');
          const result = await mammoth.convertToHtml({ arrayBuffer: buf });
          if (!cancelled) {
            setBaseFileCache((prev) => ({
              ...prev,
              [activeDoc.id]: { html: result.value, loaded: true },
            }));
          }
        } else {
          const txt = await res.text();
          if (!cancelled) {
            setBaseFileCache((prev) => ({
              ...prev,
              [activeDoc.id]:
                isCsv || isTsv
                  ? { text: txt, rows: parseCsvQuick(txt, isTsv ? '\t' : ','), loaded: true }
                  : { text: txt, loaded: true },
            }));
          }
        }
      } catch {
        if (!cancelled) {
          setBaseFileCache((prev) => ({ ...prev, [activeDoc.id]: { loaded: true } }));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeDoc, roomId, baseFileCache]);

  const displayedCodeText =
    frame?.codeState?.textContent ?? (activeDoc ? baseFileCache[activeDoc.id]?.text : undefined);
  const displayedTableRows =
    (frame?.codeState?.tableRows && frame.codeState.tableRows.length > 0
      ? frame.codeState.tableRows
      : undefined) ?? (activeDoc ? baseFileCache[activeDoc.id]?.rows : undefined);
  const rawDocxHtml = activeDoc ? baseFileCache[activeDoc.id]?.html : undefined;
  const displayedDocxHtml = useMemo(() => {
    if (!rawDocxHtml) return undefined;
    return rawDocxHtml
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/javascript:/gi, '');
  }, [rawDocxHtml]);
  const hasReplayableContent = Boolean(
    timeline &&
      (timeline.events.length > 0 || Boolean(primaryAudioClip) || recordingChunks.length > 0)
  );

  const handleCopyCode = () => {
    const text = displayedCodeText;
    if (!text) return;
    void navigator.clipboard?.writeText(text);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1800);
  };

  return (
    <div
      className={`flex h-[var(--vvh,100dvh)] flex-col overflow-hidden tv-safe-frame ${
        isDark ? 'dark bg-[#0F0F12] text-zinc-100' : 'bg-[#F8F7F4] text-[#18181B]'
      }`}
    >
      {/* Top Header */}
      <header
        className={`flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3 safe-top safe-x sm:px-5 ${
          isDark ? 'border-zinc-800 bg-[#141417]' : 'border-[#E2DFD7] bg-white'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <Link
            to={`/room/${roomId}`}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium ${
              isDark ? 'text-zinc-300 hover:bg-zinc-800' : 'text-[#52525B] hover:bg-[#F1EFEA]'
            }`}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Room</span>
          </Link>
          <div className="min-w-0">
            <h1 className="truncate font-display text-sm font-bold">
              {snapshot?.roomTitle ?? 'Loading Replay...'}
            </h1>
          </div>
          {frame && (showScreenRecording || activeDoc) && (
            <span
              className={`hidden md:inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                isDark ? 'bg-blue-950/60 text-blue-300' : 'bg-[#EFF6FF] text-[#2563EB]'
              }`}
            >
              {showScreenRecording
                ? `Screen Recording (${formatClock(activeScreenSession?.durationMs ?? 0)})`
                : activeDoc?.kind === 'whiteboard'
                ? 'Whiteboard'
                : activeDoc?.title}
              {!showScreenRecording && activeDoc?.kind === 'pdf' ? ` · p.${frame.activePage}` : ''}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {snapshot && (snapshot.documents.length > 1 || recordingChunks.length > 0) && (
            <select
              value={filterDocId}
              onChange={(e) => setFilterDocId(e.target.value)}
              className={`h-8 max-w-[175px] rounded-lg border px-2 text-xs font-medium ${
                isDark
                  ? 'border-zinc-700 bg-zinc-900 text-zinc-100'
                  : 'border-[#E2DFD7] bg-white text-[#18181B]'
              }`}
            >
              <option value="all">Whole Session</option>
              {recordingChunks.length > 0 && (
                <option value="__screen_share__">
                  Screen Recordings ({recordingChunks.length})
                </option>
              )}
              {snapshot.documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.kind === 'whiteboard' ? 'Whiteboard Only' : d.title}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setIsDark((v) => !v)}
            title="Toggle Light/Dark theme"
            className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border ${
              isDark
                ? 'border-zinc-700 bg-zinc-900 text-amber-300 hover:bg-zinc-800'
                : 'border-[#E2DFD7] bg-white text-[#52525B] hover:bg-[#F1EFEA]'
            }`}
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <Link
            to={`/export/${roomId}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Download Pack</span>
          </Link>
        </div>
      </header>

      {/* Main Stage */}
      <main className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-3 sm:p-5">
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {!error && snapshot && timeline && !hasReplayableContent && (
          <div className="max-w-md rounded-2xl border border-[#E2DFD7] bg-white p-6 text-center text-sm text-[#52525B]">
            <p className="font-semibold text-[#18181B]">No steps recorded yet</p>
            <p className="mt-1 text-xs">
              Draw on the whiteboard, upload PDFs/videos/CSVs, share your screen, or edit/run code
              in the room — every moment will appear here automatically for full-class replay.
            </p>
          </div>
        )}

        {!error && snapshot && timeline && hasReplayableContent && frame && (showScreenRecording || activeDoc) && (
          <div className="relative flex h-full w-full max-w-5xl flex-col items-center justify-center">
            {/* Continuous Merged Screen Share Recording Stage (0:00 to end, zero part glitches!) */}
            {showScreenRecording && activeScreenSession && (
              <div
                className={`flex h-full w-full flex-col overflow-hidden rounded-2xl border shadow-sm ${
                  isDark ? 'border-zinc-800 bg-[#141417]' : 'border-[#E2DFD7] bg-white'
                }`}
              >
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs ${
                    isDark ? 'border-zinc-800 bg-[#1B1B20]' : 'border-[#E2DFD7] bg-[#F8F7F4]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <Monitor className="h-3.5 w-3.5 text-[#2563EB]" />
                    Class Screen Recording
                    {screenSessions.length > 1 ? ` · ${activeScreenSession.id.replace('screen-', 'Session ')}` : ''}
                  </span>
                  {screenSessions.length > 1 && (
                    <div className="flex items-center gap-1 overflow-x-auto">
                      {screenSessions.map((sess, idx) => (
                        <button
                          key={sess.id}
                          type="button"
                          onClick={() => {
                            setCurrentMs(sess.startVirtualMs);
                            seekAudioToMs(sess.startVirtualMs);
                          }}
                          className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                            sess.id === activeScreenSession.id
                              ? 'bg-[#2563EB] text-white'
                              : isDark
                              ? 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                              : 'bg-[#E2DFD7]/60 text-[#52525B] hover:bg-[#E2DFD7]'
                          }`}
                        >
                          Session {idx + 1}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex min-h-0 flex-1 items-center justify-center bg-black p-2">
                  {activeMergedScreenUrl ? (
                    <video
                      ref={screenVideoRef}
                      key={activeMergedScreenUrl}
                      src={activeMergedScreenUrl}
                      controls
                      playsInline
                      className="max-h-full max-w-full rounded-lg bg-black"
                    />
                  ) : (
                    <div className="text-xs text-zinc-400">
                      {loadingScreenId === activeScreenSession.id
                        ? 'Assembling smooth HD screen recording...'
                        : 'Preparing screen recording...'}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Whiteboard Stage */}
            {!showScreenRecording && activeDoc?.kind === 'whiteboard' && (
              <div
                className={`relative aspect-16/10 w-full max-h-full overflow-hidden rounded-2xl border shadow-sm ${
                  isDark ? 'border-zinc-800 bg-[#141417]' : 'border-[#E2DFD7] bg-white'
                }`}
                style={{
                  backgroundImage: `radial-gradient(${
                    isDark ? 'rgba(255,255,255,0.12)' : 'rgba(24,24,27,0.12)'
                  } 1px, transparent 1px)`,
                  backgroundSize: '24px 24px',
                }}
              >
                <ReplayInkOverlay frame={frame} darkMode={isDark} />
              </div>
            )}

            {/* PDF Stage */}
            {!showScreenRecording && activeDoc?.kind === 'pdf' && activeDoc.r2_key && (
              <div className="relative h-full w-full overflow-auto rounded-2xl border border-[#E2DFD7] bg-white p-2 shadow-sm dark:border-zinc-800 dark:bg-[#141417]">
                <div className="relative mx-auto max-w-3xl">
                  <PdfSurface
                    url={`/api/rooms/${roomId}/media?key=${encodeURIComponent(activeDoc.r2_key)}`}
                    pageNumber={frame.activePage}
                    darkMode={isDark}
                  />
                  <ReplayInkOverlay frame={frame} darkMode={isDark} />
                </div>
              </div>
            )}

            {/* Image Stage */}
            {!showScreenRecording && activeDoc?.kind === 'image' && activeDoc.r2_key && (
              <div className="relative inline-block max-h-full max-w-full overflow-hidden rounded-2xl border border-[#E2DFD7] bg-white shadow-sm dark:border-zinc-800 dark:bg-[#141417]">
                <img
                  src={`/api/rooms/${roomId}/media?key=${encodeURIComponent(activeDoc.r2_key)}`}
                  alt={activeDoc.title}
                  className="block max-h-[70vh] w-auto max-w-full select-none"
                />
                <ReplayInkOverlay frame={frame} darkMode={isDark} />
              </div>
            )}

            {/* Video Stage (HTTP 206 Range Streaming + Synced Play/Pause/Rate + Ink Overlay) */}
            {!showScreenRecording && activeDoc?.kind === 'video' && activeDoc.r2_key && (
              <div
                className={`flex h-full w-full flex-col overflow-hidden rounded-2xl border shadow-sm ${
                  isDark ? 'border-zinc-800 bg-[#141417]' : 'border-[#E2DFD7] bg-white'
                }`}
              >
                <div
                  className={`flex items-center justify-between border-b px-3 py-2 text-xs ${
                    isDark ? 'border-zinc-800 bg-[#1B1B20]' : 'border-[#E2DFD7] bg-[#F8F7F4]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <Film className="h-3.5 w-3.5 text-[#2563EB]" />
                    {activeDoc.title}
                  </span>
                  {frame.videoState && (
                    <span className="rounded-full bg-[#2563EB]/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#2563EB]">
                      {frame.videoState.isPlaying ? 'Playing' : 'Paused'} ·{' '}
                      {frame.videoState.playbackRate}×
                    </span>
                  )}
                </div>
                <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black p-2">
                  <div className="relative flex max-h-full max-w-full items-center justify-center">
                    <video
                      ref={videoRef}
                      key={activeDoc.r2_key}
                      src={`/api/rooms/${roomId}/media?key=${encodeURIComponent(activeDoc.r2_key)}`}
                      controls
                      playsInline
                      className="max-h-[68vh] max-w-full rounded-lg bg-black"
                    />
                    <ReplayInkOverlay frame={frame} darkMode={isDark} />
                  </div>
                </div>
              </div>
            )}

            {/* Code / Text / CSV / Excel / DOCX Stage (Scrimba Pause & Copy + Canonical 880px 1:1 Ink Alignment) */}
            {!showScreenRecording && activeDoc?.kind === 'other' && (
              <div
                className={`flex h-full w-full flex-col overflow-hidden rounded-2xl border shadow-sm ${
                  isDark ? 'border-zinc-800 bg-[#141417]' : 'border-[#E2DFD7] bg-white'
                }`}
              >
                <div
                  className={`flex items-center justify-between border-b px-3 py-2 text-xs ${
                    isDark ? 'border-zinc-800 bg-[#1B1B20]' : 'border-[#E2DFD7] bg-[#F8F7F4]'
                  }`}
                >
                  <span className="font-mono font-semibold">{activeDoc.title}</span>
                  {displayedCodeText && (
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E2DFD7] bg-white px-2 py-1 text-[11px] font-medium text-[#18181B] hover:bg-[#F1EFEA] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      {copiedCode ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy Code at This Step
                        </>
                      )}
                    </button>
                  )}
                </div>

                <div ref={codeScrollRef} className="min-h-0 flex-1 overflow-auto p-3">
                  <div className="relative mx-auto w-[880px] max-w-full">
                    {displayedTableRows && displayedTableRows.length > 0 ? (
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left text-xs">
                          <tbody>
                            {displayedTableRows.slice(0, 200).map((row, ri) => (
                              <tr key={ri}>
                                {row.map((cell, ci) =>
                                  ri === 0 ? (
                                    <th
                                      key={ci}
                                      className={`border px-2.5 py-1.5 font-semibold whitespace-nowrap ${
                                        isDark
                                          ? 'border-zinc-700 bg-zinc-900 text-zinc-100'
                                          : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B]'
                                      }`}
                                    >
                                      {cell}
                                    </th>
                                  ) : (
                                    <td
                                      key={ci}
                                      className={`border px-2.5 py-1 whitespace-nowrap ${
                                        isDark ? 'border-zinc-800' : 'border-[#E2DFD7]'
                                      }`}
                                    >
                                      {cell}
                                    </td>
                                  )
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : displayedDocxHtml ? (
                      <div
                        className={`prose max-w-none p-5 text-sm leading-relaxed ${
                          isDark ? 'prose-invert text-zinc-100' : 'text-[#18181B]'
                        }`}
                        dangerouslySetInnerHTML={{ __html: displayedDocxHtml }}
                      />
                    ) : displayedCodeText !== undefined ? (
                      <div className="flex py-[12px] font-mono text-[12px] leading-[24px]">
                        <div
                          className={`select-none border-r pr-2 text-right text-[11px] ${
                            isDark
                              ? 'border-zinc-800 text-zinc-500'
                              : 'border-[#E2DFD7] text-[#A1A1AA]'
                          }`}
                          style={{ width: 48 }}
                        >
                          {displayedCodeText.split('\n').map((_, idx) => (
                            <div key={idx} className="h-[24px]">
                              {idx + 1}
                            </div>
                          ))}
                        </div>
                        <pre className="min-w-0 flex-1 whitespace-pre pl-3">
                          {displayedCodeText}
                        </pre>
                      </div>
                    ) : (
                      <div className="py-12 text-center text-xs opacity-60">
                        Loading {activeDoc.title}...
                      </div>
                    )}
                    <ReplayInkOverlay frame={frame} darkMode={isDark} />
                  </div>

                  {frame.codeState?.runResult && (
                    <div className="mx-auto mt-4 w-[880px] max-w-full rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 font-mono text-xs dark:border-emerald-900 dark:bg-emerald-950/30">
                      <div className="mb-1 flex items-center gap-1.5 font-sans text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                        <Terminal className="h-3.5 w-3.5" />
                        Program Output ({frame.codeState.runResult.runtimeLabel ?? 'Runner'} ·{' '}
                        {frame.codeState.runResult.durationMs}ms)
                      </div>
                      {frame.codeState.runResult.stdout && (
                        <pre className="whitespace-pre-wrap text-emerald-950 dark:text-emerald-100">
                          {frame.codeState.runResult.stdout}
                        </pre>
                      )}
                      {frame.codeState.runResult.stderr && (
                        <pre className="mt-1 whitespace-pre-wrap text-red-600 dark:text-red-400">
                          {frame.codeState.runResult.stderr}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Floating Comment Bubble */}
            {frame.activeComment && (
              <div className="pointer-events-none absolute bottom-3 left-3 max-w-sm rounded-xl border border-blue-200 bg-white/95 px-3.5 py-2.5 text-xs shadow-lg backdrop-blur dark:border-blue-800 dark:bg-[#1B1B20]/95">
                <div className="flex items-center gap-1.5 font-semibold text-[#2563EB]">
                  <MessageSquare className="h-3.5 w-3.5" />
                  {frame.activeComment.author}
                </div>
                <p className="mt-0.5 line-clamp-2 opacity-90">{frame.activeComment.body}</p>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Bottom Transport & Chapter Scrubber Bar */}
      {timeline && hasReplayableContent && frame && (
        <footer
          className={`shrink-0 border-t px-3 pt-2.5 safe-pb-dock safe-x sm:px-5 ${
            isDark ? 'border-zinc-800 bg-[#141417]' : 'border-[#E2DFD7] bg-white'
          }`}
        >
          {/* Auto-Generated Semantic Chapter Pills */}
          {timeline.chapters.length > 1 && (
            <div className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {timeline.chapters.map((ch) => {
                const isNear =
                  frame.cursorIndex >= ch.eventIndex &&
                  (!timeline.chapters.some(
                    (other) =>
                      other.eventIndex > ch.eventIndex && frame.cursorIndex >= other.eventIndex
                  ));
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      setCurrentMs(ch.virtualMs);
                      seekAudioToMs(ch.virtualMs);
                    }}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                      isNear
                        ? 'border-[#2563EB] bg-[#2563EB] text-white'
                        : isDark
                        ? 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                        : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#52525B] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    {ch.kind === 'run' && <Terminal className="h-2.5 w-2.5" />}
                    {ch.kind === 'video' && <Film className="h-2.5 w-2.5" />}
                    {ch.kind === 'screen_share' && <Monitor className="h-2.5 w-2.5" />}
                    {ch.kind === 'comment' && <MessageSquare className="h-2.5 w-2.5" />}
                    <span className="max-w-[150px] truncate">{ch.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Optional Recorded Class Audio Track (aligned to true wall-clock started_at!) */}
          {primaryAudioClip && (
            <audio
              ref={audioRef}
              src={resolveRoomMediaUrl(roomId, primaryAudioClip.r2_key)}
              muted={audioMuted}
              preload="auto"
              onLoadedMetadata={(e) => {
                e.currentTarget.playbackRate = speed;
                if (activeAudioRange) {
                  const localSec = Math.max(0, (currentMs - activeAudioRange.startVirtualMs) / 1000);
                  if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
                    e.currentTarget.currentTime = Math.min(
                      localSec,
                      Math.max(0, e.currentTarget.duration - 0.05)
                    );
                  }
                  if (playing) {
                    void e.currentTarget.play().catch(() => {});
                  }
                }
              }}
              className="hidden"
            />
          )}

          {/* Timeline Scrubber with Chapter Ticks */}
          <div className="relative flex items-center">
            <input
              type="range"
              min={0}
              max={Math.max(1, effectiveTotalMs)}
              value={Math.min(currentMs, effectiveTotalMs)}
              onChange={(e) => {
                const nextMs = Number(e.target.value);
                setPlaying(false);
                setCurrentMs(nextMs);
                seekAudioToMs(nextMs);
              }}
              className="h-2 w-full cursor-pointer accent-[#2563EB]"
            />
          </div>

          {/* Controls Row */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => stepBy(-1)}
                title="Previous step (←)"
                className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border ${
                  isDark
                    ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                }`}
              >
                <SkipBack className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!playing && currentMs >= effectiveTotalMs) {
                    setCurrentMs(0);
                    if (audioRef.current) audioRef.current.currentTime = 0;
                  }
                  setPlaying((p) => !p);
                }}
                title="Play / Pause (Space)"
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 font-semibold text-white hover:bg-[#1D4ED8]"
              >
                {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {playing ? 'Pause' : 'Play'}
              </button>

              <button
                type="button"
                onClick={() => stepBy(1)}
                title="Next step (→)"
                className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border ${
                  isDark
                    ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                }`}
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>

              <span className="ml-2 font-mono text-[11px] opacity-75">
                {formatClock(currentMs)} / {formatClock(effectiveTotalMs)}
              </span>
              <span className="hidden sm:inline text-[11px] opacity-55">
                · Step {Math.max(0, frame.cursorIndex + 1)} / {timeline.events.length}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {primaryAudioClip && (
                <button
                  type="button"
                  onClick={() => setAudioMuted((m) => !m)}
                  title={audioMuted ? 'Unmute recorded class audio' : 'Mute recorded class audio'}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold ${
                    !audioMuted
                      ? 'border-blue-500/60 bg-blue-50 text-[#2563EB] dark:bg-blue-950/40 dark:text-blue-300'
                      : isDark
                      ? 'border-zinc-700 bg-zinc-900 text-zinc-400'
                      : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#71717A]'
                  }`}
                >
                  {audioMuted ? (
                    <VolumeX className="h-3 w-3" />
                  ) : (
                    <Volume2 className="h-3 w-3" />
                  )}
                  Class Audio
                </button>
              )}

              <button
                type="button"
                onClick={() => setSkipPauses((v) => !v)}
                title="Compress silent pauses (>1.8s -> 0.6s)"
                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold ${
                  skipPauses
                    ? 'border-emerald-500/60 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : isDark
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-400'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#71717A]'
                }`}
              >
                <FastForward className="h-3 w-3" />
                Skip Pauses
              </button>

              <div className="flex items-center rounded-lg border border-[#E2DFD7] p-0.5 dark:border-zinc-700">
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSpeed(s)}
                    className={`cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                      speed === s
                        ? 'bg-[#2563EB] text-white'
                        : 'opacity-70 hover:opacity-100'
                    }`}
                  >
                    {s}×
                  </button>
                ))}
              </div>
            </div>
          </div>
        </footer>
      )}
    </div>
  );
}
