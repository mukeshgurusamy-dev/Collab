import { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  MonitorOff,
  Pause,
  Play,
  Radio,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface ScreenShareSurfaceProps {
  stream: MediaStream | null;
  isCreator: boolean;
  isRecording?: boolean;
  onStopShare?: () => void;
}

/**
 * Ultra-smooth, low-CPU Live Screen Share Player (optimized for older laptops & mobile).
 * - Zero background VP9 MediaRecorder re-encoding on viewers (eliminates CPU spikes & RAM leaks)
 * - Hardware-accelerated native <video playsInline autoPlay> decoding
 * - Automatic mobile/desktop autoplay-block detection with a one-tap "Tap to Hear Audio" button
 */
export default function ScreenShareSurface({
  stream,
  isCreator,
  isRecording = false,
  onStopShare,
}: ScreenShareSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement>(null);

  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(isCreator);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  // Attach live SFU/WebRTC stream
  useEffect(() => {
    const vid = liveVideoRef.current;
    if (!vid || !stream) return;
    vid.srcObject = stream;
    vid.muted = isCreator || isMuted;
    setIsPlaying(true);
    setAutoplayBlocked(false);
    void vid
      .play()
      .then(() => setAutoplayBlocked(false))
      .catch(() => {
        // Retry muted if browser blocked autoplay with sound, and show Tap to Unmute prompt
        vid.muted = true;
        setAutoplayBlocked(!isCreator);
        void vid.play().catch(() => {});
      });
  }, [stream, isCreator]);

  // Keep mute synced cleanly
  useEffect(() => {
    if (liveVideoRef.current) {
      liveVideoRef.current.muted = isCreator || isMuted;
    }
  }, [isCreator, isMuted]);

  const togglePlayPause = () => {
    const vid = liveVideoRef.current;
    if (!vid) return;
    if (vid.paused) {
      void vid.play().catch(() => {});
      setIsPlaying(true);
    } else {
      vid.pause();
      setIsPlaying(false);
    }
  };

  const handleUnlockAudio = () => {
    setIsMuted(false);
    setAutoplayBlocked(false);
    const vid = liveVideoRef.current;
    if (vid) {
      vid.muted = false;
      void vid.play().catch(() => {});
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

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full flex-col overflow-hidden bg-zinc-950 text-white"
    >
      {/* Top Status Bar */}
      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/95 px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600/20 px-2.5 py-0.5 font-semibold text-red-400">
            <Radio className="h-3 w-3 animate-pulse" />
            Live Screen Share
          </span>
          {isCreator && isRecording && (
            <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-emerald-600/20 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              Auto-saving for Replay &amp; Download
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {autoplayBlocked && !isCreator && (
            <button
              type="button"
              onClick={handleUnlockAudio}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8]"
            >
              <Volume2 className="h-3.5 w-3.5" />
              Tap to Hear Audio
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

      {/* Main Video Viewport */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black">
        {stream ? (
          <video
            ref={liveVideoRef}
            autoPlay
            playsInline
            muted={isCreator || isMuted}
            onClick={togglePlayPause}
            className="max-h-full max-w-full cursor-pointer object-contain"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-center text-xs text-zinc-400">
            <Radio className="h-6 w-6 animate-pulse text-blue-400" />
            <p className="font-medium text-zinc-200">Connecting to presenter&apos;s live screen...</p>
            <p className="text-[11px] opacity-75">
              Low-latency stream loads automatically in a moment.
            </p>
          </div>
        )}
      </div>

      {/* Lightweight Bottom Control Bar */}
      <div className="flex items-center justify-between border-t border-zinc-800 bg-zinc-900/95 px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlayPause}
            title={isPlaying ? 'Pause' : 'Play'}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-zinc-800 hover:bg-zinc-700"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>
          {!isCreator && (
            <button
              type="button"
              onClick={() => {
                setAutoplayBlocked(false);
                setIsMuted((m) => !m);
              }}
              title={isMuted ? 'Unmute screen audio' : 'Mute screen audio'}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-zinc-800 px-2 hover:bg-zinc-700"
            >
              {isMuted ? <VolumeX className="h-3.5 w-3.5 text-zinc-400" /> : <Volume2 className="h-3.5 w-3.5 text-emerald-400" />}
              <span className="text-[11px]">{isMuted ? 'Muted' : 'Audio On'}</span>
            </button>
          )}
        </div>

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
  );
}
