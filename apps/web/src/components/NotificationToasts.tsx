import { CheckCircle2, HelpCircle, MessageSquare, Users, X } from 'lucide-react';
import { playSoundEffect, type SoundEffectKind } from '../lib/sound-fx';

export { playSoundEffect, type SoundEffectKind };

export interface RoomToast {
  id: string;
  kind: 'question' | 'reply_mine' | 'reply' | 'waiting' | 'info';
  title: string;
  body: string;
  actionTab?: 'qa' | 'participants';
  actionFilter?: 'unanswered' | 'supported' | 'mine';
  actionDocId?: string;
  actionPage?: number;
  actionType?: 'join_voice';
  actionLabel?: string;
  createdAt: number;
}

export function playNotificationChime(priority: 'normal' | 'high' | SoundEffectKind = 'normal') {
  if (priority === 'normal') {
    playSoundEffect('comment_new');
  } else if (priority === 'high') {
    playSoundEffect('mention_direct');
  } else {
    playSoundEffect(priority);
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

        const isActionable = Boolean(t.actionTab || t.actionDocId || t.actionType);
        const ctaText =
          t.actionLabel ??
          (t.actionDocId
            ? 'Click to open file →'
            : t.actionType === 'join_voice'
            ? 'Click to join Voice →'
            : t.actionTab
            ? `Click to open ${t.actionTab === 'qa' ? 'Comments' : 'Participants'} →`
            : null);

        return (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border p-3 shadow-lg transition ${accent}`}
          >
            <button
              type="button"
              onClick={() => onSelect(t)}
              className={`flex min-w-0 flex-1 items-start gap-2.5 text-left ${
                isActionable ? 'cursor-pointer' : 'cursor-default'
              }`}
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
                {ctaText && (
                  <span className="mt-1 inline-block text-[10px] font-semibold text-[#2563EB] dark:text-blue-400">
                    {ctaText}
                  </span>
                )}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              title="Dismiss notification"
              className="cursor-pointer rounded p-1 text-[#71717A] hover:bg-[#F1EFEA] hover:text-[#18181B] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
