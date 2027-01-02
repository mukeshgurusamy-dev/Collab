import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Download,
  FileArchive,
  Files,
  Lock,
  NotebookPen,
  Package,
  Play,
  Square,
  Video,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  getPrivateNotesForRoom,
  type PrivateNoteRecord,
} from '../lib/offline-db';
import {
  buildStudyPackZip,
  type ExportSnapshot,
  type PackMode,
} from '../engine/export-builder';

function safeFilename(raw: string): string {
  return raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim() || 'Collab';
}

export default function ExportPage() {
  const { roomId = '' } = useParams();
  const [snapshot, setSnapshot] = useState<ExportSnapshot | null>(null);
  const [privateNotes, setPrivateNotes] = useState<PrivateNoteRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ pct: number; label: string } | null>(null);

  const [packMode, setPackMode] = useState<PackMode>('both');
  const [includePrivateNotes, setIncludePrivateNotes] = useState(true);
  const [includeReplay, setIncludeReplay] = useState(true);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [selectedRecordingKeys, setSelectedRecordingKeys] = useState<string[]>([]);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [purging, setPurging] = useState(false);

  useEffect(() => {
    if (!snapshot?.mediaExpiresAt || snapshot.mediaPurgedAt) return;
    let refreshedAfterExpiry = false;
    const id = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      if (now >= snapshot.mediaExpiresAt! && !refreshedAfterExpiry) {
        refreshedAfterExpiry = true;
        window.setTimeout(async () => {
          try {
            const res = await fetch(`/api/rooms/${roomId}/export`, { credentials: 'same-origin' });
            if (res.ok) {
              const fresh = (await res.json()) as ExportSnapshot;
              setSnapshot(fresh);
            }
          } catch {
            // ignore
          }
        }, 2500);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [roomId, snapshot?.mediaExpiresAt, snapshot?.mediaPurgedAt]);

  const handlePurgeNow = async () => {
    if (!snapshot?.isCreator || purging) return;
    if (
      !window.confirm(
        'Clear all temporary class files, videos, and recordings now? Make sure everyone has finished downloading.'
      )
    ) {
      return;
    }
    setPurging(true);
    try {
      const res = await fetch(`/api/rooms/${roomId}/purge-media`, {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        const data = (await res.json()) as { purgedAt?: number };
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                mediaPurgedAt: data.purgedAt ?? Date.now(),
                recordingChunks: [],
                audioClips: [],
                documents: prev.documents.map((d) => ({ ...d, r2_key: null })),
              }
            : prev
        );
      }
    } finally {
      setPurging(false);
    }
  };

  useEffect(() => {
    api.api.rooms[':roomId'].export
      .$get({ param: { roomId } })
      .then(async (res: Response) => {
        if (!res.ok) {
          setError('You do not have access to this session export.');
          return;
        }
        const data = (await res.json()) as ExportSnapshot;
        setSnapshot(data);
        setSelectedDocIds(data.documents.map((d) => d.id));
        const allRecKeys: string[] = [
          ...data.recordingChunks.map((c) => c.r2_key),
          ...data.documents.filter((d) => d.kind === 'video' && d.r2_key).map((d) => d.r2_key!),
          ...(data.audioClips ?? []).map((a) => a.r2_key),
        ];
        setSelectedRecordingKeys(allRecKeys);
      })
      .catch(() => {
        setError('Could not load session export. Check your connection and try again.');
      });
    void getPrivateNotesForRoom(roomId).then((notes) =>
      setPrivateNotes(notes.filter((n) => n.text.trim().length > 0))
    );
  }, [roomId]);

  const toggleDoc = (docId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  };

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeFilename(filename);
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const toggleRecordingKey = (key: string) => {
    setSelectedRecordingKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleDownload = async () => {
    if (!snapshot || (selectedDocIds.length === 0 && selectedRecordingKeys.length === 0)) return;
    setError(null);
    setBusy(true);
    setProgress({ pct: 4, label: 'Preparing your Study Pack...' });
    try {
      const zipBlob = await buildStudyPackZip(roomId, snapshot, {
        packMode,
        selectedDocIds,
        selectedRecordingKeys,
        includePrivateNotes,
        includeReplay,
        includeLargeMedia: selectedRecordingKeys.length > 0,
        onProgress: (pct, label) => setProgress({ pct, label }),
      });
      const modeSuffix =
        packMode === 'both'
          ? 'Study-Pack'
          : packMode === 'annotated'
          ? 'Class-Work-And-Notes'
          : 'Clean-Originals';
      triggerDownload(zipBlob, `${snapshot.roomTitle}-${modeSuffix}.zip`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not package Study Pack.');
    } finally {
      setBusy(false);
      window.setTimeout(() => setProgress(null), 1500);
    }
  };

  const allSelected =
    snapshot !== null &&
    snapshot.documents.length > 0 &&
    selectedDocIds.length === snapshot.documents.length;

  const recordingItems: Array<{
    key: string;
    label: string;
    badge: string;
    downloadName: string;
  }> = snapshot
    ? [
        ...snapshot.recordingChunks.map((c) => ({
          key: c.r2_key,
          label: `Screen Recording Part ${c.chunk_index + 1}`,
          badge: `${Math.max(1, Math.round((c.duration_ms || 1000) / 1000))}s · Video`,
          downloadName: `screenshare-part-${c.chunk_index + 1}.webm`,
        })),
        ...snapshot.documents
          .filter((d) => d.kind === 'video' && d.r2_key)
          .map((v) => ({
            key: v.r2_key!,
            label: v.title,
            badge: 'Uploaded Video',
            downloadName: v.title,
          })),
        ...(snapshot.audioClips ?? []).map((a, idx) => ({
          key: a.r2_key,
          label: `Class Voice Audio ${idx + 1}`,
          badge: `${Math.max(1, Math.round((a.duration_ms || 1000) / 1000))}s · Audio`,
          downloadName: `class-voice-${idx + 1}.webm`,
        })),
      ]
    : [];

  const hasRecordings = recordingItems.length > 0;
  const allRecordingsSelected =
    hasRecordings && selectedRecordingKeys.length === recordingItems.length;

  const modeCards: Array<{
    id: PackMode;
    title: string;
    badge?: string;
    desc: string;
    icon: typeof Package;
  }> = [
    {
      id: 'both',
      title: 'Complete Pack',
      badge: 'Recommended',
      desc: 'Clean originals + annotated work, notes & recordings',
      icon: Package,
    },
    {
      id: 'annotated',
      title: 'Class Work & Notes',
      desc: 'Whiteboard, drawings, edited code, notes & recordings',
      icon: NotebookPen,
    },
    {
      id: 'originals',
      title: 'Clean Originals Only',
      desc: 'Untouched uploaded files + optional recordings',
      icon: Files,
    },
  ];

  return (
    <div className="min-h-[100dvh] bg-[#F8F7F4] px-3 py-6 text-[#18181B] safe-top safe-bottom safe-x tv-safe-frame sm:px-6 sm:py-10">
      <div className="mx-auto max-w-2xl 4xl:max-w-3xl 5xl:max-w-4xl">
        {/* Top Navigation */}
        <div className="mb-4 flex items-center justify-between text-xs font-medium text-[#52525B]">
          <Link
            to={`/room/${roomId}`}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-white hover:text-[#18181B]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Room
          </Link>
          <div className="flex items-center gap-2">
            <Link
              to={`/replay/${roomId}`}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E2DFD7] bg-white px-2.5 py-1 text-[#2563EB] hover:bg-[#EFF6FF]"
            >
              <Play className="h-3 w-3" />
              Watch Replay
            </Link>
            <Link to="/hub" className="rounded-lg px-2 py-1 hover:bg-white hover:text-[#18181B]">
              Hub
            </Link>
          </div>
        </div>

        <div className="rounded-2xl border border-[#E2DFD7] bg-white p-5 sm:p-7 shadow-xs">
          {/* Header */}
          <div className="border-b border-[#E2DFD7] pb-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#2563EB]">
              Download Study Pack
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold text-[#18181B]">
              {snapshot?.roomTitle ?? (error ? 'Session unavailable' : 'Loading session...')}
            </h1>
            <p className="mt-1 text-xs text-[#71717A]">
              Opens natively on any phone or laptop — real PDFs, PNGs, and runnable code. Auto-expires
              in 72 hours.
            </p>
          </div>

          {error && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          {/* 20-Minute Post-Class "Delete & Reuse" Download Window Countdown / Cleared Notice */}
          {snapshot?.mediaPurgedAt ? (
            <div className="mt-4 rounded-xl border border-zinc-200 bg-[#F8F7F4] px-4 py-3 text-xs text-[#52525B]">
              <p className="font-semibold text-[#18181B]">
                20-minute download window ended — temporary class files &amp; recordings cleared
              </p>
              <p className="mt-1">
                Storage has been recycled for upcoming classrooms. Your private local notes stored on this device remain available below.
              </p>
            </div>
          ) : snapshot?.mediaExpiresAt ? (() => {
            const remainingMs = Math.max(0, snapshot.mediaExpiresAt - nowTick);
            const mins = Math.floor(remainingMs / 60_000);
            const secs = Math.floor((remainingMs % 60_000) / 1000);
            const isUrgent = remainingMs < 2 * 60_000;
            const isWarn = remainingMs < 5 * 60_000;
            return (
              <div
                className={`mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                  isUrgent
                    ? 'border-red-300 bg-red-50 text-red-800'
                    : isWarn
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : 'border-blue-200 bg-[#EFF6FF] text-[#1E40AF]'
                }`}
              >
                <div>
                  <span className="font-bold">
                    Download window:{' '}
                    {remainingMs === 0
                      ? 'Expiring now...'
                      : `${mins}:${secs.toString().padStart(2, '0')} remaining`}
                  </span>
                  <span className="ml-1.5 opacity-90">
                    — Save your Download Pack before temporary class files &amp; recordings auto-clear.
                  </span>
                </div>
                {snapshot.isCreator && (
                  <button
                    type="button"
                    disabled={purging}
                    onClick={() => void handlePurgeNow()}
                    className="cursor-pointer rounded-lg border border-current/25 bg-white/80 px-2.5 py-1 text-[11px] font-semibold hover:bg-white disabled:opacity-50"
                  >
                    {purging ? 'Clearing...' : 'Clear Files Now'}
                  </button>
                )}
              </div>
            );
          })() : null}

          {snapshot && (
            <div className="mt-5 space-y-5">
              {/* 1. Choose Pack Mode */}
              <div>
                <p className="mb-2.5 text-xs font-semibold text-[#52525B]">
                  1. Choose what to download
                </p>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  {modeCards.map((card) => {
                    const active = packMode === card.id;
                    const Icon = card.icon;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => setPackMode(card.id)}
                        className={`relative flex cursor-pointer flex-col items-start rounded-xl border p-3.5 text-left transition ${
                          active
                            ? 'border-[#2563EB] bg-[#EFF6FF]/60 ring-1 ring-[#2563EB]'
                            : 'border-[#E2DFD7] bg-white hover:border-[#A1A1AA] hover:bg-[#F8F7F4]'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between">
                          <span
                            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg ${
                              active ? 'bg-[#2563EB] text-white' : 'bg-[#F1EFEA] text-[#52525B]'
                            }`}
                          >
                            <Icon className="h-3.5 w-3.5" />
                          </span>
                          {active && (
                            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#2563EB] text-white">
                              <Check className="h-3 w-3" />
                            </span>
                          )}
                        </div>
                        <div className="mt-2.5 flex items-center gap-1.5">
                          <span className="text-xs font-bold text-[#18181B]">{card.title}</span>
                        </div>
                        {card.badge && (
                          <span className="mt-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                            {card.badge}
                          </span>
                        )}
                        <p className="mt-1.5 text-[11px] leading-relaxed text-[#52525B]">
                          {card.desc}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Clean Folder Structure Preview */}
              <div className="rounded-xl bg-[#F8F7F4] px-4 py-3 text-xs text-[#52525B]">
                <p className="font-semibold text-[#18181B]">What&apos;s inside your ZIP:</p>
                <div className="mt-1.5 space-y-1">
                  {(packMode === 'both' || packMode === 'originals') && (
                    <p>
                      <span className="font-semibold text-[#18181B]">1. Clean Originals/</span> —{' '}
                      untouched uploaded files before any drawing or editing
                      {packMode === 'originals' && includeReplay
                        ? ' + offline Step-by-Step Replay'
                        : ''}
                    </p>
                  )}
                  {(packMode === 'both' || packMode === 'annotated') && (
                    <p>
                      <span className="font-semibold text-[#18181B]">
                        2. With Class Work &amp; Notes/
                      </span>{' '}
                      — Whiteboard PNG, annotated PDFs &amp; images, final code + drawings snapshot
                      {includePrivateNotes ? ', your Private Notes right below each file' : ''}
                      {includeReplay ? ', and offline Step-by-Step Replay' : ''}
                    </p>
                  )}
                  {selectedRecordingKeys.length > 0 && (
                    <p>
                      <span className="font-semibold text-[#18181B]">3. Recordings/</span> —{' '}
                      {selectedRecordingKeys.length} selected{' '}
                      {selectedRecordingKeys.length === 1 ? 'recording' : 'recordings'} (screen
                      video &amp; class voice audio)
                    </p>
                  )}
                </div>
              </div>

              {/* 2. Clean Optional Toggles */}
              <div className="space-y-2">
                {packMode !== 'originals' && (
                  <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#E2DFD7] px-4 py-3 hover:bg-[#F8F7F4]">
                    <div>
                      <p className="text-xs font-semibold text-[#18181B]">
                        Include my Private Notes
                        {privateNotes.length > 0 && (
                          <span className="ml-1.5 font-normal text-[#71717A]">
                            ({privateNotes.length} {privateNotes.length === 1 ? 'note' : 'notes'})
                          </span>
                        )}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#71717A]">
                        Placed directly below each file. Uncheck to share a clean pack with classmates.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={includePrivateNotes}
                      onChange={(e) => setIncludePrivateNotes(e.target.checked)}
                      className="h-4 w-4 shrink-0 rounded accent-[#2563EB]"
                    />
                  </label>
                )}

                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#E2DFD7] px-4 py-3 hover:bg-[#F8F7F4]">
                  <div>
                    <p className="text-xs font-semibold text-[#18181B]">
                      Include Offline Step-by-Step Replay
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#71717A]">
                      Play back drawings, code &amp; class audio offline forever. Uncheck for static files only.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={includeReplay}
                    onChange={(e) => setIncludeReplay(e.target.checked)}
                    className="h-4 w-4 shrink-0 rounded accent-[#2563EB]"
                  />
                </label>

                {/* Recordings Checklist — available across ALL 3 Pack Modes */}
                <div className="rounded-xl border border-[#E2DFD7] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Video className="h-4 w-4 shrink-0 text-[#2563EB]" />
                      <div>
                        <p className="text-xs font-semibold text-[#18181B]">
                          Include Class Recordings
                          {hasRecordings && (
                            <span className="ml-1.5 font-normal text-[#71717A]">
                              ({selectedRecordingKeys.length} of {recordingItems.length} selected)
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-[#71717A]">
                          {hasRecordings
                            ? 'Choose which screen recordings, videos & class voice clips to include in your ZIP.'
                            : 'No screen or voice recordings were captured in this session.'}
                        </p>
                      </div>
                    </div>
                    {hasRecordings && (
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedRecordingKeys(
                            allRecordingsSelected ? [] : recordingItems.map((r) => r.key)
                          )
                        }
                        className="shrink-0 cursor-pointer text-[11px] font-semibold text-[#2563EB] hover:underline"
                      >
                        {allRecordingsSelected ? 'Uncheck all' : 'Check all'}
                      </button>
                    )}
                  </div>

                  {hasRecordings && (
                    <div className="mt-2.5 space-y-1.5 border-t border-[#E2DFD7] pt-2.5">
                      {recordingItems.map((item) => {
                        const checked = selectedRecordingKeys.includes(item.key);
                        return (
                          <div
                            key={item.key}
                            className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                              checked ? 'bg-[#F8F7F4] text-[#18181B]' : 'text-[#A1A1AA]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => toggleRecordingKey(item.key)}
                              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                            >
                              {checked ? (
                                <CheckSquare className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                              ) : (
                                <Square className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span className="truncate font-medium">{item.label}</span>
                              <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-[#52525B] ring-1 ring-[#E2DFD7]">
                                {item.badge}
                              </span>
                            </button>
                            <a
                              href={`/api/rooms/${roomId}/media?key=${encodeURIComponent(
                                item.key
                              )}&download=1`}
                              download={item.downloadName}
                              title={`Download ${item.label} directly`}
                              className="shrink-0 rounded p-1 text-[#52525B] hover:bg-white hover:text-[#2563EB]"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Optional Collapsible File Picker */}
              {snapshot.documents.length > 1 && (
                <div className="rounded-xl border border-[#E2DFD7]">
                  <button
                    type="button"
                    onClick={() => setShowFilePicker((v) => !v)}
                    className="flex w-full cursor-pointer items-center justify-between px-4 py-2.5 text-xs font-medium text-[#52525B] hover:text-[#18181B]"
                  >
                    <span>
                      Pick specific files ({selectedDocIds.length} of {snapshot.documents.length}{' '}
                      selected)
                    </span>
                    {showFilePicker ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </button>
                  {showFilePicker && (
                    <div className="border-t border-[#E2DFD7] p-3">
                      <div className="mb-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedDocIds(
                              allSelected ? [] : snapshot.documents.map((d) => d.id)
                            )
                          }
                          className="cursor-pointer text-[11px] font-medium text-[#2563EB] hover:underline"
                        >
                          {allSelected ? 'Deselect all' : 'Select all'}
                        </button>
                      </div>
                      <div className="space-y-1">
                        {snapshot.documents.map((doc) => {
                          const checked = selectedDocIds.includes(doc.id);
                          return (
                            <button
                              key={doc.id}
                              type="button"
                              onClick={() => toggleDoc(doc.id)}
                              className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs ${
                                checked
                                  ? 'bg-[#F8F7F4] text-[#18181B]'
                                  : 'text-[#A1A1AA] hover:bg-[#F8F7F4]'
                              }`}
                            >
                              {checked ? (
                                <CheckSquare className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                              ) : (
                                <Square className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span className="truncate font-medium">
                                {doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Live Progress Bar */}
              {progress && (
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#1D4ED8]">
                    <span>{progress.label}</span>
                    <span>{progress.pct}%</span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-blue-100">
                    <div
                      className="h-full rounded-full bg-[#2563EB] transition-all duration-200"
                      style={{ width: `${Math.min(100, Math.max(4, progress.pct))}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Primary Download Button */}
              <button
                type="button"
                onClick={handleDownload}
                disabled={busy || (selectedDocIds.length === 0 && selectedRecordingKeys.length === 0)}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-4 py-3.5 text-sm font-semibold text-white shadow-xs transition hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FileArchive className="h-4 w-4" />
                {busy ? 'Packaging Study Pack...' : 'Download Study Pack (.zip)'}
              </button>

              <div className="flex items-center gap-2 text-[11px] text-[#71717A]">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                Private notes stay strictly on your device — other participants&apos; notes are never
                included.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
