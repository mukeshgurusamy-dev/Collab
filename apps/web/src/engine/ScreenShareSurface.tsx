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
import { resolveRoomMediaUrl } from '../lib/local-media-cache';
import type { LiveKitScreenTracks } from './livekit-screen-share';

export interface PushedRecordingChunk {
  chunk_index: number;
  r2_key: string;
  duration_ms: number;
  mime_type?: string;
  presenter_id?: string;
}

interface ScreenShareSurfaceProps {
  roomId: string;
  stream: MediaStream | null;
  livekitTracks?: LiveKitScreenTracks | null;
  livekitStatus?: string | null;
  livekitAudioBlocked?: boolean;
  startChunkIndex?: number;
  latestPushedChunk?: PushedRecordingChunk | null;
  pushedChunks?: PushedRecordingChunk[];
  onUnlockLiveKitPlayback?: () => void;
  /** True when the current local user is the one publishing THIS screen share */
  isCreator: boolean;
  presenterId?: string;
  presenterName?: string;
  isRecording?: boolean;
  onStopShare?: () => void;
}

interface ServerChunk {
  chunkIndex: number;
  r2Key: string;
  durationMs: number;
  mimeType?: string;
}

interface RawServerChunk {
  chunk_index?: number;
  chunkIndex?: number;
  r2_key?: string;
  r2Key?: string;
  duration_ms?: number;
  durationMs?: number;
  mime_type?: string;
  mimeType?: string;
  presenter_id?: string;
  presenterId?: string;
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
 * VLC / YouTube Pro Full-Bleed Live Screen Share Player powered by Open-Source LiveKit SFU + Continuous MSE DVR.
 * - Lives cleanly inside a PanelGrid slot (`h-full w-full`) -> zero page scroll lock, full multi-grid multitasking!
 * - True Continuous MediaSource / ManagedMediaSource (`SourceBuffer`) DVR:
 *   1) Appends continuous 2.5s warm 1.5 Mbps WebM clusters in strict order via WebSocket push (`RECORDING_CHUNK_ADDED`).
 *   2) Exact real timeline from `dvrVid.buffered` (zero wrong timestamps, zero chunk-boundary stutters!).
 *   3) 0ms instant frame-accurate scrubbing & -10s/+10s rewind matching LiveKit HD sharpness.
 * - Separate Mouse (Desktop) vs Touch (Mobile/Tablet) VLC HUD so desktop hover/click NEVER conflicts with touch!
 */
export default function ScreenShareSurface({
  roomId,
  stream,
  livekitTracks = null,
  livekitStatus = null,
  livekitAudioBlocked = false,
  startChunkIndex = 0,
  latestPushedChunk = null,
  pushedChunks,
  onUnlockLiveKitPlayback,
  isCreator,
  presenterId,
  presenterName,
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

  // VLC Desktop (hover + click play/pause) vs Mobile/Tablet (tap toggle + double-tap seek) HUD
  const [showControls, setShowControls] = useState(false);
  const isHoveringHudRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'center' | 'right' }>({
    time: 0,
    side: 'center',
  });
  const singleTapTimerRef = useRef<number | null>(null);
  const [seekFeedback, setSeekFeedback] = useState<{ label: string; side: 'left' | 'right' } | null>(null);

  // Smooth 2-phase timeline scrubber state
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubPreviewSec, setScrubPreviewSec] = useState(0);
  const scrubPreviewRef = useRef(0);

  // Continuous MediaSource Extensions (MSE) DVR state (zero wrong timestamps, 0ms instant seeking!)
  const mseRef = useRef<MediaSource | null>(null);
  const mseUrlRef = useRef<string | null>(null);
  const sourceBufferRef = useRef<SourceBuffer | null>(null);
  const pendingBuffersRef = useRef<ArrayBuffer[]>([]);
  const knownChunksRef = useRef<Map<number, ServerChunk>>(new Map());
  const appendedChunkIndicesRef = useRef<Set<number>>(new Set());
  const fetchingChunksRef = useRef<boolean>(false);
  const fallbackBlobUrlRef = useRef<string | null>(null);
  const fallbackBlobsRef = useRef<Blob[]>([]);
  const mseSupportedRef = useRef<boolean>(true);

  const [dvrStartSec, setDvrStartSec] = useState(0);
  const [dvrEndSec, setDvrEndSec] = useState(0);
  const [dvrCurrentSec, setDvrCurrentSec] = useState(0);
  const [dvrNotice, setDvrNotice] = useState<string | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const isLiveModeRef = useRef(true);
  isLiveModeRef.current = isLiveMode;
  // Critical: track explicit user Pause so the LiveKit/P2P recovery watchdog NEVER auto-resumes a paused viewer!
  const userPausedRef = useRef(false);

  const hasLiveKitVideo = Boolean(livekitTracks?.videoTrack);
  const hasScreenAudio = Boolean(
    livekitTracks?.audioTrack || (stream && stream.getAudioTracks().length > 0)
  );
  const showAudioUnlock = !isCreator && hasScreenAudio && (autoplayBlocked || livekitAudioBlocked);

  const scheduleHideControls = (delayMs = 2800) => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (!isPlaying || isScrubbing || isHoveringHudRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      if (!isHoveringHudRef.current && !isScrubbing) {
        setShowControls(false);
      }
      hideTimerRef.current = null;
    }, delayMs);
  };

  const revealControls = (delayMs = 2800) => {
    setShowControls(true);
    scheduleHideControls(delayMs);
  };

  useEffect(() => {
    if (showControls && isPlaying && !isScrubbing && !isHoveringHudRef.current) {
      scheduleHideControls(2800);
    }
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [showControls, isPlaying, isScrubbing]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // 1. LiveKit Video Attachment (always-mounted <video>, untouched by DVR)
  useEffect(() => {
    const vid = liveVideoRef.current;
    const vTrack = livekitTracks?.videoTrack;
    if (!vid || !vTrack) {
      if (!stream) setVideoDims(null);
      return;
    }
    if (vid.srcObject) vid.srcObject = null;
    vid.muted = true;
    vid.playsInline = true;
    vid.autoplay = true;
    vTrack.attach(vid);
    userPausedRef.current = false;
    setIsPlaying(true);

    const syncDimsAndPlay = () => {
      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
        setVideoDims({ w: vid.videoWidth, h: vid.videoHeight });
      }
      if (vid.paused && isLiveModeRef.current && !userPausedRef.current) {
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

  // 2. LiveKit Remote Screen-Share Audio Attachment (pure stereo cinema audio for viewers)
  useEffect(() => {
    const aud = remoteAudioRef.current;
    const aTrack = livekitTracks?.audioTrack;
    if (!aud || !aTrack || isCreator) return;

    aTrack.attach(aud);
    const shouldSilence = isMuted || !isLiveMode || !isPlaying;
    if (aTrack instanceof RemoteAudioTrack) {
      aTrack.setVolume(shouldSilence ? 0 : volume);
    }
    aud.muted = shouldSilence;
    aud.volume = volume;
    if (!shouldSilence) {
      void aud
        .play()
        .then(() => setAutoplayBlocked(false))
        .catch(() => setAutoplayBlocked(true));
    } else {
      aud.pause();
    }

    return () => {
      try {
        aTrack.detach(aud);
      } catch {
        // ignore
      }
    };
  }, [livekitTracks?.audioTrack, isCreator, isMuted, isLiveMode, isPlaying, volume]);

  // 3. Fallback Native P2P <video> rendering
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
    const silenceLive = isCreator || isMuted || !isLiveMode || !isPlaying;
    if (!hasLiveKitVideo && liveVideoRef.current) {
      liveVideoRef.current.muted = silenceLive;
      liveVideoRef.current.volume = volume;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = silenceLive;
      remoteAudioRef.current.volume = volume;
      if (silenceLive) {
        remoteAudioRef.current.pause();
      }
    }
    if (livekitTracks?.audioTrack instanceof RemoteAudioTrack) {
      livekitTracks.audioTrack.setVolume(silenceLive ? 0 : volume);
    }
    if (dvrVideoRef.current) {
      dvrVideoRef.current.muted = isCreator || isMuted;
      dvrVideoRef.current.volume = volume;
      dvrVideoRef.current.playbackRate = playbackRate;
    }
  }, [isCreator, isMuted, isLiveMode, isPlaying, volume, playbackRate, hasLiveKitVideo, livekitTracks?.audioTrack]);

  // 4. Continuous MediaSource Extensions (MSE) DVR Pipeline (exact buffered timestamps + 0ms seeking!)
  const updateBufferedRange = () => {
    const vid = dvrVideoRef.current;
    if (!vid || vid.buffered.length === 0) return;
    const start = vid.buffered.start(0);
    const end = vid.buffered.end(vid.buffered.length - 1);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      setDvrStartSec(start);
      setDvrEndSec(end);
    }
  };

  const pumpSourceBuffer = () => {
    const sb = sourceBufferRef.current;
    const ms = mseRef.current;
    if (!sb || !ms || ms.readyState !== 'open' || sb.updating) return;
    if (pendingBuffersRef.current.length === 0) return;
    const nextBuf = pendingBuffersRef.current[0];
    try {
      sb.appendBuffer(nextBuf);
      pendingBuffersRef.current.shift();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        // Auto-evict oldest 30 seconds to keep mobile RAM safe on long sessions
        const vid = dvrVideoRef.current;
        if (vid && vid.buffered.length > 0) {
          const s = vid.buffered.start(0);
          const e = Math.min(vid.buffered.end(0) - 10, s + 30);
          if (e > s) {
            try {
              sb.remove(s, e);
            } catch {
              // ignore
            }
          }
        }
      } else {
        // Drop malformed chunk so queue doesn't deadlock
        pendingBuffersRef.current.shift();
      }
    }
  };

  const ensureSourceBufferForMime = (mimeHint?: string): boolean => {
    if (sourceBufferRef.current) return true;
    const ms = mseRef.current;
    if (!ms || ms.readyState !== 'open') return false;
    const MediaSourceCtor =
      (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ||
      window.MediaSource;
    if (!MediaSourceCtor) return false;

    const isMp4Hint = Boolean(mimeHint && /mp4/i.test(mimeHint));
    const candidates = isMp4Hint
      ? [
          mimeHint,
          'video/mp4; codecs="avc1.640028, mp4a.40.2"',
          'video/mp4; codecs="avc1.4d0028, mp4a.40.2"',
          'video/mp4; codecs="avc1.42E01F, mp4a.40.2"',
          'video/mp4; codecs="avc1.42001f, mp4a.40.2"',
          'video/mp4; codecs="avc1.640028"',
          'video/mp4; codecs="avc1.4d0028"',
          'video/mp4; codecs="avc1.42001f"',
        ].filter((m): m is string => Boolean(m))
      : [
          mimeHint,
          'video/webm; codecs="vp8, opus"',
          'video/webm; codecs="vp8"',
          'video/webm; codecs="vp9, opus"',
          'video/webm; codecs="vp9"',
        ].filter((m): m is string => Boolean(m));

    const chosen = candidates.find((m) => {
      try {
        return MediaSourceCtor.isTypeSupported(m);
      } catch {
        return false;
      }
    });

    if (!chosen) {
      mseSupportedRef.current = false;
      return false;
    }

    try {
      const sb = ms.addSourceBuffer(chosen);
      sb.addEventListener('updateend', () => {
        updateBufferedRange();
        pumpSourceBuffer();
      });
      sb.addEventListener('error', () => {
        pumpSourceBuffer();
      });
      sourceBufferRef.current = sb;
      return true;
    } catch {
      mseSupportedRef.current = false;
      return false;
    }
  };

  const drainKnownChunksInOrder = async () => {
    // CRITICAL: If MSE is supported, NEVER drain Chunk 0 (the [ftyp+moov] / EBML init segment!)
    // before MediaSource reaches 'open' — otherwise Chunk 0 falls into fallbackBlobsRef and
    // Chunk 1 (headerless fragment) permanently corrupts SourceBuffer!
    if (mseSupportedRef.current && (!mseRef.current || mseRef.current.readyState !== 'open')) {
      return;
    }
    if (fetchingChunksRef.current) return;
    fetchingChunksRef.current = true;
    try {
      // Drain all un-appended chunks for THIS presenter in strict ascending chunk_index order!
      // Because server chunk_index is shared across multiple concurrent presenters, indices for one presenter
      // may be non-contiguous (e.g. 1, 3, 5) — sorting prevents any +1 gap deadlock!
      while (true) {
        const pendingKeys = Array.from(knownChunksRef.current.keys())
          .filter((idx) => !appendedChunkIndicesRef.current.has(idx))
          .sort((a, b) => a - b);
        if (pendingKeys.length === 0) break;
        const nextIdx = pendingKeys[0];
        const chunk = knownChunksRef.current.get(nextIdx)!;
        try {
          const chunkUrl = resolveRoomMediaUrl(roomId, chunk.r2Key);
          const res = await fetch(chunkUrl, {
            credentials: chunkUrl.startsWith('blob:') ? 'omit' : 'same-origin',
          });
          if (!res.ok) break;
          const buf = await res.arrayBuffer();
          appendedChunkIndicesRef.current.add(nextIdx);

          if (mseSupportedRef.current && mseRef.current?.readyState === 'open') {
            if (ensureSourceBufferForMime(chunk.mimeType)) {
              pendingBuffersRef.current.push(buf);
              pumpSourceBuffer();
              continue;
            }
          }
          // Fallback for browsers without WebM MSE (accumulates continuous Blob)
          fallbackBlobsRef.current.push(new Blob([buf], { type: chunk.mimeType || 'video/webm' }));
          const totalDur = Array.from(knownChunksRef.current.values()).reduce(
            (s, c) => s + Math.max(1, c.durationMs / 1000),
            0
          );
          setDvrStartSec(0);
          setDvrEndSec(totalDur);
        } catch {
          break;
        }
      }
    } finally {
      fetchingChunksRef.current = false;
    }
  };

  // Initialize fresh MediaSource for each new Screen Share session (`startChunkIndex` + `presenterId`)
  useEffect(() => {
    knownChunksRef.current.clear();
    appendedChunkIndicesRef.current.clear();
    pendingBuffersRef.current = [];
    fallbackBlobsRef.current = [];
    sourceBufferRef.current = null;
    setDvrStartSec(0);
    setDvrEndSec(0);
    setDvrCurrentSec(0);
    setIsLiveMode(true);

    const vid = dvrVideoRef.current;
    const MediaSourceCtor =
      (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ||
      window.MediaSource;

    if (vid && MediaSourceCtor) {
      mseSupportedRef.current = true;
      const ms = new MediaSourceCtor();
      if (
        (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource &&
        ms instanceof (window as unknown as { ManagedMediaSource: typeof MediaSource }).ManagedMediaSource
      ) {
        (vid as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
      }
      const url = URL.createObjectURL(ms);
      mseRef.current = ms;
      mseUrlRef.current = url;
      vid.src = url;

      ms.addEventListener('sourceopen', () => {
        void drainKnownChunksInOrder();
      });
    } else {
      mseSupportedRef.current = false;
    }

    // Fetch any chunks already uploaded for THIS screen share session (`>= startChunkIndex`)
    const loadInitial = async () => {
      try {
        const res = await fetch(`/api/rooms/${roomId}/replay`, { credentials: 'include' });
        if (!res.ok) return;
        const data = (await res.json()) as { recordingChunks?: RawServerChunk[] };
        const raw = Array.isArray(data.recordingChunks) ? data.recordingChunks : [];
        for (const c of raw) {
          const idx = Number(c.chunk_index ?? c.chunkIndex ?? -1);
          const r2Key = String(c.r2_key ?? c.r2Key ?? '');
          const chunkPresenter = String(c.presenter_id ?? c.presenterId ?? '');
          if (presenterId && chunkPresenter && chunkPresenter !== presenterId) continue;
          if (idx >= startChunkIndex && r2Key) {
            knownChunksRef.current.set(idx, {
              chunkIndex: idx,
              r2Key,
              durationMs: Number(c.duration_ms ?? c.durationMs ?? 2500),
              mimeType: c.mime_type ?? c.mimeType,
            });
          }
        }
        void drainKnownChunksInOrder();
      } catch {
        // ignore
      }
    };
    void loadInitial();

    return () => {
      if (mseUrlRef.current) {
        URL.revokeObjectURL(mseUrlRef.current);
        mseUrlRef.current = null;
      }
      if (fallbackBlobUrlRef.current) {
        URL.revokeObjectURL(fallbackBlobUrlRef.current);
        fallbackBlobUrlRef.current = null;
      }
      mseRef.current = null;
      sourceBufferRef.current = null;
      pendingBuffersRef.current = [];
    };
  }, [roomId, startChunkIndex, presenterId]);

  // Instant WebSocket push (`RECORDING_CHUNK_ADDED`) -> append straight to MSE SourceBuffer with zero polling!
  useEffect(() => {
    const incoming: PushedRecordingChunk[] = [];
    if (Array.isArray(pushedChunks) && pushedChunks.length > 0) {
      incoming.push(...pushedChunks);
    } else if (latestPushedChunk) {
      incoming.push(latestPushedChunk);
    }
    if (incoming.length === 0) return;

    let added = false;
    for (const ch of incoming) {
      if (ch.chunk_index < startChunkIndex) continue;
      if (presenterId && ch.presenter_id && ch.presenter_id !== presenterId) continue;
      if (!knownChunksRef.current.has(ch.chunk_index)) {
        knownChunksRef.current.set(ch.chunk_index, {
          chunkIndex: ch.chunk_index,
          r2Key: ch.r2_key,
          durationMs: ch.duration_ms || 2500,
          mimeType: ch.mime_type,
        });
        added = true;
      }
    }
    if (added) {
      void drainKnownChunksInOrder();
    }
  }, [latestPushedChunk, pushedChunks, startChunkIndex, presenterId]);

  // Guard against onTimeUpdate snapping back to LIVE while a seek is still settling,
  // and track target time in a ref so rapid -10s clicks accumulate smoothly (-10s -> -20s -> -30s)!
  const lastSeekAtRef = useRef(0);
  const lastSeekTargetRef = useRef<number | null>(null);

  // Instant 0ms Seek into Continuous MSE Buffer!
  const seekDvrInstant = (targetSec: number, allowSnapToLive = true) => {
    const vid = dvrVideoRef.current;
    if (!vid) return;

    if (mseSupportedRef.current && vid.buffered.length > 0) {
      const start = vid.buffered.start(0);
      const end = vid.buffered.end(vid.buffered.length - 1);
      if (allowSnapToLive && targetSec >= end - 0.6) {
        jumpToLive();
        return;
      }
      const clamped = Math.max(start + 0.02, Math.min(end - 0.25, targetSec));
      lastSeekAtRef.current = Date.now();
      lastSeekTargetRef.current = clamped;
      userPausedRef.current = false;
      setDvrNotice(null);
      setIsLiveMode(false);
      setIsPlaying(true);
      setDvrCurrentSec(clamped);
      vid.muted = isCreator || isMuted;
      vid.volume = volume;
      vid.playbackRate = playbackRate;
      try {
        if (typeof vid.fastSeek === 'function' && isScrubbing) {
          vid.fastSeek(clamped);
        } else {
          vid.currentTime = clamped;
        }
      } catch {
        try {
          vid.currentTime = clamped;
        } catch {
          // ignore
        }
      }
      void vid.play().catch(() => {
        vid.muted = true;
        void vid.play().catch(() => {});
      });
      return;
    }

    // Fallback path for browsers without WebM MSE
    if (fallbackBlobsRef.current.length > 0) {
      const detectedType = fallbackBlobsRef.current[0]?.type || 'video/webm';
      const blob = new Blob(fallbackBlobsRef.current, { type: detectedType });
      const nextUrl = URL.createObjectURL(blob);
      const prev = fallbackBlobUrlRef.current;
      fallbackBlobUrlRef.current = nextUrl;
      setIsLiveMode(false);
      setIsPlaying(true);
      setDvrCurrentSec(targetSec);
      vid.src = nextUrl;
      vid.muted = isCreator || isMuted;
      vid.volume = volume;
      vid.playbackRate = playbackRate;
      vid.addEventListener(
        'loadeddata',
        () => {
          void vid.play().then(() => {
            try {
              vid.currentTime = Math.max(0, targetSec);
            } catch {
              // ignore
            }
            if (prev) URL.revokeObjectURL(prev);
          }).catch(() => {});
        },
        { once: true }
      );
      vid.load();
      return;
    }

    setDvrNotice('Rewind unlocks after the first 3 seconds of screen share.');
    window.setTimeout(() => setDvrNotice(null), 2500);
  };

  const jumpToLive = () => {
    userPausedRef.current = false;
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
    if (livekitTracks?.audioTrack instanceof RemoteAudioTrack && !isCreator && !isMuted) {
      livekitTracks.audioTrack.setVolume(volume);
    }
    revealControls(2200);
  };

  const flashSeekIndicator = (label: string, side: 'left' | 'right') => {
    setSeekFeedback({ label, side });
    window.setTimeout(() => setSeekFeedback(null), 650);
  };

  const handleSeekRelative = (deltaSec: number) => {
    const vid = dvrVideoRef.current;
    let bufStart = dvrStartSec;
    let bufEnd = dvrEndSec;
    if (vid && vid.buffered.length > 0) {
      bufStart = vid.buffered.start(0);
      bufEnd = vid.buffered.end(vid.buffered.length - 1);
    }
    if (bufEnd <= bufStart + 0.5) {
      setDvrNotice('Rewind unlocks after the first 2 seconds of screen share.');
      window.setTimeout(() => setDvrNotice(null), 2200);
      return;
    }
    // Use latest seek target if user taps -10s rapidly before video finishes seeking!
    const recentlySought = Date.now() - lastSeekAtRef.current < 900 && lastSeekTargetRef.current !== null;
    const base = isLiveMode
      ? bufEnd
      : recentlySought
      ? lastSeekTargetRef.current!
      : vid && Number.isFinite(vid.currentTime) && vid.currentTime >= bufStart
      ? vid.currentTime
      : dvrCurrentSec;
    const next = base + deltaSec;
    if (next >= bufEnd - 0.8) {
      flashSeekIndicator('LIVE', 'right');
      jumpToLive();
    } else {
      flashSeekIndicator(deltaSec > 0 ? `+${deltaSec}s` : `${deltaSec}s`, deltaSec > 0 ? 'right' : 'left');
      seekDvrInstant(Math.max(bufStart, next));
    }
  };

  const togglePlayPause = () => {
    revealControls(2800);
    if (!isLiveMode && dvrVideoRef.current) {
      if (dvrVideoRef.current.paused) {
        userPausedRef.current = false;
        void dvrVideoRef.current.play().catch(() => {});
        setIsPlaying(true);
      } else {
        userPausedRef.current = true;
        dvrVideoRef.current.pause();
        setIsPlaying(false);
      }
      return;
    }
    const vid = liveVideoRef.current;
    if (!vid) return;
    if (vid.paused || userPausedRef.current) {
      userPausedRef.current = false;
      void vid.play().catch(() => {});
      if (remoteAudioRef.current && !isCreator && !isMuted) {
        remoteAudioRef.current.muted = false;
        void remoteAudioRef.current.play().catch(() => {});
      }
      if (livekitTracks?.audioTrack instanceof RemoteAudioTrack && !isCreator && !isMuted) {
        livekitTracks.audioTrack.setVolume(volume);
      }
      setIsPlaying(true);
    } else {
      userPausedRef.current = true;
      vid.pause();
      if (remoteAudioRef.current && !isCreator) {
        remoteAudioRef.current.muted = true;
        remoteAudioRef.current.pause();
      }
      if (livekitTracks?.audioTrack instanceof RemoteAudioTrack && !isCreator) {
        livekitTracks.audioTrack.setVolume(0);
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
      if (!hasLiveKitVideo) vid.muted = false;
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

  // Clean Pointer-Type-Aware Interaction:
  // - Mouse (Desktop): clicking video toggles Play/Pause & keeps controls visible while hovering!
  // - Touch (Mobile & Tablet): single tap toggles HUD; double-tap left/right seeks -10s/+10s!
  const handleVideoPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse') {
      togglePlayPause();
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const side: 'left' | 'center' | 'right' = relX < 0.32 ? 'left' : relX > 0.68 ? 'right' : 'center';
    const now = Date.now();

    if (now - lastTapRef.current.time < 280 && lastTapRef.current.side === side && side !== 'center') {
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

  const timelineMin = dvrStartSec;
  const timelineMax = Math.max(timelineMin + 1, dvrEndSec);
  const canRewind = dvrEndSec > dvrStartSec + 0.8;
  const activeTimeSec = isScrubbing
    ? scrubPreviewSec
    : isLiveMode
    ? timelineMax
    : Math.max(timelineMin, Math.min(timelineMax, dvrCurrentSec));
  const progressPct = Math.max(
    0,
    Math.min(100, ((activeTimeSec - timelineMin) / Math.max(0.1, timelineMax - timelineMin)) * 100)
  );
  const hudVisible = showControls || !isPlaying || isScrubbing || Boolean(dvrNotice);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse') {
          revealControls(2800);
        }
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse' && isPlaying && !isScrubbing) {
          isHoveringHudRef.current = false;
          setShowControls(false);
        }
      }}
      className={`group relative h-full w-full select-none overflow-hidden bg-black text-white outline-none ${
        isFullscreen ? 'h-screen w-screen rounded-none' : 'min-h-[260px]'
      }`}
    >
      {/* Dedicated non-hidden audio element for LiveKit remote screen-share audio */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        className="pointer-events-none fixed h-0 w-0 opacity-0"
      />

      {/* 100% Full-Bleed Video Layer */}
      <div
        onPointerUp={handleVideoPointerUp}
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

        {/* Continuous MSE DVR <video> — 0ms instant seeking & exact buffered timestamps! */}
        <video
          ref={dvrVideoRef}
          playsInline
          onTimeUpdate={(e) => {
            if (isLiveMode || isScrubbing) return;
            if (e.currentTarget.seeking) return;
            const t = e.currentTarget.currentTime;
            setDvrCurrentSec(t);
            // Never bounce back to LIVE while a seek is still settling (< 850ms after seekDvrInstant)!
            if (Date.now() - lastSeekAtRef.current < 850) return;
            const liveEdge =
              e.currentTarget.buffered.length > 0
                ? e.currentTarget.buffered.end(e.currentTarget.buffered.length - 1)
                : dvrEndSec;
            if (liveEdge > 0 && t >= liveEdge - 0.45) {
              jumpToLive();
            }
          }}
          className={`absolute inset-0 h-full w-full bg-black object-contain ${
            !isLiveMode ? 'z-20 opacity-100' : 'z-0 pointer-events-none opacity-0'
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
              Hover or tap anywhere for player controls.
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

      {/* VLC / YouTube Auto-Hiding Top Gradient HUD */}
      <div
        onPointerEnter={() => {
          isHoveringHudRef.current = true;
          setShowControls(true);
        }}
        onPointerLeave={() => {
          isHoveringHudRef.current = false;
          scheduleHideControls(2200);
        }}
        onPointerUp={(e) => e.stopPropagation()}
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
              isLiveMode && isPlaying
                ? 'bg-red-600/90 text-white'
                : 'bg-white/15 text-white backdrop-blur-sm hover:bg-red-600'
            }`}
          >
            <Radio className={`h-3 w-3 ${isLiveMode && isPlaying ? 'animate-pulse' : ''}`} />
            {isLiveMode ? (isPlaying ? 'LIVE' : 'PAUSED') : 'Jump to LIVE'}
          </button>

          {presenterName && (
            <span className="inline-flex items-center rounded-full bg-black/55 px-2.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm">
              {presenterName}&apos;s Screen
            </span>
          )}

          {videoDims && (
            <span className="hidden sm:inline-flex items-center rounded-full bg-black/50 px-2 py-0.5 text-[10px] font-medium text-zinc-200 backdrop-blur-sm">
              {hasLiveKitVideo ? 'HD' : 'P2P'} · {videoDims.w}×{videoDims.h}
            </span>
          )}

          {isCreator && !hasScreenAudio && (
            <span className="hidden md:inline-flex items-center rounded-full bg-amber-500/25 px-2.5 py-0.5 text-[10px] font-medium text-amber-200 backdrop-blur-sm">
              No audio · Pick &quot;Entire Screen&quot; + &quot;Share system audio&quot; for VLC/app sound
            </span>
          )}

          {isCreator && isRecording && (
            <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300 backdrop-blur-sm">
              HD Replay Active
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
              Stop
            </button>
          )}
        </div>
      </div>

      {/* VLC / YouTube Center Transport Controls */}
      <div
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className={`pointer-events-none absolute inset-0 z-30 flex items-center justify-center gap-6 sm:gap-10 transition-opacity duration-200 ${
          hudVisible ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <button
          type="button"
          disabled={!canRewind}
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
          <span className="mt-0.5 text-[9px] font-bold leading-none">10</span>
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
          disabled={isLiveMode}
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
          <span className="mt-0.5 text-[9px] font-bold leading-none">10</span>
        </button>
      </div>

      {/* VLC / YouTube Auto-Hiding Bottom Gradient HUD + 0ms MSE Red Scrubber */}
      <div
        onPointerEnter={() => {
          isHoveringHudRef.current = true;
          setShowControls(true);
        }}
        onPointerLeave={() => {
          isHoveringHudRef.current = false;
          scheduleHideControls(2200);
        }}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-30 flex flex-col gap-2 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-3.5 pb-3 pt-8 text-xs transition-opacity duration-200 ${
          hudVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Continuous 0ms MSE Red Timeline Scrubber */}
        <div className="relative flex h-5 items-center">
          {isScrubbing && (
            <div
              style={{ left: `${Math.max(6, Math.min(94, progressPct))}%` }}
              className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-black/90 px-2 py-0.5 font-mono text-[11px] font-semibold text-white shadow"
            >
              {formatClock(scrubPreviewSec - timelineMin)}
            </div>
          )}

          <div className="pointer-events-none relative h-1.5 w-full overflow-hidden rounded-full bg-white/30">
            <div
              style={{ width: `${progressPct}%` }}
              className="h-full rounded-full bg-red-600 transition-[width] duration-75"
            />
          </div>

          <input
            type="range"
            min={timelineMin}
            max={timelineMax}
            step={0.25}
            value={activeTimeSec}
            disabled={!canRewind}
            onPointerDown={() => {
              setIsScrubbing(true);
              scrubPreviewRef.current = activeTimeSec;
              setScrubPreviewSec(activeTimeSec);
            }}
            onChange={(e) => {
              const val = Number(e.target.value);
              scrubPreviewRef.current = val;
              setScrubPreviewSec(val);
              // MSE seeking is 0ms local RAM -> preview frame smoothly while dragging without snapping back to LIVE!
              seekDvrInstant(val, false);
            }}
            onPointerUp={(e) => {
              const finalVal = Number((e.currentTarget as HTMLInputElement).value);
              if (Number.isFinite(finalVal)) {
                scrubPreviewRef.current = finalVal;
              }
              setIsScrubbing(false);
              seekDvrInstant(scrubPreviewRef.current, true);
              scheduleHideControls(2800);
            }}
            onPointerCancel={() => setIsScrubbing(false)}
            aria-label="Scrub screen share timeline"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          />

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
              {formatClock(activeTimeSec - timelineMin)} / {formatClock(timelineMax - timelineMin)}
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
