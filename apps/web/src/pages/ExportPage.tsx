import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Archive,
  BookOpen,
  CheckSquare,
  Download,
  FileText,
  Layers,
  Lock,
  PenTool,
  Square,
  StickyNote,
  Terminal,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  getBookmarksForRoom,
  getFlashcardsForRoom,
  getPrivateFilesForRoom,
  getPrivateNotesForRoom,
  type BookmarkRecord,
  type FlashcardRecord,
  type PrivateFileRecord,
  type PrivateNoteRecord,
} from '../lib/offline-db';
import {
  buildAnkiFlashcardsCsv,
  buildAnnotatedNotesPdf,
  buildFullZipPackage,
  buildReadableIndexHtml,
  type ExportOptions,
  type ExportSnapshot,
} from '../engine/export-builder';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ExportPage() {
  const { roomId = '' } = useParams();
  const [snapshot, setSnapshot] = useState<ExportSnapshot | null>(null);
  const [privateNotes, setPrivateNotes] = useState<PrivateNoteRecord[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkRecord[]>([]);
  const [privateFiles, setPrivateFiles] = useState<PrivateFileRecord[]>([]);
  const [savedFlashcards, setSavedFlashcards] = useState<FlashcardRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ pct: number; label: string } | null>(null);

  // Selective custom download options
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [includePrivateNotes, setIncludePrivateNotes] = useState(true);
  const [includeComments, setIncludeComments] = useState(true);
  const [includeInkOverlays, setIncludeInkOverlays] = useState(true);
  const [includePrivateFiles, setIncludePrivateFiles] = useState(false);

  useEffect(() => {
    api.api.rooms[':roomId'].export.$get({ param: { roomId } }).then(async (res: Response) => {
      if (!res.ok) {
        setError('You do not have access to this session export.');
        return;
      }
      const data = (await res.json()) as ExportSnapshot;
      setSnapshot(data);
      setSelectedDocIds(data.documents.map((d) => d.id));
    });
    void getPrivateNotesForRoom(roomId).then((notes) =>
      setPrivateNotes(notes.filter((n) => n.text.trim().length > 0))
    );
    void getBookmarksForRoom(roomId).then(setBookmarks);
    void getPrivateFilesForRoom(roomId).then(setPrivateFiles);
    void getFlashcardsForRoom(roomId).then(setSavedFlashcards);
  }, [roomId]);

  const privateFilesBytes = useMemo(
    () => privateFiles.reduce((acc, pf) => acc + (pf.blob?.size ?? 0), 0),
    [privateFiles]
  );

  const inkCountByDoc = useMemo(() => {
    const map = new Map<string, number>();
    if (!snapshot) return map;
    for (const op of snapshot.operations) {
      if (op.kind === 'clear' || op.kind === 'undo' || op.kind === 'redo') continue;
      map.set(op.doc_id, (map.get(op.doc_id) ?? 0) + 1);
    }
    return map;
  }, [snapshot]);

  const toggleDoc = (docId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  };

  const buildCurrentOptions = (includeLargeMedia = false): ExportOptions => ({
    selectedDocIds,
    includePrivateNotes,
    includePrivateFiles,
    includeComments,
    includeInkOverlays,
    includeLargeMedia,
    onProgress: (pct, label) => setProgress({ pct, label }),
  });

  const safeFilename = (raw: string) =>
    raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim() || 'StudyTogether';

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

  const handleDownloadPdf = async () => {
    if (!snapshot || selectedDocIds.length === 0) return;
    setError(null);
    setBusy('pdf');
    setProgress({ pct: 25, label: 'Building Annotated PDF...' });
    try {
      const bytes = await buildAnnotatedNotesPdf(roomId, snapshot, buildCurrentOptions(false));
      setProgress({ pct: 100, label: 'PDF Ready!' });
      triggerDownload(
        new Blob([bytes as BlobPart], { type: 'application/pdf' }),
        `${snapshot.roomTitle}-notes.pdf`
      );
    } catch (err) {
      setError(`Could not build PDF: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setBusy(null);
      window.setTimeout(() => setProgress(null), 1200);
    }
  };

  const handleDownloadZip = async (includeLargeMedia = false) => {
    if (!snapshot || selectedDocIds.length === 0) return;
    setError(null);
    setBusy(includeLargeMedia ? 'full-zip' : 'zip');
    setProgress({ pct: 5, label: 'Starting packager...' });
    try {
      const zipBlob = await buildFullZipPackage(
        roomId,
        snapshot,
        buildCurrentOptions(includeLargeMedia)
      );
      const suffix = includeLargeMedia ? 'complete-with-video' : 'study-pack';
      triggerDownload(zipBlob, `${snapshot.roomTitle}-${suffix}.zip`);
    } catch (err) {
      setError(`Could not package ZIP: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setBusy(null);
      window.setTimeout(() => setProgress(null), 1400);
    }
  };

  const handleDownloadHtml = () => {
    if (!snapshot || selectedDocIds.length === 0) return;
    setError(null);
    try {
      const html = buildReadableIndexHtml(
        snapshot,
        includePrivateNotes ? privateNotes : [],
        bookmarks,
        buildCurrentOptions(false)
      );
      triggerDownload(
        new Blob([html], { type: 'text/html;charset=utf-8' }),
        `${snapshot.roomTitle}-study-hub.html`
      );
    } catch (err) {
      setError(`Could not build Study Hub: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  const handleDownloadAnkiCsv = () => {
    if (!snapshot) return;
    setError(null);
    try {
      const csv = buildAnkiFlashcardsCsv(
        snapshot,
        includePrivateNotes ? privateNotes : [],
        savedFlashcards
      );
      triggerDownload(
        new Blob([csv], { type: 'text/csv;charset=utf-8' }),
        `${snapshot.roomTitle}-anki-flashcards.csv`
      );
    } catch (err) {
      setError(`Could not build Anki CSV: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  const allSelected =
    snapshot !== null && snapshot.documents.length > 0 && selectedDocIds.length === snapshot.documents.length;

  return (
    <div className="min-h-screen bg-[#F8F7F4] p-3 sm:p-6 text-[#18181B]">
      <div className="mx-auto max-w-3xl rounded-xl border border-[#E2DFD7] bg-white p-4 sm:p-6">
        <div className="flex items-center justify-between border-b border-[#E2DFD7] pb-4">
          <div>
            <p className="text-xs font-medium text-[#15803D]">Offline Study Pack Builder</p>
            <h1 className="font-display text-2xl font-bold">
              {snapshot?.roomTitle ?? 'Loading session...'}
            </h1>
          </div>
          <Link to="/hub" className="text-sm font-medium text-[#2563EB] hover:underline">
            Back to Hub
          </Link>
        </div>

        {error && <p className="mt-4 text-sm text-[#B91C1C]">{error}</p>}

        {snapshot && (
          <div className="mt-5 space-y-4">
            {/* Pack Contents Overview */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-3">
                <p className="text-[11px] text-[#52525B]">Selected Files</p>
                <p className="font-display text-lg font-bold">
                  {selectedDocIds.length}
                  <span className="ml-1 text-xs font-normal text-[#71717A]">
                    / {snapshot.documents.length}
                  </span>
                </p>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                <p className="text-[11px] text-amber-800">Private Notes</p>
                <p className="font-display text-lg font-bold text-amber-900">
                  {includePrivateNotes ? privateNotes.length : 0}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-3">
                <p className="text-[11px] text-[#52525B]">Comments</p>
                <p className="font-display text-lg font-bold">
                  {includeComments ? snapshot.questions.length : 0}
                  {includeComments && (
                    <span className="ml-1 text-xs font-normal text-[#71717A]">
                      ({snapshot.replies.length} replies)
                    </span>
                  )}
                </p>
              </div>
              <div className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-3">
                <p className="text-[11px] text-[#52525B]">Recordings</p>
                <p className="font-display text-lg font-bold">{snapshot.recordingChunks.length}</p>
              </div>
            </div>

            <div className="rounded-lg bg-[#F1EFEA] p-3.5 text-xs text-[#52525B]">
              Snapshot <strong>#{snapshot.snapshotSeq}</strong>. Bundles an interactive offline{' '}
              <strong>Study Hub</strong> (search, dark mode, flashcards, self-test, print handout),{' '}
              <strong>Layer 2 Vector Ink overlays</strong> with a 1-click Ink toggle, code{' '}
              <strong>outputs &amp; OCR text</strong>, <strong>Obsidian/Notion Markdown</strong>, and{' '}
              <strong>Anki CSV</strong>. <strong>Auto-expires after 72h</strong> — download now to
              keep forever.
            </div>

            {/* Live Packaging Progress Bar */}
            {progress && (
              <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3">
                <div className="flex items-center justify-between text-xs font-medium text-[#1D4ED8]">
                  <span>{progress.label}</span>
                  <span>{progress.pct}%</span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-blue-100">
                  <div
                    className="h-full rounded-full bg-[#2563EB] transition-all duration-200"
                    style={{ width: `${Math.min(100, Math.max(4, progress.pct))}%` }}
                  />
                </div>
              </div>
            )}

            {/* Primary Download Actions */}
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <button
                onClick={() => handleDownloadZip(false)}
                disabled={busy !== null || selectedDocIds.length === 0}
                className="flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-3 py-3 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Archive className="h-4 w-4 shrink-0" />
                {busy === 'zip' ? 'Packaging...' : 'Full Study Pack ZIP'}
              </button>

              <button
                onClick={handleDownloadHtml}
                disabled={busy !== null || selectedDocIds.length === 0}
                className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#E2DFD7] bg-white px-3 py-3 text-xs font-semibold hover:bg-[#F8F7F4] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <BookOpen className="h-4 w-4 shrink-0 text-emerald-600" />
                Offline Study Hub
              </button>

              <button
                onClick={handleDownloadPdf}
                disabled={busy !== null || selectedDocIds.length === 0}
                className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#E2DFD7] bg-white px-3 py-3 text-xs font-semibold hover:bg-[#F8F7F4] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FileText className="h-4 w-4 shrink-0 text-[#2563EB]" />
                {busy === 'pdf' ? 'Building PDF...' : 'Annotated PDF'}
              </button>

              <button
                onClick={handleDownloadAnkiCsv}
                disabled={busy !== null}
                className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#E2DFD7] bg-white px-3 py-3 text-xs font-semibold hover:bg-[#F8F7F4] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Layers className="h-4 w-4 shrink-0 text-violet-600" />
                Anki CSV Cards
              </button>
            </div>

            {/* Selective Include Toggles */}
            <div className="rounded-lg border border-[#E2DFD7] p-3.5">
              <p className="mb-2.5 text-xs font-semibold text-[#18181B]">
                Customize What Goes Into Your Pack
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="flex cursor-pointer items-start gap-2.5 rounded-md bg-[#F8F7F4] p-2.5 text-xs">
                  <input
                    type="checkbox"
                    checked={includePrivateNotes}
                    onChange={(e) => setIncludePrivateNotes(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded accent-[#2563EB]"
                  />
                  <div>
                    <span className="font-semibold text-[#18181B]">
                      Include My Private Notes ({privateNotes.length})
                    </span>
                    <p className="text-[11px] text-[#71717A]">
                      Uncheck to share a clean pack with classmates
                    </p>
                  </div>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-md bg-[#F8F7F4] p-2.5 text-xs">
                  <input
                    type="checkbox"
                    checked={includeInkOverlays}
                    onChange={(e) => setIncludeInkOverlays(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded accent-[#2563EB]"
                  />
                  <div>
                    <span className="font-semibold text-[#18181B]">
                      Include Teacher Ink Overlays
                    </span>
                    <p className="text-[11px] text-[#71717A]">
                      Vector Layer 2 drawings (toggleable ON/OFF offline)
                    </p>
                  </div>
                </label>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-md bg-[#F8F7F4] p-2.5 text-xs">
                  <input
                    type="checkbox"
                    checked={includeComments}
                    onChange={(e) => setIncludeComments(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded accent-[#2563EB]"
                  />
                  <div>
                    <span className="font-semibold text-[#18181B]">
                      Include Comments &amp; Replies ({snapshot.questions.length})
                    </span>
                    <p className="text-[11px] text-[#71717A]">
                      Threaded discussions + Self-Test Mode
                    </p>
                  </div>
                </label>

                {privateFiles.length > 0 && (
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-amber-200 bg-amber-50/60 p-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={includePrivateFiles}
                      onChange={(e) => setIncludePrivateFiles(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 rounded accent-[#2563EB]"
                    />
                    <div>
                      <span className="font-semibold text-amber-950">
                        Include My Private Files ({privateFiles.length} ·{' '}
                        {formatBytes(privateFilesBytes)})
                      </span>
                      <p className="text-[11px] text-amber-800">
                        Bundled from your device into 07-my-private-files/
                      </p>
                    </div>
                  </label>
                )}
              </div>
            </div>

            {/* Per-File Selective Picker */}
            {snapshot.documents.length > 0 && (
              <div className="rounded-lg border border-[#E2DFD7] p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-xs font-semibold text-[#18181B]">
                    Pick Materials ({selectedDocIds.length}/{snapshot.documents.length} selected)
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedDocIds(allSelected ? [] : snapshot.documents.map((d) => d.id))
                    }
                    className="text-[11px] font-medium text-[#2563EB] hover:underline"
                  >
                    {allSelected ? 'Deselect all' : 'Select all'}
                  </button>
                </div>
                <div className="space-y-1.5">
                  {snapshot.documents.map((doc) => {
                    const checked = selectedDocIds.includes(doc.id);
                    const noteCount = privateNotes.filter((n) => {
                      const links =
                        n.linkedDocIds && n.linkedDocIds.length > 0 ? n.linkedDocIds : [n.docId];
                      return links.includes(doc.id);
                    }).length;
                    const edit = snapshot.docEdits?.[doc.id];
                    const inkCount = inkCountByDoc.get(doc.id) ?? 0;
                    const hasOutput = Boolean(edit?.runResult);
                    const hasOcr = doc.kind === 'image' && Boolean(edit?.textContent?.trim());

                    return (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => toggleDoc(doc.id)}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                          checked
                            ? 'bg-[#F8F7F4] text-[#18181B]'
                            : 'bg-white text-[#A1A1AA] opacity-70 hover:opacity-100'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2 font-medium">
                          {checked ? (
                            <CheckSquare className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                          ) : (
                            <Square className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
                          )}
                          <span className="truncate">
                            {doc.kind === 'whiteboard' ? 'Shared Whiteboard' : doc.title}
                          </span>
                        </span>
                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                          {edit && (
                            <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#2563EB]">
                              Edited
                            </span>
                          )}
                          {hasOutput && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                              <Terminal className="h-2.5 w-2.5" />
                              Output
                            </span>
                          )}
                          {hasOcr && (
                            <span className="rounded bg-purple-50 px-1.5 py-0.5 text-[10px] font-semibold text-purple-700">
                              OCR
                            </span>
                          )}
                          {inkCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                              <PenTool className="h-2.5 w-2.5" />
                              {inkCount} ink
                            </span>
                          )}
                          {includePrivateNotes && noteCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                              <StickyNote className="h-2.5 w-2.5" />
                              {noteCount} {noteCount === 1 ? 'note' : 'notes'}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {(snapshot.recordingChunks.length > 0 ||
              snapshot.documents.some((d) => d.kind === 'video' && d.r2_key)) && (
              <div className="rounded-lg border border-[#E2DFD7] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold flex items-center gap-2">
                    <Download className="h-4 w-4 text-[#2563EB]" />
                    Recordings &amp; Videos (Direct Stream — Safe on Phones)
                  </h2>
                  <button
                    onClick={() => handleDownloadZip(true)}
                    disabled={busy !== null || selectedDocIds.length === 0}
                    className="hidden sm:inline-flex text-xs font-medium text-[#2563EB] hover:underline disabled:opacity-50"
                  >
                    {busy === 'full-zip' ? 'Bundling...' : 'Bundle all into Desktop ZIP'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {snapshot.documents
                    .filter((d) => d.kind === 'video' && d.r2_key)
                    .map((v) => (
                      <a
                        key={v.id}
                        href={`/api/rooms/${roomId}/media?key=${encodeURIComponent(v.r2_key!)}&download=1`}
                        download={v.title}
                        className="rounded border border-[#E2DFD7] bg-[#F8F7F4] px-3 py-1.5 text-xs font-medium hover:bg-[#F1EFEA]"
                      >
                        Video: {v.title}
                      </a>
                    ))}
                  {snapshot.recordingChunks.map((c) => (
                    <a
                      key={c.chunk_index}
                      href={`/api/rooms/${roomId}/media?key=${encodeURIComponent(c.r2_key)}&download=1`}
                      download={`screenshare-part-${c.chunk_index + 1}.webm`}
                      className="rounded border border-[#E2DFD7] bg-[#F8F7F4] px-3 py-1.5 text-xs font-medium hover:bg-[#F1EFEA]"
                    >
                      Screen Share Part {c.chunk_index + 1} (with audio)
                    </a>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 text-xs text-[#52525B]">
              <Lock className="h-3.5 w-3.5" />
              Anonymous comments stay anonymous; other participants&apos; private notes &amp; files
              are never included.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
