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
import type { LiveKitScreenTracks } from './livekit-screen-share';

interface ScreenShareSurfaceProps {
  stream: MediaStream | null;
  livekitTracks?: LiveKitScreenTracks | null;
  onUnlockLiveKitPlayback?: () => void;
  isCreator: boolean;
  isRecording?: boolean;
  onStopShare?: () => void;
}

/**
 * Ultra-smooth, low-CPU Live Screen Share Player powered by Open-Source LiveKit SFU (with P2P fallback).
 * - Attaches LiveKit `videoTrack` directly to a dedicated `<video muted>` element (`vTrack.attach(videoEl)`):
 *   1) Registers with LiveKit AdaptiveStream so slow laptops/phones automatically receive lightweight VP8 layers.
 *   2) Separating `<video muted>` from `<audio>` guarantees browser audio-autoplay policies NEVER freeze or black-out video!
 * - Non-collapsing viewport (`h-[58vh] min-h-[340px] shrink-0`) so sibling flex panels never collapse it to 0px.
 */
export default function ScreenShareSurface({
  stream,
  livekitTracks = null,
  onUnlockLiveKitPlayback,
  isCreator,
  isRecording = false,
  onStopShare,
}: ScreenShareSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);

  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(isCreator);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  const hasLiveKitVideo = Boolean(livekitTracks?.videoTrack);

  // 1. Official LiveKit video attachment (`vTrack.attach(videoEl)`) — explicit play on loadedmetadata/canplay
  useEffect(() => {
    const vid = liveVideoRef.current;
    const vTrack = livekitTracks?.videoTrack;
    if (!vid || !vTrack) return;

    vTrack.attach(vid);
    vid.muted = true; // Audio travels on separate <audio> track -> video autoplay can NEVER be blocked!
    setIsPlaying(true);

    const tryPlay = () => {
      void vid.play().catch(() => {});
    };
    tryPlay();
    vid.addEventListener('loadedmetadata', tryPlay);
    vid.addEventListener('canplay', tryPlay);

    return () => {
      vid.removeEventListener('loadedmetadata', tryPlay);
      vid.removeEventListener('canplay', tryPlay);
      try {
        vTrack.detach(vid);
      } catch {
        // ignore
      }
    };
  }, [livekitTracks?.videoTrack]);

  // 2. Official LiveKit remote system/tab audio attachment (viewers only)
  useEffect(() => {
    const aud = remoteAudioRef.current;
    const aTrack = livekitTracks?.audioTrack;
    if (!aud || !aTrack || isCreator) return;

    aTrack.attach(aud);
    aud.muted = isMuted;
    if (!isMuted) {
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
  }, [livekitTracks?.audioTrack, isCreator, isMuted]);

  // 3. Fallback native <video> rendering (when running in serverless P2P WebRTC mode)
  useEffect(() => {
    if (hasLiveKitVideo) return;
    const vid = liveVideoRef.current;
    if (!vid || !stream) return;
    vid.srcObject = stream;
    vid.muted = isCreator || isMuted;
    setIsPlaying(true);
    setAutoplayBlocked(false);

    const tryPlay = () => {
      void vid
        .play()
        .then(() => setAutoplayBlocked(false))
        .catch(() => {
          vid.muted = true;
          setAutoplayBlocked(!isCreator);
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
      liveVideoRef.current.muted = isCreator || isMuted;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = isCreator || isMuted;
    }
  }, [isCreator, isMuted, hasLiveKitVideo]);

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
    onUnlockLiveKitPlayback?.();
    if (remoteAudioRef.current && !isCreator) {
      remoteAudioRef.current.muted = false;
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
      className="relative flex h-[58vh] min-h-[340px] max-h-[75vh] w-full shrink-0 flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 text-white shadow-md"
    >
      {/* Dedicated hidden audio element for LiveKit remote screen-share audio */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Top Status Bar */}
      <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/95 px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600/20 px-2.5 py-0.5 font-semibold text-red-400">
            <Radio className="h-3 w-3 animate-pulse" />
            Live Screen Share
          </span>
          {hasLiveKitVideo && (
            <span className="hidden md:inline-flex items-center rounded-full bg-blue-600/20 px-2 py-0.5 text-[10px] font-semibold text-blue-300">
              LiveKit Adaptive HD
            </span>
          )}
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

      {/* Main Video Viewport (explicit min-height + absolute inset-0 video so player NEVER collapses to 0x0!) */}
      <div className="relative flex min-h-[240px] w-full flex-1 items-center justify-center overflow-hidden bg-black">
        {hasLiveKitVideo || stream ? (
          <video
            ref={liveVideoRef}
            autoPlay
            playsInline
            muted={hasLiveKitVideo ? true : isCreator || isMuted}
            onClick={togglePlayPause}
            className="absolute inset-0 h-full w-full cursor-pointer object-contain"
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
      <div className="flex shrink-0 items-center justify-between border-t border-zinc-800 bg-zinc-900/95 px-3 py-2 text-xs">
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
