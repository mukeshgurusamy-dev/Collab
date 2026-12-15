import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Bookmark,
  BrainCircuit,
  Check,
  CheckCircle2,
  ChevronDown,
  Code2,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderArchive,
  Gauge,
  Headphones,
  Layers,
  LayoutGrid,
  Lock,
  MessageSquare,
  Mic,
  Minus,
  Monitor,
  PenTool,
  Play,
  Radio,
  ScanText,
  ShieldCheck,
  Sparkles,
  Terminal,
  Timer,
  Users,
  Volume2,
  Zap,
} from 'lucide-react';
import { usePwaInstall } from '../lib/pwa';

type ShowcaseTab = 'code' | 'voice' | 'grid' | 'replay' | 'pack';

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

const COMPARISON_ROWS: Array<{
  feature: string;
  st: string;
  meet: string;
  miro: string;
  replit: string;
}> = [
  {
    feature: 'Zero student account (6-char password join)',
    st: 'Yes',
    meet: 'Partial',
    miro: 'No',
    replit: 'No',
  },
  {
    feature: 'Two-Layer Teaching Glass over live 22+ language code',
    st: 'Yes',
    meet: 'No',
    miro: 'No',
    replit: 'No',
  },
  {
    feature: '120–240Hz smooth live ink, laser & scroll sync',
    st: 'Yes',
    meet: 'No',
    miro: 'Partial',
    replit: 'No',
  },
  {
    feature: 'Concurrent ("At a Time") + Turn-Taking + Private Draft (Ctrl+S)',
    st: 'Yes',
    meet: 'No',
    miro: 'Partial',
    replit: 'Partial',
  },
  {
    feature: 'Selective Voice Room (Everyone / Staff / Private Whispers)',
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
    feature: 'Low-Data Mode (~87% savings) + Private Local Files + FSRS Cards',
    st: 'Yes',
    meet: 'No',
    miro: 'No',
    replit: 'No',
  },
];

const FAQS = [
  {
    q: 'Do students need an account or paid plan to join a classroom?',
    a: 'Never. Only the room creator signs in so room ownership and controls survive refreshes. Students open the link, enter their display name and the 6-character case-sensitive password, and enter once admitted.',
  },
  {
    q: 'How does Two-Layer Teaching Glass work over code without breaking it?',
    a: 'Every file in StudyTogether runs on two clean layers: Layer 1 is the interactive, runnable file (22+ programming languages, CSV/XLSX tables, DOCX, Markdown, PDFs, or Images), and Layer 2 is a Retina visual teaching canvas locked to the exact lines of code. Teachers and editors can draw arrows, highlight loops, and place labels over code without ever inserting a single character into the source file.',
  },
  {
    q: 'What is the difference between "At a Time" and "One After Another" collaboration?',
    a: 'The creator sets the mode per file. In "At a Time" (Concurrent) mode, everyone with edit access works together simultaneously with zero forced scroll hijacking. In "One After Another" (Turn-Taking) mode, one member holds the turn and drives scroll, zoom, and PDF page navigation for that file until they click Stop Turn. In any mode, Private Draft lets you work silently and press Ctrl+S when ready to Push Live or discard.',
  },
  {
    q: 'Are private voice whispers and Private Local Files truly private?',
    a: 'Yes. In the Selective Studio Voice Room, audio tracks are gated at the WebRTC sender level (0 packets sent to excluded peers), and class audio recording captures only public "Everyone" speech. Private Local Files and Private Notes are stored 100% in your own browser IndexedDB — never uploaded to the server or visible to anyone else.',
  },
  {
    q: 'What is inside the 2-Folder Download Study Pack?',
    a: 'Your native ZIP contains two clean folders: "1. Clean Originals/" (untouched uploaded files for fresh exam practice) and "2. With Class Work & Notes/" (Whiteboard PNG, vector-annotated PDFs, annotated images, runnable final code + visual drawing snapshots, Saved Moment Bookmarks, Threaded Class Comments PDF, Private Notes placed right under each linked file, and an optional standalone offline Step-by-Step-Replay.html with synced class audio).',
  },
  {
    q: 'What happens if my internet drops mid-class, and what are the room limits?',
    a: 'Your personal notes, private files, and queued questions stay safely stored on your device and sync automatically when you reconnect. Rooms support up to 3 active PDFs (20 MB each), 5 active images (5 MB each), 10 code/document files (25 MB each), 1 video (50 MB), up to 4 live grid panels, and 72-hour export retention.',
  },
];

export default function HomePage() {
  const navigate = useNavigate();
  const { promptInstall } = usePwaInstall();
  const [showcaseTab, setShowcaseTab] = useState<ShowcaseTab>('code');
  const [showGlassLayer, setShowGlassLayer] = useState(true);
  const [demoCollabMode, setDemoCollabMode] = useState<'concurrent' | 'turn'>('concurrent');
  const [demoReplaySpeed, setDemoReplaySpeed] = useState<number>(1.5);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [installNotice, setInstallNotice] = useState<string | null>(null);

  const handleDownloadClick = async () => {
    const res = await promptInstall();
    if (res === 'ios-guide') {
      setInstallNotice('On iPhone/iPad: tap Share in Safari, then choose "Add to Home Screen".');
    } else if (res === 'unavailable') {
      navigate('/hub');
    }
  };

  const renderCell = (val: string, highlight = false) => {
    if (val === 'Yes') {
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
            highlight
              ? 'bg-emerald-600 text-white'
              : 'bg-emerald-50 text-emerald-700'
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
      {/* 1. Crisp Sticky SaaS Header */}
      <header className="sticky top-0 z-30 border-b border-[#E2DFD7]/90 bg-[#F8F7F4]/90 backdrop-blur-md safe-top safe-x">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3 sm:h-16 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
          <Link to="/" className="flex shrink-0 items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#18181B] text-xs font-bold text-[#F8F7F4] shadow-xs">
              ST
            </span>
            <div className="flex items-center gap-2">
              <span className="font-display text-base font-bold tracking-tight sm:text-lg">
                StudyTogether
              </span>
              <span className="hidden rounded-full border border-blue-200 bg-[#EFF6FF] px-2 py-0.5 text-[10px] font-semibold text-[#2563EB] md:inline-block">
                Studio
              </span>
            </div>
          </Link>

          <nav className="hidden items-center gap-6 text-sm font-medium text-[#52525B] lg:flex">
            <a href="#showcase" className="transition hover:text-[#18181B]">
              Showcase
            </a>
            <a href="#languages" className="transition hover:text-[#18181B]">
              22+ Languages
            </a>
            <a href="#capabilities" className="transition hover:text-[#18181B]">
              Capabilities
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

      {/* 2. Flagship SaaS Hero */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[420px] opacity-60"
          style={{
            background:
              'radial-gradient(60% 60% at 50% 0%, rgba(37,99,235,0.10) 0%, rgba(21,128,61,0.05) 45%, rgba(248,247,244,0) 100%)',
          }}
        />
        <div className="relative mx-auto max-w-6xl px-4 pb-12 pt-10 sm:px-6 sm:pt-14 xl:pt-18 3xl:max-w-7xl 4xl:max-w-[1680px]">
          <div className="mx-auto max-w-4xl text-center">
            <div className="inline-flex flex-wrap items-center justify-center gap-2 rounded-full border border-[#E2DFD7] bg-white/95 px-3.5 py-1.5 text-xs font-medium text-[#52525B] shadow-2xs">
              <span className="inline-flex items-center gap-1 font-semibold text-[#15803D]">
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                120–240Hz Engine
              </span>
              <span className="text-[#D4D0C5]">·</span>
              <span>22+ Runnable Languages</span>
              <span className="hidden text-[#D4D0C5] sm:inline">·</span>
              <span className="hidden sm:inline">100% Free · Zero Student Signup</span>
            </div>

            <h1 className="font-display mt-6 text-3xl font-bold tracking-tight text-[#18181B] sm:text-5xl lg:text-6xl">
              Teach, code, draw, and speak together —{' '}
              <span className="bg-gradient-to-r from-[#2563EB] to-[#059669] bg-clip-text text-transparent">
                then own the entire class offline.
              </span>
            </h1>

            <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-[#52525B] sm:text-lg">
              One ultra-smooth collaborative classroom replacing Meet, Miro, Replit, and messy PDFs.
              Draw over live runnable code with <strong>Two-Layer Teaching Glass</strong>, whisper
              selectively in <strong>Studio Voice</strong>, and export a{' '}
              <strong>2-Folder Study Pack + Step-by-Step Replay</strong> forever.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                to="/hub"
                className="inline-flex items-center gap-2 rounded-xl bg-[#2563EB] px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[#1D4ED8]"
              >
                Launch Free Classroom
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/demo"
                className="inline-flex items-center gap-2 rounded-xl bg-[#18181B] px-5 py-3 text-sm font-semibold text-white transition hover:bg-zinc-800"
              >
                <Play className="h-4 w-4" />
                Try Interactive Demo
              </Link>
              <button
                type="button"
                onClick={handleDownloadClick}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[#E2DFD7] bg-white px-5 py-3 text-sm font-semibold text-[#18181B] transition hover:bg-[#F1EFEA]"
              >
                <Download className="h-4 w-4" />
                Install App (PWA)
              </button>
            </div>

            {installNotice && (
              <p className="mx-auto mt-4 max-w-lg rounded-lg border border-[#E2DFD7] bg-white px-4 py-2.5 text-xs font-medium text-[#18181B] shadow-2xs">
                {installNotice}
              </p>
            )}
          </div>

          {/* Live Engineering Metrics Strip */}
          <div className="mx-auto mt-10 grid max-w-4xl grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { value: '120–240Hz', label: 'Smooth Ink, Laser & Scroll Bus', icon: Gauge },
              { value: '22+ Langs', label: 'In-Browser & Sandboxed Runners', icon: Code2 },
              { value: '2-Layer', label: 'Non-Destructive Code + Ink Glass', icon: Layers },
              { value: '320px → 4K', label: 'iPhone SE to Classroom Smart TV', icon: Monitor },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-[#E2DFD7] bg-white/95 p-3.5 text-left shadow-2xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-display text-lg font-bold tracking-tight text-[#18181B] sm:text-xl">
                    {stat.value}
                  </span>
                  <stat.icon className="h-4 w-4 text-[#2563EB]" />
                </div>
                <p className="mt-1 text-[11px] font-medium text-[#52525B]">{stat.label}</p>
              </div>
            ))}
          </div>

          {/* 3. Interactive 5-Tab Live Product Studio Showcase */}
          <div
            id="showcase"
            className="mt-12 overflow-hidden rounded-2xl border border-[#E2DFD7] bg-white shadow-lg"
          >
            {/* Studio Window Chrome + 5 Feature Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2DFD7] bg-[#F8F7F4] px-4 py-3 sm:px-6">
              <div className="flex items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-red-400" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                </div>
                <span className="font-display text-xs font-bold text-[#18181B] sm:text-sm">
                  Algorithms &amp; Systems — Live Studio
                </span>
                <span className="hidden items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-[#15803D] sm:inline-flex">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  Live · 120Hz
                </span>
              </div>

              <div className="no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-[#E2DFD7] bg-white p-1 text-xs font-semibold">
                {(
                  [
                    { id: 'code', label: 'Code + 2-Layer Glass', icon: Code2 },
                    { id: 'voice', label: 'Selective Voice', icon: Headphones },
                    { id: 'grid', label: '4-Grid & Modes', icon: LayoutGrid },
                    { id: 'replay', label: 'Step Replay', icon: Play },
                    { id: 'pack', label: 'Download Pack', icon: FolderArchive },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setShowcaseTab(t.id)}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 transition ${
                      showcaseTab === t.id
                        ? 'bg-[#18181B] text-white shadow-xs'
                        : 'text-[#52525B] hover:bg-[#F1EFEA] hover:text-[#18181B]'
                    }`}
                  >
                    <t.icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Interactive Tab Panels */}
            <div className="p-4 sm:p-6">
              {showcaseTab === 'code' && (
                <div className="grid gap-5 lg:grid-cols-3">
                  <div className="overflow-hidden rounded-xl border border-[#E2DFD7] bg-[#141417] text-zinc-100 lg:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-[#1B1B20] px-3.5 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        <FileCode2 className="h-3.5 w-3.5 text-blue-400" />
                        <span className="font-mono-code font-semibold">dijkstra.py</span>
                        <span className="rounded bg-emerald-600/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          Python · In-Browser
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowGlassLayer((v) => !v)}
                          className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                            showGlassLayer
                              ? 'border-blue-500 bg-blue-600 text-white'
                              : 'border-zinc-700 bg-zinc-900 text-zinc-300'
                          }`}
                        >
                          {showGlassLayer ? (
                            <Eye className="h-3 w-3" />
                          ) : (
                            <EyeOff className="h-3 w-3" />
                          )}
                          Layer 2 Glass: {showGlassLayer ? 'ON' : 'OFF'}
                        </button>
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white">
                          <Play className="h-3 w-3" /> Run
                        </span>
                      </div>
                    </div>

                    {/* Active Line Presence Bar */}
                    <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 bg-[#18181D] px-3.5 py-1.5 text-[10px]">
                      <span className="uppercase tracking-wider text-zinc-400">Active Lines:</span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#2563EB] px-2 py-0.5 font-semibold text-white">
                        Mukesh (Creator) · L4
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 font-semibold text-white">
                        Ajay (Editor) · L8
                      </span>
                    </div>

                    {/* Two-Layer Code + Visual Glass Stage */}
                    <div className="relative p-4 font-mono-code text-xs leading-6">
                      {[
                        ['1', 'import heapq'],
                        ['2', 'def shortest_path(graph, start):'],
                        ['3', '    dist = {start: 0}'],
                        ['4', '    pq = [(0, start)]  # Min-heap priority queue'],
                        ['5', '    while pq:'],
                        ['6', '        cost, node = heapq.heappop(pq)'],
                        ['7', '        for nxt, w in graph[node]:'],
                        ['8', '            if cost + w < dist.get(nxt, 1e9):'],
                        ['9', '                dist[nxt] = cost + w'],
                      ].map(([num, line]) => (
                        <div
                          key={num}
                          className={`flex gap-3 rounded px-1 ${
                            num === '4'
                              ? 'bg-blue-500/15'
                              : num === '8'
                              ? 'bg-emerald-500/15'
                              : ''
                          }`}
                        >
                          <span className="w-4 select-none text-right text-zinc-500">{num}</span>
                          <span className="overflow-x-auto whitespace-pre text-zinc-200">{line}</span>
                        </div>
                      ))}

                      {/* Interactive Layer 2 Non-Destructive Ink Overlay */}
                      {showGlassLayer && (
                        <svg
                          viewBox="0 0 600 220"
                          className="pointer-events-none absolute inset-0 h-full w-full"
                          aria-hidden="true"
                        >
                          <rect
                            x="36"
                            y="76"
                            width="255"
                            height="26"
                            rx="6"
                            fill="rgba(37,99,235,0.16)"
                            stroke="#60A5FA"
                            strokeWidth="2"
                            strokeDasharray="6 4"
                          />
                          <path
                            d="M 410 46 Q 365 62 300 86"
                            fill="none"
                            stroke="#F59E0B"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                          />
                          <path
                            d="M 300 86 L 311 78 M 300 86 L 310 92"
                            fill="none"
                            stroke="#F59E0B"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                          />
                          <rect
                            x="412"
                            y="26"
                            width="174"
                            height="32"
                            rx="8"
                            fill="#F59E0B"
                          />
                          <text
                            x="499"
                            y="46"
                            textAnchor="middle"
                            fill="#18181B"
                            fontSize="11"
                            fontWeight="700"
                            fontFamily="Inter, system-ui, sans-serif"
                          >
                            O((V+E) log V) — Never edits code!
                          </text>
                        </svg>
                      )}
                    </div>

                    {/* Synced Program Output */}
                    <div className="border-t border-emerald-900/60 bg-emerald-950/35 px-4 py-2.5 font-mono-code text-[11px] text-emerald-200">
                      <div className="mb-1 flex items-center gap-1.5 font-sans text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                        <Terminal className="h-3 w-3" /> Synced Output · Pyodide WASM · 14ms
                      </div>
                      {'{"A": 0, "B": 2, "C": 5, "D": 6}'}
                    </div>
                  </div>

                  {/* Right Explanation Card */}
                  <div className="flex flex-col justify-between gap-4 rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-4">
                    <div className="space-y-3">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#EFF6FF] px-2.5 py-0.5 text-[11px] font-semibold text-[#2563EB]">
                        <Sparkles className="h-3 w-3" /> Patent-Worthy Teaching UX
                      </span>
                      <h3 className="font-display text-lg font-bold">
                        Two-Layer Teaching Glass over 22+ Languages
                      </h3>
                      <p className="text-xs leading-relaxed text-[#52525B]">
                        Toggle <strong>Layer 2 Glass</strong> above. Teachers circle base cases,
                        draw recursion trees, and label Big-O complexity right on top of live
                        Python, C++, Java, Rust, or SQL — while Layer 1 stays 100% clean, runnable
                        code.
                      </p>
                      <div className="space-y-2 pt-1 text-xs">
                        <div className="flex items-start gap-2 rounded-lg border border-[#E2DFD7] bg-white p-2.5">
                          <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-600" />
                          <div>
                            <strong className="block text-[#18181B]">Private Draft (`Ctrl+S`)</strong>
                            <span className="text-[11px] text-[#52525B]">
                              Edit code or sketch privately without distracting the class. Press{' '}
                              <kbd className="rounded border px-1 font-mono-code text-[10px]">
                                Ctrl+S
                              </kbd>{' '}
                              when ready to Push Live.
                            </span>
                          </div>
                        </div>
                        <div className="flex items-start gap-2 rounded-lg border border-[#E2DFD7] bg-white p-2.5">
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          <div>
                            <strong className="block text-[#18181B]">Per-User Undo &amp; Redo</strong>
                            <span className="text-[11px] text-[#52525B]">
                              Your Undo only reverts your own strokes &amp; moves — never erases a
                              teammate&apos;s work.
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                    <Link
                      to="/hub"
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#18181B] px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800"
                    >
                      Open Code Studio <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </div>
              )}

              {showcaseTab === 'voice' && (
                <div className="grid gap-5 lg:grid-cols-3">
                  <div className="space-y-4 rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-4 sm:p-5 lg:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-600 text-white">
                          <Headphones className="h-4 w-4" />
                        </span>
                        <div>
                          <p className="font-display text-sm font-bold">
                            Selective Studio Voice Room
                          </p>
                          <p className="text-[11px] text-[#52525B]">
                            Opus 48kHz · Hardware AEC3 · 0-Packet Privacy Gating
                          </p>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3 py-1 text-xs font-semibold text-white">
                        <Mic className="h-3.5 w-3.5 animate-pulse" /> Hold SPACE to Talk
                      </span>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      {[
                        {
                          role: 'Creator',
                          targets: ['Everyone', 'Editors Only', 'Select People'],
                          accent: 'border-blue-200 bg-[#EFF6FF]/60',
                        },
                        {
                          role: 'Editors',
                          targets: ['Everyone', 'Creator Only', 'Select People'],
                          accent: 'border-emerald-200 bg-emerald-50/60',
                        },
                        {
                          role: 'Students',
                          targets: ['Creator & Editors', 'Select People', 'Everyone (if enabled)'],
                          accent: 'border-amber-200 bg-amber-50/60',
                        },
                      ].map((card) => (
                        <div
                          key={card.role}
                          className={`rounded-xl border p-3 text-xs ${card.accent}`}
                        >
                          <p className="font-bold text-[#18181B]">{card.role} can speak to:</p>
                          <ul className="mt-2 space-y-1 text-[11px] text-[#52525B]">
                            {card.targets.map((t) => (
                              <li key={t} className="flex items-center gap-1.5">
                                <Check className="h-3 w-3 text-emerald-600" />
                                {t}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <Lock className="h-3.5 w-3.5 text-amber-700" />
                        Private Whisper Active: Talking to Mukesh &amp; Priya only
                      </span>
                      <span className="rounded bg-white/80 px-2 py-0.5 text-[10px] font-semibold">
                        Excluded from Class Replay Audio
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col justify-between gap-3 rounded-xl border border-[#E2DFD7] bg-white p-4">
                    <div className="space-y-2.5 text-xs">
                      <h3 className="font-display text-base font-bold">
                        Audio Engineered for Real Classrooms
                      </h3>
                      <p className="leading-relaxed text-[#52525B]">
                        In Google Meet, asking one clarifying question interrupts 40 people. In
                        StudyTogether, students whisper directly to the Creator or a study partner
                        while the teacher&apos;s voice automatically ducks background voices by
                        −12 dB.
                      </p>
                      <ul className="space-y-1.5 pt-1 text-[11px] text-[#52525B]">
                        <li className="flex items-center gap-2">
                          <Volume2 className="h-3.5 w-3.5 text-[#2563EB]" />
                          Teacher Priority Ducking (−12 dB auto-focus)
                        </li>
                        <li className="flex items-center gap-2">
                          <Radio className="h-3.5 w-3.5 text-emerald-600" />
                          Public-only class audio auto-synced to Replay
                        </li>
                        <li className="flex items-center gap-2">
                          <ShieldCheck className="h-3.5 w-3.5 text-violet-600" />
                          Zero-packet track gating (not just UI mute)
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
              )}

              {showcaseTab === 'grid' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#18181B]">Per-File Collaboration:</span>
                      <button
                        type="button"
                        onClick={() => setDemoCollabMode('concurrent')}
                        className={`cursor-pointer rounded-lg px-2.5 py-1 font-semibold transition ${
                          demoCollabMode === 'concurrent'
                            ? 'bg-[#2563EB] text-white'
                            : 'border border-[#E2DFD7] bg-white text-[#52525B]'
                        }`}
                      >
                        At a Time (Concurrent)
                      </button>
                      <button
                        type="button"
                        onClick={() => setDemoCollabMode('turn')}
                        className={`cursor-pointer rounded-lg px-2.5 py-1 font-semibold transition ${
                          demoCollabMode === 'turn'
                            ? 'bg-amber-600 text-white'
                            : 'border border-[#E2DFD7] bg-white text-[#52525B]'
                        }`}
                      >
                        One After Another (Turn-Taking)
                      </button>
                    </div>
                    <span className="text-[11px] text-[#52525B]">
                      {demoCollabMode === 'concurrent'
                        ? 'Everyone edits together — scroll sync paused so nobody gets yanked.'
                        : 'Active turn holder drives live scroll, zoom & PDF pages on this file.'}
                    </span>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl border-2 border-emerald-500 bg-emerald-50/30 p-3.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                          GRID 1 · LIVE
                        </span>
                        <span className="font-mono-code text-[10px] text-emerald-700">p. 18/42</span>
                      </div>
                      <p className="mt-2 font-semibold text-[#18181B]">OS_Scheduling.pdf</p>
                      <p className="mt-1 text-[11px] text-[#52525B]">
                        Shared Live Board — followers see smooth 120Hz scroll, zoom &amp; ink.
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-3.5 text-xs">
                      <span className="rounded-full border border-[#E2DFD7] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#52525B]">
                        GRID 2
                      </span>
                      <p className="mt-2 font-semibold text-[#18181B]">Shared Whiteboard</p>
                      <p className="mt-1 text-[11px] text-[#52525B]">
                        Blank, Dot, Grid, Ruled, or Cornell paper with per-panel zoom.
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-3.5 text-xs">
                      <span className="rounded-full border border-[#E2DFD7] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#52525B]">
                        GRID 3
                      </span>
                      <p className="mt-2 font-semibold text-[#18181B]">lab_results.csv</p>
                      <p className="mt-1 text-[11px] text-[#52525B]">
                        Editable spreadsheet table + Layer 2 teaching ink overlay.
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-3.5 text-xs">
                      <span className="rounded-full border border-[#E2DFD7] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#52525B]">
                        GRID 4
                      </span>
                      <p className="mt-2 font-semibold text-[#18181B]">solution.cpp</p>
                      <p className="mt-1 text-[11px] text-[#52525B]">
                        Live C++ compiler with shared stdin &amp; individual scrollbars.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {showcaseTab === 'replay' && (
                <div className="space-y-4 rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#2563EB]">
                        Online &amp; 100% Offline Forever
                      </span>
                      <h3 className="font-display text-base font-bold text-[#18181B]">
                        Khan-Academy-Style Step-by-Step Session Replay
                      </h3>
                    </div>
                    <div className="flex items-center gap-1 rounded-lg border border-[#E2DFD7] bg-white p-0.5 text-xs">
                      {[0.5, 1, 1.5, 2, 4].map((spd) => (
                        <button
                          key={spd}
                          type="button"
                          onClick={() => setDemoReplaySpeed(spd)}
                          className={`cursor-pointer rounded-md px-2 py-1 font-semibold ${
                            demoReplaySpeed === spd
                              ? 'bg-[#2563EB] text-white'
                              : 'text-[#52525B] hover:bg-[#F1EFEA]'
                          }`}
                        >
                          {spd}×
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {[
                      '1. Whiteboard Intro',
                      '2. dijkstra.py',
                      '3. ▶ Run Output (14ms)',
                      '4. OS_Scheduling.pdf · p.18',
                      '5. ★ Saved Bookmark',
                    ].map((ch, idx) => (
                      <span
                        key={ch}
                        className={`rounded-full border px-2.5 py-1 font-semibold ${
                          idx === 1
                            ? 'border-[#2563EB] bg-[#2563EB] text-white'
                            : 'border-[#E2DFD7] bg-white text-[#52525B]'
                        }`}
                      >
                        {ch}
                      </span>
                    ))}
                  </div>

                  <div className="rounded-xl border border-[#E2DFD7] bg-white p-3.5 text-xs">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[#E2DFD7]">
                      <div className="h-full w-3/5 rounded-full bg-gradient-to-r from-[#2563EB] to-emerald-500" />
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#52525B]">
                      <span className="font-mono-code font-semibold text-[#18181B]">
                        04:12 / 07:05 · Step 48/79 ({demoReplaySpeed}×)
                      </span>
                      <span className="inline-flex items-center gap-2 font-semibold text-emerald-700">
                        <Volume2 className="h-3.5 w-3.5" /> Synced Class Audio + Idle-Pause Compression
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {showcaseTab === 'pack' && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-[#E2DFD7] bg-[#F8F7F4] p-4 text-xs">
                    <div className="flex items-center gap-2 font-display text-sm font-bold text-[#18181B]">
                      <FolderArchive className="h-4 w-4 text-[#2563EB]" />
                      1. Clean Originals/
                    </div>
                    <p className="mt-1 text-[11px] text-[#52525B]">
                      Untouched uploaded files before any drawing or editing — ideal for fresh exam
                      practice.
                    </p>
                    <ul className="mt-3 space-y-1.5 font-mono-code text-[11px] text-[#18181B]">
                      <li className="rounded bg-white px-2.5 py-1.5">OS_Scheduling.pdf</li>
                      <li className="rounded bg-white px-2.5 py-1.5">dijkstra.py</li>
                      <li className="rounded bg-white px-2.5 py-1.5">lab_results.csv</li>
                    </ul>
                  </div>

                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 text-xs">
                    <div className="flex items-center gap-2 font-display text-sm font-bold text-[#18181B]">
                      <FolderArchive className="h-4 w-4 text-emerald-600" />
                      2. With Class Work &amp; Notes/
                    </div>
                    <p className="mt-1 text-[11px] text-[#52525B]">
                      Real native PDFs, PNGs, runnable final code, Private Notes right underneath
                      each file, and Offline Replay.
                    </p>
                    <ul className="mt-3 space-y-1.5 font-mono-code text-[11px] text-[#18181B]">
                      <li className="rounded bg-white px-2.5 py-1.5">Whiteboard.png</li>
                      <li className="rounded bg-white px-2.5 py-1.5">
                        OS_Scheduling (annotated).pdf + My Private Notes
                      </li>
                      <li className="rounded bg-white px-2.5 py-1.5">
                        dijkstra (final).py + dijkstra (with-drawings).png
                      </li>
                      <li className="rounded bg-white px-2.5 py-1.5">
                        Class-Comments.pdf + Saved-Bookmarks/
                      </li>
                      <li className="rounded border border-blue-200 bg-[#EFF6FF] px-2.5 py-1.5 font-semibold text-[#2563EB]">
                        Step-by-Step-Replay.html (works offline forever!)
                      </li>
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 4. 22+ Programming Languages & Universal File Engine */}
      <section id="languages" className="border-t border-[#E2DFD7] bg-white py-14 sm:py-16">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">
                Universal Code &amp; File Studio
              </p>
              <h2 className="font-display mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">
                22 runnable programming languages + every study file you use
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[#52525B]">
                Run Python, JavaScript, SQL, and HTML/CSS live right in the browser, or compile C,
                C++, Java, Rust, Go, Swift, Haskell, and Zig in sandboxed runners — all with
                Two-Layer Teaching Glass, shared stdin, and live active-line presence.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
              {['PDF', 'CSV / XLSX', 'DOCX', 'Markdown', 'Mermaid', 'Images + OCR', 'Video'].map(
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

      {/* 5. Modern Bento Capabilities Grid */}
      <section
        id="capabilities"
        className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-18 3xl:max-w-7xl 4xl:max-w-[1680px]"
      >
        <div className="max-w-2xl">
          <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">
            Engineered for Speed &amp; Student Freedom
          </p>
          <h2 className="font-display mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">
            Every detail built for real classrooms and exam-week study groups
          </h2>
        </div>

        <div className="mt-9 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 5xl:grid-cols-4">
          {[
            {
              icon: Zap,
              title: '120–240Hz Zero-Lag Sync Bus',
              desc: 'Coalesced pointer events, zero-re-render requestAnimationFrame overlays, and broadcast-first Durable Object relays keep ink, lasers, and scrolling buttery smooth.',
            },
            {
              icon: Users,
              title: 'Concurrent + Turn-Taking Modes',
              desc: 'Switch any file between "At a Time" (simultaneous co-editing) and "One After Another" (turn holder drives live scroll, zoom & PDF pages).',
            },
            {
              icon: EyeOff,
              title: 'Private Draft (Ctrl+S → Push Live)',
              desc: 'Draft solutions silently without distracting others. Press Ctrl+S when finished to Push Live to everyone or discard cleanly.',
            },
            {
              icon: Radio,
              title: 'Follow Live vs Free View',
              desc: 'Explore earlier slides, code, or private files freely on your own — then tap Follow Live to snap smoothly back to the presenter.',
            },
            {
              icon: Monitor,
              title: 'Screen Share + Low-Data Mode',
              desc: 'Share screen with mixed audio and auto-recording. Students on slow cellular connections can pause video to save ~87% data while ink, audio & code stay live.',
            },
            {
              icon: MessageSquare,
              title: 'Threaded Comments, @mentions & LaTeX',
              desc: 'Ask immediately or anonymously with spatial pins, visual reply trees, @mention chimes, file attachments, and KaTeX math ($E = mc^2$).',
            },
            {
              icon: Lock,
              title: 'Private Local Files & Multi-File Notes',
              desc: 'Keep personal PDFs, code, and notes in 100% local browser IndexedDB. Attach notes to multiple class files so they land right below each file in your ZIP.',
            },
            {
              icon: BrainCircuit,
              title: 'FSRS Flashcards & Snapshot Bookmarks',
              desc: 'Turn any Q&A or note into an FSRS spaced-repetition flashcard (with Anki CSV export), and save 1-click visual moment bookmarks.',
            },
            {
              icon: Timer,
              title: 'Focus Pomodoro, Noise, Polls & OCR',
              desc: 'Synced study timers, 0-KB Web Audio Brown/Pink/Rain focus noise, anonymous Concept Check polls, Live Captions (CC), and offline image OCR.',
            },
            {
              icon: PenTool,
              title: 'Rich Vector Board & Per-User Undo',
              desc: 'Pen, highlighter, arrows, rectangles, editable text labels, laser pointer, drag-to-move, custom thickness, and 5 paper templates with personal light/dark mode.',
            },
            {
              icon: FileSpreadsheet,
              title: 'Live Spreadsheets, DOCX & Mermaid',
              desc: 'Edit CSV/XLSX tables, preview DOCX, render Markdown & Mermaid diagrams live — all with synchronized collaborative edits and Layer 2 ink.',
            },
            {
              icon: ScanText,
              title: '100% Responsive: iPhone SE to 4K TV',
              desc: 'Thumb-zone mobile drawing dock, edge-safe bottom sheets, @container panels, iOS keyboard-safe drawers, and 10-foot 4K Smart TV scaling.',
            },
          ].map((item) => (
            <div
              key={item.title}
              className="group rounded-2xl border border-[#E2DFD7] bg-white p-5 transition hover:border-[#2563EB]/40 hover:shadow-sm"
            >
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#EFF6FF] text-[#2563EB] transition group-hover:bg-[#2563EB] group-hover:text-white">
                <item.icon className="h-4 w-4" />
              </span>
              <h3 className="font-display mt-3.5 text-base font-bold text-[#18181B]">
                {item.title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#52525B] sm:text-sm">
                {item.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* 6. StudyTogether vs Legacy Tools Comparison Matrix */}
      <section id="compare" className="border-t border-[#E2DFD7] bg-white py-14 sm:py-16">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">
              Why Students &amp; Teachers Switch
            </p>
            <h2 className="font-display mt-1.5 text-2xl font-bold tracking-tight sm:text-3xl">
              One studio instead of five disconnected apps
            </h2>
          </div>

          <div className="mt-8 overflow-x-auto rounded-2xl border border-[#E2DFD7]">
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

      {/* 7. 5-Step Classroom Flow */}
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-16 3xl:max-w-7xl 4xl:max-w-[1680px]">
        <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
          From zero to live classroom in 10 seconds
        </h2>
        <div className="mt-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[
            ['01 · Create', 'Open a room and get a fixed 6-char password + shareable invite card.'],
            ['02 · Admit', 'Students join with zero signup via Waiting Room or Auto-Admit.'],
            ['03 · Teach & Code', 'Run 22+ languages, annotate PDFs/CSVs, or split into 4 live grids.'],
            ['04 · Speak & Discuss', 'Use Selective Voice whispers, threaded @mentions, and live polls.'],
            ['05 · Own Forever', 'Export your 2-Folder Study Pack ZIP + Offline Step-by-Step Replay.'],
          ].map(([step, text]) => (
            <div
              key={step}
              className="rounded-xl border border-[#E2DFD7] bg-white p-4 shadow-2xs"
            >
              <div className="font-mono-code text-xs font-bold text-[#2563EB]">{step}</div>
              <p className="mt-2 text-xs leading-relaxed text-[#52525B] sm:text-sm">{text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* 8. Interactive FAQ Accordion */}
      <section id="faq" className="border-t border-[#E2DFD7] bg-white py-14 sm:py-16">
        <div className="mx-auto max-w-4xl px-4 sm:px-6">
          <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
            Frequently asked questions
          </h2>
          <div className="mt-7 divide-y divide-[#E2DFD7] rounded-2xl border border-[#E2DFD7] bg-[#F8F7F4]/50">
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
        </div>
      </section>

      {/* 9. Final High-Conversion Studio CTA */}
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 3xl:max-w-7xl 4xl:max-w-[1680px]">
        <div className="relative overflow-hidden rounded-3xl bg-[#18181B] px-6 py-10 text-center text-white shadow-xl sm:px-12 sm:py-14">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              background:
                'radial-gradient(55% 70% at 50% 0%, rgba(37,99,235,0.55) 0%, rgba(16,185,129,0.22) 50%, rgba(24,24,27,0) 100%)',
            }}
          />
          <div className="relative mx-auto max-w-2xl">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-blue-200">
              <Bookmark className="h-3.5 w-3.5" />
              Built 100% for Students &amp; Teachers
            </span>
            <h2 className="font-display mt-4 text-2xl font-bold tracking-tight sm:text-4xl">
              Ready to run your smoothest study session ever?
            </h2>
            <p className="mt-3 text-sm text-zinc-300 sm:text-base">
              Start a classroom in seconds — zero student signup, 22+ runnable languages, selective
              voice, and permanent offline Study Packs.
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
                Explore Demo Room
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
