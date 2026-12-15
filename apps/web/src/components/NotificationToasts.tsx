import { CheckCircle2, HelpCircle, MessageSquare, Users, X } from 'lucide-react';

export interface RoomToast {
  id: string;
  kind: 'question' | 'reply_mine' | 'reply' | 'waiting' | 'info';
  title: string;
  body: string;
  actionTab?: 'qa' | 'participants';
  createdAt: number;
}

let sharedAudioCtx: AudioContext | null = null;

export function playNotificationChime(priority: 'normal' | 'high' = 'normal') {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    const now = sharedAudioCtx.currentTime;
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();

    osc.type = 'sine';
    if (priority === 'high') {
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.setValueAtTime(880, now + 0.08); // A5
    } else {
      osc.frequency.setValueAtTime(523.25, now); // C5
      osc.frequency.setValueAtTime(659.25, now + 0.07); // E5
    }

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.045, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  } catch {
    // Ignore autoplay-blocked audio
  }
}

interface NotificationToastsProps {
  toasts: RoomToast[];
  onDismiss: (id: string) => void;
  onSelect: (toast: RoomToast) => void;
}

export default function NotificationToasts({
  toasts,
  onDismiss,
  onSelect,
}: NotificationToastsProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-3 top-24 z-50 flex w-[calc(100vw-1.5rem)] max-w-sm flex-col gap-2 sm:right-5"
    >
      {toasts.map((t) => {
        const accent =
          t.kind === 'reply_mine'
            ? 'border-emerald-200 bg-white ring-1 ring-emerald-500/15 dark:border-emerald-800 dark:bg-[#1B1B20]'
            : t.kind === 'question'
            ? 'border-blue-200 bg-white ring-1 ring-[#2563EB]/15 dark:border-blue-800 dark:bg-[#1B1B20]'
            : t.kind === 'waiting'
            ? 'border-amber-200 bg-white ring-1 ring-amber-500/15 dark:border-amber-800 dark:bg-[#1B1B20]'
            : 'border-[#E2DFD7] bg-white dark:border-zinc-700 dark:bg-[#1B1B20]';

        const iconWrap =
          t.kind === 'reply_mine'
            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
            : t.kind === 'question'
            ? 'bg-[#EFF6FF] text-[#2563EB] dark:bg-blue-950/60 dark:text-blue-300'
            : t.kind === 'waiting'
            ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
            : 'bg-[#F8F7F4] text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300';

        return (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border p-3 shadow-lg transition ${accent}`}
          >
            <button
              onClick={() => onSelect(t)}
              className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
            >
              <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${iconWrap}`}>
                {t.kind === 'reply_mine' ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : t.kind === 'question' ? (
                  <HelpCircle className="h-4 w-4" />
                ) : t.kind === 'waiting' ? (
                  <Users className="h-4 w-4" />
                ) : (
                  <MessageSquare className="h-4 w-4" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-[#18181B] dark:text-zinc-100">{t.title}</p>
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[#52525B] dark:text-zinc-300">
                  {t.body}
                </p>
                {t.actionTab && (
                  <span className="mt-1 inline-block text-[10px] font-semibold text-[#2563EB] dark:text-blue-400">
                    Click to open {t.actionTab === 'qa' ? 'Comments' : 'Participants'} →
                  </span>
                )}
              </div>
            </button>
            <button
              onClick={() => onDismiss(t.id)}
              title="Dismiss notification"
              className="rounded p-1 text-[#71717A] hover:bg-[#F1EFEA] hover:text-[#18181B] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
