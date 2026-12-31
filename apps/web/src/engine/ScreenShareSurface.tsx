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
  stream: MediaStream | null;
  livekitTracks?: LiveKitScreenTracks | null;
  livekitAudioBlocked?: boolean;
  onUnlockLiveKitPlayback?: () => void;
  isCreator: boolean;
  isRecording?: boolean;
  onStopShare?: () => void;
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
 * - LiveKit video attaches directly to `<video muted>` (`absolute inset-0`) so autoplay never blocks video.
 * - LiveKit remote system/tab audio attaches to a non-hidden `<audio>` element with full volume slider + autoplay unlock.
 * - Lightweight hardware-VP8 rolling DVR buffer lets viewers Rewind -10s, Forward +10s, scrub the red timeline,
 *   adjust catch-up speed (0.5x–2x), and click "● LIVE" to snap right back to real-time screen share!
 */
export default function ScreenShareSurface({
  stream,
  livekitTracks = null,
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

  // Rolling lightweight hardware-VP8 DVR buffer (viewer-side YouTube rewind)
  const dvrRecorderRef = useRef<MediaRecorder | null>(null);
  const dvrChunksRef = useRef<Blob[]>([]);
  const dvrUrlRef = useRef<string | null>(null);
  const dvrStartMsRef = useRef<number>(Date.now());

  const [isLiveMode, setIsLiveMode] = useState(true);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(isCreator);
  const [volume, setVolume] = useState(1);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [dvrCurrentSec, setDvrCurrentSec] = useState(0);
  const [dvrDurationSec, setDvrDurationSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [hasDvrBuffer, setHasDvrBuffer] = useState(false);

  const hasLiveKitVideo = Boolean(livekitTracks?.videoTrack);
  const hasScreenAudio = Boolean(
    livekitTracks?.audioTrack || (stream && stream.getAudioTracks().length > 0)
  );
  const showAudioUnlock = !isCreator && hasScreenAudio && (autoplayBlocked || livekitAudioBlocked);

  // 1. Live elapsed clock while screen share is active
  useEffect(() => {
    dvrStartMsRef.current = Date.now();
    setElapsedSec(0);
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - dvrStartMsRef.current) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [livekitTracks?.videoTrack, stream]);

  // 2. Official LiveKit video attachment (`vTrack.attach(videoEl)`)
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

  // 5. Lightweight Hardware-VP8 Rolling DVR Buffer (enables YouTube-style Rewind / Scrub / Jump to Live!)
  useEffect(() => {
    if (typeof MediaRecorder === 'undefined') return;
    const captureStream = new MediaStream();
    if (livekitTracks?.videoTrack?.mediaStreamTrack) {
      captureStream.addTrack(livekitTracks.videoTrack.mediaStreamTrack);
      if (livekitTracks.audioTrack?.mediaStreamTrack) {
        captureStream.addTrack(livekitTracks.audioTrack.mediaStreamTrack);
      }
    } else if (stream) {
      for (const t of stream.getTracks()) {
        captureStream.addTrack(t);
      }
    }
    if (captureStream.getVideoTracks().length === 0) return;

    dvrChunksRef.current = [];
    setHasDvrBuffer(false);
    setDvrDurationSec(0);

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
      ? 'video/webm;codecs=vp8,opus'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : MediaRecorder.isTypeSupported('video/webm')
      ? 'video/webm'
      : '';

    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(captureStream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 550_000,
        audioBitsPerSecond: 48_000,
      });
    } catch {
      return;
    }

    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        dvrChunksRef.current.push(ev.data);
        // Keep up to 15 minutes (~450 two-second chunks) in memory safely
        if (dvrChunksRef.current.length > 450) {
          dvrChunksRef.current.splice(1, 1); // preserve chunk[0] EBML init header!
        }
        setHasDvrBuffer(true);
        setDvrDurationSec(dvrChunksRef.current.length * 2);
      }
    };

    try {
      rec.start(2000);
      dvrRecorderRef.current = rec;
    } catch {
      return;
    }

    return () => {
      try {
        if (rec.state !== 'inactive') rec.stop();
      } catch {
        // ignore
      }
      dvrRecorderRef.current = null;
      if (dvrUrlRef.current) {
        URL.revokeObjectURL(dvrUrlRef.current);
        dvrUrlRef.current = null;
      }
    };
  }, [livekitTracks?.videoTrack, livekitTracks?.audioTrack, stream]);

  const enterDvrAtTime = (targetSec: number) => {
    if (dvrChunksRef.current.length === 0) return;
    const dvrVid = dvrVideoRef.current;
    if (!dvrVid) return;

    const blob = new Blob(dvrChunksRef.current, { type: 'video/webm' });
    const nextUrl = URL.createObjectURL(blob);
    const prevUrl = dvrUrlRef.current;
    dvrUrlRef.current = nextUrl;

    setIsLiveMode(false);
    setIsPlaying(true);
    dvrVid.src = nextUrl;
    dvrVid.muted = isCreator || isMuted;
    dvrVid.volume = volume;
    dvrVid.playbackRate = playbackRate;

    const seekAndPlay = () => {
      const dur = Number.isFinite(dvrVid.duration) && dvrVid.duration > 0 ? dvrVid.duration : elapsedSec;
      const clamped = Math.max(0, Math.min(dur - 0.5, targetSec));
      dvrVid.currentTime = clamped;
      setDvrCurrentSec(clamped);
      void dvrVid.play().catch(() => {});
      if (prevUrl) URL.revokeObjectURL(prevUrl);
    };

    dvrVid.addEventListener('loadedmetadata', seekAndPlay, { once: true });
    dvrVid.load();
  };

  const jumpToLive = () => {
    setIsLiveMode(true);
    setIsPlaying(true);
    setPlaybackRate(1);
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

  const handleSeekRelative = (deltaSec: number) => {
    if (!hasDvrBuffer) return;
    if (isLiveMode) {
      if (deltaSec < 0) {
        const target = Math.max(0, Math.max(elapsedSec, dvrDurationSec) + deltaSec);
        enterDvrAtTime(target);
      }
      return;
    }
    const dvrVid = dvrVideoRef.current;
    if (!dvrVid) return;
    const maxSec = Math.max(elapsedSec, dvrDurationSec);
    const next = dvrVid.currentTime + deltaSec;
    if (next >= maxSec - 2) {
      jumpToLive();
    } else {
      const clamped = Math.max(0, next);
      dvrVid.currentTime = clamped;
      setDvrCurrentSec(clamped);
    }
  };

  const handleScrub = (nextSec: number) => {
    const maxSec = Math.max(1, elapsedSec, dvrDurationSec);
    if (nextSec >= maxSec - 2) {
      jumpToLive();
      return;
    }
    if (isLiveMode) {
      enterDvrAtTime(nextSec);
    } else if (dvrVideoRef.current) {
      dvrVideoRef.current.currentTime = nextSec;
      setDvrCurrentSec(nextSec);
    }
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

  const timelineMax = Math.max(1, elapsedSec, dvrDurationSec);
  const timelineVal = isLiveMode ? timelineMax : Math.min(timelineMax, dvrCurrentSec);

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

          {hasLiveKitVideo && (
            <span className="hidden md:inline-flex items-center rounded-full bg-blue-600/20 px-2 py-0.5 text-[10px] font-semibold text-blue-300">
              LiveKit HD
            </span>
          )}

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

      {/* Main Video Viewport (explicit min-height + absolute inset-0 video so player NEVER collapses to 0x0!) */}
      <div className="relative flex min-h-[240px] w-full flex-1 items-center justify-center overflow-hidden bg-black">
        {hasLiveKitVideo || stream ? (
          <>
            <video
              ref={liveVideoRef}
              autoPlay
              playsInline
              muted={hasLiveKitVideo ? true : isCreator || isMuted || !isLiveMode}
              onClick={togglePlayPause}
              className={`absolute inset-0 h-full w-full cursor-pointer object-contain ${
                isLiveMode ? 'opacity-100' : 'pointer-events-none opacity-0'
              }`}
            />
            <video
              ref={dvrVideoRef}
              playsInline
              onClick={togglePlayPause}
              onTimeUpdate={(e) => setDvrCurrentSec(e.currentTarget.currentTime)}
              onEnded={jumpToLive}
              className={`absolute inset-0 h-full w-full cursor-pointer object-contain ${
                !isLiveMode ? 'opacity-100' : 'pointer-events-none opacity-0'
              }`}
            />
          </>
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
            disabled={!hasDvrBuffer}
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
              disabled={!hasDvrBuffer}
              onClick={() => handleSeekRelative(-10)}
              title="Rewind 10 seconds"
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-zinc-800 px-2 text-[11px] hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">-10s</span>
            </button>

            <button
              type="button"
              disabled={!hasDvrBuffer || isLiveMode}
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
