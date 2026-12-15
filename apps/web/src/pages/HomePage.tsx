import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  FileText,
  HelpCircle,
  Lock,
  MessageSquare,
  PenTool,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { usePwaInstall } from '../lib/pwa';

type PreviewTab = 'pdf' | 'whiteboard' | 'grid';

export default function HomePage() {
  const navigate = useNavigate();
  const { promptInstall } = usePwaInstall();
  const [previewTab, setPreviewTab] = useState<PreviewTab>('pdf');
  const [installNotice, setInstallNotice] = useState<string | null>(null);

  const handleDownloadClick = async () => {
    const res = await promptInstall();
    if (res === 'ios-guide') {
      setInstallNotice('On iPhone/iPad: tap Share in Safari, then choose "Add to Home Screen".');
    } else if (res === 'unavailable') {
      navigate('/hub');
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#F8F7F4] text-[#18181B] safe-bottom tv-safe-frame">
      {/* Navigation */}
      <header className="sticky top-0 z-30 border-b border-[#E2DFD7] bg-[#F8F7F4]/95 backdrop-blur-sm safe-top safe-x">
        <div className="mx-auto flex h-14 sm:h-16 max-w-6xl 3xl:max-w-7xl 4xl:max-w-[1600px] items-center justify-between gap-2 px-3 sm:px-6">
          <Link to="/" className="flex items-center gap-2 shrink-0">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#18181B] text-xs font-bold text-[#F8F7F4]">
              ST
            </span>
            <span className="font-display text-base sm:text-lg font-bold tracking-tight">
              StudyTogether
            </span>
          </Link>
          <nav className="hidden items-center gap-7 text-sm font-medium text-[#52525B] lg:flex">
            <a href="#how-it-works" className="hover:text-[#18181B]">How it works</a>
            <a href="#freedom" className="hover:text-[#18181B]">Student freedom</a>
            <a href="#faq" className="hover:text-[#18181B]">FAQ</a>
          </nav>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <Link
              to="/hub"
              className="hidden sm:inline-flex rounded-md border border-[#E2DFD7] bg-white px-3.5 py-2 text-sm font-medium text-[#18181B] hover:bg-[#F1EFEA]"
            >
              Join classroom
            </Link>
            <Link
              to="/hub"
              className="rounded-md bg-[#2563EB] px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-medium text-white hover:bg-[#1D4ED8]"
            >
              Try now
            </Link>
          </div>
        </div>
      </header>

      {/* Isolated Hero */}
      <section className="mx-auto max-w-6xl 3xl:max-w-7xl 4xl:max-w-[1600px] px-4 pb-16 pt-10 sm:px-6 sm:pt-14 xl:pt-20">
        <div className="max-w-3xl 4xl:max-w-4xl">
          <p className="inline-flex items-center gap-2 rounded-full border border-[#E2DFD7] bg-white px-3 py-1 text-xs font-medium text-[#52525B]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#2563EB]" />
            Freedom-first collaborative study rooms
          </p>
          <h1 className="font-display mt-5 text-3xl font-bold tracking-tight text-[#18181B] sm:text-4xl lg:text-5xl 2xl:text-6xl">
            Open your notes with a friend. Point at what you don&apos;t understand. Keep the explanation.
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-[#52525B]">
            StudyTogether is a live classroom built around your PDFs, images, videos, and whiteboard.
            The host manages the presentation—while every student keeps the right to ask immediately,
            ask anonymously, take private notes, and download the full session up to the moment they leave.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3.5">
            <button
              onClick={handleDownloadClick}
              className="inline-flex items-center gap-2 rounded-md bg-[#18181B] px-5 py-3 text-sm font-semibold text-white transition hover:bg-zinc-800"
            >
              <Download className="h-4 w-4" />
              Download StudyTogether
            </button>
            <Link
              to="/hub"
              className="inline-flex items-center gap-2 rounded-md bg-[#2563EB] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[#1D4ED8]"
            >
              Try now
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/demo"
              className="inline-flex items-center gap-2 rounded-md border border-[#E2DFD7] bg-white px-5 py-3 text-sm font-semibold text-[#18181B] transition hover:bg-[#F1EFEA]"
            >
              Try Live Demo Room
            </Link>
          </div>

          {installNotice && (
            <p className="mt-4 rounded-md border border-[#E2DFD7] bg-white px-4 py-2.5 text-sm text-[#18181B]">
              {installNotice}
            </p>
          )}
        </div>

        {/* Interactive Classroom Preview */}
        <div className="mt-14 rounded-xl border border-[#E2DFD7] bg-white p-4 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2DFD7] pb-4">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold">Computer Networks — Group Study</span>
              <span className="rounded bg-[#F0FDF4] px-2 py-0.5 text-xs font-medium text-[#15803D]">
                Saved
              </span>
            </div>
            <div className="flex items-center gap-1.5 rounded-lg bg-[#F1EFEA] p-1 text-xs font-medium">
              <button
                onClick={() => setPreviewTab('pdf')}
                className={`rounded-md px-3 py-1.5 transition ${
                  previewTab === 'pdf' ? 'bg-white text-[#18181B] shadow-xs' : 'text-[#52525B]'
                }`}
              >
                PDF + Margin Q&A
              </button>
              <button
                onClick={() => setPreviewTab('whiteboard')}
                className={`rounded-md px-3 py-1.5 transition ${
                  previewTab === 'whiteboard' ? 'bg-white text-[#18181B] shadow-xs' : 'text-[#52525B]'
                }`}
              >
                Shared Whiteboard
              </button>
              <button
                onClick={() => setPreviewTab('grid')}
                className={`rounded-md px-3 py-1.5 transition ${
                  previewTab === 'grid' ? 'bg-white text-[#18181B] shadow-xs' : 'text-[#52525B]'
                }`}
              >
                4-Panel Grid
              </button>
            </div>
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-3">
            <div className="lg:col-span-2 rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-5 min-h-[260px] flex flex-col justify-between">
              {previewTab === 'pdf' && (
                <div>
                  <div className="flex items-center justify-between text-xs text-[#52525B] mb-3">
                    <span>PDF 1 · Routing_Protocols.pdf — Page 18</span>
                    <span className="font-mono-code">Ajay (Editor) drawing</span>
                  </div>
                  <div className="rounded-md border border-[#E2DFD7] bg-white p-4">
                    <p className="text-sm font-medium text-[#18181B]">
                      Figure 4.2: Dijkstra Shortest-Path Tree from Router A
                    </p>
                    <div className="mt-3 flex items-center gap-4 text-xs text-[#52525B]">
                      <span className="rounded border border-[#2563EB] bg-[#EFF6FF] px-2.5 py-1 text-[#2563EB] font-medium">
                        Pinned Question #1
                      </span>
                      <span>Blue ink arrows added beside Router B link cost (2 → 5)</span>
                    </div>
                  </div>
                </div>
              )}
              {previewTab === 'whiteboard' && (
                <div>
                  <div className="text-xs text-[#52525B] mb-3">Shared Whiteboard — Page 1</div>
                  <div className="rounded-md border border-dashed border-[#E2DFD7] bg-white p-6 text-sm text-[#52525B]">
                    Freehand step-by-step packet trace drawn live at 120Hz with per-user undo.
                  </div>
                </div>
              )}
              {previewTab === 'grid' && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-md border border-[#E2DFD7] bg-white p-3 text-xs">
                    <strong className="block text-[#18181B]">Panel 1: Video</strong>
                    Recorded walkthrough (04:18)
                  </div>
                  <div className="rounded-md border border-[#E2DFD7] bg-white p-3 text-xs">
                    <strong className="block text-[#18181B]">Panel 2: PDF 1</strong>
                    Page 18 · Annotatable
                  </div>
                  <div className="rounded-md border border-[#E2DFD7] bg-white p-3 text-xs">
                    <strong className="block text-[#18181B]">Panel 3: Image 1</strong>
                    Topology diagram
                  </div>
                  <div className="rounded-md border border-[#E2DFD7] bg-white p-3 text-xs">
                    <strong className="block text-[#18181B]">Panel 4: Whiteboard</strong>
                    Live calculation
                  </div>
                </div>
              )}
              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                <span className="rounded-full bg-white border border-[#E2DFD7] px-3 py-1 font-medium">Ask</span>
                <span className="rounded-full bg-white border border-[#E2DFD7] px-3 py-1 font-medium">My Notes</span>
                <span className="rounded-full bg-white border border-[#E2DFD7] px-3 py-1 font-medium">Follow Presenter</span>
                <span className="rounded-full bg-white border border-[#E2DFD7] px-3 py-1 font-medium">Download</span>
              </div>
            </div>

            {/* Anchored Q&A preview */}
            <div className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-semibold text-[#52525B]">
                <span>QUESTIONS ON PAGE 18</span>
                <span>No approval needed</span>
              </div>
              <div className="rounded-md border border-[#E2DFD7] bg-white p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-medium text-[#4338CA]">Anonymous</span>
                  <span className="text-[#52525B]">Page 18</span>
                </div>
                <p className="mt-2 text-sm font-medium text-[#18181B]">
                  Why does this packet go to Router B instead of Router C?
                </p>
                <p className="mt-1.5 text-xs text-[#52525B]">
                  Reply (Mukesh): Link A→C cost is 7; A→B→C is 2+3=5.
                </p>
                <div className="mt-2.5 flex items-center gap-2 text-xs text-[#15803D] font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Marked &ldquo;I understand now&rdquo; by asker
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Why StudyTogether Exists / Student Freedom */}
      <section id="freedom" className="border-t border-[#E2DFD7] bg-white py-14 sm:py-16">
        <div className="mx-auto max-w-6xl 3xl:max-w-7xl 4xl:max-w-[1600px] px-4 sm:px-6">
          <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
            Freedom for every admitted student
          </h2>
          <p className="mt-2 max-w-2xl text-[#52525B]">
            Most meeting tools let hosts disable chat, hide questions, and block downloads.
            StudyTogether separates presentation control from learning rights.
          </p>

          <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {[
              {
                icon: MessageSquare,
                title: 'Ask immediately, in any mode',
                desc: 'Even viewers during video playback or screen sharing can pin questions and reply without waiting for host approval.',
              },
              {
                icon: HelpCircle,
                title: 'Ask anonymously & resolve yourself',
                desc: 'Hide your name from everyone in the room and in exports. Only you decide when to mark "I understand now."',
              },
              {
                icon: PenTool,
                title: 'Private "My Notes" scratchpad',
                desc: 'Sketch or work out math privately on any page—even in read-only mode—and attach a copy to your question.',
              },
              {
                icon: Lock,
                title: '6-char password + Waiting Room',
                desc: 'Every room is protected by a 6-character case-sensitive password and explicit creator admission.',
              },
              {
                icon: Users,
                title: 'Live Can-Edit checkboxes',
                desc: 'Toggle who can draw or upload PDFs mid-session. The server enforces permission changes immediately.',
              },
              {
                icon: FileText,
                title: 'Early-leave snapshot downloads',
                desc: 'Leave anytime and download annotated PDFs, images, whiteboard pages, Q&A, and recording chunks up to your departure.',
              },
            ].map((item) => (
              <div key={item.title} className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-5">
                <item.icon className="h-5 w-5 text-[#2563EB]" />
                <h3 className="font-display mt-3 text-base font-semibold">{item.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-[#52525B]">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How it Works + Exports */}
      <section id="how-it-works" className="mx-auto max-w-6xl 3xl:max-w-7xl 4xl:max-w-[1600px] px-4 py-14 sm:px-6 sm:py-16">
        <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">How it works</h2>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {[
            ['1. Create', 'Start with a blank page or PDF and get a 6-char password.'],
            ['2. Admit', 'Share the link; approve guests from the waiting room.'],
            ['3. Explain', 'Switch up to 3 PDFs, 5 images, videos, or a 4-panel grid.'],
            ['4. Discuss', 'Anyone asks, attaches sketches, and marks understood.'],
            ['5. Keep it', 'Download annotated notes, Q&A, and video up to departure.'],
          ].map(([step, text]) => (
            <div key={step} className="rounded-lg border border-[#E2DFD7] bg-white p-4">
              <div className="font-display text-sm font-bold text-[#2563EB]">{step}</div>
              <p className="mt-1.5 text-sm text-[#52525B]">{text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="border-t border-[#E2DFD7] bg-white py-16">
        <div className="mx-auto max-w-4xl px-4 sm:px-6">
          <h2 className="font-display text-2xl font-bold tracking-tight">FAQ</h2>
          <dl className="mt-8 space-y-6">
            <div>
              <dt className="font-semibold">Do students need an account to join?</dt>
              <dd className="mt-1 text-sm text-[#52525B]">
                No. Only the room creator signs in so ownership survives refreshes. Guests enter their name and the 6-character room password.
              </dd>
            </div>
            <div>
              <dt className="font-semibold">What happens if my internet disconnects mid-class?</dt>
              <dd className="mt-1 text-sm text-[#52525B]">
                Your personal notes and unsent questions stay saved in your browser. When you reconnect, you sync back to the latest classroom state automatically.
              </dd>
            </div>
            <div>
              <dt className="font-semibold">What are the room limits?</dt>
              <dd className="mt-1 text-sm text-[#52525B]">
                Up to 3 active PDFs (20 MB each), 5 active images (5 MB each), 10 code/document files (25 MB each), 1 uploaded video (50 MB), up to 4 grid panels, and 72-hour export retention.
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <footer className="border-t border-[#E2DFD7] py-8 text-center text-xs text-[#52525B]">
        StudyTogether — Built with React 19, TypeScript, PDF.js, and Cloudflare Workers/Durable Objects/R2.
      </footer>
    </div>
  );
}
