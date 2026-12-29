import { useEffect, useRef, useState } from 'react';
import { HelpCircle, Volume2 } from 'lucide-react';

export interface VideoSyncState {
  isPlaying: boolean;
  currentTime: number;
  playbackRate?: number;
  updatedAt?: number;
}

interface VideoSurfaceProps {
  url: string;
  isCreator: boolean;
  followPresenter?: boolean;
  syncState?: VideoSyncState;
  seekRequest?: { time: number; nonce: number } | null;
  onSyncChange: (isPlaying: boolean, currentTime: number, playbackRate: number) => void;
  onAskAtTimestamp: (seconds: number) => void;
}

export default function VideoSurface({
  url,
  isCreator,
  followPresenter = true,
  syncState,
  seekRequest,
  onSyncChange,
  onAskAtTimestamp,
}: VideoSurfaceProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [needsInteraction, setNeedsInteraction] = useState(false);

  // In Free View (unfollow mode), editors & students have full independent video controls.
  // In Follow Live mode, non-creators sync playback state, timestamp & playback speed (0.25x - 4x).
  const canControlLocally = isCreator || !followPresenter;
  const shouldFollowSync = !isCreator && followPresenter;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !shouldFollowSync || !syncState) return;

    const targetRate =
      typeof syncState.playbackRate === 'number' && syncState.playbackRate >= 0.25 && syncState.playbackRate <= 4
        ? syncState.playbackRate
        : 1;

    if (Math.abs(el.playbackRate - targetRate) > 0.01) {
      el.playbackRate = targetRate;
    }

    // Account for elapsed time since last sync event when playing at 1.5x / 2x etc.
    const elapsedSec =
      syncState.isPlaying && syncState.updatedAt
        ? Math.max(0, (Date.now() - syncState.updatedAt) / 1000)
        : 0;
    const expectedTime = syncState.currentTime + elapsedSec * targetRate;

    if (Math.abs(el.currentTime - expectedTime) > 0.75) {
      const maxDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : expectedTime;
      el.currentTime = Math.min(expectedTime, maxDur);
    }

    if (syncState.isPlaying && el.paused) {
      el.play()
        .then(() => setNeedsInteraction(false))
        .catch(() => setNeedsInteraction(true));
    } else if (!syncState.isPlaying) {
      if (!el.paused) el.pause();
      setNeedsInteraction(false);
    }
  }, [syncState, shouldFollowSync]);

  // Explicit seek from clicking a comment video timestamp (works for Creator, Editors & Free View!)
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !seekRequest) return;
    const target = Math.max(0, seekRequest.time);
    try {
      el.currentTime = target;
    } catch {
      // ignore if metadata not loaded yet
    }
    if (isCreator) {
      onSyncChange(!el.paused, target, el.playbackRate || 1);
    }
  }, [seekRequest?.nonce]);

  // Clear any autoplay overlay immediately if the user switches to Free View
  useEffect(() => {
    if (canControlLocally) setNeedsInteraction(false);
  }, [canControlLocally]);

  const syncedSpeed = syncState?.playbackRate ?? 1;

  return (
    <div className="relative flex h-full flex-col justify-between bg-[#18181B] p-3 text-white">
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        <video
          ref={videoRef}
          src={url}
          controls={canControlLocally}
          playsInline
          onPlay={(e) =>
            isCreator &&
            onSyncChange(true, e.currentTarget.currentTime, e.currentTarget.playbackRate || 1)
          }
          onPause={(e) =>
            isCreator &&
            onSyncChange(false, e.currentTarget.currentTime, e.currentTarget.playbackRate || 1)
          }
          onSeeked={(e) =>
            isCreator &&
            onSyncChange(
              !e.currentTarget.paused,
              e.currentTarget.currentTime,
              e.currentTarget.playbackRate || 1
            )
          }
          onRateChange={(e) =>
            isCreator &&
            onSyncChange(
              !e.currentTarget.paused,
              e.currentTarget.currentTime,
              e.currentTarget.playbackRate || 1
            )
          }
          className="max-h-full w-full rounded bg-black object-contain"
        />

        {needsInteraction && shouldFollowSync && (
          <button
            type="button"
            onClick={() => {
              const el = videoRef.current;
              if (!el) return;
              if (syncState) {
                const rate = syncState.playbackRate ?? 1;
                el.playbackRate = rate;
                const elapsed = syncState.updatedAt
                  ? Math.max(0, (Date.now() - syncState.updatedAt) / 1000)
                  : 0;
                el.currentTime = syncState.currentTime + (syncState.isPlaying ? elapsed * rate : 0);
              }
              void el
                .play()
                .then(() => setNeedsInteraction(false))
                .catch(() => {});
            }}
            className="absolute inline-flex cursor-pointer items-center gap-2 rounded-full bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white shadow-lg hover:bg-[#1D4ED8]"
          >
            <Volume2 className="h-4 w-4" />
            Click to sync &amp; play live video
          </button>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-2 text-zinc-400">
          <span>
            {isCreator
              ? 'You control playback & speed for followers'
              : followPresenter
              ? 'Following live playback · Switch to Free View to play independently'
              : 'Free View · Full independent playback controls'}
          </span>
          {shouldFollowSync && Math.abs(syncedSpeed - 1) > 0.01 && (
            <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
              {syncedSpeed}x
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={() => onAskAtTimestamp(Math.floor(videoRef.current?.currentTime ?? 0))}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#2563EB] px-3 py-1 font-medium text-white hover:bg-[#1D4ED8]"
        >
          <HelpCircle className="h-3.5 w-3.5" /> Ask at current time
        </button>
      </div>
    </div>
  );
}
