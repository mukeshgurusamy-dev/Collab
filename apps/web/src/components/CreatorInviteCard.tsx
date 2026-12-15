import { useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Lock,
  Share2,
  Sparkles,
  X,
} from 'lucide-react';

interface CreatorInviteCardProps {
  roomId: string;
  roomTitle?: string;
  passcode: string;
  onPasscodeGenerated?: (passcode: string) => void;
  variant?: 'popover' | 'panel';
  onClose?: () => void;
}

export default function CreatorInviteCard({
  roomId,
  roomTitle,
  passcode,
  onPasscodeGenerated,
  variant = 'panel',
  onClose,
}: CreatorInviteCardProps) {
  const joinUrl = `${window.location.origin}/join/${roomId}`;
  const [showPasscode, setShowPasscode] = useState(true);
  const [copied, setCopied] = useState<'link' | 'pass' | 'all' | null>(null);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleCopy = async (text: string, which: 'link' | 'pass' | 'all') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      window.setTimeout(() => {
        setCopied((curr) => (curr === which ? null : curr));
      }, 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleGenerateForLegacyRoom = async () => {
    if (generating) return;
    setGenerating(true);
    setGenError(null);
    try {
      const res = await fetch(`/api/rooms/${roomId}/passcode`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        setGenError('Could not load class password.');
        return;
      }
      const data = (await res.json()) as { passcode?: string };
      if (data.passcode) {
        onPasscodeGenerated?.(data.passcode);
      }
    } catch {
      setGenError('Network error while generating password.');
    } finally {
      setGenerating(false);
    }
  };

  const fullInviteText = passcode
    ? `Join "${roomTitle || 'StudyTogether Classroom'}" on StudyTogether\nLink: ${joinUrl}\nPassword: ${passcode}`
    : `Join "${roomTitle || 'StudyTogether Classroom'}" on StudyTogether\nLink: ${joinUrl}`;

  const handleNativeShare = async () => {
    try {
      await navigator.share({
        title: roomTitle || 'StudyTogether Classroom',
        text: fullInviteText,
        url: joinUrl,
      });
    } catch {
      // User dismissed share sheet
    }
  };

  const containerClass =
    variant === 'popover'
      ? 'fixed inset-x-3 bottom-3 z-50 max-h-[84dvh] overflow-y-auto rounded-2xl border border-[#E2DFD7] bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#1B1B20] dark:text-zinc-100 md:absolute md:inset-auto md:right-0 md:top-10 md:w-80'
      : 'overflow-hidden rounded-xl border border-[#E2DFD7] bg-white shadow-xs dark:border-zinc-800 dark:bg-[#1B1B20] dark:text-zinc-100';

  return (
    <>
      {variant === 'popover' && onClose && (
        <div
          onClick={onClose}
          className="fixed inset-0 z-40 bg-black/35 md:hidden"
        />
      )}
      <div className={containerClass}>
      {/* Stylish Studio Ink Header */}
      <div className="flex items-center justify-between bg-gradient-to-r from-[#18181B] via-[#1E293B] to-[#1D4ED8] px-3.5 py-2.5 text-white">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/15 backdrop-blur-xs">
            <KeyRound className="h-3.5 w-3.5 text-blue-200" />
          </span>
          <div className="min-w-0">
            <p className="font-display text-xs font-semibold leading-tight">Class Access</p>
            <p className="truncate text-[10px] text-blue-100/80">
              {roomTitle ? roomTitle : `Room ${roomId.slice(0, 8)}`}
            </p>
          </div>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            title="Close"
            className="cursor-pointer rounded-md p-1 text-white/75 hover:bg-white/15 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Body */}
      <div className="space-y-2.5 bg-[#F8F7F4]/60 p-3 text-xs">
        {/* Class Link */}
        <div className="rounded-lg border border-[#E2DFD7] bg-white p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#71717A]">
              <Link2 className="h-3 w-3 text-[#2563EB]" />
              Class Join Link
            </span>
            <button
              type="button"
              onClick={() => void handleCopy(joinUrl, 'link')}
              className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                copied === 'link'
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-[#F1EFEA] text-[#18181B] hover:bg-[#E2DFD7]'
              }`}
            >
              {copied === 'link' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copied === 'link' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="font-mono-code select-all truncate rounded bg-[#F8F7F4] px-2 py-1 text-[11px] text-[#18181B]">
            {joinUrl}
          </p>
        </div>

        {/* Fixed Read-Only Room Password */}
        <div className="rounded-lg border border-[#E2DFD7] bg-white p-2.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#71717A]">
              <Lock className="h-3 w-3 text-[#2563EB]" />
              Room Password
            </span>
            {passcode && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowPasscode((v) => !v)}
                  title={showPasscode ? 'Hide password' : 'Show password'}
                  className="cursor-pointer rounded p-1 text-[#71717A] hover:bg-[#F1EFEA] hover:text-[#18181B]"
                >
                  {showPasscode ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopy(passcode, 'pass')}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                    copied === 'pass'
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-[#F1EFEA] text-[#18181B] hover:bg-[#E2DFD7]'
                  }`}
                >
                  {copied === 'pass' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copied === 'pass' ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>

          {passcode ? (
            <div className="flex items-center justify-between rounded border border-[#2563EB]/15 bg-[#EFF6FF]/70 px-2.5 py-1.5">
              <span className="font-mono-code select-all text-sm font-bold tracking-[0.26em] text-[#18181B]">
                {showPasscode ? passcode : '••••••'}
              </span>
              <span className="rounded border border-[#2563EB]/20 bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#2563EB]">
                Fixed · Case-sensitive
              </span>
            </div>
          ) : (
            <div className="space-y-1.5">
              <button
                type="button"
                disabled={generating}
                onClick={() => void handleGenerateForLegacyRoom()}
                className="w-full cursor-pointer rounded-md border border-[#2563EB]/30 bg-[#EFF6FF] px-2.5 py-1.5 text-[11px] font-semibold text-[#2563EB] hover:bg-blue-100 disabled:opacity-50"
              >
                {generating ? 'Issuing class password…' : 'Issue server password for this room'}
              </button>
              {genError && <p className="text-[10px] text-[#B91C1C]">{genError}</p>}
            </div>
          )}
        </div>

        {/* One-Click Share & Copy Full Invite */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopy(fullInviteText, 'all')}
            className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              copied === 'all'
                ? 'bg-emerald-600 text-white'
                : 'bg-[#2563EB] text-white hover:bg-[#1D4ED8]'
            }`}
          >
            {copied === 'all' ? (
              <>
                <Check className="h-3.5 w-3.5" /> Copied Invite!
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" /> Copy Full Invite
              </>
            )}
          </button>
          {canNativeShare && (
            <button
              type="button"
              onClick={() => void handleNativeShare()}
              title="Share link & password"
              className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-[#E2DFD7] bg-white px-2.5 py-2 text-[#18181B] hover:bg-[#F1EFEA]"
            >
              <Share2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
      </div>
    </>
  );
}
