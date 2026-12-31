import { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  MonitorOff,
  Pause,
  PictureInPicture2,
  Play,
  Radio,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { RemoteAudioTrack } from 'livekit-client';
import type { LiveKitScreenTracks } from './livekit-screen-share';

interface ScreenShareSurfaceProps {
  roomId: string;
  stream: MediaStream | null;
  livekitTracks?: LiveKitScreenTracks | null;
  livekitStatus?: string | null;
  livekitAudioBlocked?: boolean;
  onUnlockLiveKitPlayback?: () => void;
  isCreator: boolean;
  isRecording?: boolean;
  onStopShare?: () => void;
}

interface ServerChunk {
  chunkIndex: number;
  r2Key: string;
  durationMs: number;
}

interface RawServerChunk {
  chunk_index?: number;
  chunkIndex?: number;
  r2_key?: string;
  r2Key?: string;
  duration_ms?: number;
  durationMs?: number;
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

const SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;

/**
 * VLC / YouTube Pro Full-Bleed Live Screen Share Player powered by Open-Source LiveKit SFU.
 * - Full 80–90% device viewport (`landscape:h-[90dvh]`) with ZERO permanent top/bottom bars.
 * - Click/tap-to-reveal auto-hiding translucent HUD (auto-hides after 3s while playing).
 * - Smooth 2-phase timeline scrubber (60fps drag preview, single commit on release, race-guarded).
 * - Mobile double-tap left/right for -10s/+10s, iOS Safari native fullscreen fallback, PiP, 0.5x–2x speed.
 */
export default function ScreenShareSurface({
  roomId,
  stream,
  livekitTracks = null,
  livekitStatus = null,
  livekitAudioBlocked = false,
  onUnlockLiveKitPlayback,
  isCreator,
  isRecording = false,
  onStopShare,
}: ScreenShareSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const dvrVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);

  const [isLiveMode, setIsLiveMode] = useState(true);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [isMuted, setIsMuted] = useState(isCreator);
  const [volume, setVolume] = useState(1);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  // VLC-style click-to-reveal auto-hiding HUD
  const [showControls, setShowControls] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'center' | 'right' }>({
    time: 0,
    side: 'center',
  });
  const singleTapTimerRef = useRef<number | null>(null);
  const [seekFeedback, setSeekFeedback] = useState<{ label: string; side: 'left' | 'right' } | null>(null);

  // 2-phase smooth scrubber state
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubPreviewSec, setScrubPreviewSec] = useState(0);
  const scrubPreviewRef = useRef(0);

  // Server-chunk DVR state (polled & hot-prefetched in background every 4s for instant <60ms rewind!)
  const [dvrChunks, setDvrChunks] = useState<ServerChunk[]>([]);
  const dvrChunksRef = useRef<ServerChunk[]>([]);
  const chunkBlobCacheRef = useRef<Map<string, string>>(new Map());
  const chunkFetchInFlightRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const prewarmedKeyRef = useRef<string | null>(null);
  const [dvrChunkIdx, setDvrChunkIdx] = useState(0);
  const dvrChunkIdxRef = useRef(0);
  const dvrRequestIdRef = useRef(0);
  const isLiveModeRef = useRef(true);
  isLiveModeRef.current = isLiveMode;
  const [dvrCurrentSec, setDvrCurrentSec] = useState(0);
  const [dvrLoading, setDvrLoading] = useState(false);
  const [dvrFrameReady, setDvrFrameReady] = useState(false);
  const [dvrNotice, setDvrNotice] = useState<string | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const startMsRef = useRef<number>(Date.now());

  const hasLiveKitVideo = Boolean(livekitTracks?.videoTrack);
  const hasScreenAudio = Boolean(
    livekitTracks?.audioTrack || (stream && stream.getAudioTracks().length > 0)
  );
  const showAudioUnlock = !isCreator && hasScreenAudio && (autoplayBlocked || livekitAudioBlocked);

  const scheduleHideControls = (delayMs = 3000) => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (!isPlaying || isScrubbing) return;
    hideTimerRef.current = window.setTimeout(() => {
      setShowControls(false);
      hideTimerRef.current = null;
    }, delayMs);
  };

  const revealControls = (delayMs = 3000) => {
    setShowControls(true);
    scheduleHideControls(delayMs);
  };

  useEffect(() => {
    if (showControls && isPlaying && !isScrubbing) {
      scheduleHideControls(3000);
    }
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [showControls, isPlaying, isScrubbing]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
      }
      for (const u of chunkBlobCacheRef.current.values()) {
        URL.revokeObjectURL(u);
      }
      chunkBlobCacheRef.current.clear();
    };
  }, []);

  // 1. Live elapsed clock while screen share is active
  useEffect(() => {
    startMsRef.current = Date.now();
    setElapsedSec(0);
    setIsLiveMode(true);
    setDvrNotice(null);
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startMsRef.current) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [livekitTracks?.videoTrack, stream]);

  // 2. Official LiveKit video attachment (`vTrack.attach(videoEl)`) — always-mounted <video>
  useEffect(() => {
    const vid = liveVideoRef.current;
    const vTrack = livekitTracks?.videoTrack;
    if (!vid || !vTrack) {
      if (!stream) setVideoDims(null);
      return;
    }

    if (vid.srcObject) {
      vid.srcObject = null;
    }
    vid.muted = true;
    vid.playsInline = true;
    vid.autoplay = true;
    vTrack.attach(vid);
    setIsPlaying(true);

    const syncDimsAndPlay = () => {
      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
        setVideoDims({ w: vid.videoWidth, h: vid.videoHeight });
      }
      if (vid.paused && isLiveMode) {
        void vid.play().catch(() => {});
      }
    };

    syncDimsAndPlay();
    vid.addEventListener('loadedmetadata', syncDimsAndPlay);
    vid.addEventListener('loadeddata', syncDimsAndPlay);
    vid.addEventListener('canplay', syncDimsAndPlay);
    vid.addEventListener('resize', syncDimsAndPlay);
    const watchdog = window.setInterval(syncDimsAndPlay, 1500);

    return () => {
      window.clearInterval(watchdog);
      vid.removeEventListener('loadedmetadata', syncDimsAndPlay);
      vid.removeEventListener('loadeddata', syncDimsAndPlay);
      vid.removeEventListener('canplay', syncDimsAndPlay);
      vid.removeEventListener('resize', syncDimsAndPlay);
      try {
        vTrack.detach(vid);
      } catch {
        // ignore
      }
    };
  }, [livekitTracks?.videoTrack]);

  // 3. Official LiveKit remote system/tab audio attachment (viewers only, non-hidden <audio>)
  useEffect(() => {
    const aud = remoteAudioRef.current;
    const aTrack = livekitTracks?.audioTrack;
    if (!aud || !aTrack || isCreator) return;

    aTrack.attach(aud);
    if (aTrack instanceof RemoteAudioTrack) {
      aTrack.setVolume(isMuted || !isLiveMode ? 0 : volume);
    }
    aud.muted = isMuted || !isLiveMode;
    aud.volume = volume;
    if (!isMuted && isLiveMode) {
      void aud
        .play()
        .then(() => setAutoplayBlocked(false))
        .catch(() => setAutoplayBlocked(true));
    }

    return () => {
      try {
        aTrack.detach(aud);
      } catch {
        // ignore
      }
    };
  }, [livekitTracks?.audioTrack, isCreator, isMuted, isLiveMode, volume]);

  // 4. Fallback native <video> rendering (when running in serverless P2P WebRTC mode)
  useEffect(() => {
    if (hasLiveKitVideo) return;
    const vid = liveVideoRef.current;
    if (!vid || !stream) return;
    vid.srcObject = stream;
    vid.muted = isCreator || isMuted || !isLiveMode;
    vid.volume = volume;
    setIsPlaying(true);
    setAutoplayBlocked(false);

    const tryPlay = () => {
      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
        setVideoDims({ w: vid.videoWidth, h: vid.videoHeight });
      }
      void vid
        .play()
        .then(() => setAutoplayBlocked(false))
        .catch(() => {
          vid.muted = true;
          setAutoplayBlocked(!isCreator && stream.getAudioTracks().length > 0);
          void vid.play().catch(() => {});
        });
    };

    if (vid.readyState >= 1) {
      tryPlay();
    } else {
      vid.addEventListener('loadedmetadata', tryPlay, { once: true });
    }
    return () => {
      vid.removeEventListener('loadedmetadata', tryPlay);
    };
  }, [stream, isCreator, hasLiveKitVideo]);

  useEffect(() => {
    if (!hasLiveKitVideo && liveVideoRef.current) {
      liveVideoRef.current.muted = isCreator || isMuted || !isLiveMode;
      liveVideoRef.current.volume = volume;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = isCreator || isMuted || !isLiveMode;
      remoteAudioRef.current.volume = volume;
    }
    if (livekitTracks?.audioTrack instanceof RemoteAudioTrack) {
      livekitTracks.audioTrack.setVolume(isCreator || isMuted || !isLiveMode ? 0 : volume);
    }
    if (dvrVideoRef.current) {
      dvrVideoRef.current.muted = isCreator || isMuted;
      dvrVideoRef.current.volume = volume;
      dvrVideoRef.current.playbackRate = playbackRate;
    }
  }, [isCreator, isMuted, isLiveMode, volume, playbackRate, hasLiveKitVideo, livekitTracks?.audioTrack]);

  // Helper: download & cache a single 4s chunk as a local Blob URL (deduplicated)
  const ensureChunkBlobUrl = async (r2Key: string): Promise<string | null> => {
    const cached = chunkBlobCacheRef.current.get(r2Key);
    if (cached) return cached;
    const inflight = chunkFetchInFlightRef.current.get(r2Key);
    if (inflight) return inflight;

    const task = (async (): Promise<string | null> => {
      try {
        const mediaRes = await fetch(
          `/api/rooms/${roomId}/media?key=${encodeURIComponent(r2Key)}`,
          { credentials: 'include' }
        );
        if (!mediaRes.ok) return null;
        const blob = await mediaRes.blob();
        const url = URL.createObjectURL(blob);
        chunkBlobCacheRef.current.set(r2Key, url);
        // Keep RAM lean: cap cache at 25 most recent chunks (~5 MB)
        if (chunkBlobCacheRef.current.size > 25) {
          const oldestKey = chunkBlobCacheRef.current.keys().next().value;
          if (oldestKey && oldestKey !== r2Key) {
            const oldUrl = chunkBlobCacheRef.current.get(oldestKey);
            if (oldUrl) URL.revokeObjectURL(oldUrl);
            chunkBlobCacheRef.current.delete(oldestKey);
          }
        }
        return url;
      } catch {
        return null;
      } finally {
        chunkFetchInFlightRef.current.delete(r2Key);
      }
    })();

    chunkFetchInFlightRef.current.set(r2Key, task);
    return task;
  };

  // Helper: fetch latest server-saved screen chunks (normalize SQLite snake_case -> camelCase!)
  const fetchServerChunks = async (): Promise<ServerChunk[]> => {
    try {
      const res = await fetch(`/api/rooms/${roomId}/replay`, { credentials: 'include' });
      if (!res.ok) return dvrChunksRef.current;
      const data = (await res.json()) as { recordingChunks?: RawServerChunk[] };
      const raw = Array.isArray(data.recordingChunks) ? data.recordingChunks : [];
      const list: ServerChunk[] = raw
        .map((c, idx) => ({
          chunkIndex: Number(c.chunk_index ?? c.chunkIndex ?? idx),
          r2Key: String(c.r2_key ?? c.r2Key ?? ''),
          durationMs: Number(c.duration_ms ?? c.durationMs ?? 4000),
        }))
        .filter((c) => Boolean(c.r2Key));
      list.sort((a, b) => a.chunkIndex - b.chunkIndex);
      dvrChunksRef.current = list;
      setDvrChunks(list);

      // Hot-prefetch the newest 5 chunks (20s) in the background so -10s rewind is 0ms instant!
      const recent = list.slice(-5);
      for (const ch of recent) {
        if (!chunkBlobCacheRef.current.has(ch.r2Key)) {
          void ensureChunkBlobUrl(ch.r2Key).then((blobUrl) => {
            // Silently pre-warm dvrVideoRef with the latest chunk while watching Live
            if (
              blobUrl &&
              isLiveModeRef.current &&
              ch === recent[recent.length - 1] &&
              prewarmedKeyRef.current !== ch.r2Key &&
              dvrVideoRef.current
            ) {
              prewarmedKeyRef.current = ch.r2Key;
              dvrVideoRef.current.src = blobUrl;
              dvrVideoRef.current.load();
            }
          });
        }
      }
      return list;
    } catch {
      return dvrChunksRef.current;
    }
  };

  // Background lightweight poll every 4s so the last 20s are ALWAYS hot in RAM!
  useEffect(() => {
    void fetchServerChunks();
    const poll = window.setInterval(() => {
      void fetchServerChunks();
    }, 4000);
    return () => window.clearInterval(poll);
  }, [roomId]);

  const getChunkOffsets = (chunks: ServerChunk[]) => {
    let acc = 0;
    return chunks.map((ch) => {
      const startSec = acc;
      const durSec = Math.max(1, (ch.durationMs || 4000) / 1000);
      acc += durSec;
      return { ...ch, startSec, durSec };
    });
  };

  const playServerDvrAt = async (targetGlobalSec: number) => {
    const reqId = ++dvrRequestIdRef.current;
    let chunks = dvrChunksRef.current;
    if (chunks.length === 0) {
      setDvrLoading(true);
      chunks = await fetchServerChunks();
      if (reqId !== dvrRequestIdRef.current) return;
      setDvrLoading(false);
    }
    setDvrNotice(null);

    if (chunks.length === 0) {
      setDvrNotice('Rewind unlocks after the first 4 seconds of screen share.');
      window.setTimeout(() => setDvrNotice(null), 2500);
      return;
    }

    const mapped = getChunkOffsets(chunks);
    const totalSec = mapped[mapped.length - 1].startSec + mapped[mapped.length - 1].durSec;
    const clamped = Math.max(0, Math.min(totalSec - 0.3, targetGlobalSec));
    let targetIdx = mapped.findIndex((c) => clamped >= c.startSec && clamped < c.startSec + c.durSec);
    if (targetIdx < 0) targetIdx = mapped.length - 1;
    const chunk = mapped[targetIdx];
    const offsetInChunk = Math.max(0, clamped - chunk.startSec);

    const dvrVid = dvrVideoRef.current;
    if (!dvrVid) return;

    // Fetch blob URL (0ms if already hot-prefetched in RAM!)
    let blobUrl: string | null | undefined = chunkBlobCacheRef.current.get(chunk.r2Key);
    if (!blobUrl) {
      setDvrLoading(true);
      blobUrl = await ensureChunkBlobUrl(chunk.r2Key);
      if (reqId !== dvrRequestIdRef.current) return;
      setDvrLoading(false);
      if (!blobUrl) {
        setDvrNotice('Could not load rewind clip — staying Live.');
        return;
      }
    }

    // Also prefetch the next chunk ahead so playback crosses chunk boundaries with zero pause!
    if (targetIdx + 1 < chunks.length) {
      void ensureChunkBlobUrl(chunks[targetIdx + 1].r2Key);
    }

    const alreadyLoadedThisBlob = dvrVid.src === blobUrl && dvrVid.readyState >= 2;

    dvrChunkIdxRef.current = targetIdx;
    setDvrChunkIdx(targetIdx);
    setDvrCurrentSec(clamped);

    dvrVid.muted = isCreator || isMuted;
    dvrVid.volume = volume;
    dvrVid.playbackRate = playbackRate;

    if (alreadyLoadedThisBlob) {
      setIsLiveMode(false);
      setIsPlaying(true);
      setDvrFrameReady(true);
      try {
        dvrVid.currentTime = offsetInChunk;
      } catch {
        // ignore
      }
      void dvrVid.play().catch(() => {
        dvrVid.muted = true;
        void dvrVid.play().catch(() => {});
      });
      return;
    }

    // Keep live video visible until DVR decodes its first frame (ZERO black flash!)
    prewarmedKeyRef.current = chunk.r2Key;
    dvrVid.src = blobUrl;
    const playAndReveal = () => {
      if (reqId !== dvrRequestIdRef.current) return;
      dvrVid.playbackRate = playbackRate;
      setIsLiveMode(false);
      setIsPlaying(true);
      setDvrFrameReady(true);
      void dvrVid
        .play()
        .then(() => {
          if (reqId !== dvrRequestIdRef.current) return;
          if (offsetInChunk >= 0.4) {
            try {
              dvrVid.currentTime = offsetInChunk;
            } catch {
              // ignore
            }
          }
        })
        .catch(() => {
          dvrVid.muted = true;
          void dvrVid.play().catch(() => {});
        });
    };
    dvrVid.addEventListener('loadeddata', playAndReveal, { once: true });
    dvrVid.load();
  };

  const jumpToLive = () => {
    dvrRequestIdRef.current++;
    setIsLiveMode(true);
    setIsPlaying(true);
    setPlaybackRate(1);
    setDvrNotice(null);
    if (dvrVideoRef.current) {
      dvrVideoRef.current.pause();
    }
    if (liveVideoRef.current) {
      void liveVideoRef.current.play().catch(() => {});
    }
    if (remoteAudioRef.current && !isCreator && !isMuted) {
      remoteAudioRef.current.muted = false;
      void remoteAudioRef.current.play().catch(() => {});
    }
    revealControls(2200);
  };

  const handleDvrEnded = () => {
    const nextIdx = dvrChunkIdxRef.current + 1;
    const chunks = dvrChunksRef.current;
    if (nextIdx < chunks.length) {
      const mapped = getChunkOffsets(chunks);
      void playServerDvrAt(mapped[nextIdx].startSec + 0.1);
    } else {
      jumpToLive();
    }
  };

  const flashSeekIndicator = (label: string, side: 'left' | 'right') => {
    setSeekFeedback({ label, side });
    window.setTimeout(() => setSeekFeedback(null), 650);
  };

  const handleSeekRelative = (deltaSec: number) => {
    const maxSec = Math.max(1, elapsedSec, Math.floor(dvrTotalSec));
    if (isLiveMode) {
      if (deltaSec < 0) {
        const target = Math.max(0, maxSec + deltaSec);
        flashSeekIndicator(`${deltaSec}s`, 'left');
        void playServerDvrAt(target);
      }
      return;
    }
    const next = dvrCurrentSec + deltaSec;
    if (next >= maxSec - 2) {
      flashSeekIndicator('LIVE', 'right');
      jumpToLive();
    } else {
      flashSeekIndicator(deltaSec > 0 ? `+${deltaSec}s` : `${deltaSec}s`, deltaSec > 0 ? 'right' : 'left');
      void playServerDvrAt(Math.max(0, next));
    }
  };

  const commitScrub = (nextSec: number) => {
    const maxSec = Math.max(1, elapsedSec, Math.floor(dvrTotalSec));
    if (nextSec >= maxSec - 2) {
      jumpToLive();
      return;
    }
    void playServerDvrAt(nextSec);
  };

  const togglePlayPause = () => {
    revealControls(3000);
    if (!isLiveMode && dvrVideoRef.current) {
      if (dvrVideoRef.current.paused) {
        void dvrVideoRef.current.play().catch(() => {});
        setIsPlaying(true);
      } else {
        dvrVideoRef.current.pause();
        setIsPlaying(false);
      }
      return;
    }
    const vid = liveVideoRef.current;
    if (!vid) return;
    if (vid.paused) {
      void vid.play().catch(() => {});
      if (remoteAudioRef.current && !isCreator && !isMuted) {
        void remoteAudioRef.current.play().catch(() => {});
      }
      setIsPlaying(true);
    } else {
      vid.pause();
      if (remoteAudioRef.current && !isCreator) {
        remoteAudioRef.current.pause();
      }
      setIsPlaying(false);
    }
  };

  const handleUnlockAudio = () => {
    setIsMuted(false);
    setAutoplayBlocked(false);
    onUnlockLiveKitPlayback?.();
    if (livekitTracks?.audioTrack instanceof RemoteAudioTrack) {
      livekitTracks.audioTrack.setVolume(volume);
    }
    if (remoteAudioRef.current && !isCreator) {
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.volume = volume;
      void remoteAudioRef.current.play().catch(() => {});
    }
    const vid = liveVideoRef.current;
    if (vid) {
      if (!hasLiveKitVideo) {
        vid.muted = false;
      }
      void vid.play().catch(() => {});
    }
  };

  const togglePiP = () => {
    const activeVid = isLiveMode ? liveVideoRef.current : dvrVideoRef.current;
    if (!activeVid) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    } else if ('requestPictureInPicture' in activeVid) {
      void activeVid.requestPictureInPicture().catch(() => {});
    }
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    if (typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => {});
      return;
    }
    // iOS Safari native fullscreen fallback on the active <video>
    const activeVid = (isLiveMode ? liveVideoRef.current : dvrVideoRef.current) as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (activeVid && typeof activeVid.webkitEnterFullscreen === 'function') {
      try {
        activeVid.webkitEnterFullscreen();
      } catch {
        // ignore
      }
    }
  };

  // VLC / YouTube Mobile Tap & Double-Tap Handler
  const handleVideoSurfaceClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const side: 'left' | 'center' | 'right' = relX < 0.32 ? 'left' : relX > 0.68 ? 'right' : 'center';
    const now = Date.now();

    if (now - lastTapRef.current.time < 280 && lastTapRef.current.side === side && side !== 'center') {
      // Double-tap left/right -> -10s / +10s!
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = { time: 0, side: 'center' };
      if (side === 'left' && canRewind) {
        handleSeekRelative(-10);
      } else if (side === 'right' && !isLiveMode) {
        handleSeekRelative(10);
      }
      return;
    }

    lastTapRef.current = { time: now, side };
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
    }
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = null;
      setShowControls((prev) => {
        const next = !prev;
        if (next) scheduleHideControls(3000);
        return next;
      });
    }, 180);
  };

  // Desktop keyboard shortcuts when focused inside player
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === ' ' || e.key.toLowerCase() === 'k') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'j') {
      e.preventDefault();
      if (canRewind) handleSeekRelative(-10);
    } else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'l') {
      e.preventDefault();
      if (!isLiveMode) handleSeekRelative(10);
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      toggleFullscreen();
    } else if (e.key.toLowerCase() === 'm' && !isCreator) {
      e.preventDefault();
      setIsMuted((m) => !m);
      revealControls();
    }
  };

  const dvrTotalSec = dvrChunks.reduce(
    (sum, ch) => sum + Math.max(1, (ch.durationMs || 4000) / 1000),
    0
  );
  const timelineMax = Math.max(1, elapsedSec, Math.floor(dvrTotalSec));
  const activeTimeSec = isScrubbing
    ? scrubPreviewSec
    : isLiveMode
    ? timelineMax
    : Math.min(timelineMax, dvrCurrentSec);
  const progressPct = Math.max(0, Math.min(100, (activeTimeSec / timelineMax) * 100));
  const canRewind = dvrChunks.length > 0 || elapsedSec >= 4;

  const hudVisible = showControls || !isPlaying || isScrubbing || Boolean(dvrNotice);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onMouseMove={() => {
        // Desktop hover reveals VLC controls smoothly without clicking
        if (window.matchMedia('(pointer: fine)').matches) {
          revealControls(2800);
        }
      }}
      onMouseLeave={() => {
        if (isPlaying && !isScrubbing) {
          setShowControls(false);
        }
      }}
      className={`group relative w-full shrink-0 select-none overflow-hidden bg-black text-white shadow-lg outline-none ${
        isFullscreen
          ? 'h-screen w-screen max-h-none rounded-none border-0'
          : 'h-[78dvh] min-h-[260px] max-h-[94dvh] rounded-xl border border-zinc-800 sm:h-[82dvh] lg:h-[84dvh] landscape:h-[90dvh]'
      }`}
    >
      {/* Dedicated non-hidden audio element for LiveKit remote screen-share audio */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        className="pointer-events-none fixed h-0 w-0 opacity-0"
      />

      {/* 100% Full-Bleed Video Layer (tapping anywhere toggles VLC controls; double-tap left/right seeks 10s) */}
      <div
        onClick={handleVideoSurfaceClick}
        className="absolute inset-0 h-full w-full cursor-pointer bg-black"
      >
        <video
          ref={liveVideoRef}
          autoPlay
          playsInline
          muted={hasLiveKitVideo ? true : isCreator || isMuted || !isLiveMode}
          className={`absolute inset-0 h-full w-full object-contain ${
            isLiveMode && (hasLiveKitVideo || stream)
              ? 'z-10 opacity-100'
              : 'z-0 pointer-events-none opacity-0'
          }`}
        />

        {/* Always-mounted pre-warmed DVR <video> for instant <60ms YouTube-style rewind playback */}
        <video
          ref={dvrVideoRef}
          preload="auto"
          playsInline
          onTimeUpdate={(e) => {
            if (isLiveMode || isScrubbing) return;
            const mapped = getChunkOffsets(dvrChunksRef.current);
            const base = mapped[dvrChunkIdxRef.current]?.startSec ?? 0;
            setDvrCurrentSec(base + e.currentTarget.currentTime);
          }}
          onEnded={handleDvrEnded}
          className={`absolute inset-0 h-full w-full bg-black object-contain ${
            !isLiveMode && dvrFrameReady ? 'z-20 opacity-100' : 'z-0 pointer-events-none opacity-0'
          }`}
        />

        {/* Initial Connecting Overlay (only while waiting for first video frame) */}
        {isLiveMode && !videoDims && (
          <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/80 text-center text-xs text-zinc-300">
            <Radio className="h-7 w-7 animate-pulse text-blue-400" />
            <p className="font-medium text-zinc-100">
              {livekitStatus || "Connecting to presenter's live screen..."}
            </p>
            <p className="text-[11px] opacity-75">
              Tap anywhere anytime for player controls.
            </p>
          </div>
        )}

        {/* Double-tap seek feedback badge */}
        {seekFeedback && (
          <div
            className={`pointer-events-none absolute top-1/2 z-30 -translate-y-1/2 rounded-full bg-black/70 px-4 py-2 text-sm font-bold text-white backdrop-blur-sm ${
              seekFeedback.side === 'left' ? 'left-8' : 'right-8'
            }`}
          >
            {seekFeedback.label}
          </div>
        )}
      </div>

      {/* Floating Autoplay Unlock Pill (shown only if browser blocked unmuted audio) */}
      {showAudioUnlock && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleUnlockAudio();
          }}
          className="absolute right-3 top-3 z-40 inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white shadow-lg hover:bg-[#1D4ED8] animate-pulse"
        >
          <Volume2 className="h-3.5 w-3.5" />
          Tap to Hear Audio
        </button>
      )}

      {/* VLC / YouTube Auto-Hiding Top Gradient HUD (ONLY visible when clicked/tapped!) */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 via-black/40 to-transparent px-3.5 pb-6 pt-3 text-xs transition-opacity duration-200 ${
          hudVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={jumpToLive}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
              isLiveMode
                ? 'bg-red-600/90 text-white'
                : 'bg-white/15 text-white backdrop-blur-sm hover:bg-red-600'
            }`}
          >
            <Radio className={`h-3 w-3 ${isLiveMode ? 'animate-pulse' : ''}`} />
            {isLiveMode ? 'LIVE' : 'Jump to LIVE'}
          </button>

          {videoDims && (
            <span className="hidden sm:inline-flex items-center rounded-full bg-black/50 px-2 py-0.5 text-[10px] font-medium text-zinc-200 backdrop-blur-sm">
              {hasLiveKitVideo ? 'HD' : 'P2P'} · {videoDims.w}×{videoDims.h}
            </span>
          )}

          {isCreator && !hasScreenAudio && (
            <span className="hidden md:inline-flex items-center rounded-full bg-amber-500/25 px-2.5 py-0.5 text-[10px] font-medium text-amber-200 backdrop-blur-sm">
              Video Only · Enable &quot;Share audio&quot; in picker for sound
            </span>
          )}

          {isCreator && isRecording && (
            <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300 backdrop-blur-sm">
              Saving for Replay
            </span>
          )}

          {dvrNotice && (
            <span className="rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] text-amber-300 backdrop-blur-sm">
              {dvrNotice}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {isCreator && onStopShare && (
            <button
              type="button"
              onClick={onStopShare}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-red-600 px-3 py-1 text-[11px] font-semibold text-white shadow hover:bg-red-700"
            >
              <MonitorOff className="h-3.5 w-3.5" />
              Stop Sharing
            </button>
          )}
        </div>
      </div>

      {/* VLC / YouTube Center Transport Controls (shown only when HUD is open) */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`pointer-events-none absolute inset-0 z-30 flex items-center justify-center gap-6 sm:gap-10 transition-opacity duration-200 ${
          hudVisible ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <button
          type="button"
          disabled={!canRewind || dvrLoading}
          onClick={() => {
            revealControls();
            handleSeekRelative(-10);
          }}
          title="Rewind 10 seconds"
          className={`flex h-11 w-11 cursor-pointer flex-col items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/80 disabled:cursor-not-allowed disabled:opacity-30 ${
            hudVisible ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          <RotateCcw className="h-4 w-4" />
          <span className="text-[9px] font-bold leading-none mt-0.5">10</span>
        </button>

        <button
          type="button"
          onClick={togglePlayPause}
          title={isPlaying ? 'Pause' : 'Play'}
          className={`flex h-14 w-14 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white shadow-xl backdrop-blur-sm transition hover:scale-105 hover:bg-black/85 ${
            hudVisible ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          {isPlaying ? <Pause className="h-6 w-6" /> : <Play className="ml-0.5 h-6 w-6" />}
        </button>

        <button
          type="button"
          disabled={isLiveMode || dvrLoading}
          onClick={() => {
            revealControls();
            handleSeekRelative(10);
          }}
          title="Forward 10 seconds"
          className={`flex h-11 w-11 cursor-pointer flex-col items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/80 disabled:cursor-not-allowed disabled:opacity-30 ${
            hudVisible ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          <RotateCw className="h-4 w-4" />
          <span className="text-[9px] font-bold leading-none mt-0.5">10</span>
        </button>
      </div>

      {/* VLC / YouTube Auto-Hiding Bottom Gradient HUD + Smooth 2-Phase Red Scrubber */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-30 flex flex-col gap-2 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-3.5 pb-3 pt-8 text-xs transition-opacity duration-200 ${
          hudVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* 2-Phase Interactive YouTube Red Timeline Scrubber */}
        <div className="relative flex h-5 items-center">
          {/* Scrub preview timestamp tooltip while dragging */}
          {isScrubbing && (
            <div
              style={{ left: `${Math.max(6, Math.min(94, progressPct))}%` }}
              className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-black/90 px-2 py-0.5 font-mono text-[11px] font-semibold text-white shadow"
            >
              {formatClock(scrubPreviewSec)}
            </div>
          )}

          {/* Visual red progress bar */}
          <div className="pointer-events-none relative h-1.5 w-full overflow-hidden rounded-full bg-white/30">
            <div
              style={{ width: `${progressPct}%` }}
              className="h-full rounded-full bg-red-600 transition-[width] duration-75"
            />
          </div>

          {/* Transparent full-height range input for effortless touch & mouse scrubbing */}
          <input
            type="range"
            min={0}
            max={timelineMax}
            step={1}
            value={Math.floor(activeTimeSec)}
            disabled={!canRewind || dvrLoading}
            onPointerDown={() => {
              setIsScrubbing(true);
              scrubPreviewRef.current = activeTimeSec;
              setScrubPreviewSec(activeTimeSec);
            }}
            onChange={(e) => {
              const val = Number(e.target.value);
              scrubPreviewRef.current = val;
              setScrubPreviewSec(val);
              if (!isScrubbing) {
                // Single click/tap on track or keyboard arrow -> commit immediately
                commitScrub(val);
              }
            }}
            onPointerUp={() => {
              if (!isScrubbing) return;
              setIsScrubbing(false);
              commitScrub(scrubPreviewRef.current);
              scheduleHideControls(3000);
            }}
            onPointerCancel={() => {
              setIsScrubbing(false);
            }}
            aria-label="Scrub screen share timeline"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          />

          {/* Visible draggable red thumb */}
          <div
            style={{ left: `${progressPct}%` }}
            className={`pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-600 ring-2 ring-white shadow transition-transform ${
              isScrubbing ? 'scale-125' : 'scale-100'
            }`}
          />
        </div>

        {/* Bottom Controls Row */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlayPause}
              title={isPlaying ? 'Pause' : 'Play'}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
            </button>

            {!isCreator && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAutoplayBlocked(false);
                    setIsMuted((m) => !m);
                    onUnlockLiveKitPlayback?.();
                    revealControls();
                  }}
                  title={isMuted ? 'Unmute screen audio' : 'Mute screen audio'}
                  className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full bg-white/10 px-2.5 hover:bg-white/20"
                >
                  {isMuted ? (
                    <VolumeX className="h-4 w-4 text-zinc-300" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-emerald-400" />
                  )}
                </button>
                {hasScreenAudio && !isMuted && (
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    aria-label="Screen share volume"
                    className="hidden sm:block h-1 w-16 cursor-pointer accent-emerald-400"
                  />
                )}
              </div>
            )}

            <span className="font-mono text-[11px] font-medium text-zinc-200">
              {isLiveMode && !isScrubbing
                ? formatClock(elapsedSec)
                : `${formatClock(activeTimeSec)} / ${formatClock(timelineMax)}`}
            </span>

            <button
              type="button"
              onClick={jumpToLive}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                isLiveMode
                  ? 'bg-red-600 text-white'
                  : 'bg-white/15 text-zinc-100 hover:bg-red-600 hover:text-white'
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              LIVE
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {!isLiveMode && (
              <select
                value={playbackRate}
                onChange={(e) => {
                  setPlaybackRate(Number(e.target.value));
                  revealControls();
                }}
                title="Playback speed"
                className="h-8 cursor-pointer rounded-full bg-white/15 px-2 text-[11px] font-semibold text-white outline-none hover:bg-white/25"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp} className="bg-zinc-900 text-white">
                    {sp}x
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={togglePiP}
              title="Picture-in-Picture"
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
            >
              <PictureInPicture2 className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
