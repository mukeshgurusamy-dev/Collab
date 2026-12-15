import { useState } from 'react';
import { BarChart3, CheckCircle2, Eye, Plus, X } from 'lucide-react';

export interface ConceptPollItem {
  id: string;
  question: string;
  options: string[];
  counts: number[];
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

  const activePolls = polls.filter((p) => !p.closed);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanOpts = options.map((o) => o.trim()).filter(Boolean);
    if (!question.trim() || cleanOpts.length < 2) return;
    onCreatePoll(question.trim(), cleanOpts);
    setQuestion('');
    setOptions(['', '', '']);
    setCreating(false);
  };

  if (activePolls.length === 0 && !canManage) return null;

  return (
    <div className="mb-2.5 space-y-2 border-b border-[#E2DFD7] pb-2.5 dark:border-zinc-800">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#18181B] dark:text-zinc-100">
          <BarChart3 className="h-3.5 w-3.5 text-[#2563EB]" /> Concept Check (Anonymous)
        </span>
        {canManage && !creating && (
          <button
            onClick={() => setCreating(true)}
            className="inline-flex items-center gap-0.5 rounded border border-[#E2DFD7] bg-white px-2 py-0.5 text-[11px] font-medium text-[#2563EB] hover:bg-[#EFF6FF] dark:border-zinc-700 dark:bg-zinc-900 dark:text-blue-400 dark:hover:bg-zinc-800"
          >
            <Plus className="h-3 w-3" /> Quick Poll
          </button>
        )}
      </div>

      {creating && (
        <form onSubmit={handleSubmit} className="space-y-1.5 rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-2.5 text-xs dark:border-zinc-800 dark:bg-[#1B1B20]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#18181B] dark:text-zinc-100">New Peer-Instruction Poll</span>
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="text-[#71717A] hover:text-[#18181B] dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            required
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Concept check question..."
            className="w-full rounded border border-[#E2DFD7] bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          {options.map((opt, idx) => (
            <input
              key={idx}
              value={opt}
              onChange={(e) =>
                setOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
              }
              placeholder={`Option ${String.fromCharCode(65 + idx)}${idx < 2 ? ' *' : ' (optional)'}`}
              className="w-full rounded border border-[#E2DFD7] bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          ))}
          <div className="flex items-center justify-between pt-1">
            {options.length < 5 && (
              <button
                type="button"
                onClick={() => setOptions((p) => [...p, ''])}
                className="text-[11px] font-medium text-[#2563EB] hover:underline dark:text-blue-400"
              >
                + Add option
              </button>
            )}
            <button
              type="submit"
              className="ml-auto rounded bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8]"
            >
              Launch Poll
            </button>
          </div>
        </form>
      )}

      {activePolls.map((poll) => {
        const showBars = poll.revealed || poll.myVote !== null || canManage;
        return (
          <div
            key={poll.id}
            className="rounded-lg border border-blue-200 bg-[#EFF6FF]/45 p-2.5 text-xs dark:border-blue-900/60 dark:bg-blue-950/30"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-semibold text-[#18181B] dark:text-zinc-100">{poll.question}</p>
              {canManage && (
                <button
                  onClick={() => onClosePoll(poll.id)}
                  title="Close poll"
                  className="shrink-0 rounded p-0.5 text-[#71717A] hover:bg-white hover:text-[#18181B] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="mt-2 space-y-1.5">
              {poll.options.map((opt, idx) => {
                const count = poll.counts[idx] ?? 0;
                const pct = poll.totalVotes > 0 ? Math.round((count / poll.totalVotes) * 100) : 0;
                const isMine = poll.myVote === idx;
                const isCorrect = poll.revealed && poll.correctIndex === idx;

                return (
                  <div key={idx} className="space-y-0.5">
                    <button
                      onClick={() => onVote(poll.id, idx)}
                      className={`relative flex w-full items-center justify-between overflow-hidden rounded border px-2 py-1 text-left text-[11px] transition ${
                        isCorrect
                          ? 'border-emerald-500 bg-emerald-50 font-semibold text-emerald-950 dark:bg-emerald-950/60 dark:text-emerald-200'
                          : isMine
                          ? 'border-[#2563EB] bg-white font-semibold text-[#2563EB] dark:bg-zinc-900 dark:text-blue-300'
                          : 'border-[#E2DFD7] bg-white text-[#18181B] hover:border-[#2563EB]/50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                      }`}
                    >
                      {showBars && (
                        <span
                          className={`pointer-events-none absolute inset-y-0 left-0 ${
                            isCorrect ? 'bg-emerald-200/60 dark:bg-emerald-700/35' : 'bg-blue-100/70 dark:bg-blue-700/30'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      )}
                      <span className="relative z-10 flex items-center gap-1.5">
                        <span className="font-bold">{String.fromCharCode(65 + idx)}.</span>
                        <span>{opt}</span>
                        {isCorrect && <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />}
                      </span>
                      {showBars && (
                        <span className="relative z-10 shrink-0 text-[10px] font-semibold text-[#52525B] dark:text-zinc-300">
                          {pct}% ({count})
                        </span>
                      )}
                    </button>
                    {canManage && !poll.revealed && (
                      <button
                        onClick={() => onReveal(poll.id, idx)}
                        className="ml-1 text-[10px] text-[#52525B] hover:text-emerald-700 hover:underline dark:text-zinc-400 dark:hover:text-emerald-300"
                      >
                        Reveal &amp; mark {String.fromCharCode(65 + idx)} correct
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="mt-2 flex items-center justify-between text-[10px] text-[#52525B] dark:text-zinc-400">
              <span>
                {poll.totalVotes} vote(s) · {poll.myVote !== null ? 'Click another to re-vote' : 'Vote to see results'}
              </span>
              {canManage && !poll.revealed && (
                <button
                  onClick={() => onReveal(poll.id, null)}
                  className="inline-flex items-center gap-1 font-semibold text-[#2563EB] hover:underline dark:text-blue-400"
                >
                  <Eye className="h-3 w-3" /> Reveal bars
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
