import { useState } from 'react';
import { BarChart3, Check, CheckCircle2, ChevronDown, ChevronUp, Plus, Users, X } from 'lucide-react';

export interface ConceptPollItem {
  id: string;
  question: string;
  options: string[];
  counts: number[];
  votersByOption?: string[][];
  totalVotes: number;
  myVote: number | null;
  revealed: boolean;
  correctIndex: number | null;
  closed: boolean;
  createdAt: number;
}

interface ConceptPollPanelProps {
  polls: ConceptPollItem[];
  canManage: boolean;
  onCreatePoll: (question: string, options: string[]) => void;
  onVote: (pollId: string, optionIndex: number) => void;
  onReveal: (pollId: string, correctIndex: number | null) => void;
  onClosePoll: (pollId: string) => void;
}

export default function ConceptPollPanel({
  polls,
  canManage,
  onCreatePoll,
  onVote,
  onReveal,
  onClosePoll,
}: ConceptPollPanelProps) {
  const [creating, setCreating] = useState(false);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '', '']);
  const [expandedVotesId, setExpandedVotesId] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);

  const activePolls = polls.filter((p) => !p.closed);
  const closedPolls = polls.filter((p) => p.closed);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanOpts = options.map((o) => o.trim()).filter(Boolean);
    if (!question.trim() || cleanOpts.length < 2) return;
    onCreatePoll(question.trim(), cleanOpts);
    setQuestion('');
    setOptions(['', '', '']);
    setCreating(false);
  };

  if (polls.length === 0 && !canManage) return null;

  const renderPollCard = (poll: ConceptPollItem) => {
    const isVotesOpen = expandedVotesId === poll.id;

    return (
      <div
        key={poll.id}
        className={`rounded-xl border p-3 text-xs transition ${
          poll.closed
            ? 'border-[#E2DFD7] bg-[#F8F7F4]/80 opacity-85 dark:border-zinc-800 dark:bg-zinc-900/50'
            : 'border-emerald-200/90 bg-white shadow-2xs dark:border-emerald-900/60 dark:bg-[#18181D]'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                  poll.closed
                    ? 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                    : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                }`}
              >
                {poll.closed ? 'Closed Poll' : 'Live Poll'}
              </span>
              <span className="text-[10px] text-[#71717A] dark:text-zinc-400">
                {poll.closed ? 'Voting ended' : 'Select one · Tap again to undo'}
              </span>
            </div>
            <p className="mt-1 text-[13px] font-semibold leading-snug text-[#18181B] dark:text-zinc-100">
              {poll.question}
            </p>
          </div>
          {canManage && !poll.closed && (
            <button
              type="button"
              onClick={() => onClosePoll(poll.id)}
              title="End poll"
              className="shrink-0 cursor-pointer rounded-md border border-[#E2DFD7] px-2 py-0.5 text-[10px] font-semibold text-[#52525B] hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-rose-800 dark:hover:bg-rose-950/50 dark:hover:text-rose-300"
            >
              End poll
            </button>
          )}
        </div>

        {/* WhatsApp-style interactive option bars (always visible & live-updating!) */}
        <div className="mt-2.5 space-y-2">
          {poll.options.map((opt, idx) => {
            const count = poll.counts[idx] ?? 0;
            const pct = poll.totalVotes > 0 ? Math.round((count / poll.totalVotes) * 100) : 0;
            const isMine = poll.myVote === idx;
            const isCorrect = poll.revealed && poll.correctIndex === idx;

            return (
              <div key={idx} className="space-y-1">
                <button
                  type="button"
                  disabled={poll.closed}
                  onClick={() => onVote(poll.id, idx)}
                  className={`group flex w-full cursor-pointer flex-col gap-1.5 rounded-lg border px-2.5 py-2 text-left transition disabled:cursor-default ${
                    isCorrect
                      ? 'border-emerald-500 bg-emerald-50/70 dark:border-emerald-600 dark:bg-emerald-950/40'
                      : isMine
                      ? 'border-emerald-500/80 bg-emerald-50/40 dark:border-emerald-500/60 dark:bg-emerald-950/25'
                      : 'border-[#E2DFD7] bg-[#F8F7F4]/60 hover:border-emerald-400/60 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-emerald-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition ${
                          isMine
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-zinc-400 bg-white dark:border-zinc-600 dark:bg-zinc-900'
                        }`}
                      >
                        {isMine && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                      </span>
                      <span className="truncate font-medium text-[#18181B] dark:text-zinc-100">
                        {opt}
                      </span>
                      {isCorrect && (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      )}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] font-semibold text-[#52525B] dark:text-zinc-300">
                      {count} {poll.totalVotes > 0 ? `(${pct}%)` : ''}
                    </span>
                  </div>

                  {/* Smooth animated WhatsApp-style progress track */}
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        isCorrect || isMine
                          ? 'bg-emerald-500'
                          : 'bg-[#2563EB]/75 dark:bg-blue-500/75'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </button>

                {canManage && !poll.revealed && !poll.closed && (
                  <button
                    type="button"
                    onClick={() => onReveal(poll.id, idx)}
                    className="ml-1 cursor-pointer text-[10px] text-[#71717A] hover:text-emerald-700 hover:underline dark:text-zinc-400 dark:hover:text-emerald-300"
                  >
                    Mark as correct answer
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Footer: total votes + WhatsApp-style "View votes" toggle */}
        <div className="mt-2.5 flex items-center justify-between border-t border-[#E2DFD7]/80 pt-2 text-[11px] dark:border-zinc-800">
          <span className="text-[#52525B] dark:text-zinc-400">
            {poll.totalVotes} {poll.totalVotes === 1 ? 'vote' : 'votes'}
          </span>
          <button
            type="button"
            onClick={() => setExpandedVotesId(isVotesOpen ? null : poll.id)}
            className="inline-flex cursor-pointer items-center gap-1 font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
          >
            <Users className="h-3 w-3" />
            {isVotesOpen ? 'Hide votes' : 'View votes'}
          </button>
        </div>

        {/* Expandable "View votes" voter list */}
        {isVotesOpen && (
          <div className="mt-2 space-y-1.5 rounded-lg bg-[#F8F7F4] p-2 text-[11px] dark:bg-zinc-900">
            {poll.options.map((opt, idx) => {
              const voters = poll.votersByOption?.[idx] ?? [];
              return (
                <div key={idx} className="space-y-0.5">
                  <div className="flex items-center justify-between font-semibold text-[#18181B] dark:text-zinc-200">
                    <span className="truncate">{opt}</span>
                    <span className="text-[10px] text-[#71717A] dark:text-zinc-400">
                      {voters.length}
                    </span>
                  </div>
                  <p className="text-[10px] text-[#52525B] dark:text-zinc-400">
                    {voters.length > 0 ? voters.join(', ') : 'No votes yet'}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="mb-2.5 space-y-2 border-b border-[#E2DFD7] pb-2.5 dark:border-zinc-800">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#18181B] dark:text-zinc-100">
          <BarChart3 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> Room Polls
        </span>
        {canManage && !creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="inline-flex cursor-pointer items-center gap-0.5 rounded-md border border-[#E2DFD7] bg-white px-2 py-0.5 text-[11px] font-medium text-[#2563EB] hover:bg-[#EFF6FF] dark:border-zinc-700 dark:bg-zinc-900 dark:text-blue-400 dark:hover:bg-zinc-800"
          >
            <Plus className="h-3 w-3" /> New Poll
          </button>
        )}
      </div>

      {creating && (
        <form
          onSubmit={handleSubmit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setCreating(false);
            }
          }}
          className="space-y-1.5 rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-2.5 text-xs dark:border-zinc-800 dark:bg-[#1B1B20]"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#18181B] dark:text-zinc-100">Create Poll</span>
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="cursor-pointer text-[#71717A] hover:text-[#18181B] dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            required
            autoFocus
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask a question..."
            className="w-full rounded-md border border-[#E2DFD7] bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          {options.map((opt, idx) => (
            <input
              key={idx}
              required={idx < 2}
              value={opt}
              onChange={(e) =>
                setOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
              }
              placeholder={`Option ${idx + 1}${idx < 2 ? ' *' : ' (optional)'}`}
              className="w-full rounded-md border border-[#E2DFD7] bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          ))}
          <div className="flex items-center justify-between pt-1">
            {options.length < 6 && (
              <button
                type="button"
                onClick={() => setOptions((p) => [...p, ''])}
                className="cursor-pointer text-[11px] font-medium text-[#2563EB] hover:underline dark:text-blue-400"
              >
                + Add option
              </button>
            )}
            <button
              type="submit"
              disabled={!question.trim() || options.filter((o) => o.trim().length > 0).length < 2}
              className="ml-auto cursor-pointer rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-45"
            >
              Launch Poll
            </button>
          </div>
        </form>
      )}

      {activePolls.map(renderPollCard)}

      {closedPolls.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setShowClosed((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[#71717A] hover:text-[#18181B] dark:text-zinc-400 dark:hover:text-zinc-200"
          >
            {showClosed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {closedPolls.length} closed {closedPolls.length === 1 ? 'poll' : 'polls'}
          </button>
          {showClosed && <div className="mt-2 space-y-2">{closedPolls.map(renderPollCard)}</div>}
        </div>
      )}
    </div>
  );
}
