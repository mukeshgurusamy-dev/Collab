import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  MonitorOff,
  Pause,
  Play,
  Radio,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface ScreenShareSurfaceProps {
  stream: MediaStream | null;
  isCreator: boolean;
  onStopShare?: () => void;
}

const SPEED_STEPS = [1, 1.25, 1.5, 2] as const;

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

export default function ScreenShareSurface({
  stream,
  isCreator,
  onStopShare,
}: ScreenShareSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const dvrVideoRef = useRef<HTMLVideoElement>(null);

  // Rolling client-side DVR buffer (MediaRecorder 1s chunks, up to 15 minutes)
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef<string>('video/webm');
  const dvrUrlRef = useRef<string | null>(null);

  const [isLive, setIsLive] = useState(true);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(isCreator);
  const [dvrDurationSec, setDvrDurationSec] = useState(0);
  const [dvrCurrentSec, setDvrCurrentSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [dvrReady, setDvrReady] = useState(false);

  // Attach live WebRTC stream
  useEffect(() => {
    const vid = liveVideoRef.current;
    if (vid && stream) {
      vid.srcObject = stream;
      void vid.play().catch(() => {});
    }
  }, [stream]);

  // Keep mute synced on both video elements
  useEffect(() => {
    if (liveVideoRef.current) liveVideoRef.current.muted = isCreator || isMuted || !isLive;
    if (dvrVideoRef.current) dvrVideoRef.current.muted = isCreator || isMuted || isLive;
  }, [isCreator, isMuted, isLive]);

  // Capture rolling DVR chunks via MediaRecorder while stream is active
  useEffect(() => {
    chunksRef.current = [];
    setDvrDurationSec(0);
    setDvrCurrentSec(0);
    setDvrReady(false);
    setIsLive(true);
    setIsPlaying(true);

    if (!stream || typeof MediaRecorder === 'undefined') return;

    const mimeCandidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
    mimeRef.current = mimeType || 'video/webm';

    let rec: MediaRecorder | null = null;
    try {
      rec = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 900_000,
      });
    } catch {
      return;
    }

    const startedAt = Date.now();
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data);
        // Cap rolling memory buffer at ~900 chunks (15 minutes)
        if (chunksRef.current.length > 900) {
          chunksRef.current.splice(1, 1); // preserve chunk 0 (WebM EBML header)
        }
        const elapsed = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
        setDvrDurationSec(elapsed);
        setDvrReady(true);
      }
    };

    try {
      rec.start(1000);
    } catch {
      return;
    }

    return () => {
      try {
        if (rec && rec.state !== 'inactive') rec.stop();
      } catch {
        // ignore
      }
      if (dvrUrlRef.current) {
        URL.revokeObjectURL(dvrUrlRef.current);
        dvrUrlRef.current = null;
      }
    };
  }, [stream]);

  // Open DVR playback at a specific timestamp (seconds from share start)
  const seekToDvrTime = useCallback(
    (targetSec: number, autoPlay = true) => {
      if (chunksRef.current.length === 0) return;
      const clamped = Math.max(0, Math.min(Math.max(0, dvrDurationSec - 1), targetSec));

      // If user scrubs within 1.5s of live edge while playing, jump straight back to zero-latency LIVE
      // (Never snap back to live when user explicitly clicked Pause!)
      if (autoPlay && dvrDurationSec > 2 && targetSec >= dvrDurationSec - 1.5) {
        setIsLive(true);
        setIsPlaying(true);
        liveVideoRef.current?.play().catch(() => {});
        return;
      }

      const blob = new Blob(chunksRef.current, { type: mimeRef.current });
      const nextUrl = URL.createObjectURL(blob);
      const prevUrl = dvrUrlRef.current;
      dvrUrlRef.current = nextUrl;

      setIsLive(false);
      setDvrCurrentSec(clamped);

      const dvrEl = dvrVideoRef.current;
      if (dvrEl) {
        dvrEl.src = nextUrl;
        dvrEl.playbackRate = playbackRate;
        const onLoaded = () => {
          try {
            dvrEl.currentTime = Math.min(clamped, Number.isFinite(dvrEl.duration) ? Math.max(0, dvrEl.duration - 0.5) : clamped);
          } catch {
            // ignore
          }
          if (autoPlay) {
            void dvrEl.play().catch(() => {});
            setIsPlaying(true);
          } else {
            dvrEl.pause();
            setIsPlaying(false);
          }
          dvrEl.removeEventListener('loadedmetadata', onLoaded);
        };
        dvrEl.addEventListener('loadedmetadata', onLoaded);
        dvrEl.load();
      }
      if (prevUrl) {
        window.setTimeout(() => URL.revokeObjectURL(prevUrl), 500);
      }
    },
    [dvrDurationSec, playbackRate]
  );

  const jumpToLive = useCallback(() => {
    setIsLive(true);
    setIsPlaying(true);
    dvrVideoRef.current?.pause();
    liveVideoRef.current?.play().catch(() => {});
  }, []);

  const togglePlayPause = () => {
    if (isLive) {
      // Pausing live snapshots the DVR buffer right at the live edge so the user can resume or scrub back!
      if (dvrReady) {
        seekToDvrTime(Math.max(0, dvrDurationSec - 1), false);
      } else if (liveVideoRef.current) {
        if (liveVideoRef.current.paused) {
          void liveVideoRef.current.play().catch(() => {});
          setIsPlaying(true);
        } else {
          liveVideoRef.current.pause();
          setIsPlaying(false);
        }
      }
      return;
    }

    const dvrEl = dvrVideoRef.current;
    if (!dvrEl) return;
    if (dvrEl.paused) {
      void dvrEl.play().catch(() => {});
      setIsPlaying(true);
    } else {
      dvrEl.pause();
      setIsPlaying(false);
    }
  };

  const skipBy = (deltaSec: number) => {
    const base = isLive ? dvrDurationSec : dvrCurrentSec;
    const next = base + deltaSec;
    if (next >= dvrDurationSec - 1.5) {
      jumpToLive();
    } else {
      seekToDvrTime(Math.max(0, next), true);
    }
  };

  const cycleSpeed = () => {
    const idx = SPEED_STEPS.indexOf(playbackRate as (typeof SPEED_STEPS)[number]);
    const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    setPlaybackRate(next);
    if (dvrVideoRef.current) dvrVideoRef.current.playbackRate = next;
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

  const behindLiveSec = isLive ? 0 : Math.max(0, dvrDurationSec - dvrCurrentSec);
  const sliderMax = Math.max(1, dvrDurationSec);
  const sliderVal = isLive ? sliderMax : Math.min(sliderMax, dvrCurrentSec);

  return (
    <div
      ref={containerRef}
      className="relative flex h-full min-h-[280px] flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#0D0D10] text-white shadow-sm"
    >
      {/* Top Status Bar */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between bg-gradient-to-b from-black/75 to-transparent px-3 py-2.5">
        <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-black/70 px-3 py-1 text-[11px] font-semibold backdrop-blur-xs">
          <span
            className={`h-2 w-2 rounded-full ${
              isLive ? 'animate-pulse bg-red-500' : 'bg-amber-400'
            }`}
          />
          {isLive ? 'LIVE SCREEN SHARE' : `DVR REPLAY · -${formatClock(behindLiveSec)} behind live`}
        </div>

        {isCreator && onStopShare && (
          <button
            onClick={onStopShare}
            className="pointer-events-auto inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#B91C1C] px-2.5 py-1 text-xs font-medium text-white shadow-xs hover:bg-red-800"
          >
            <MonitorOff className="h-3.5 w-3.5" /> Stop sharing
          </button>
        )}
      </div>

      {/* Video Stage: Live WebRTC + Seamless DVR Replay Layer */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black">
        {stream ? (
          <>
            <video
              ref={liveVideoRef}
              autoPlay
              playsInline
              muted={isCreator || isMuted || !isLive}
              onClick={togglePlayPause}
              className={`h-full w-full cursor-pointer object-contain ${
                isLive ? 'block' : 'hidden'
              }`}
            />
            <video
              ref={dvrVideoRef}
              playsInline
              muted={isCreator || isMuted || isLive}
              onClick={togglePlayPause}
              onTimeUpdate={(e) => {
                if (!isLive) {
                  setDvrCurrentSec(Math.floor(e.currentTarget.currentTime));
                }
              }}
              onEnded={jumpToLive}
              className={`h-full w-full cursor-pointer object-contain ${
                !isLive ? 'block' : 'hidden'
              }`}
            />
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 p-6 text-center">
            <Radio className="h-6 w-6 animate-pulse text-blue-400" />
            <p className="text-xs font-medium text-zinc-300">
              Connecting to presenter&apos;s live screen share...
            </p>
          </div>
        )}
      </div>

      {/* YouTube-Style Live + DVR Control Bar */}
      {stream && (
        <div className="z-20 shrink-0 border-t border-white/10 bg-[#121216]/95 px-3 py-2 backdrop-blur-md">
          {/* Interactive Timeline Scrubber */}
          <div className="mb-1.5 flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={sliderMax}
              step={1}
              value={sliderVal}
              disabled={!dvrReady}
              onChange={(e) => seekToDvrTime(Number(e.target.value), true)}
              aria-label="Screen share timeline"
              className="h-1.5 flex-1 cursor-pointer accent-red-500 disabled:opacity-40"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={togglePlayPause}
                title={isPlaying ? 'Pause' : 'Play'}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-white/10 text-white hover:bg-white/20"
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              </button>

              <button
                type="button"
                onClick={() => skipBy(-10)}
                disabled={!dvrReady || dvrDurationSec < 2}
                title="Rewind 10 seconds"
                className="inline-flex h-7 cursor-pointer items-center gap-0.5 rounded-md bg-white/10 px-2 text-[11px] font-medium text-white hover:bg-white/20 disabled:opacity-35"
              >
                <RotateCcw className="h-3 w-3" /> 10s
              </button>

              <button
                type="button"
                onClick={() => skipBy(10)}
                disabled={isLive || !dvrReady}
                title="Forward 10 seconds"
                className="inline-flex h-7 cursor-pointer items-center gap-0.5 rounded-md bg-white/10 px-2 text-[11px] font-medium text-white hover:bg-white/20 disabled:opacity-35"
              >
                10s <RotateCw className="h-3 w-3" />
              </button>

              {!isCreator && (
                <button
                  type="button"
                  onClick={() => setIsMuted((m) => !m)}
                  title={isMuted ? 'Unmute screen audio' : 'Mute screen audio'}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-white/10 text-white hover:bg-white/20"
                >
                  {isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                </button>
              )}

              {/* YouTube-Style LIVE Jump Button */}
              <button
                type="button"
                onClick={jumpToLive}
                title={isLive ? 'Watching live' : 'Jump back to live screen share'}
                className={`ml-1 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[11px] font-bold transition ${
                  isLive
                    ? 'bg-red-600/20 text-red-400 ring-1 ring-red-500/50'
                    : 'bg-white/10 text-zinc-300 hover:bg-red-600 hover:text-white'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    isLive ? 'bg-red-500' : 'bg-zinc-400'
                  }`}
                />
                LIVE
              </button>

              <span className="ml-1 font-mono text-[11px] text-zinc-400">
                {isLive
                  ? formatClock(dvrDurationSec)
                  : `-${formatClock(behindLiveSec)} / ${formatClock(dvrDurationSec)}`}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {!isLive && (
                <button
                  type="button"
                  onClick={cycleSpeed}
                  title="Playback speed"
                  className="inline-flex h-7 cursor-pointer items-center rounded-md bg-white/10 px-2 font-mono text-[11px] font-semibold text-white hover:bg-white/20"
                >
                  {playbackRate}x
                </button>
              )}
              <button
                type="button"
                onClick={toggleFullscreen}
                title="Fullscreen"
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-white/10 text-white hover:bg-white/20"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
