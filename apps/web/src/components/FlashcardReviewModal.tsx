import { useEffect, useState } from 'react';
import { createEmptyCard, fsrs, Rating, type Card, type Grade, type RecordLog } from 'ts-fsrs';
import { BrainCircuit, Download, Plus, Trash2, X } from 'lucide-react';
import { deleteFlashcard, saveFlashcard, type FlashcardRecord } from '../lib/offline-db';
import RichMathText from './RichMathText';

interface FlashcardReviewModalProps {
  cards: FlashcardRecord[];
  onCardsChange: (next: FlashcardRecord[]) => void;
  onClose: () => void;
}

const scheduler = fsrs();

function formatInterval(due: Date, now: Date): string {
  const diffMs = Math.max(0, due.getTime() - now.getTime());
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return `${days}d`;
}

export default function FlashcardReviewModal({
  cards,
  onCardsChange,
  onClose,
}: FlashcardReviewModalProps) {
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [revealed, setRevealed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [frontInput, setFrontInput] = useState('');
  const [backInput, setBackInput] = useState('');

  useEffect(() => {
    setRevealed(false);
  }, [cards.length]);

  const dueCards = cards
    .filter((c) => c.dueAt <= nowTs)
    .sort((a, b) => a.dueAt - b.dueAt);
  const current = dueCards[0] ?? null;

  const parseCard = (rec: FlashcardRecord): Card => {
    try {
      const raw = JSON.parse(rec.cardJson);
      return {
        ...createEmptyCard(),
        ...raw,
        due: raw.due ? new Date(raw.due) : new Date(),
        last_review: raw.last_review ? new Date(raw.last_review) : undefined,
      };
    } catch {
      return createEmptyCard();
    }
  };

  const nowDate = new Date(nowTs);
  const preview: RecordLog | null = current ? scheduler.repeat(parseCard(current), nowDate) : null;

  const handleRate = async (grade: Grade) => {
    if (!current || !preview) return;
    const result = preview[grade];
    const updatedCard = result.card;
    const nextRecord: FlashcardRecord = {
      ...current,
      cardJson: JSON.stringify(updatedCard),
      dueAt: updatedCard.due.getTime(),
    };
    await saveFlashcard(nextRecord);
    onCardsChange(cards.map((c) => (c.id === nextRecord.id ? nextRecord : c)));
    setNowTs(Date.now());
    setRevealed(false);
  };

  const handleAddCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!frontInput.trim() || !backInput.trim()) return;
    const card = createEmptyCard();
    const rec: FlashcardRecord = {
      id: crypto.randomUUID(),
      roomId: 'personal',
      roomTitle: 'Personal Deck',
      front: frontInput.trim(),
      back: backInput.trim(),
      cardJson: JSON.stringify(card),
      dueAt: Date.now(),
      createdAt: Date.now(),
    };
    await saveFlashcard(rec);
    onCardsChange([rec, ...cards]);
    setFrontInput('');
    setBackInput('');
    setAdding(false);
  };

  const handleDelete = async (id: string) => {
    await deleteFlashcard(id);
    onCardsChange(cards.filter((c) => c.id !== id));
    setRevealed(false);
  };

  const handleExportAnkiCsv = () => {
    const escapeCsv = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const csv = cards
      .map((c) => `${escapeCsv(c.front)},${escapeCsv(c.back)},${escapeCsv(c.roomTitle)}`)
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'studytogether-flashcards-anki.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[min(90dvh,calc(var(--vvh,100dvh)-1.5rem))] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#E2DFD7] bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#E2DFD7] bg-[#F8F7F4] px-4 py-3">
          <div className="flex items-center gap-2">
            <BrainCircuit className="h-4 w-4 text-[#2563EB]" />
            <div>
              <h2 className="font-display text-sm font-bold text-[#18181B]">
                FSRS Spaced-Repetition Review
              </h2>
              <p className="text-[11px] text-[#52525B]">
                {dueCards.length} due now · {cards.length} total offline card(s)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <button
              onClick={() => setAdding((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-[#E2DFD7] bg-white px-2.5 py-1 font-medium hover:bg-[#F1EFEA]"
            >
              <Plus className="h-3.5 w-3.5" /> New
            </button>
            {cards.length > 0 && (
              <button
                onClick={handleExportAnkiCsv}
                title="Export deck as Anki-compatible CSV"
                className="inline-flex items-center gap-1 rounded-md border border-[#E2DFD7] bg-white px-2.5 py-1 font-medium hover:bg-[#F1EFEA]"
              >
                <Download className="h-3.5 w-3.5" /> Anki CSV
              </button>
            )}
            <button
              onClick={onClose}
              className="rounded-md p-1 text-[#52525B] hover:bg-[#E2DFD7]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {adding && (
            <form onSubmit={handleAddCard} className="mb-4 space-y-2 rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-3 text-xs">
              <p className="font-semibold text-[#18181B]">Create Flashcard</p>
              <textarea
                rows={2}
                required
                value={frontInput}
                onChange={(e) => setFrontInput(e.target.value)}
                placeholder="Front (Question / Concept — supports $LaTeX$ math)..."
                className="w-full rounded border border-[#E2DFD7] bg-white p-2 text-xs"
              />
              <textarea
                rows={2}
                required
                value={backInput}
                onChange={(e) => setBackInput(e.target.value)}
                placeholder="Back (Answer / Explanation)..."
                className="w-full rounded border border-[#E2DFD7] bg-white p-2 text-xs"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAdding(false)}
                  className="rounded border border-[#E2DFD7] bg-white px-3 py-1 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded bg-[#2563EB] px-3 py-1 font-semibold text-white hover:bg-[#1D4ED8]"
                >
                  Save Card
                </button>
              </div>
            </form>
          )}

          {current && preview ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-5">
                <div className="mb-2 flex items-center justify-between text-[11px] text-[#52525B]">
                  <span>{current.roomTitle}</span>
                  <button
                    onClick={() => void handleDelete(current.id)}
                    title="Delete card"
                    className="rounded p-1 text-[#71717A] hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="text-base font-semibold text-[#18181B]">
                  <RichMathText text={current.front} />
                </div>

                {revealed && (
                  <div className="mt-4 border-t border-[#E2DFD7] pt-4 text-sm text-[#18181B]">
                    <RichMathText text={current.back} />
                  </div>
                )}
              </div>

              {!revealed ? (
                <button
                  onClick={() => setRevealed(true)}
                  className="w-full rounded-lg bg-[#2563EB] py-2.5 text-sm font-semibold text-white hover:bg-[#1D4ED8]"
                >
                  Show Answer
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  {(
                    [
                      { grade: Rating.Again as Grade, label: 'Again', cls: 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100' },
                      { grade: Rating.Hard as Grade, label: 'Hard', cls: 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100' },
                      { grade: Rating.Good as Grade, label: 'Good', cls: 'border-blue-200 bg-[#EFF6FF] text-[#2563EB] hover:bg-blue-100' },
                      { grade: Rating.Easy as Grade, label: 'Easy', cls: 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.label}
                      onClick={() => void handleRate(item.grade)}
                      className={`rounded-lg border py-2 text-center font-semibold ${item.cls}`}
                    >
                      <span className="block">{item.label}</span>
                      <span className="text-[10px] font-normal opacity-80">
                        {formatInterval(preview[item.grade].card.due, nowDate)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[#E2DFD7] bg-[#F8F7F4] p-8 text-center">
              <p className="font-display text-base font-semibold text-[#18181B]">
                {cards.length === 0 ? 'No flashcards yet' : 'All caught up!'}
              </p>
              <p className="mt-1 text-xs text-[#52525B]">
                {cards.length === 0
                  ? 'Click "+ Card" on any Q&A question or My Notes inside a room, or add one above.'
                  : `You have reviewed all due cards across your ${cards.length} saved card(s).`}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
