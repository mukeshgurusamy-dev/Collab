import { useEffect, useRef, useState } from 'react';
import { HelpCircle, Volume2 } from 'lucide-react';

interface VideoSurfaceProps {
  url: string;
  isCreator: boolean;
  followPresenter?: boolean;
  syncState?: { isPlaying: boolean; currentTime: number };
  onSyncChange: (isPlaying: boolean, currentTime: number) => void;
  onAskAtTimestamp: (seconds: number) => void;
}

export default function VideoSurface({
  url,
  isCreator,
  followPresenter = true,
  syncState,
  onSyncChange,
  onAskAtTimestamp,
}: VideoSurfaceProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [needsInteraction, setNeedsInteraction] = useState(false);

  // In Free View (unfollow mode), editors & students have full independent video controls.
  // In Follow Live mode, non-creators sync to the presenter's playback.
  const canControlLocally = isCreator || !followPresenter;
  const shouldFollowSync = !isCreator && followPresenter;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !shouldFollowSync || !syncState) return;
    if (Math.abs(el.currentTime - syncState.currentTime) > 0.75) {
      el.currentTime = syncState.currentTime;
    }
    if (syncState.isPlaying && el.paused) {
      el.play()
        .then(() => setNeedsInteraction(false))
        .catch(() => setNeedsInteraction(true));
    } else if (!syncState.isPlaying && !el.paused) {
      el.pause();
      setNeedsInteraction(false);
    }
  }, [syncState, shouldFollowSync]);

  // Clear any autoplay overlay immediately if the user switches to Free View
  useEffect(() => {
    if (canControlLocally) setNeedsInteraction(false);
  }, [canControlLocally]);

  return (
    <div className="relative flex h-full flex-col justify-between bg-[#18181B] p-3 text-white">
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        <video
          ref={videoRef}
          src={url}
          controls={canControlLocally}
          playsInline
          onPlay={(e) => isCreator && onSyncChange(true, e.currentTarget.currentTime)}
          onPause={(e) => isCreator && onSyncChange(false, e.currentTarget.currentTime)}
          onSeeked={(e) =>
            isCreator && onSyncChange(!e.currentTarget.paused, e.currentTarget.currentTime)
          }
          className="max-h-full w-full rounded bg-black object-contain"
        />

        {needsInteraction && shouldFollowSync && (
          <button
            type="button"
            onClick={() => {
              const el = videoRef.current;
              if (!el) return;
              if (syncState) el.currentTime = syncState.currentTime;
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
        <span className="text-zinc-400">
          {isCreator
            ? 'You control playback for followers'
            : followPresenter
            ? 'Following live playback · Switch to Free View to play independently'
            : 'Free View · Full independent playback controls'}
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
