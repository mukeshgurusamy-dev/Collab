import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Archive, BookOpen, Download, FileText, Lock, StickyNote } from 'lucide-react';
import { api } from '../lib/api';
import {
  getBookmarksForRoom,
  getPrivateNotesForRoom,
  type BookmarkRecord,
  type PrivateNoteRecord,
} from '../lib/offline-db';
import {
  buildAnnotatedNotesPdf,
  buildFullZipPackage,
  buildReadableIndexHtml,
  type ExportSnapshot,
} from '../engine/export-builder';

export default function ExportPage() {
  const { roomId = '' } = useParams();
  const [snapshot, setSnapshot] = useState<ExportSnapshot | null>(null);
  const [privateNotes, setPrivateNotes] = useState<PrivateNoteRecord[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api.api.rooms[':roomId'].export.$get({ param: { roomId } }).then(async (res: Response) => {
      if (!res.ok) {
        setError('You do not have access to this session export.');
        return;
      }
      setSnapshot((await res.json()) as ExportSnapshot);
    });
    void getPrivateNotesForRoom(roomId).then((notes) =>
      setPrivateNotes(notes.filter((n) => n.text.trim().length > 0))
    );
    void getBookmarksForRoom(roomId).then(setBookmarks);
  }, [roomId]);

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const handleDownloadPdf = async () => {
    if (!snapshot) return;
    setBusy('pdf');
    try {
      const bytes = await buildAnnotatedNotesPdf(roomId, snapshot);
      triggerDownload(new Blob([bytes as BlobPart], { type: 'application/pdf' }), `${snapshot.roomTitle}-notes.pdf`);
    } finally {
      setBusy(null);
    }
  };

  const handleDownloadZip = async (includeLargeMedia = false) => {
    if (!snapshot) return;
    setBusy(includeLargeMedia ? 'full-zip' : 'zip');
    try {
      const zipBlob = await buildFullZipPackage(roomId, snapshot, { includeLargeMedia });
      const suffix = includeLargeMedia ? 'complete-with-video' : 'quick-study-pack';
      triggerDownload(zipBlob, `${snapshot.roomTitle}-${suffix}.zip`);
    } finally {
      setBusy(null);
    }
  };

  const handleDownloadHtml = () => {
    if (!snapshot) return;
    const html = buildReadableIndexHtml(snapshot, privateNotes, bookmarks);
    triggerDownload(
      new Blob([html], { type: 'text/html;charset=utf-8' }),
      `${snapshot.roomTitle}-study-sheet.html`
    );
  };

  return (
    <div className="min-h-screen bg-[#F8F7F4] p-3 sm:p-6 text-[#18181B]">
      <div className="mx-auto max-w-2xl 3xl:max-w-3xl rounded-xl border border-[#E2DFD7] bg-white p-4 sm:p-6">
        <div className="flex items-center justify-between border-b border-[#E2DFD7] pb-4">
          <div>
            <p className="text-xs font-medium text-[#15803D]">Session Export Ready</p>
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
          <div className="mt-6 space-y-4">
            {/* Pack Contents Overview */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-3">
                <p className="text-[11px] text-[#52525B]">Class Files</p>
                <p className="font-display text-lg font-bold">{snapshot.documents.length}</p>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                <p className="text-[11px] text-amber-800">Private Notes</p>
                <p className="font-display text-lg font-bold text-amber-900">{privateNotes.length}</p>
              </div>
              <div className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-3">
                <p className="text-[11px] text-[#52525B]">Comments</p>
                <p className="font-display text-lg font-bold">
                  {snapshot.questions.length}
                  <span className="ml-1 text-xs font-normal text-[#71717A]">
                    ({snapshot.replies.length} replies)
                  </span>
                </p>
              </div>
              <div className="rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-3">
                <p className="text-[11px] text-[#52525B]">Recordings</p>
                <p className="font-display text-lg font-bold">{snapshot.recordingChunks.length}</p>
              </div>
            </div>

            <div className="rounded-lg bg-[#F1EFEA] p-3.5 text-xs text-[#52525B]">
              Snapshot <strong>#{snapshot.snapshotSeq}</strong>. Every room file is paired with its{' '}
              <strong>latest edited code/CSV</strong>, baked ink drawings,{' '}
              <strong>your Private Notes placed right underneath each linked file</strong>, and
              threaded Comments with Offline Self-Test Mode.{' '}
              <strong>Auto-expires after 72 hours</strong> — download now to keep forever.
            </div>

            <div className="grid gap-2.5 sm:grid-cols-3">
              <button
                onClick={() => handleDownloadZip(false)}
                disabled={busy !== null}
                className="flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-3 py-3 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-50"
              >
                <Archive className="h-4 w-4 shrink-0" />
                {busy === 'zip' ? 'Packaging...' : 'Full Study Pack ZIP'}
              </button>

              <button
                onClick={handleDownloadPdf}
                disabled={busy !== null}
                className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#E2DFD7] bg-white px-3 py-3 text-xs font-semibold hover:bg-[#F8F7F4] disabled:opacity-50"
              >
                <FileText className="h-4 w-4 shrink-0 text-[#2563EB]" />
                {busy === 'pdf' ? 'Building PDF...' : 'Annotated PDF + Notes'}
              </button>

              <button
                onClick={handleDownloadHtml}
                disabled={busy !== null}
                className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#E2DFD7] bg-white px-3 py-3 text-xs font-semibold hover:bg-[#F8F7F4] disabled:opacity-50"
              >
                <BookOpen className="h-4 w-4 shrink-0 text-emerald-600" />
                Offline Study Sheet
              </button>
            </div>

            {/* Per-File Private Notes Mapping Preview */}
            {snapshot.documents.length > 0 && (
              <div className="rounded-lg border border-[#E2DFD7] p-3.5">
                <p className="mb-2 text-xs font-semibold text-[#18181B]">
                  Files &amp; Attached Private Notes in Your Pack
                </p>
                <div className="space-y-1.5">
                  {snapshot.documents.map((doc) => {
                    const count = privateNotes.filter((n) => {
                      const links =
                        n.linkedDocIds && n.linkedDocIds.length > 0 ? n.linkedDocIds : [n.docId];
                      return links.includes(doc.id);
                    }).length;
                    const edited = Boolean(snapshot.docEdits?.[doc.id]);
                    return (
                      <div
                        key={doc.id}
                        className="flex items-center justify-between gap-2 rounded-md bg-[#F8F7F4] px-2.5 py-1.5 text-xs"
                      >
                        <span className="truncate font-medium">
                          {doc.kind === 'whiteboard' ? 'Shared Whiteboard' : doc.title}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {edited && (
                            <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#2563EB]">
                              Edited
                            </span>
                          )}
                          {count > 0 && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                              <StickyNote className="h-2.5 w-2.5" />
                              {count} {count === 1 ? 'note' : 'notes'}
                            </span>
                          )}
                        </div>
                      </div>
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
                    disabled={busy !== null}
                    className="hidden sm:inline-flex text-xs font-medium text-[#2563EB] hover:underline"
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
              Anonymous questions remain anonymous; other participants&apos; private notes are excluded.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
