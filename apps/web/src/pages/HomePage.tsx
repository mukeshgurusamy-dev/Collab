import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Bookmark,
  BrainCircuit,
  Check,
  ChevronDown,
  Code2,
  Download,
  FileText,
  Gauge,
  Headphones,
  Layers,
  Lock,
  MessageSquare,
  Minus,
  Monitor,
  Pause,
  Play,
  ScanText,
  SkipBack,
  SkipForward,
  Sparkles,
  Timer,
  Users,
  Video,
  Volume2,
} from 'lucide-react';
import { usePwaInstall } from '../lib/pwa';

const LANGUAGES = [
  { name: 'Python', tag: 'In-Browser' },
  { name: 'JavaScript', tag: 'In-Browser' },
  { name: 'TypeScript', tag: 'Compiler' },
  { name: 'HTML', tag: 'Live Preview' },
  { name: 'CSS', tag: 'Live Preview' },
  { name: 'SQL', tag: 'In-Browser' },
  { name: 'C', tag: 'GCC 13' },
  { name: 'C++', tag: 'G++ 13' },
  { name: 'Java', tag: 'JDK 22' },
  { name: 'Go', tag: 'Compiler' },
  { name: 'Rust', tag: 'Compiler' },
  { name: 'C#', tag: 'Mono' },
  { name: 'PHP', tag: '8.3' },
  { name: 'Ruby', tag: '3.4' },
  { name: 'Bash', tag: 'Shell' },
  { name: 'Lua', tag: '5.4' },
  { name: 'Swift', tag: '6.0' },
  { name: 'R', tag: 'Stats' },
  { name: 'Scala', tag: '3.5' },
  { name: 'Perl', tag: '5.42' },
  { name: 'Haskell', tag: 'GHC' },
  { name: 'Zig', tag: '0.16' },
] as const;

const VIDEO_CHAPTERS = [
  {
    id: 'overview',
    title: '1. Instant Classroom Studio',
    durationLabel: '0:00',
    image: '/showcase/hero-studio-overview.jpg',
    caption:
      'Open a classroom in 3 seconds. Students join with just a link and 6-char password — zero signup, 120–240Hz live sync.',
  },
  {
    id: 'multifile',
    title: '2. Multi-File & 1–4 Grid Multitasking',
    durationLabel: '0:08',
    image: '/showcase/feature-multifile-grid.jpg',
    caption:
      'Upload multiple PDFs, images, spreadsheets, DOCX, videos & 22+ language code files. Creators, editors & students multitask freely.',
  },
  {
    id: 'concurrent',
    title: '3. One File Live Sync (Zoom, Scroll, Edit, Draw)',
    durationLabel: '0:16',
    image: '/showcase/feature-concurrent-twolayer.jpg',
    caption:
      'Zoom in, scroll, edit code, run programs, and draw with Two-Layer Teaching Glass — every single action reflects live to every user.',
  },
  {
    id: 'private',
    title: '4. Private Local Files & Threaded @Comments',
    durationLabel: '0:24',
    image: '/showcase/feature-comments-tags.svg',
    caption:
      'Open private files on your own device without touching the shared board, tag anyone with @mentions, and pin questions with LaTeX math.',
  },
  {
    id: 'voice',
    title: '5. Selective Studio Voice & Push-to-Talk',
    durationLabel: '0:32',
    image: '/showcase/feature-selective-voice.svg',
    caption:
      'Speak to Everyone, Staff only, or whisper privately to selected people with 0-packet privacy gating and Hold SPACE Push-to-Talk.',
  },
  {
    id: 'replay-pack',
    title: '6. Step-by-Step Replay & 2-Folder Study Pack',
    durationLabel: '0:40',
    image: '/showcase/feature-download-pack.svg',
    caption:
      'Download a clean 2-folder ZIP (Clean Originals + Annotated Class Work & Private Notes) plus an Offline Step-by-Step Replay forever.',
  },
] as const;

const FEATURE_STORIES = [
  {
    badge: 'Multiple Files · Multitasking Workspace',
    title: 'Upload multiple files & multitask in a 1–4 panel live grid',
    desc: 'Drop PDFs, images, 22+ code files, CSV/XLSX spreadsheets, DOCX, Markdown, Mermaid diagrams, and videos into one room. Creators, editors, and students can each perform multiple tasks at the same time — following Grid 1 live or exploring other files in Free View.',
    bullets: [
      'Upload up to 3 PDFs, 5 Images, 10 Code/Docs & 1 Video alongside the Shared Whiteboard',
      'Grid 1 is clearly highlighted as the Shared Live Board; every panel has its own scrollbar & zoom',
      'Students switch freely between Free View and 1-click smooth Follow Live anytime',
    ],
    image: '/showcase/feature-multifile-grid.jpg',
    alt: 'StudyTogether 4-panel multitasking grid with live PDF, dot-grid whiteboard, CSV spreadsheet, and Python code',
  },
  {
    badge: 'One File → Multiple Users · 120–240Hz Reflection',
    title: 'Zoom, scroll, edit, draw & run code on any file — reflected live to everyone',
    desc: 'Multiple users can work concurrently on the exact same file. Whether you zoom in on a diagram, scroll through 300 lines of Python, edit a CSV cell, run C++ code, or draw arrows over a PDF, every movement reflects smoothly at 120–240Hz to every user.',
    bullets: [
      'Two-Layer Teaching Glass: draw, highlight, arrow & label right over 22+ language code without altering the code',
      'Choose per file: "At a Time" (Concurrent) for simultaneous co-work, or "One After Another" (Turn-Taking) where the turn holder drives scroll, zoom & pages',
      'Private Draft mode: work silently and press Ctrl+S when ready to Push Live or discard — plus per-user Undo/Redo',
    ],
    image: '/showcase/feature-concurrent-twolayer.jpg',
    alt: 'Multiple users editing and drawing concurrently over live code with Two-Layer Teaching Glass and Ctrl+S Private Draft',
  },
  {
    badge: '100% On-Device Privacy · IndexedDB',
    title: 'Private Personal Files & Multi-File Private Notes',
    desc: 'Every Creator, Editor, and Student can open their own personal PDFs, code, CSV, DOCX, images, or audio right inside the classroom without ever uploading them or disturbing the shared board.',
    bullets: [
      'Private Files View stays 100% on your device — never visible to the host, editors, or other students',
      'Scrolling or editing a private file never affects anyone else’s shared board view',
      'Link a single Private Note to 1 or multiple class files so it lands right underneath each file in your Download Pack',
    ],
    image: '/showcase/feature-private-workspace.jpg',
    alt: 'Private local PDF study sheet viewer paired with multi-file linked Private Notes stored on-device',
  },
  {
    badge: 'Visual Reply Maps · @mentions · $LaTeX$',
    title: 'Threaded Comments, @tagging & Spatial Pins that never get lost',
    desc: 'Ask immediately — even anonymously — by pinning a question directly onto a PDF diagram, code line, or video timestamp. Tag any member with @name and follow clean visual reply trees showing exactly who replied to whom.',
    bullets: [
      'Instant @mention notifications with clean toast alerts and chimes (mute anytime)',
      'Full KaTeX math rendering ($E = mc^2$), file/image/audio attachments & asker-only "I understand now" resolution',
      'Anonymous "Need More Time" slow-down pulse so shy students never get left behind',
    ],
    image: '/showcase/feature-comments-tags.svg',
    alt: 'Spatial question pin on a graph diagram paired with threaded replies, @mentions, LaTeX math, and live notification toast',
  },
  {
    badge: 'Opus 48kHz · 0-Packet Privacy Gating',
    title: 'Built-in Selective Studio Voice Room & Push-to-Talk',
    desc: 'Talk to the exact people you need without interrupting 40 classmates. Creators, Editors, and Students each get precision role-based voice routing with true WebRTC sender gating.',
    bullets: [
      'Creator: Everyone / Editors Only / Select People · Editor: Everyone / Creator / Selected · Student: Creator & Editors / Selected / Everyone',
      'Hold SPACE for instant Push-to-Talk (safely ignored while typing in code editors or comments)',
      '−12 dB Teacher Priority Ducking + automatic public-only class audio recording synced to Replay',
    ],
    image: '/showcase/feature-selective-voice.svg',
    alt: 'Selective Studio Voice Room showing Everyone, Creator & Editors, and Select People private whisper routing with Hold SPACE PTT',
  },
  {
    badge: 'Online & 100% Offline Forever',
    title: 'Step-by-Step Session Replay with Synced Class Audio',
    desc: 'Revise an entire 1-hour lecture in 7 minutes. Watch every participant’s strokes, code edits, program outputs, CSV updates, PDF page turns, comments, and bookmarks play back progressively with synced class audio.',
    bullets: [
      'Auto-generated semantic chapter pills (Whiteboard, Code, Run Output, PDF pages & Bookmarks)',
      'Idle-pause compression + 0.5× to 4× playback speeds + Space/Arrow keyboard scrubbing',
      'Bundled as a standalone Step-by-Step-Replay.html inside your ZIP — plays offline forever with zero internet',
    ],
    image: '/showcase/feature-step-replay.svg',
    alt: 'Khan-Academy-style Step-by-Step Session Replay player with progressive vector strokes, code output, chapter pills, and synced class audio',
  },
  {
    badge: '2-Folder Native ZIP · Zero Lock-In',
    title: 'Download Pack: Clean Originals + Annotated Class Work & Notes',
    desc: 'Leave at the end of class — or leave early — and download a clean, native 2-folder ZIP that opens directly on any phone or laptop with real PDFs, PNGs, and runnable code.',
    bullets: [
      '1. Clean Originals/ — untouched uploaded files before any drawing or editing for fresh exam practice',
      '2. With Class Work & Notes/ — Whiteboard PNG, vector-annotated PDFs, final runnable code + drawings snapshot, Saved Moment Bookmarks & Class Comments PDF',
      'Your Private Notes appear directly underneath each linked file (uncheck 1 toggle to share a clean pack with classmates)',
    ],
    image: '/showcase/feature-download-pack.svg',
    alt: '2-Folder Native Study Pack ZIP preview showing Clean Originals and With Class Work & Notes plus Offline Replay HTML',
  },
] as const;

const COMPARISON_ROWS = [
  {
    feature: 'Zero student account (6-char password join)',
    st: 'Yes',
    meet: 'Partial',
    miro: 'No',
    replit: 'No',
  },
  {
    feature: 'One file live zoom, scroll, edit, draw & 22+ language code sync',
    st: 'Yes',
    meet: 'No',
    miro: 'Partial',
    replit: 'Partial',
  },
  {
    feature: 'Two-Layer Teaching Glass over runnable code (never breaks code)',
    st: 'Yes',
    meet: 'No',
    miro: 'No',
    replit: 'No',
  },
  {
    feature: 'Private Local Files (IndexedDB) + Multi-File Private Notes',
    st: 'Yes',
    meet: 'No',
    miro: 'No',
    replit: 'No',
  },
  {
    feature: 'Selective Studio Voice Room (Everyone / Staff / Private Whispers)',
    st: 'Yes',
    meet: 'No',
    miro: 'No',
    replit: 'No',
  },
  {
    feature: 'Offline Step-by-Step Replay + 2-Folder Native Study Pack ZIP',
    st: 'Yes',
    meet: 'No',
    miro: 'Paid',
    replit: 'No',
  },
  {
    feature: '100% Free Student-First Architecture (320px iPhone → 4K TV)',
    st: 'Yes',
    meet: 'Partial',
    miro: 'No',
    replit: 'No',
  },
] as const;

const FAQS = [
  {
    q: 'Do students need an account or paid plan to join?',
    a: 'No. Only the room creator signs in so ownership survives refreshes. Students open the link, enter their display name and the 6-character case-sensitive password, and enter once admitted.',
  },
  {
    q: 'If I zoom in, scroll, edit, or draw on a file, does everyone see it live?',
    a: 'Yes! On any file (PDF, 22+ language code, CSV/XLSX, DOCX, Image, or Whiteboard), drawing, editing, running code, zooming, scrolling, and flipping pages reflect smoothly at 120–240Hz to everyone in Follow Live mode. Creators can also choose "At a Time" (Concurrent) or "One After Another" (Turn-Taking) per file.',
  },
  {
    q: 'Are Private Local Files and Private Voice Whispers truly private?',
    a: '100%. Private Local Files and Private Notes stay strictly in your own browser IndexedDB — never uploaded or visible to anyone else. Selective Voice whispers are gated at the WebRTC sender level (0 packets sent to excluded peers) and excluded from class replay audio.',
  },
  {
    q: 'How does the built-in Video Explainer & Offline Step-by-Step Replay work?',
    a: 'On the homepage you can watch the interactive walkthrough right away. Inside any live room, every stroke, code edit, run output, PDF page turn, comment, bookmark, and public class audio clip is automatically recorded into a Step-by-Step Replay you can watch online or download as an offline HTML file forever.',
  },
  {
    q: 'What are the room limits and offline recovery guarantees?',
    a: 'Rooms support up to 3 active PDFs (20 MB each), 5 active images (5 MB each), 10 code/document files (25 MB each), 1 video (50 MB), up to 4 live grid panels, and 72-hour export retention. If your internet drops mid-class, your notes, private files, and queued questions stay safe on-device and sync on reconnect.',
  },
];

export default function HomePage() {
  const navigate = useNavigate();
  const { promptInstall } = usePwaInstall();
  const [hasRealVideo, setHasRealVideo] = useState(true);
  const [chapterIdx, setChapterIdx] = useState(0);
  const [isPlayingTour, setIsPlayingTour] = useState(false);
  const [chapterProgress, setChapterProgress] = useState(0);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [installNotice, setInstallNotice] = useState<string | null>(null);

  // Smooth auto-advancing interactive walkthrough player (when real explainer.mp4 isn't provided)
  useEffect(() => {
    if (!isPlayingTour || hasRealVideo) return;
    const stepMs = 80;
    const chapterDurationMs = 5500;
    const timer = window.setInterval(() => {
      setChapterProgress((prev) => {
        const next = prev + (stepMs / chapterDurationMs) * 100;
        if (next >= 100) {
          setChapterIdx((idx) => {
            if (idx + 1 >= VIDEO_CHAPTERS.length) {
              setIsPlayingTour(false);
              return idx;
            }
            return idx + 1;
          });
          return 0;
        }
        return next;
      });
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [isPlayingTour, hasRealVideo]);

  const handleDownloadClick = async () => {
    const res = await promptInstall();
    if (res === 'ios-guide') {
      setInstallNotice('On iPhone/iPad: tap Share in Safari, then choose "Add to Home Screen".');
    } else if (res === 'unavailable') {
      navigate('/hub');
    }
  };

  const activeChapter = VIDEO_CHAPTERS[chapterIdx];

  const renderCell = (val: string, highlight = false) => {
    if (val === 'Yes') {
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
            highlight ? 'bg-emerald-600 text-white' : 'bg-emerald-50 text-emerald-700'
          }`}
        >
          <Check className="h-3 w-3" /> Yes
        </span>
      );
    }
    if (val === 'No') {
      return (
        <span className="inline-flex items-center gap-1 text-xs text-[#A1A1AA]">
          <Minus className="h-3 w-3" /> No
        </span>
      );
    }
    return (
      <span className="rounded-full bg-[#F1EFEA] px-2.5 py-0.5 text-xs font-medium text-[#52525B]">
        {val}
      </span>
    );
  };

  return (
    <div className="min-h-[100dvh] bg-[#F8F7F4] text-[#18181B] safe-bottom tv-safe-frame">
      {/* 1. Sticky SaaS Navbar */}
      <header className="sticky top-0 z-30 border-b border-[#E2DFD7]/90 bg-[#F8F7F4]/90 backdrop-blur-md safe-top safe-x">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3 sm:h-16 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
          <Link to="/" className="flex shrink-0 items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#18181B] text-xs font-bold text-[#F8F7F4] shadow-xs">
              ST
            </span>
            <span className="font-display text-base font-bold tracking-tight sm:text-lg">
              StudyTogether
            </span>
          </Link>

          <nav className="hidden items-center gap-6 text-sm font-medium text-[#52525B] lg:flex">
            <a href="#video-tour" className="transition hover:text-[#18181B]">
              Watch Tour
            </a>
            <a href="#features" className="transition hover:text-[#18181B]">
              Features
            </a>
            <a href="#languages" className="transition hover:text-[#18181B]">
              22+ Languages
            </a>
            <a href="#compare" className="transition hover:text-[#18181B]">
              Compare
            </a>
            <a href="#faq" className="transition hover:text-[#18181B]">
              FAQ
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            <Link
              to="/demo"
              className="hidden rounded-lg border border-[#E2DFD7] bg-white px-3 py-2 text-xs font-semibold text-[#18181B] transition hover:bg-[#F1EFEA] md:inline-flex"
            >
              Live Demo
            </Link>
            <Link
              to="/hub"
              className="hidden rounded-lg border border-[#E2DFD7] bg-white px-3 py-2 text-xs font-semibold text-[#18181B] transition hover:bg-[#F1EFEA] sm:inline-flex"
            >
              Join Room
            </Link>
            <Link
              to="/hub"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#1D4ED8] sm:px-4 sm:text-sm"
            >
              Start Free
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      {/* 2. Flagship Visual Hero */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[440px] opacity-65"
          style={{
            background:
              'radial-gradient(60% 60% at 50% 0%, rgba(37,99,235,0.11) 0%, rgba(21,128,61,0.06) 45%, rgba(248,247,244,0) 100%)',
          }}
        />
        <div className="relative mx-auto max-w-6xl px-4 pb-12 pt-10 sm:px-6 sm:pt-14 3xl:max-w-7xl 4xl:max-w-[1680px]">
          <div className="mx-auto max-w-4xl text-center">
            <div className="inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-[#E2DFD7] bg-white/95 px-3.5 py-1.5 text-xs font-medium text-[#52525B] shadow-2xs">
              <span className="inline-flex items-center gap-1 font-semibold text-[#15803D]">
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                120–240Hz Live Sync
              </span>
              <span className="text-[#D4D0C5]">·</span>
              <span>22+ Runnable Languages</span>
              <span className="hidden text-[#D4D0C5] sm:inline">·</span>
              <span className="hidden sm:inline">Zero Student Signup · 100% Free</span>
            </div>

            <h1 className="font-display mt-5 text-3xl font-bold tracking-tight text-[#18181B] sm:text-5xl lg:text-6xl">
              Every file. Every edit. Every voice.{' '}
              <span className="bg-gradient-to-r from-[#2563EB] to-[#059669] bg-clip-text text-transparent">
                Live together, yours offline forever.
              </span>
            </h1>

            <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-[#52525B] sm:text-lg">
              Upload multiple PDFs, code files, spreadsheets, images, and videos into one classroom.
              Zoom in, scroll, draw, edit, and run code concurrently — then keep the entire class as
              a <strong>2-Folder Study Pack + Offline Step-by-Step Replay</strong>.
            </p>

            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <Link
                to="/hub"
                className="inline-flex items-center gap-2 rounded-xl bg-[#2563EB] px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[#1D4ED8]"
              >
                Create Free Classroom
                <ArrowRight className="h-4 w-4" />
              </Link>
              <a
                href="#video-tour"
                onClick={() => {
                  if (!hasRealVideo) setIsPlayingTour(true);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-[#18181B] px-5 py-3 text-sm font-semibold text-white transition hover:bg-zinc-800"
              >
                <Play className="h-4 w-4" />
                Watch 45s Video Tour
              </a>
              <Link
                to="/demo"
                className="inline-flex items-center gap-2 rounded-xl border border-[#E2DFD7] bg-white px-5 py-3 text-sm font-semibold text-[#18181B] transition hover:bg-[#F1EFEA]"
              >
                Try Live Demo
              </Link>
              <button
                type="button"
                onClick={handleDownloadClick}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[#E2DFD7] bg-white px-4 py-3 text-sm font-semibold text-[#18181B] transition hover:bg-[#F1EFEA]"
              >
                <Download className="h-4 w-4" />
                Install App
              </button>
            </div>

            {installNotice && (
              <p className="mx-auto mt-4 max-w-lg rounded-lg border border-[#E2DFD7] bg-white px-4 py-2.5 text-xs font-medium text-[#18181B] shadow-2xs">
                {installNotice}
              </p>
            )}
          </div>

          {/* Flagship Hero Visual Reference Image */}
          <div className="mx-auto mt-10 max-w-5xl overflow-hidden rounded-2xl border border-[#E2DFD7] bg-white p-2 shadow-xl sm:p-3">
            <img
              src="/showcase/hero-studio-overview.jpg"
              alt="StudyTogether live classroom studio showing Python code with Two-Layer Teaching Glass, live PDF annotations, Selective Voice, and 120Hz sync"
              fetchPriority="high"
              className="aspect-video w-full rounded-xl object-cover"
            />
          </div>

          {/* Quick 4-Card Trust & Speed Strip */}
          <div className="mx-auto mt-8 grid max-w-5xl grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { value: '120–240Hz', label: 'Live Zoom, Scroll, Ink & Laser', icon: Gauge },
              { value: '22+ Langs', label: 'Editable & Runnable Code Studio', icon: Code2 },
              { value: '2-Layer', label: 'Draw Over Code Without Editing It', icon: Layers },
              { value: '320px → 4K', label: 'iPhone SE to 4K Classroom TV', icon: Monitor },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-[#E2DFD7] bg-white p-3.5 shadow-2xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-display text-lg font-bold text-[#18181B] sm:text-xl">
                    {stat.value}
                  </span>
                  <stat.icon className="h-4 w-4 text-[#2563EB]" />
                </div>
                <p className="mt-1 text-[11px] font-medium text-[#52525B]">{stat.label}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 3. Built-In Homepage Video Explainer Section */}
      <section id="video-tour" className="border-t border-[#E2DFD7] bg-white py-14 sm:py-16">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 4xl:max-w-6xl">
          <div className="mb-7 flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EFF6FF] px-3 py-1 text-xs font-bold text-[#2563EB]">
                <Video className="h-3.5 w-3.5" />
                Product Walkthrough Video
              </span>
              <h2 className="font-display mt-2 text-2xl font-bold tracking-tight sm:text-3xl">
                See how StudyTogether works in 45 seconds
              </h2>
              <p className="mt-1 text-sm text-[#52525B]">
                Watch every core workflow — from multi-file concurrent editing and live zoom/scroll
                reflection to Selective Voice and Offline Replay.
              </p>
            </div>
            {!hasRealVideo && (
              <button
                type="button"
                onClick={() => {
                  if (!isPlayingTour && chapterIdx === VIDEO_CHAPTERS.length - 1 && chapterProgress >= 95) {
                    setChapterIdx(0);
                    setChapterProgress(0);
                  }
                  setIsPlayingTour((p) => !p);
                }}
                className="inline-flex shrink-0 cursor-pointer items-center gap-2 self-start rounded-xl bg-[#2563EB] px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-[#1D4ED8] sm:self-auto"
              >
                {isPlayingTour ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                {isPlayingTour ? 'Pause Walkthrough' : 'Play Walkthrough'}
              </button>
            )}
          </div>

          <div className="overflow-hidden rounded-2xl border border-[#E2DFD7] bg-[#141417] shadow-xl">
            {/* Native MP4/WebM Explainer Video (automatically activates if /showcase/explainer.mp4 is present; seamlessly falls back to interactive studio walkthrough!) */}
            {hasRealVideo ? (
              <video
                controls
                playsInline
                preload="metadata"
                poster="/showcase/hero-studio-overview.jpg"
                onError={() => setHasRealVideo(false)}
                className="aspect-video w-full bg-black object-contain"
              >
                <source src="/showcase/explainer.mp4" type="video/mp4" />
                <source src="/showcase/explainer.webm" type="video/webm" />
              </video>
            ) : (
              <div>
                {/* Interactive Playable Walkthrough Frame */}
                <div className="relative aspect-video w-full overflow-hidden bg-[#141417]">
                  <img
                    src={activeChapter.image}
                    alt={activeChapter.title}
                    className="h-full w-full object-contain transition-opacity duration-300"
                  />

                  {/* Center Play Overlay when Paused */}
                  {!isPlayingTour && (
                    <button
                      type="button"
                      onClick={() => {
                        if (chapterIdx === VIDEO_CHAPTERS.length - 1 && chapterProgress >= 95) {
                          setChapterIdx(0);
                          setChapterProgress(0);
                        }
                        setIsPlayingTour(true);
                      }}
                      aria-label="Play walkthrough"
                      className="absolute inset-0 flex cursor-pointer items-center justify-center bg-black/25 transition hover:bg-black/35"
                    >
                      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#2563EB] text-white shadow-2xl ring-4 ring-white/30 transition hover:scale-105 sm:h-20 sm:w-20">
                        <Play className="ml-1 h-7 w-7 fill-current sm:h-8 sm:w-8" />
                      </span>
                    </button>
                  )}

                  {/* Clean Subtitle / Narration Bar */}
                  <div className="pointer-events-none absolute inset-x-3 bottom-3 mx-auto max-w-3xl rounded-xl border border-white/15 bg-[#18181B]/90 px-4 py-2.5 text-white backdrop-blur-md">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-blue-300">
                      <span>{activeChapter.title}</span>
                      <span className="font-mono-code text-zinc-400">
                        Scene {chapterIdx + 1} / {VIDEO_CHAPTERS.length}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-zinc-100 sm:text-sm">
                      {activeChapter.caption}
                    </p>
                  </div>
                </div>

                {/* Progress Bar + Transport + Clickable Chapters */}
                <div className="space-y-3 border-t border-zinc-800 bg-[#1B1B20] px-4 py-3 text-xs text-zinc-200">
                  <div className="grid grid-cols-6 gap-1.5">
                    {VIDEO_CHAPTERS.map((ch, idx) => {
                      const fill =
                        idx < chapterIdx ? 100 : idx === chapterIdx ? chapterProgress : 0;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => {
                            setChapterIdx(idx);
                            setChapterProgress(0);
                            setIsPlayingTour(true);
                          }}
                          title={ch.title}
                          className="h-1.5 cursor-pointer overflow-hidden rounded-full bg-zinc-700"
                        >
                          <div
                            className="h-full bg-gradient-to-r from-[#2563EB] to-emerald-400 transition-all duration-100"
                            style={{ width: `${fill}%` }}
                          />
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setChapterIdx((i) => Math.max(0, i - 1));
                          setChapterProgress(0);
                        }}
                        className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800"
                        title="Previous scene"
                      >
                        <SkipBack className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsPlayingTour((p) => !p)}
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 font-semibold text-white hover:bg-[#1D4ED8]"
                      >
                        {isPlayingTour ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        {isPlayingTour ? 'Pause' : 'Play'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setChapterIdx((i) => Math.min(VIDEO_CHAPTERS.length - 1, i + 1));
                          setChapterProgress(0);
                        }}
                        className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800"
                        title="Next scene"
                      >
                        <SkipForward className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto">
                      {VIDEO_CHAPTERS.map((ch, idx) => (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => {
                            setChapterIdx(idx);
                            setChapterProgress(0);
                          }}
                          className={`shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                            idx === chapterIdx
                              ? 'bg-[#2563EB] text-white'
                              : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                          }`}
                        >
                          {ch.durationLabel} · {ch.title.replace(/^\d+\.\s*/, '')}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 4. 7 Alternating Visual Feature Stories (Reference Image for Every Single Core Feature) */}
      <section
        id="features"
        className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-18 3xl:max-w-7xl 4xl:max-w-[1680px]"
      >
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E2DFD7] bg-white px-3 py-1 text-xs font-bold text-[#2563EB]">
            <Sparkles className="h-3.5 w-3.5" />
            Built for Real Understanding
          </span>
          <h2 className="font-display mt-3 text-2xl font-bold tracking-tight sm:text-4xl">
            Every feature, clearly shown — zero guesswork
          </h2>
          <p className="mt-2 text-sm text-[#52525B] sm:text-base">
            See exactly how Creators, Editors, and Students collaborate on every file, speak
            selectively, and keep everything offline.
          </p>
        </div>

        <div className="mt-12 space-y-14 sm:space-y-20">
          {FEATURE_STORIES.map((story, idx) => {
            const reverseOnDesktop = idx % 2 === 1;
            return (
              <div
                key={story.title}
                className="grid items-center gap-7 lg:grid-cols-12 lg:gap-10"
              >
                {/* Visual Reference Image */}
                <div
                  className={`lg:col-span-7 ${reverseOnDesktop ? 'lg:order-2' : 'lg:order-1'}`}
                >
                  <div className="overflow-hidden rounded-2xl border border-[#E2DFD7] bg-white p-2 shadow-md transition hover:shadow-lg">
                    <img
                      src={story.image}
                      alt={story.alt}
                      loading="lazy"
                      decoding="async"
                      className="aspect-video w-full rounded-xl object-cover"
                    />
                  </div>
                </div>

                {/* Clear Plain-English Story */}
                <div
                  className={`lg:col-span-5 ${reverseOnDesktop ? 'lg:order-1' : 'lg:order-2'}`}
                >
                  <span className="inline-block rounded-full bg-[#EFF6FF] px-3 py-1 text-[11px] font-bold text-[#2563EB]">
                    {story.badge}
                  </span>
                  <h3 className="font-display mt-3 text-xl font-bold tracking-tight text-[#18181B] sm:text-2xl">
                    {story.title}
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#52525B]">{story.desc}</p>
                  <ul className="mt-4 space-y-2.5 text-xs sm:text-sm">
                    {story.bullets.map((b) => (
                      <li key={b} className="flex items-start gap-2.5 text-[#18181B]">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                          <Check className="h-3 w-3" />
                        </span>
                        <span className="leading-snug">{b}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 5. 22+ Runnable Programming Languages & Universal File Formats */}
      <section id="languages" className="border-t border-[#E2DFD7] bg-white py-14 sm:py-16">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">
                Universal Code &amp; File Support
              </p>
              <h2 className="font-display mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">
                22+ runnable languages + every study file you already use
              </h2>
              <p className="mt-2 text-sm text-[#52525B]">
                Run Python, JavaScript, SQL, and HTML/CSS directly in the browser, or execute C,
                C++, Java, Go, Rust, Swift, Haskell, and Zig in sandboxed compilers — all with
                shared stdin, live outputs, and Two-Layer Teaching Glass.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
              {['PDF', 'CSV / XLSX', 'DOCX', 'Markdown', 'Mermaid', 'Images + OCR', 'Audio', 'Video'].map(
                (fmt) => (
                  <span
                    key={fmt}
                    className="rounded-full border border-[#E2DFD7] bg-[#F8F7F4] px-2.5 py-1 text-[#18181B]"
                  >
                    {fmt}
                  </span>
                )
              )}
            </div>
          </div>

          <div className="mt-7 grid grid-cols-2 gap-2 xs:grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
            {LANGUAGES.map((lang) => (
              <div
                key={lang.name}
                className="flex items-center justify-between gap-1 rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] px-3 py-2 text-xs transition hover:border-[#2563EB]/50 hover:bg-[#EFF6FF]/40"
              >
                <span className="font-semibold text-[#18181B]">{lang.name}</span>
                <span className="truncate text-[9px] font-medium text-[#71717A]">{lang.tag}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 6. Supporting Classroom Superpowers Strip */}
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
        <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
          Plus every extra tool students actually need
        </h2>
        <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              icon: Monitor,
              title: 'Screen Share + Low-Data Mode',
              desc: 'Share screen + mixed audio with auto-recording. Students save ~87% mobile data while ink, audio & code stay live.',
            },
            {
              icon: BrainCircuit,
              title: 'FSRS Flashcards & Bookmarks',
              desc: 'Turn any comment or note into an FSRS spaced-repetition card (Anki CSV export) and save 1-click visual moment bookmarks.',
            },
            {
              icon: Timer,
              title: 'Focus Pomodoro, Noise & Polls',
              desc: 'Synced study timers, 0-KB Brown/Pink/Rain Web Audio focus noise, Live Captions (CC) & anonymous Concept Check polls.',
            },
            {
              icon: ScanText,
              title: 'Offline OCR, Themes & 4K TV',
              desc: 'Extract text from images offline, pick personal Light or Dark mode, and study seamlessly from 320px iPhone SE to 4K TV.',
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-2xl border border-[#E2DFD7] bg-white p-5 shadow-2xs"
            >
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#EFF6FF] text-[#2563EB]">
                <item.icon className="h-4 w-4" />
              </span>
              <h3 className="font-display mt-3 text-sm font-bold text-[#18181B] sm:text-base">
                {item.title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#52525B]">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 7. Comparison Matrix */}
      <section id="compare" className="border-t border-[#E2DFD7] bg-white py-14 sm:py-16">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
          <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
            Why students replace 5 apps with StudyTogether
          </h2>
          <div className="mt-7 overflow-x-auto rounded-2xl border border-[#E2DFD7]">
            <table className="w-full min-w-[640px] border-collapse text-left text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-[#E2DFD7] bg-[#F8F7F4]">
                  <th className="px-4 py-3.5 font-semibold text-[#52525B]">Capability</th>
                  <th className="bg-[#EFF6FF]/70 px-4 py-3.5 font-display font-bold text-[#2563EB]">
                    StudyTogether
                  </th>
                  <th className="px-4 py-3.5 font-semibold text-[#52525B]">Meet / Zoom</th>
                  <th className="px-4 py-3.5 font-semibold text-[#52525B]">Miro / Jamboard</th>
                  <th className="px-4 py-3.5 font-semibold text-[#52525B]">Replit / Live Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2DFD7] bg-white">
                {COMPARISON_ROWS.map((row) => (
                  <tr key={row.feature} className="hover:bg-[#F8F7F4]/60">
                    <td className="px-4 py-3 font-medium text-[#18181B]">{row.feature}</td>
                    <td className="bg-[#EFF6FF]/35 px-4 py-3">{renderCell(row.st, true)}</td>
                    <td className="px-4 py-3">{renderCell(row.meet)}</td>
                    <td className="px-4 py-3">{renderCell(row.miro)}</td>
                    <td className="px-4 py-3">{renderCell(row.replit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* 8. FAQ Accordion */}
      <section id="faq" className="mx-auto max-w-4xl px-4 py-14 sm:px-6 sm:py-16">
        <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
          Frequently asked questions
        </h2>
        <div className="mt-7 divide-y divide-[#E2DFD7] rounded-2xl border border-[#E2DFD7] bg-white">
          {FAQS.map((item, idx) => {
            const isOpen = openFaq === idx;
            return (
              <div key={item.q} className="p-4 sm:p-5">
                <button
                  type="button"
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 text-left"
                >
                  <span className="font-display text-sm font-semibold text-[#18181B] sm:text-base">
                    {item.q}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-[#52525B] transition-transform ${
                      isOpen ? 'rotate-180 text-[#2563EB]' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <p className="mt-2.5 text-xs leading-relaxed text-[#52525B] sm:text-sm">
                    {item.a}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 9. Final Studio CTA */}
      <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
        <div className="relative overflow-hidden rounded-3xl bg-[#18181B] px-6 py-10 text-center text-white shadow-xl sm:px-12 sm:py-14">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              background:
                'radial-gradient(55% 70% at 50% 0%, rgba(37,99,235,0.55) 0%, rgba(16,185,129,0.25) 50%, rgba(24,24,27,0) 100%)',
            }}
          />
          <div className="relative mx-auto max-w-2xl">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-blue-200">
              <Bookmark className="h-3.5 w-3.5" />
              100% Student-First · Free Forever
            </span>
            <h2 className="font-display mt-4 text-2xl font-bold tracking-tight sm:text-4xl">
              Start your smoothest collaborative class today
            </h2>
            <p className="mt-3 text-sm text-zinc-300 sm:text-base">
              Zero student accounts. Live 120–240Hz zoom, scroll, code &amp; ink reflection.
              Download everything offline forever.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <Link
                to="/hub"
                className="inline-flex items-center gap-2 rounded-xl bg-[#2563EB] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#1D4ED8]"
              >
                Create Free Room
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/demo"
                className="inline-flex items-center gap-2 rounded-xl border border-white/20 bg-white/10 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/20"
              >
                <FileText className="h-4 w-4" />
                Try Demo Room
              </Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t border-[#E2DFD7] py-8 text-center text-xs text-[#52525B]">
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          StudyTogether — Built with React 19, TypeScript, WebRTC, PDF.js, Pyodide &amp; Cloudflare
          Workers / Durable Objects / R2.
        </div>
      </footer>
    </div>
  );
}
