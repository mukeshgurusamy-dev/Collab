import { getStroke } from 'perfect-freehand';
import {
  getBookmarksForRoom,
  getPrivateNotesForRoom,
  type BookmarkRecord,
  type PrivateNoteRecord,
} from '../lib/offline-db';
import { getSvgPathFromStroke, type NormalizedPoint } from './ink-utils';
import { resolveDrawableOperations } from './op-resolver';

export interface ExportSnapshot {
  roomTitle: string;
  roomStatus: string;
  snapshotSeq: number;
  documents: Array<{
    id: string;
    kind: string;
    slot_index: number;
    version: number;
    title: string;
    r2_key: string | null;
    page_count: number;
  }>;
  docEdits?: Record<
    string,
    {
      isTable?: boolean;
      textContent?: string;
      tableRows?: string[][];
      updatedAt?: number;
    }
  >;
  operations: Array<{
    seq: number;
    op_id: string;
    doc_id: string;
    doc_version: number;
    page: number;
    kind: string;
    payload_json: string;
  }>;
  questions: Array<{
    id: string;
    doc_id: string;
    doc_version: number;
    page: number;
    author_display: string;
    is_anonymous: number;
    body: string;
    attachment_r2_key?: string | null;
    resolution_status: string;
    supporter_count: number;
    video_timestamp: number | null;
  }>;
  replies: Array<{
    id: string;
    question_id: string;
    parent_reply_id?: string | null;
    author_display: string;
    body: string;
    attachment_r2_key?: string | null;
  }>;
  recordingChunks: Array<{
    chunk_index: number;
    r2_key: string;
    duration_ms: number;
  }>;
  captions?: Array<{
    seq: number;
    doc_id: string;
    page: number;
    text: string;
    created_at: number;
  }>;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

function sanitizePdfText(text: string): string {
  return text
    .replace(/[\u2192\u2794]/g, '->')
    .replace(/[\u2190]/g, '<-')
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

function notesForDocument(notes: PrivateNoteRecord[], docId: string): PrivateNoteRecord[] {
  return notes.filter((n) => {
    if (!n.text.trim()) return false;
    const links = n.linkedDocIds && n.linkedDocIds.length > 0 ? n.linkedDocIds : [n.docId];
    return links.includes(docId);
  });
}

function wrapTextLines(text: string, maxChars = 88): string[] {
  const out: string[] = [];
  for (const rawLine of text.split('\n')) {
    if (rawLine.length <= maxChars) {
      out.push(rawLine);
    } else {
      for (let i = 0; i < rawLine.length; i += maxChars) {
        out.push(rawLine.slice(i, i + maxChars));
      }
    }
  }
  return out;
}

export async function buildAnnotatedNotesPdf(
  roomId: string,
  snapshot: ExportSnapshot
): Promise<Uint8Array> {
  const [{ PDFDocument, StandardFonts, rgb }, privateNotes] = await Promise.all([
    import('pdf-lib'),
    getPrivateNotesForRoom(roomId),
  ]);
  const outPdf = await PDFDocument.create();
  const font = await outPdf.embedFont(StandardFonts.Helvetica);
  const boldFont = await outPdf.embedFont(StandardFonts.HelveticaBold);
  const monoFont = await outPdf.embedFont(StandardFonts.Courier);

  // Title / Summary cover page
  const cover = outPdf.addPage([595, 842]);
  cover.drawText(sanitizePdfText(snapshot.roomTitle), { x: 48, y: 770, size: 22, font: boldFont, color: rgb(0.09, 0.09, 0.11) });
  cover.drawText(sanitizePdfText(`StudyTogether Complete Study Notes (Snapshot #${snapshot.snapshotSeq})`), {
    x: 48,
    y: 742,
    size: 11,
    font,
    color: rgb(0.32, 0.32, 0.36),
  });
  let coverY = 700;
  cover.drawText('Included Materials & Linked Private Notes:', {
    x: 48,
    y: coverY,
    size: 12,
    font: boldFont,
    color: rgb(0.09, 0.09, 0.11),
  });
  coverY -= 20;
  for (const doc of snapshot.documents) {
    if (coverY < 90) break;
    const docNotesCount = notesForDocument(privateNotes, doc.id).length;
    const docCommentsCount = snapshot.questions.filter((q) => q.doc_id === doc.id).length;
    const label = doc.kind === 'whiteboard' ? 'Shared Whiteboard' : `${doc.kind.toUpperCase()}: ${doc.title}`;
    cover.drawText(
      sanitizePdfText(`- ${label}  (${docNotesCount} private note(s), ${docCommentsCount} comment(s))`),
      { x: 56, y: coverY, size: 10, font, color: rgb(0.24, 0.24, 0.28) }
    );
    coverY -= 16;
  }

  // Render Whiteboard, PDFs, Images, and Code/Other documents with baked strokes + per-file Private Notes + Comments
  for (const doc of snapshot.documents) {
    let sourcePagesCount = doc.page_count || 1;
    let embeddedSource: Awaited<ReturnType<typeof PDFDocument.load>> | null = null;
    let embeddedImage: Awaited<ReturnType<typeof outPdf.embedPng>> | null = null;

    if (doc.kind === 'pdf' && doc.r2_key) {
      try {
        const res = await fetch(`/api/rooms/${roomId}/media?key=${encodeURIComponent(doc.r2_key)}`, {
          credentials: 'include',
        });
        if (res.ok) {
          const bytes = await res.arrayBuffer();
          embeddedSource = await PDFDocument.load(bytes);
          sourcePagesCount = embeddedSource.getPageCount();
        }
      } catch {
        // Fallback to blank summary pages if media unavailable
      }
    } else if (doc.kind === 'image' && doc.r2_key) {
      try {
        const res = await fetch(`/api/rooms/${roomId}/media?key=${encodeURIComponent(doc.r2_key)}`, {
          credentials: 'include',
        });
        if (res.ok) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('png') || doc.title.toLowerCase().endsWith('.png')) {
            embeddedImage = await outPdf.embedPng(bytes);
          } else if (
            ct.includes('jpeg') ||
            ct.includes('jpg') ||
            /\.(jpe?g)$/i.test(doc.title)
          ) {
            embeddedImage = await outPdf.embedJpg(bytes);
          }
        }
      } catch {
        // Ignore unsupported image format (still included raw in 02-images/)
      }
    }

    for (let p = 1; p <= sourcePagesCount; p++) {
      let page = outPdf.addPage([595, 842]);
      if (embeddedSource) {
        const [copied] = await outPdf.copyPages(embeddedSource, [p - 1]);
        outPdf.removePage(outPdf.getPageCount() - 1);
        page = outPdf.addPage(copied);
      } else if (embeddedImage && p === 1) {
        const { width, height } = page.getSize();
        const scale = Math.min((width - 64) / embeddedImage.width, (height - 120) / embeddedImage.height, 1);
        const drawW = embeddedImage.width * scale;
        const drawH = embeddedImage.height * scale;
        page.drawText(sanitizePdfText(doc.title), { x: 32, y: height - 34, size: 12, font: boldFont });
        page.drawImage(embeddedImage, {
          x: (width - drawW) / 2,
          y: height - 56 - drawH,
          width: drawW,
          height: drawH,
        });
      } else if (doc.kind === 'other' && p === 1) {
        const { height } = page.getSize();
        page.drawText(sanitizePdfText(`File: ${doc.title}`), {
          x: 40,
          y: height - 40,
          size: 13,
          font: boldFont,
          color: rgb(0.09, 0.09, 0.11),
        });
        const liveEdit = snapshot.docEdits?.[doc.id];
        let previewText = liveEdit?.textContent ?? '';
        if (!previewText && liveEdit?.isTable && Array.isArray(liveEdit.tableRows)) {
          previewText = liveEdit.tableRows
            .slice(0, 45)
            .map((r) => r.join(' | '))
            .join('\n');
        }
        if (previewText) {
          let y = height - 64;
          for (const line of wrapTextLines(previewText, 86).slice(0, 56)) {
            if (y < 48) break;
            page.drawText(sanitizePdfText(line), {
              x: 40,
              y,
              size: 8.5,
              font: monoFont,
              color: rgb(0.18, 0.18, 0.22),
            });
            y -= 12;
          }
        } else {
          page.drawText('Full file bundled in 05-shared-files-others/ inside the ZIP Study Pack.', {
            x: 40,
            y: height - 66,
            size: 10,
            font,
            color: rgb(0.4, 0.4, 0.45),
          });
        }
      }

      const { width, height } = page.getSize();
      const rawOps = snapshot.operations.filter(
        (o) => o.doc_id === doc.id && o.doc_version === doc.version && o.page === p
      );
      const parsedOps = rawOps.map((o) => {
        let payload: unknown = {};
        try {
          payload = JSON.parse(o.payload_json);
        } catch {
          // ignore malformed op payload
        }
        return {
          seq: o.seq,
          opId: o.op_id,
          authorId: '',
          docId: o.doc_id,
          docVersion: o.doc_version,
          page: o.page,
          kind: o.kind,
          payload,
        };
      });
      const resolvedOps = resolveDrawableOperations(parsedOps);

      for (const op of resolvedOps) {
        if (op.kind === 'stroke' || op.kind === 'highlighter') {
          const payload = op.payload as {
            points: NormalizedPoint[];
            color: string;
            size: number;
          };
          // Top-left coordinates for SVG path; drawSvgPath at (0, height) maps +Y downward
          const pdfPoints = payload.points.map(([nx, ny, pr]) => [
            nx * width,
            ny * height,
            pr,
          ]);
          const outline = getStroke(pdfPoints, {
            size: op.kind === 'highlighter' ? payload.size * 3 : payload.size,
            thinning: op.kind === 'highlighter' ? 0 : 0.45,
          });
          const svgPath = getSvgPathFromStroke(outline);
          if (svgPath) {
            const [r, g, b] = hexToRgbTuple(payload.color);
            page.drawSvgPath(svgPath, {
              x: 0,
              y: height,
              color: rgb(r, g, b),
              opacity: op.kind === 'highlighter' ? 0.32 : 1,
            });
          }
        } else if (op.kind === 'shape') {
          const s = op.payload as {
            shape: 'rect' | 'arrow';
            x1: number;
            y1: number;
            x2: number;
            y2: number;
            color: string;
            size: number;
          };
          const [r, g, b] = hexToRgbTuple(s.color);
          const px1 = s.x1 * width;
          const py1 = (1 - s.y1) * height;
          const px2 = s.x2 * width;
          const py2 = (1 - s.y2) * height;
          if (s.shape === 'rect') {
            page.drawRectangle({
              x: Math.min(px1, px2),
              y: Math.min(py1, py2),
              width: Math.abs(px2 - px1),
              height: Math.abs(py2 - py1),
              borderColor: rgb(r, g, b),
              borderWidth: s.size,
            });
          } else {
            page.drawLine({
              start: { x: px1, y: py1 },
              end: { x: px2, y: py2 },
              color: rgb(r, g, b),
              thickness: s.size,
            });
          }
        } else if (op.kind === 'text') {
          const t = op.payload as {
            x: number;
            y: number;
            text: string;
            color: string;
            fontSize: number;
          };
          const [r, g, b] = hexToRgbTuple(t.color);
          page.drawText(sanitizePdfText(t.text), {
            x: t.x * width,
            y: (1 - t.y) * height,
            size: t.fontSize,
            font: boldFont,
            color: rgb(r, g, b),
          });
        }
      }

      // Append Comments & Private Notes directly underneath each respective file!
      const pageQuestions = snapshot.questions.filter(
        (q) => q.doc_id === doc.id && q.doc_version === doc.version && q.page === p
      );
      const docPrivateNotes = p === sourcePagesCount ? notesForDocument(privateNotes, doc.id) : [];
      if (pageQuestions.length > 0 || docPrivateNotes.length > 0) {
        const notesPage = outPdf.addPage([595, 842]);
        let cursorY = 790;
        const docLabel = doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title;

        if (docPrivateNotes.length > 0) {
          notesPage.drawText(sanitizePdfText(`Your Private Notes for ${docLabel}`), {
            x: 48,
            y: cursorY,
            size: 14,
            font: boldFont,
            color: rgb(0.14, 0.38, 0.92),
          });
          cursorY -= 24;
          for (const note of docPrivateNotes) {
            for (const line of wrapTextLines(note.text, 84)) {
              if (cursorY < 80) break;
              notesPage.drawText(sanitizePdfText(line), {
                x: 52,
                y: cursorY,
                size: 10,
                font,
                color: rgb(0.12, 0.12, 0.15),
              });
              cursorY -= 14;
            }
            cursorY -= 10;
          }
          cursorY -= 12;
        }

        if (pageQuestions.length > 0 && cursorY > 120) {
          notesPage.drawText(sanitizePdfText(`${docLabel} (Page ${p}) - Comments`), {
            x: 48,
            y: cursorY,
            size: 13,
            font: boldFont,
          });
          cursorY -= 24;

          for (const q of pageQuestions) {
            if (cursorY < 80) break;
            notesPage.drawText(
              sanitizePdfText(`[${q.author_display}] (${q.resolution_status}, +${q.supporter_count}): ${q.body.slice(0, 95)}`),
              { x: 48, y: cursorY, size: 10, font: boldFont }
            );
            cursorY -= 16;

            const qReplies = snapshot.replies.filter((r) => r.question_id === q.id);
            for (const rep of qReplies) {
              if (cursorY < 60) break;
              const parentRep = rep.parent_reply_id
                ? qReplies.find((x) => x.id === rep.parent_reply_id)
                : null;
              const prefix = parentRep ? `     |-- (to ${parentRep.author_display}) ` : '   |-- ';
              notesPage.drawText(sanitizePdfText(`${prefix}${rep.author_display}: ${rep.body.slice(0, 82)}`), {
                x: 54,
                y: cursorY,
                size: 9.5,
                font,
                color: rgb(0.32, 0.32, 0.36),
              });
              cursorY -= 14;
            }
            cursorY -= 10;
          }
        }
      }
    }
  }

  return outPdf.save();
}

function cleanFilename(r2Key: string, fallback: string): string {
  const raw = r2Key.split('/').pop() ?? fallback;
  return raw.replace(/^[0-9a-f-]{36}-/i, '');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMentionsHtml(raw: string): string {
  return escapeHtml(raw).replace(
    /(@[A-Za-z0-9_.-]+)/g,
    '<span class="mention">$1</span>'
  );
}

function renderReplyTreeHtml(
  replies: ExportSnapshot['replies'],
  parentId: string | null,
  parentAuthor: string
): string {
  const children = replies.filter((r) => (r.parent_reply_id ?? null) === parentId);
  if (children.length === 0) return '';
  return `<div class="reply-branch">${children
    .map((r) => {
      const nested = renderReplyTreeHtml(replies, r.id, r.author_display);
      return `<div class="reply-item">
        <div class="reply-meta"><strong>${escapeHtml(r.author_display)}</strong> <span class="reply-to">↪ ${escapeHtml(parentAuthor)}</span></div>
        <div class="reply-body">${formatMentionsHtml(r.body)}${
          r.attachment_r2_key
            ? ` <em>(Attachment: <code>04-qa-attachments/${escapeHtml(cleanFilename(r.attachment_r2_key, 'file'))}</code>)</em>`
            : ''
        }</div>
        ${nested}
      </div>`;
    })
    .join('')}</div>`;
}

export function buildReadableIndexHtml(
  snapshot: ExportSnapshot,
  privateNotes: PrivateNoteRecord[] = [],
  bookmarks: BookmarkRecord[] = []
): string {
  const docFilesHtml = snapshot.documents
    .map((doc) => {
      const title = doc.kind === 'whiteboard' ? 'Shared Whiteboard' : doc.title;
      const linkedNotes = notesForDocument(privateNotes, doc.id);
      const docComments = snapshot.questions.filter((q) => q.doc_id === doc.id);
      const liveEdit = snapshot.docEdits?.[doc.id];
      const zipRelPath =
        doc.kind === 'image' && doc.r2_key
          ? `02-images/slot-${doc.slot_index}-v${doc.version}-${cleanFilename(doc.r2_key, doc.title)}`
          : doc.kind === 'other' && doc.r2_key
          ? `05-shared-files-others/${cleanFilename(doc.r2_key, doc.title)}`
          : doc.kind === 'pdf' || doc.kind === 'whiteboard'
          ? '01-annotated-notes-and-qa.pdf'
          : '';

      const codeSnippet =
        doc.kind === 'other' && liveEdit?.textContent
          ? `<pre class="code-box">${escapeHtml(liveEdit.textContent.slice(0, 4000))}</pre>`
          : '';

      const notesHtml =
        linkedNotes.length > 0
          ? `<div class="private-note-box">
              <div class="note-label">🔒 Your Private Notes for ${escapeHtml(title)}</div>
              ${linkedNotes.map((n) => `<p class="note-text">${escapeHtml(n.text).replace(/\n/g, '<br/>')}</p>`).join('')}
            </div>`
          : '';

      const commentsHtml =
        docComments.length > 0
          ? `<div class="doc-comments">${docComments
              .map((q) => {
                const qReplies = snapshot.replies.filter((r) => r.question_id === q.id);
                const treeHtml = renderReplyTreeHtml(qReplies, null, q.author_display);
                return `<div class="qa">
                  <div class="meta"><strong>${escapeHtml(q.author_display)}</strong> · p.${q.page} · ${escapeHtml(q.resolution_status)} · +${q.supporter_count}</div>
                  <p>${formatMentionsHtml(q.body)}</p>
                  ${
                    q.attachment_r2_key
                      ? `<p class="att">Attachment: <code>04-qa-attachments/${escapeHtml(cleanFilename(q.attachment_r2_key, 'file'))}</code></p>`
                      : ''
                  }
                  ${treeHtml ? `<div class="answers">${treeHtml}</div>` : ''}
                </div>`;
              })
              .join('')}</div>`
          : '';

      return `<div class="card file-card">
        <div class="file-header">
          <div>
            <span class="badge">${escapeHtml(doc.kind.toUpperCase())}</span>
            <strong>${escapeHtml(title)}</strong>
            ${liveEdit ? '<span class="badge edited">Edited in class</span>' : ''}
          </div>
          ${zipRelPath ? `<a class="file-link" href="${escapeHtml(zipRelPath)}">Open file ↗</a>` : ''}
        </div>
        ${codeSnippet}
        ${notesHtml}
        ${commentsHtml}
      </div>`;
    })
    .join('');

  const bookmarksHtml =
    bookmarks.length > 0
      ? `<div class="card"><h2>Saved Moments (${bookmarks.length})</h2><ul>${bookmarks
          .map((b) => `<li><strong>${escapeHtml(b.docTitle)}</strong> (p.${b.page}): ${escapeHtml(b.label)}</li>`)
          .join('')}</ul></div>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(snapshot.roomTitle)} — StudyTogether Study Pack</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 880px; margin: 32px auto; padding: 0 18px; color: #18181b; background: #f8f7f4; line-height: 1.55; }
  h1, h2 { margin-bottom: 8px; }
  .card, .qa { background: #fff; border: 1px solid #e2dfd7; border-radius: 12px; padding: 16px; margin-bottom: 14px; }
  .file-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
  .badge { display: inline-block; font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px; background: #f1efea; color: #52525b; margin-right: 6px; }
  .badge.edited { background: #fef3c7; color: #92400e; }
  .file-link { font-size: 12px; font-weight: 600; color: #2563eb; text-decoration: none; }
  .file-link:hover { text-decoration: underline; }
  .code-box { background: #141417; color: #f4f4f5; padding: 12px; border-radius: 8px; font-size: 12px; overflow: auto; max-height: 320px; }
  .private-note-box { background: #fffbeb; border: 1px solid #fde68a; border-left: 4px solid #f59e0b; border-radius: 8px; padding: 12px 14px; margin-top: 10px; }
  .note-label { font-size: 11px; font-weight: 700; color: #92400e; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.03em; }
  .note-text { margin: 4px 0 0; font-size: 13px; color: #18181b; }
  .doc-comments { margin-top: 12px; }
  .meta { font-size: 12px; color: #52525b; margin-bottom: 6px; }
  .mention { background: #eff6ff; color: #2563eb; padding: 1px 5px; border-radius: 4px; font-weight: 600; }
  .reply-branch { margin-left: 14px; padding-left: 14px; border-left: 2px solid #d6d3cb; margin-top: 8px; }
  .reply-item { margin-bottom: 8px; }
  .reply-meta { font-size: 12px; margin-bottom: 2px; }
  .reply-to { font-size: 11px; color: #52525b; background: #f1efea; padding: 1px 6px; border-radius: 4px; margin-left: 4px; }
  .reply-body { font-size: 13px; }
  .att { font-size: 12px; color: #2563eb; }
  .btn { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
  .quiz-on .answers { filter: blur(6px); user-select: none; cursor: pointer; transition: filter .2s; }
  .quiz-on .answers.revealed { filter: none; user-select: auto; }
</style>
</head>
<body>
  <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
    <div>
      <h1 style="margin:0;">${escapeHtml(snapshot.roomTitle)}</h1>
      <p class="meta" style="margin:4px 0 0;">StudyTogether Complete Study Pack · Snapshot #${snapshot.snapshotSeq} · ${snapshot.documents.length} file(s) · ${privateNotes.filter((n) => n.text.trim()).length} private note(s) · ${snapshot.questions.length} comment thread(s)</p>
    </div>
    <button id="quizBtn" class="btn" type="button">Start Offline Self-Test Mode</button>
  </div>
  <p id="quizHint" class="meta" style="display:none;">Self-Test Mode active: replies are blurred. Click any blurred reply branch to reveal it.</p>

  <div class="card">
    <h2 style="margin-top:0;">Folder Guide</h2>
    <ul style="margin:6px 0 0;padding-left:18px;font-size:13px;">
      <li><strong>01-annotated-notes-and-qa.pdf</strong> — Whiteboard, PDFs, images, code previews, ink drawings, your Private Notes under each file &amp; Comments</li>
      <li><strong>02-images/</strong> — All uploaded session images</li>
      <li><strong>03-videos-and-screenshares/</strong> — Uploaded videos and recorded screen shares (with audio)</li>
      <li><strong>04-qa-attachments/</strong> — Every file attached to Comments &amp; replies</li>
      <li><strong>05-shared-files-others/</strong> — Latest edited code, CSVs, Markdown &amp; shared files</li>
      <li><strong>06-my-private-notes-and-bookmarks.md</strong> — Markdown export of all your Private Notes &amp; saved moments</li>
    </ul>
  </div>

  <h2>Class Materials, Private Notes &amp; Comments</h2>
  <div id="qaList">${docFilesHtml || '<p>No files recorded in this snapshot.</p>'}</div>
  ${bookmarksHtml}
  ${
    snapshot.captions && snapshot.captions.length > 0
      ? `<div class="card"><h2>Live Captions Transcript (${snapshot.captions.length})</h2>${snapshot.captions
          .map((c) => `<p class="meta"><strong>p.${c.page}:</strong> ${escapeHtml(c.text)}</p>`)
          .join('')}</div>`
      : ''
  }
  <script>
    (function(){
      var btn = document.getElementById('quizBtn');
      var list = document.getElementById('qaList');
      var hint = document.getElementById('quizHint');
      var active = false;
      btn.addEventListener('click', function(){
        active = !active;
        list.classList.toggle('quiz-on', active);
        hint.style.display = active ? 'block' : 'none';
        btn.textContent = active ? 'Exit Self-Test Mode' : 'Start Offline Self-Test Mode';
        document.querySelectorAll('.answers').forEach(function(el){ el.classList.remove('revealed'); });
      });
      list.addEventListener('click', function(e){
        if (!active) return;
        var ans = e.target.closest('.answers');
        if (ans) ans.classList.toggle('revealed');
      });
    })();
  </script>
</body>
</html>`;
}

export async function buildFullZipPackage(
  roomId: string,
  snapshot: ExportSnapshot,
  options: { includeLargeMedia?: boolean } = {}
): Promise<Blob> {
  const { includeLargeMedia = false } = options;
  const [{ downloadZip }, pdfBytes, privateNotes, bookmarks] = await Promise.all([
    import('client-zip'),
    buildAnnotatedNotesPdf(roomId, snapshot),
    getPrivateNotesForRoom(roomId),
    getBookmarksForRoom(roomId),
  ]);

  const entries: Array<{ name: string; input: Blob | Uint8Array | string | Response }> = [
    { name: '00-START-HERE.html', input: buildReadableIndexHtml(snapshot, privateNotes, bookmarks) },
    { name: '01-annotated-notes-and-qa.pdf', input: pdfBytes },
  ];

  const fetchMedia = async (r2Key: string): Promise<Response | null> => {
    try {
      const res = await fetch(`/api/rooms/${roomId}/media?key=${encodeURIComponent(r2Key)}`, {
        credentials: 'include',
      });
      return res.ok ? res : null;
    } catch {
      return null;
    }
  };

  // 02-images, 03-videos (desktop only), 05-shared-files-others
  for (const doc of snapshot.documents) {
    if (!doc.r2_key) continue;
    if (doc.kind === 'image') {
      const res = await fetchMedia(doc.r2_key);
      if (res) {
        entries.push({
          name: `02-images/slot-${doc.slot_index}-v${doc.version}-${cleanFilename(doc.r2_key, doc.title)}`,
          input: res,
        });
      }
    } else if (doc.kind === 'video' && includeLargeMedia) {
      const res = await fetchMedia(doc.r2_key);
      if (res) {
        entries.push({
          name: `03-videos-and-screenshares/video-${cleanFilename(doc.r2_key, doc.title)}`,
          input: res,
        });
      }
    } else if (doc.kind === 'other') {
      const liveEdit = snapshot.docEdits?.[doc.id];
      const fname = cleanFilename(doc.r2_key, doc.title);
      if (liveEdit && !liveEdit.isTable && typeof liveEdit.textContent === 'string') {
        entries.push({
          name: `05-shared-files-others/${fname}`,
          input: liveEdit.textContent,
        });
      } else if (liveEdit?.isTable && Array.isArray(liveEdit.tableRows)) {
        const csvOut = liveEdit.tableRows
          .map((row) =>
            row
              .map((cell) =>
                /[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell
              )
              .join(',')
          )
          .join('\n');
        entries.push({
          name: `05-shared-files-others/${fname.replace(/\.xlsx$/i, '.csv')}`,
          input: csvOut,
        });
      } else {
        const res = await fetchMedia(doc.r2_key);
        if (res) {
          entries.push({
            name: `05-shared-files-others/${fname}`,
            input: res,
          });
        }
      }
    }
  }

  // 03-videos-and-screenshares: only bundle into ZIP when explicitly requested on desktop
  if (includeLargeMedia) {
    for (const chunk of snapshot.recordingChunks) {
      const res = await fetchMedia(chunk.r2_key);
      if (res) {
        entries.push({
          name: `03-videos-and-screenshares/screenshare-part-${String(chunk.chunk_index + 1).padStart(3, '0')}.webm`,
          input: res,
        });
      }
    }
  }

  // 04-qa-attachments: every file attached to questions & replies
  const seenKeys = new Set<string>();
  const allAttachmentKeys = [
    ...snapshot.questions.map((q) => q.attachment_r2_key),
    ...snapshot.replies.map((r) => r.attachment_r2_key),
  ].filter((k): k is string => Boolean(k));

  for (const key of allAttachmentKeys) {
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const res = await fetchMedia(key);
    if (res) {
      entries.push({
        name: `04-qa-attachments/${cleanFilename(key, 'attachment')}`,
        input: res,
      });
    }
  }

  // 06-my-private-notes-and-bookmarks.md (grouped cleanly by file title!)
  const nonEmptyNotes = privateNotes.filter((n) => n.text.trim().length > 0);
  if (nonEmptyNotes.length > 0 || bookmarks.length > 0) {
    const docNameMap = new Map(
      snapshot.documents.map((d) => [d.id, d.kind === 'whiteboard' ? 'Shared Whiteboard' : d.title])
    );
    const notesMd = nonEmptyNotes
      .map((n) => {
        const linked = n.linkedDocIds && n.linkedDocIds.length > 0 ? n.linkedDocIds : [n.docId];
        const titles = linked.map((id) => docNameMap.get(id) ?? id).join(', ');
        return `## ${titles}\n\n${n.text}\n`;
      })
      .join('\n---\n\n');
    const bmMd =
      bookmarks.length > 0
        ? `\n\n## Saved Moments (Bookmarks)\n` +
          bookmarks.map((b) => `- **${b.docTitle}** (Page ${b.page}): ${b.label}`).join('\n')
        : '';
    entries.push({
      name: '06-my-private-notes-and-bookmarks.md',
      input: notesMd + bmMd,
    });
  }

  return downloadZip(entries).blob();
}
