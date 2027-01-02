import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CheckCircle2, Eraser, HelpCircle, Highlighter, MousePointer2, PenTool, Square, StickyNote, Type, Undo2 } from 'lucide-react';
import AnnotationCanvas from '../engine/AnnotationCanvas';
import { BrandLogo } from '../components/BrandLogo';
import { useRoomStore } from '../store/useRoomStore';

export default function DemoRoomPage() {
  const store = useRoomStore();
  useEffect(() => {
    useRoomStore.getState().resetRoomState();
    return () => {
      useRoomStore.getState().resetRoomState();
    };
  }, []);
  const [demoCanEdit, setDemoCanEdit] = useState(true);
  const [questionBody, setQuestionBody] = useState('');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [pendingPin, setPendingPin] = useState<{ x: number; y: number } | null>(null);
  const [demoNotes, setDemoNotes] = useState('');
  const [tab, setTab] = useState<'qa' | 'notes'>('qa');
  const [showDrawer, setShowDrawer] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 1024
  );

  const demoQuestions = store.questions.filter((q) => q.doc_id === 'demo-wb');

  const handleAsk = (e: React.FormEvent) => {
    e.preventDefault();
    if (!questionBody.trim()) return;
    store.addQuestion({
      id: crypto.randomUUID(),
      seq: Date.now(),
      author_display: isAnonymous ? 'Anonymous' : 'Visitor (You)',
      is_anonymous: isAnonymous ? 1 : 0,
      isMine: true,
      doc_id: 'demo-wb',
      doc_version: 1,
      page: 1,
      anchor_x: pendingPin?.x ?? 0.5,
      anchor_y: pendingPin?.y ?? 0.4,
      video_timestamp: null,
      body: questionBody,
      attachment_r2_key: null,
      resolution_status: 'open',
      supporter_count: 1,
      created_at: Date.now(),
    });
    setQuestionBody('');
    setPendingPin(null);
    if (store.tool === 'ask_pin') store.setTool('pen');
  };

  return (
    <div className="flex h-[var(--vvh,100dvh)] flex-col overflow-hidden bg-[#F8F7F4] text-[#18181B] tv-safe-frame">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#E2DFD7] bg-white px-3 py-1.5 safe-top safe-x sm:px-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <Link to="/" className="inline-flex items-center">
            <BrandLogo size="sm" />
          </Link>
          <span className="rounded-full bg-[#EFF6FF] px-2 py-0.5 text-[11px] font-medium text-[#2563EB]">
            Demo
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 text-xs">
          <label className="flex items-center gap-1.5 font-medium">
            <input
              type="checkbox"
              checked={demoCanEdit}
              onChange={(e) => setDemoCanEdit(e.target.checked)}
            />
            <span className="hidden sm:inline">Simulate Can Edit</span>
            <span className="sm:hidden">Can Edit</span>
          </label>
          <Link
            to="/hub"
            className="rounded-md bg-[#2563EB] px-2.5 sm:px-3 py-1.5 font-semibold text-white hover:bg-[#1D4ED8]"
          >
            Create room
          </Link>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        <main className="relative flex-1 overflow-auto p-4">
          {demoCanEdit ? (
            <div className="mb-3 inline-flex items-center gap-1 rounded-lg border border-[#E2DFD7] bg-white p-1 shadow-xs">
              {[
                { id: 'select', icon: MousePointer2, label: 'Select & Move' },
                { id: 'pen', icon: PenTool, label: 'Pen' },
                { id: 'highlighter', icon: Highlighter, label: 'Highlighter' },
                { id: 'arrow', icon: ArrowUpRight, label: 'Arrow' },
                { id: 'rect', icon: Square, label: 'Rectangle' },
                { id: 'text', icon: Type, label: 'Text Label' },
                { id: 'eraser', icon: Eraser, label: 'Eraser' },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => store.setTool(t.id as any)}
                  className={`rounded-md p-2 ${
                    store.tool === t.id ? 'bg-[#EFF6FF] text-[#2563EB]' : 'text-[#52525B]'
                  }`}
                >
                  <t.icon className="h-4 w-4" />
                </button>
              ))}
              <button
                onClick={() => {
                  const last = [...store.operations].reverse().find((o) => o.docId === 'demo-wb');
                  if (last) store.markOpUndone(last.opId);
                }}
                className="rounded-md p-2 text-[#52525B] hover:bg-[#F1EFEA]"
                title="Undo"
              >
                <Undo2 className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <p className="mb-3 text-xs font-medium text-[#B45309]">
              Read-only viewer mode: drawing is disabled, but you can still Ask and use My Notes.
            </p>
          )}

          <div className="relative mx-auto h-[540px] max-w-4xl overflow-hidden rounded-xl border border-[#E2DFD7] bg-white shadow-xs">
            <div className="pointer-events-none absolute left-6 top-6 max-w-md rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-4">
              <p className="text-xs font-semibold text-[#2563EB]">SAMPLE LESSON · PAGE 1</p>
              <h2 className="font-display mt-1 text-base font-bold">
                Dijkstra&apos;s Shortest-Path Algorithm
              </h2>
              <p className="mt-1 text-xs text-[#52525B]">
                Draw arrows below, or click Ask to pin a question right onto the diagram.
              </p>
            </div>

            <AnnotationCanvas
              docId="demo-wb"
              docVersion={1}
              page={1}
              canEdit={demoCanEdit}
              onCommitOp={(op) =>
                store.addOperation({
                  seq: Date.now(),
                  authorId: 'demo-user',
                  ...op,
                })
              }
              onCursorMove={() => {}}
              onAskPin={(x, y) => {
                setPendingPin({ x, y });
                setTab('qa');
              }}
            />
          </div>

          <div className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-center gap-2 border-t border-[#E2DFD7] bg-white/95 px-3 py-2 lg:inset-x-auto lg:bottom-4 lg:left-1/2 lg:-translate-x-1/2 lg:rounded-full lg:border lg:py-1.5 lg:shadow-md">
            <button
              onClick={() => {
                store.setTool('ask_pin');
                setTab('qa');
                setShowDrawer(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white"
            >
              <HelpCircle className="h-3.5 w-3.5" /> Ask on diagram
            </button>
            <button
              onClick={() => {
                setTab('notes');
                setShowDrawer(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium hover:bg-[#F1EFEA]"
            >
              <StickyNote className="h-3.5 w-3.5" /> My Notes
            </button>
          </div>
        </main>

        {showDrawer && (
          <>
            <div
              onClick={() => setShowDrawer(false)}
              className="fixed inset-0 z-30 bg-black/30 lg:hidden"
            />
            <aside className="fixed inset-x-0 bottom-0 z-40 flex h-[70dvh] flex-col rounded-t-2xl border-t border-[#E2DFD7] bg-white p-3 shadow-2xl lg:static lg:z-auto lg:h-auto lg:w-80 lg:shrink-0 lg:rounded-none lg:border-l lg:border-t-0 lg:shadow-none xl:w-96">
              <div className="mb-3 flex items-center border-b border-[#E2DFD7] text-xs font-medium">
                <button
                  onClick={() => setTab('qa')}
                  className={`flex-1 pb-2 ${tab === 'qa' ? 'border-b-2 border-[#2563EB] text-[#2563EB]' : 'text-[#52525B]'}`}
                >
                  Q&amp;A ({demoQuestions.length})
                </button>
                <button
                  onClick={() => setTab('notes')}
                  className={`flex-1 pb-2 ${tab === 'notes' ? 'border-b-2 border-[#2563EB] text-[#2563EB]' : 'text-[#52525B]'}`}
                >
                  My Notes
                </button>
                <button
                  onClick={() => setShowDrawer(false)}
                  className="ml-2 pb-2 text-[#52525B] lg:hidden"
                >
                  Close
                </button>
              </div>

          {tab === 'qa' ? (
            <>
              <div className="flex-1 space-y-2 overflow-y-auto">
                {demoQuestions.map((q) => (
                  <div key={q.id} className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-2.5 text-xs">
                    <div className="flex justify-between font-semibold">
                      <span>{q.author_display}</span>
                      <span>{q.resolution_status === 'understood' ? 'Resolved' : 'Open'}</span>
                    </div>
                    <p className="mt-1 text-sm">{q.body}</p>
                    {q.resolution_status !== 'understood' && (
                      <button
                        onClick={() => store.updateQuestionResolution(q.id, 'understood')}
                        className="mt-2 inline-flex items-center gap-1 rounded bg-[#F0FDF4] px-2 py-0.5 font-medium text-[#15803D]"
                      >
                        <CheckCircle2 className="h-3 w-3" /> I understand now
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <form onSubmit={handleAsk} className="mt-3 space-y-2 border-t border-[#E2DFD7] pt-3">
                <textarea
                  rows={2}
                  value={questionBody}
                  onChange={(e) => setQuestionBody(e.target.value)}
                  placeholder="Try asking a question..."
                  className="w-full rounded border border-[#E2DFD7] p-2 text-xs"
                />
                <div className="flex items-center justify-between text-xs">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={isAnonymous}
                      onChange={(e) => setIsAnonymous(e.target.checked)}
                    />
                    Anonymous
                  </label>
                  <button className="rounded bg-[#2563EB] px-3 py-1 font-semibold text-white">
                    Post
                  </button>
                </div>
              </form>
            </>
          ) : (
            <textarea
              value={demoNotes}
              onChange={(e) => setDemoNotes(e.target.value)}
              placeholder="Private scratchpad—stays on your device even when editing is off."
              className="flex-1 rounded border border-[#E2DFD7] bg-[#F8F7F4] p-3 text-sm"
            />
          )}
            </aside>
          </>
        )}
      </div>
    </div>
  );
}
