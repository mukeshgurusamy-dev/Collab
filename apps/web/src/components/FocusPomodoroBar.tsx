import { useEffect, useState } from 'react';
import { Check, Pause, Play, Plus, RotateCcw, Trash2, Volume2, X } from 'lucide-react';
import { focusAudio, type FocusNoiseKind } from '../lib/focus-audio';

export interface SyncedTimerState {
  mode: 'focus' | 'break';
  running: boolean;
  remainingSec: number;
  durationSec: number;
  updatedAt: number;
}

interface GoalItem {
  id: string;
  text: string;
  done: boolean;
}

interface FocusPomodoroBarProps {
  roomId: string;
  canControl: boolean;
  timer: SyncedTimerState;
  displayRemainingSec: number;
  noise: FocusNoiseKind;
  onChangeNoise: (n: FocusNoiseKind) => void;
  onUpdateTimer: (next: Omit<SyncedTimerState, 'updatedAt'>) => void;
  onClose: () => void;
}

export function formatTimerClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export default function FocusPomodoroBar({
  roomId,
  canControl,
  timer,
  displayRemainingSec,
  noise,
  onChangeNoise,
  onUpdateTimer,
  onClose,
}: FocusPomodoroBarProps) {
  const storageKey = `st_goals_${roomId}`;
  const [goals, setGoals] = useState<GoalItem[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? (JSON.parse(raw) as GoalItem[]) : [];
    } catch {
      return [];
    }
  });
  const [goalInput, setGoalInput] = useState('');

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(goals));
    } catch {
      // ignore storage quota errors
    }
  }, [goals, storageKey]);

  const selectNoise = (next: FocusNoiseKind) => {
    focusAudio.start(next);
    onChangeNoise(next);
  };

  const addGoal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalInput.trim()) return;
    setGoals((prev) => [...prev, { id: crypto.randomUUID(), text: goalInput.trim(), done: false }]);
    setGoalInput('');
  };

  return (
    <>
      <div
        onClick={onClose}
        className="fixed inset-0 z-30 bg-black/35 md:hidden"
      />
      <div className="fixed inset-x-3 bottom-3 z-40 max-h-[82dvh] overflow-y-auto rounded-2xl border border-[#E2DFD7] bg-white p-3.5 text-xs shadow-2xl safe-pb-dock dark:border-zinc-700 dark:bg-[#1B1B20] dark:text-zinc-100 md:absolute md:inset-auto md:right-0 md:top-10 md:w-80 md:max-w-[92vw] md:rounded-xl md:pb-3.5">
      <div className="flex items-center justify-between border-b border-[#E2DFD7] pb-2 dark:border-zinc-800">
        <div>
          <p className="font-display text-sm font-bold text-[#18181B] dark:text-zinc-100">
            {timer.mode === 'focus' ? 'Shared Focus Block' : 'Shared Break'}
          </p>
          <p className="text-[11px] text-[#52525B] dark:text-zinc-400">Body-doubling rhythm — camera never required</p>
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-[#71717A] hover:bg-[#F1EFEA] hover:text-[#18181B] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Timer Display & Controls */}
      <div className="my-3 rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-3 text-center dark:border-zinc-800 dark:bg-zinc-900">
        <div className="font-mono-code text-3xl font-bold tracking-tight text-[#18181B] dark:text-zinc-100">
          {formatTimerClock(displayRemainingSec)}
        </div>
        {canControl ? (
          <>
            <div className="mt-2.5 flex items-center justify-center gap-2">
              <button
                onClick={() =>
                  onUpdateTimer({
                    mode: timer.mode,
                    running: !timer.running,
                    remainingSec: displayRemainingSec > 0 ? displayRemainingSec : timer.durationSec,
                    durationSec: timer.durationSec,
                  })
                }
                className="inline-flex items-center gap-1 rounded-md bg-[#2563EB] px-3 py-1 font-semibold text-white hover:bg-[#1D4ED8]"
              >
                {timer.running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {timer.running ? 'Pause' : 'Start'}
              </button>
              <button
                onClick={() =>
                  onUpdateTimer({
                    mode: timer.mode,
                    running: false,
                    remainingSec: timer.durationSec,
                    durationSec: timer.durationSec,
                  })
                }
                className="inline-flex items-center gap-1 rounded-md border border-[#E2DFD7] bg-white px-2.5 py-1 font-medium text-[#52525B] hover:text-[#18181B] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
              >
                <RotateCcw className="h-3 w-3" /> Reset
              </button>
            </div>
            <div className="mt-2 flex items-center justify-center gap-1.5 text-[11px]">
              <button
                onClick={() =>
                  onUpdateTimer({ mode: 'focus', running: false, remainingSec: 25 * 60, durationSec: 25 * 60 })
                }
                className="rounded border border-[#E2DFD7] bg-white px-2 py-0.5 hover:bg-[#EFF6FF] dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
              >
                25m Focus
              </button>
              <button
                onClick={() =>
                  onUpdateTimer({ mode: 'focus', running: false, remainingSec: 50 * 60, durationSec: 50 * 60 })
                }
                className="rounded border border-[#E2DFD7] bg-white px-2 py-0.5 hover:bg-[#EFF6FF] dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
              >
                50m Deep
              </button>
              <button
                onClick={() =>
                  onUpdateTimer({ mode: 'break', running: false, remainingSec: 5 * 60, durationSec: 5 * 60 })
                }
                className="rounded border border-[#E2DFD7] bg-white px-2 py-0.5 hover:bg-[#F0FDF4] dark:border-zinc-700 dark:bg-zinc-800 dark:hover:bg-zinc-700"
              >
                5m Break
              </button>
            </div>
          </>
        ) : (
          <p className="mt-1.5 text-[11px] text-[#52525B] dark:text-zinc-400">
            {timer.running ? 'Synced live with room' : 'Paused — ready when host starts'}
          </p>
        )}
      </div>

      {/* 0-KB Web Audio Focus Soundscape */}
      <div className="mb-3">
        <p className="mb-1.5 flex items-center gap-1 font-semibold text-[#18181B] dark:text-zinc-100">
          <Volume2 className="h-3.5 w-3.5 text-[#2563EB]" /> Focus Noise (Private to you)
        </p>
        <div className="grid grid-cols-4 gap-1">
          {(['off', 'brown', 'pink', 'rain'] as FocusNoiseKind[]).map((k) => (
            <button
              key={k}
              onClick={() => selectNoise(k)}
              className={`rounded-md border py-1 text-[11px] font-medium capitalize ${
                noise === k
                  ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB] dark:bg-blue-950/50 dark:text-blue-300'
                  : 'border-[#E2DFD7] bg-white text-[#52525B] hover:bg-[#F1EFEA] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
              }`}
            >
              {k}
            </button>
          ))}
        </div>
      </div>

      {/* Personal Session Goals */}
      <div>
        <p className="mb-1.5 font-semibold text-[#18181B] dark:text-zinc-100">
          My Session Goals ({goals.filter((g) => g.done).length}/{goals.length})
        </p>
        <form onSubmit={addGoal} className="mb-2 flex gap-1">
          <input
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value)}
            placeholder="e.g. Finish Ch. 4 exercises..."
            className="flex-1 rounded border border-[#E2DFD7] px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          <button
            type="submit"
            className="inline-flex items-center rounded bg-[#18181B] px-2 py-1 text-white hover:bg-zinc-800 dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </form>
        {goals.length > 0 && (
          <div className="max-h-28 space-y-1 overflow-y-auto">
            {goals.map((g) => (
              <div
                key={g.id}
                className="flex items-center justify-between gap-1.5 rounded border border-[#E2DFD7] bg-[#F8F7F4] px-2 py-1 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <button
                  onClick={() =>
                    setGoals((prev) =>
                      prev.map((x) => (x.id === g.id ? { ...x, done: !x.done } : x))
                    )
                  }
                  className={`flex flex-1 items-center gap-1.5 text-left ${
                    g.done ? 'line-through text-[#71717A] dark:text-zinc-500' : 'text-[#18181B] dark:text-zinc-100'
                  }`}
                >
                  <span
                    className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                      g.done ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-zinc-400 bg-white dark:border-zinc-600 dark:bg-zinc-800'
                    }`}
                  >
                    {g.done && <Check className="h-2.5 w-2.5" />}
                  </span>
                  <span className="truncate">{g.text}</span>
                </button>
                <button
                  onClick={() => setGoals((prev) => prev.filter((x) => x.id !== g.id))}
                  className="text-[#71717A] hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      </div>
    </>
  );
}
