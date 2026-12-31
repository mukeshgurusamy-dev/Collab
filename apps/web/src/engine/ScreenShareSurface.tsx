import { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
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
 * YouTube-Style Live Screen Share Player powered by Open-Source LiveKit SFU (with P2P fallback).
 * - ZERO viewer-side MediaRecorder on the live WebRTC track (prevents Chrome/Android GPU decoder black screens!).
 * - LiveKit video attaches directly to `<video muted>` (`absolute inset-0`), audio to non-hidden `<audio>`.
 * - YouTube-style Rewind `-10s`, Forward `+10s`, Red Scrub Bar, `0.5x–2x` Speed, and `● LIVE` jump-back
 *   stream on-demand from the Creator's server-saved recording chunks (`/api/rooms/:roomId/replay`).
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
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [isMuted, setIsMuted] = useState(isCreator);
  const [volume, setVolume] = useState(1);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  // Server-chunk DVR state (polled in background every 8s — zero live video interference!)
  const [dvrChunks, setDvrChunks] = useState<ServerChunk[]>([]);
  const dvrChunksRef = useRef<ServerChunk[]>([]);
  const chunkBlobCacheRef = useRef<Map<string, string>>(new Map());
  const [dvrChunkIdx, setDvrChunkIdx] = useState(0);
  const dvrChunkIdxRef = useRef(0);
  const [dvrCurrentSec, setDvrCurrentSec] = useState(0);
  const [dvrLoading, setDvrLoading] = useState(false);
  const [dvrNotice, setDvrNotice] = useState<string | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const startMsRef = useRef<number>(Date.now());

  useEffect(() => {
    return () => {
      for (const u of chunkBlobCacheRef.current.values()) {
        URL.revokeObjectURL(u);
      }
      chunkBlobCacheRef.current.clear();
    };
  }, []);

  const hasLiveKitVideo = Boolean(livekitTracks?.videoTrack);
  const hasScreenAudio = Boolean(
    livekitTracks?.audioTrack || (stream && stream.getAudioTracks().length > 0)
  );
  const showAudioUnlock = !isCreator && hasScreenAudio && (autoplayBlocked || livekitAudioBlocked);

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

  // 2. Official LiveKit video attachment (`vTrack.attach(videoEl)`) — always-mounted <video>, 0 race conditions!
  useEffect(() => {
    const vid = liveVideoRef.current;
    const vTrack = livekitTracks?.videoTrack;
    if (!vid || !vTrack) {
      if (!stream) setVideoDims(null);
      return;
    }

    // Clear any stale P2P srcObject before attaching LiveKit track
    if (vid.srcObject) {
      vid.srcObject = null;
    }
    vid.muted = true; // Audio travels on separate <audio> track -> video autoplay can NEVER be blocked!
    vid.playsInline = true;
    vid.autoplay = true;
    vTrack.attach(vid);
    setIsPlaying(true);

    const syncDimsAndPlay = () => {
      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
        setVideoDims({ w: vid.videoWidth, h: vid.videoHeight });
      }
      if (vid.paused) {
        void vid.play().catch(() => {});
      }
    };

    syncDimsAndPlay();
    vid.addEventListener('loadedmetadata', syncDimsAndPlay);
    vid.addEventListener('loadeddata', syncDimsAndPlay);
    vid.addEventListener('canplay', syncDimsAndPlay);
    vid.addEventListener('resize', syncDimsAndPlay);
    const watchdog = window.setInterval(syncDimsAndPlay, 1200);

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
          durationMs: Number(c.duration_ms ?? c.durationMs ?? 8000),
        }))
        .filter((c) => Boolean(c.r2Key));
      list.sort((a, b) => a.chunkIndex - b.chunkIndex);
      dvrChunksRef.current = list;
      setDvrChunks(list);
      return list;
    } catch {
      return dvrChunksRef.current;
    }
  };

  // Background lightweight poll so DVR chunk list is already cached the instant the user clicks -10s or scrubs!
  useEffect(() => {
    void fetchServerChunks();
    const poll = window.setInterval(() => {
      void fetchServerChunks();
    }, 8000);
    return () => window.clearInterval(poll);
  }, [roomId]);

  const getChunkOffsets = (chunks: ServerChunk[]) => {
    let acc = 0;
    return chunks.map((ch) => {
      const startSec = acc;
      const durSec = Math.max(1, (ch.durationMs || 8000) / 1000);
      acc += durSec;
      return { ...ch, startSec, durSec };
    });
  };

  const playServerDvrAt = async (targetGlobalSec: number) => {
    let chunks = dvrChunksRef.current;
    if (chunks.length === 0) {
      setDvrLoading(true);
      chunks = await fetchServerChunks();
      setDvrLoading(false);
    }
    setDvrNotice(null);

    if (chunks.length === 0) {
      setDvrNotice('Rewind unlocks after the first 8 seconds of screen share.');
      window.setTimeout(() => setDvrNotice(null), 3000);
      return;
    }

    const mapped = getChunkOffsets(chunks);
    const totalSec = mapped[mapped.length - 1].startSec + mapped[mapped.length - 1].durSec;
    const clamped = Math.max(0, Math.min(totalSec - 0.4, targetGlobalSec));
    let targetIdx = mapped.findIndex((c) => clamped >= c.startSec && clamped < c.startSec + c.durSec);
    if (targetIdx < 0) targetIdx = mapped.length - 1;
    const chunk = mapped[targetIdx];
    const offsetInChunk = Math.max(0, clamped - chunk.startSec);

    const dvrVid = dvrVideoRef.current;
    if (!dvrVid) return;

    const alreadySameChunk = !isLiveMode && dvrChunkIdxRef.current === targetIdx && Boolean(dvrVid.src);

    dvrChunkIdxRef.current = targetIdx;
    setDvrChunkIdx(targetIdx);
    setIsLiveMode(false);
    setIsPlaying(true);
    setDvrCurrentSec(clamped);

    dvrVid.muted = isCreator || isMuted;
    dvrVid.volume = volume;
    dvrVid.playbackRate = playbackRate;

    if (alreadySameChunk && dvrVid.readyState >= 1) {
      try {
        dvrVid.currentTime = offsetInChunk;
      } catch {
        // ignore
      }
      void dvrVid.play().catch(() => {});
      return;
    }

    // Load 8s chunk as a cached local Blob URL so Chrome's indexless MediaRecorder WebM seeks cleanly with ZERO 206 stalls!
    let blobUrl = chunkBlobCacheRef.current.get(chunk.r2Key);
    if (!blobUrl) {
      setDvrLoading(true);
      try {
        const mediaRes = await fetch(
          `/api/rooms/${roomId}/media?key=${encodeURIComponent(chunk.r2Key)}`,
          { credentials: 'include' }
        );
        if (!mediaRes.ok) {
          setDvrLoading(false);
          setDvrNotice('Could not load rewind clip — jumping back to Live.');
          jumpToLive();
          return;
        }
        const blob = await mediaRes.blob();
        blobUrl = URL.createObjectURL(blob);
        chunkBlobCacheRef.current.set(chunk.r2Key, blobUrl);
      } catch {
        setDvrLoading(false);
        setDvrNotice('Network issue loading rewind clip.');
        return;
      }
      setDvrLoading(false);
    }

    dvrVid.src = blobUrl;
    const playAndSeek = () => {
      dvrVid.playbackRate = playbackRate;
      void dvrVid
        .play()
        .then(() => {
          if (offsetInChunk >= 0.75) {
            try {
              dvrVid.currentTime = offsetInChunk;
            } catch {
              // ignore
            }
          }
        })
        .catch(() => {
          // If unmuted autoplay blocked, start muted and show unlock prompt
          dvrVid.muted = true;
          void dvrVid.play().catch(() => {});
        });
    };
    dvrVid.addEventListener('loadeddata', playAndSeek, { once: true });
    dvrVid.load();
  };

  const jumpToLive = () => {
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
  };

  const handleDvrEnded = () => {
    const nextIdx = dvrChunkIdx + 1;
    if (nextIdx < dvrChunks.length) {
      const mapped = getChunkOffsets(dvrChunks);
      void playServerDvrAt(mapped[nextIdx].startSec + 0.1);
    } else {
      jumpToLive();
    }
  };

  const handleSeekRelative = (deltaSec: number) => {
    if (isLiveMode) {
      if (deltaSec < 0) {
        const target = Math.max(0, elapsedSec + deltaSec);
        void playServerDvrAt(target);
      }
      return;
    }
    const next = dvrCurrentSec + deltaSec;
    if (next >= Math.max(1, elapsedSec) - 2) {
      jumpToLive();
    } else {
      void playServerDvrAt(Math.max(0, next));
    }
  };

  const handleScrub = (nextSec: number) => {
    const maxSec = Math.max(1, elapsedSec);
    if (nextSec >= maxSec - 2) {
      jumpToLive();
      return;
    }
    void playServerDvrAt(nextSec);
  };

  const togglePlayPause = () => {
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
    } else {
      void el.requestFullscreen?.().catch(() => {});
    }
  };

  const dvrTotalSec = dvrChunks.reduce((sum, ch) => sum + Math.max(1, (ch.durationMs || 8000) / 1000), 0);
  const timelineMax = Math.max(1, elapsedSec, Math.floor(dvrTotalSec));
  const timelineVal = isLiveMode ? timelineMax : Math.min(timelineMax, dvrCurrentSec);
  const canRewind = dvrChunks.length > 0 || elapsedSec >= 8;

  return (
    <div
      ref={containerRef}
      className="relative flex h-[58vh] min-h-[340px] max-h-[75vh] w-full shrink-0 flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 text-white shadow-md"
    >
      {/* Dedicated non-hidden audio element for LiveKit remote screen-share audio (never display:none!) */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        className="pointer-events-none fixed h-0 w-0 opacity-0"
      />

      {/* Top Status Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/95 px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={jumpToLive}
            title={isLiveMode ? 'Watching Live' : 'Click to jump back to Live'}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold transition ${
              isLiveMode
                ? 'bg-red-600/20 text-red-400'
                : 'bg-zinc-800 text-zinc-300 hover:bg-red-600 hover:text-white'
            }`}
          >
            <Radio className={`h-3 w-3 ${isLiveMode ? 'animate-pulse text-red-500' : 'text-zinc-400'}`} />
            {isLiveMode ? 'LIVE' : 'Jump to LIVE'}
          </button>

          {videoDims ? (
            <span className="hidden md:inline-flex items-center rounded-full bg-blue-600/20 px-2 py-0.5 text-[10px] font-semibold text-blue-300">
              {hasLiveKitVideo ? 'LiveKit HD' : 'P2P'} · {videoDims.w}×{videoDims.h}
            </span>
          ) : livekitStatus ? (
            <span className="inline-flex items-center rounded-full bg-blue-600/20 px-2 py-0.5 text-[10px] font-semibold text-blue-300">
              {livekitStatus}
            </span>
          ) : null}

          {isCreator && !hasScreenAudio && (
            <span
              title="In Chrome's screen picker, choose Chrome Tab or Entire Screen and turn ON 'Also share system audio'"
              className="hidden lg:inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300"
            >
              Video Only · Check &quot;Share audio&quot; in browser picker for sound
            </span>
          )}

          {isCreator && isRecording && (
            <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-emerald-600/20 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              Auto-saving for Replay
            </span>
          )}

          {dvrNotice && (
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] text-amber-300">
              {dvrNotice}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {showAudioUnlock && (
            <button
              type="button"
              onClick={handleUnlockAudio}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8] animate-pulse"
            >
              <Volume2 className="h-3.5 w-3.5" />
              Tap to Hear Screen Audio
            </button>
          )}
          {isCreator && onStopShare && (
            <button
              type="button"
              onClick={onStopShare}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-700"
            >
              <MonitorOff className="h-3.5 w-3.5" />
              Stop Sharing
            </button>
          )}
        </div>
      </div>

      {/* Main Video Viewport — ALWAYS-MOUNTED <video> so LiveKit track.attach() never hits a null ref! */}
      <div className="relative flex min-h-[240px] w-full flex-1 items-center justify-center overflow-hidden bg-black">
        <video
          ref={liveVideoRef}
          autoPlay
          playsInline
          muted={hasLiveKitVideo ? true : isCreator || isMuted || !isLiveMode}
          onClick={togglePlayPause}
          className={`absolute inset-0 h-full w-full cursor-pointer object-contain ${
            isLiveMode && (hasLiveKitVideo || stream)
              ? 'z-10 opacity-100'
              : 'z-0 pointer-events-none opacity-0'
          }`}
        />
        {/* Always-mounted DVR <video> so clicking -10s or scrubbing NEVER hits a null ref! */}
        <video
          ref={dvrVideoRef}
          playsInline
          onClick={togglePlayPause}
          onTimeUpdate={(e) => {
            if (isLiveMode) return;
            const mapped = getChunkOffsets(dvrChunksRef.current);
            const base = mapped[dvrChunkIdxRef.current]?.startSec ?? 0;
            setDvrCurrentSec(base + e.currentTarget.currentTime);
          }}
          onEnded={handleDvrEnded}
          className={`absolute inset-0 h-full w-full cursor-pointer bg-black object-contain ${
            !isLiveMode ? 'z-20 opacity-100' : 'z-0 pointer-events-none opacity-0'
          }`}
        />
        {isLiveMode && !videoDims && (
          <div className="pointer-events-none relative z-20 flex flex-col items-center gap-2 text-center text-xs text-zinc-400">
            <Radio className="h-6 w-6 animate-pulse text-blue-400" />
            <p className="font-medium text-zinc-200">
              {livekitStatus || "Connecting to presenter's live screen..."}
            </p>
            <p className="text-[11px] opacity-75">
              Low-latency stream loads automatically in a moment.
            </p>
          </div>
        )}
      </div>

      {/* YouTube-Style Timeline Scrub Bar + Full Controls */}
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-zinc-800 bg-zinc-900/95 px-3 py-2 text-xs">
        {/* Interactive YouTube Red Progress Scrubber */}
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0}
            max={timelineMax}
            step={1}
            value={Math.floor(timelineVal)}
            disabled={!canRewind || dvrLoading}
            onChange={(e) => handleScrub(Number(e.target.value))}
            aria-label="Scrub screen share timeline"
            className="h-1.5 w-full cursor-pointer accent-red-600 disabled:cursor-default disabled:opacity-40"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left YouTube Controls: Play/Pause, -10s, +10s, Volume, Time, LIVE pill */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={togglePlayPause}
              title={isPlaying ? 'Pause' : 'Play'}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-zinc-800 hover:bg-zinc-700"
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              disabled={!canRewind || dvrLoading}
              onClick={() => handleSeekRelative(-10)}
              title="Rewind 10 seconds"
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-zinc-800 px-2 text-[11px] hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">-10s</span>
            </button>

            <button
              type="button"
              disabled={isLiveMode || dvrLoading}
              onClick={() => handleSeekRelative(10)}
              title="Forward 10 seconds"
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-zinc-800 px-2 text-[11px] hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">+10s</span>
            </button>

            {!isCreator && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAutoplayBlocked(false);
                    setIsMuted((m) => !m);
                    onUnlockLiveKitPlayback?.();
                  }}
                  title={isMuted ? 'Unmute screen audio' : 'Mute screen audio'}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-zinc-800 px-2 hover:bg-zinc-700"
                >
                  {isMuted ? (
                    <VolumeX className="h-3.5 w-3.5 text-zinc-400" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                  )}
                  <span className="hidden sm:inline text-[11px]">
                    {!hasScreenAudio ? 'No Audio' : isMuted ? 'Muted' : 'Audio'}
                  </span>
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
                    className="hidden md:block h-1 w-16 cursor-pointer accent-emerald-400"
                  />
                )}
              </div>
            )}

            <span className="ml-1 font-mono text-[11px] text-zinc-300">
              {isLiveMode ? formatClock(elapsedSec) : `${formatClock(dvrCurrentSec)} / ${formatClock(timelineMax)}`}
            </span>

            <button
              type="button"
              onClick={jumpToLive}
              className={`ml-1 inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                isLiveMode
                  ? 'bg-red-600 text-white'
                  : 'bg-zinc-700 text-zinc-200 hover:bg-red-600 hover:text-white'
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              LIVE
            </button>
          </div>

          {/* Right YouTube Controls: Catch-up Speed, PiP, Fullscreen */}
          <div className="flex items-center gap-1.5">
            {!isLiveMode && (
              <select
                value={playbackRate}
                onChange={(e) => setPlaybackRate(Number(e.target.value))}
                title="Playback speed"
                className="h-7 cursor-pointer rounded-md bg-zinc-800 px-1.5 text-[11px] font-semibold text-zinc-100 outline-none hover:bg-zinc-700"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp}x
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={togglePiP}
              title="Picture-in-Picture"
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-zinc-800 hover:bg-zinc-700"
            >
              <PictureInPicture2 className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              title="Toggle Fullscreen"
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-zinc-800 px-2 text-[11px] hover:bg-zinc-700"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Fullscreen</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
