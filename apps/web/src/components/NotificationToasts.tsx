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
let audioUnlockWired = false;

function ensureAudioContext(): AudioContext | null {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

// Unlock Web Audio on the user's very first tap/click/keypress so incoming WebSocket
// notifications always play cleanly instead of being silently blocked by browser autoplay policy.
if (typeof window !== 'undefined' && !audioUnlockWired) {
  audioUnlockWired = true;
  const unlock = () => {
    try {
      const ctx = ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    } catch {
      // ignore
    }
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

function scheduleBellNote(
  ctx: AudioContext,
  freq: number,
  startAt: number,
  duration: number,
  peakGain: number
) {
  // Fundamental sine + gentle 2x harmonic triangle = warm Apple/Slack-style glass bell
  const oscMain = ctx.createOscillator();
  const oscHarm = ctx.createOscillator();
  const gain = ctx.createGain();

  oscMain.type = 'sine';
  oscMain.frequency.setValueAtTime(freq, startAt);

  oscHarm.type = 'triangle';
  oscHarm.frequency.setValueAtTime(freq * 2, startAt);

  const harmGain = ctx.createGain();
  harmGain.gain.setValueAtTime(0.18, startAt);

  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peakGain, startAt + 0.014);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

  oscMain.connect(gain);
  oscHarm.connect(harmGain);
  harmGain.connect(gain);
  gain.connect(ctx.destination);

  oscMain.start(startAt);
  oscHarm.start(startAt);
  oscMain.stop(startAt + duration + 0.02);
  oscHarm.stop(startAt + duration + 0.02);
}

export function playNotificationChime(priority: 'normal' | 'high' = 'normal') {
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const trigger = () => {
      const now = ctx.currentTime + 0.01;
      if (priority === 'high') {
        // High priority (@mention, reply to you, student waiting): crisp rising E5 -> G#5 -> B5 glass chime
        scheduleBellNote(ctx, 659.25, now, 0.22, 0.24);
        scheduleBellNote(ctx, 830.61, now + 0.075, 0.24, 0.24);
        scheduleBellNote(ctx, 987.77, now + 0.15, 0.34, 0.26);
      } else {
        // Normal (new comment, file added, poll): clean warm C5 -> G5 two-tone bell
        scheduleBellNote(ctx, 523.25, now, 0.22, 0.22);
        scheduleBellNote(ctx, 783.99, now + 0.08, 0.3, 0.22);
      }
    };

    if (ctx.state === 'suspended') {
      void ctx.resume().then(trigger).catch(() => {});
    } else {
      trigger();
    }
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
