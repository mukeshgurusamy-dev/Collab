import { getStroke } from 'perfect-freehand';
import {
  getBookmarksForRoom,
  getFlashcardsForRoom,
  getPrivateFilesForRoom,
  getPrivateNotesForRoom,
  type BookmarkRecord,
  type FlashcardRecord,
  type PrivateNoteRecord,
} from '../lib/offline-db';
import { getSvgPathFromStroke, type NormalizedPoint } from './ink-utils';
import { resolveDrawableOperations } from './op-resolver';

export interface ExportDocEdit {
  isTable?: boolean;
  textContent?: string;
  tableRows?: string[][];
  stdinText?: string;
  runResult?: {
    stdout: string;
    stderr: string;
    durationMs: number;
    runtimeLabel?: string;
  } | null;
  updatedAt?: number;
}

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
  docEdits?: Record<string, ExportDocEdit>;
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

export interface ExportOptions {
  selectedDocIds?: string[];
  includePrivateNotes?: boolean;
  includePrivateFiles?: boolean;
  includeComments?: boolean;
  includeInkOverlays?: boolean;
  includeLargeMedia?: boolean;
  onProgress?: (pct: number, label: string) => void;
}

function hexToRgbTuple(hex?: string): [number, number, number] {
  const clean = (hex || '#18181B').replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [Number.isFinite(r) ? r : 0.1, Number.isFinite(g) ? g : 0.1, Number.isFinite(b) ? b : 0.1];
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

function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function filterDocs(snapshot: ExportSnapshot, selectedDocIds?: string[]) {
  if (!selectedDocIds || selectedDocIds.length === 0) return snapshot.documents;
  const set = new Set(selectedDocIds);
  return snapshot.documents.filter((d) => set.has(d.id));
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

function parseDocPageOps(snapshot: ExportSnapshot, docId: string, docVersion: number, page: number) {
  const rawOps = snapshot.operations.filter(
    (o) => o.doc_id === docId && o.doc_version === docVersion && o.page === page
  );
  const parsed = rawOps.map((o) => {
    let payload: unknown = {};
    try {
      payload = JSON.parse(o.payload_json);
    } catch {
      // ignore malformed op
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
  return resolveDrawableOperations(parsed);
}

/**
 * Renders resolved Layer 2 ink operations (pen, highlighter, rect, arrow, text) into a
 * crisp, scalable vector <svg> overlay for the offline interactive Study Sheet.
 */
function renderOpsToSvgOverlay(
  ops: ReturnType<typeof resolveDrawableOperations>,
  width: number,
  height: number
): string {
  if (ops.length === 0) return '';
  const scale = Math.max(0.5, Math.min(1.5, width / 900));
  const parts: string[] = [];

  for (const op of ops) {
    if (op.kind === 'stroke' || op.kind === 'highlighter') {
      const p = op.payload as { points: NormalizedPoint[]; color: string; size: number };
      if (!Array.isArray(p.points) || p.points.length === 0) continue;
      const pts = p.points.map(([nx, ny, pr]) => [nx * width, ny * height, pr]);
      const outline = getStroke(pts, {
        size: (op.kind === 'highlighter' ? p.size * 3 : p.size) * scale,
        thinning: op.kind === 'highlighter' ? 0 : 0.45,
        smoothing: 0.5,
        streamline: 0.5,
      });
      const d = getSvgPathFromStroke(outline);
      if (d) {
        parts.push(
          `<path d="${d}" fill="${escapeHtml(p.color || '#18181B')}" fill-opacity="${
            op.kind === 'highlighter' ? '0.34' : '1'
          }" />`
        );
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
      const x1 = s.x1 * width;
      const y1 = s.y1 * height;
      const x2 = s.x2 * width;
      const y2 = s.y2 * height;
      const sw = (s.size || 4) * scale;
      const col = escapeHtml(s.color || '#18181B');
      if (s.shape === 'rect') {
        parts.push(
          `<rect x="${Math.min(x1, x2).toFixed(1)}" y="${Math.min(y1, y2).toFixed(1)}" width="${Math.abs(
            x2 - x1
          ).toFixed(1)}" height="${Math.abs(y2 - y1).toFixed(
            1
          )}" fill="none" stroke="${col}" stroke-width="${sw.toFixed(1)}" stroke-linejoin="round" />`
        );
      } else {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const head = (10 + (s.size || 4)) * scale;
        const hx1 = x2 - head * Math.cos(angle - Math.PI / 6);
        const hy1 = y2 - head * Math.sin(angle - Math.PI / 6);
        const hx2 = x2 - head * Math.cos(angle + Math.PI / 6);
        const hy2 = y2 - head * Math.sin(angle + Math.PI / 6);
        parts.push(
          `<path d="M${x1.toFixed(1)},${y1.toFixed(1)} L${x2.toFixed(1)},${y2.toFixed(
            1
          )} M${hx1.toFixed(1)},${hy1.toFixed(1)} L${x2.toFixed(1)},${y2.toFixed(1)} L${hx2.toFixed(
            1
          )},${hy2.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${sw.toFixed(
            1
          )}" stroke-linecap="round" stroke-linejoin="round" />`
        );
      }
    } else if (op.kind === 'text') {
      const t = op.payload as { x: number; y: number; text: string; color: string; fontSize: number };
      const fs = Math.max(9, (t.fontSize || 18) * scale);
      parts.push(
        `<text x="${(t.x * width).toFixed(1)}" y="${(t.y * height).toFixed(
          1
        )}" fill="${escapeHtml(t.color || '#18181B')}" font-size="${fs.toFixed(
          1
        )}" font-weight="600" font-family="Inter, system-ui, sans-serif">${escapeHtml(
          t.text || ''
        )}</text>`
      );
    }
  }

  return `<svg class="ink-layer" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">${parts.join(
    ''
  )}</svg>`;
}

export async function buildAnnotatedNotesPdf(
  roomId: string,
  snapshot: ExportSnapshot,
  options: ExportOptions = {}
): Promise<Uint8Array> {
  const {
    selectedDocIds,
    includePrivateNotes = true,
    includeComments = true,
    includeInkOverlays = true,
  } = options;
  const docs = filterDocs(snapshot, selectedDocIds);
  const [{ PDFDocument, StandardFonts, rgb }, privateNotes] = await Promise.all([
    import('pdf-lib'),
    includePrivateNotes ? getPrivateNotesForRoom(roomId) : Promise.resolve([] as PrivateNoteRecord[]),
  ]);
  const outPdf = await PDFDocument.create();
  const font = await outPdf.embedFont(StandardFonts.Helvetica);
  const boldFont = await outPdf.embedFont(StandardFonts.HelveticaBold);
  const monoFont = await outPdf.embedFont(StandardFonts.Courier);

  // Cover / Summary page
  const cover = outPdf.addPage([595, 842]);
  cover.drawText(sanitizePdfText(snapshot.roomTitle), {
    x: 48,
    y: 770,
    size: 22,
    font: boldFont,
    color: rgb(0.09, 0.09, 0.11),
  });
  cover.drawText(
    sanitizePdfText(`StudyTogether Complete Study Notes (Snapshot #${snapshot.snapshotSeq})`),
    { x: 48, y: 742, size: 11, font, color: rgb(0.32, 0.32, 0.36) }
  );
  let coverY = 700;
  cover.drawText('Included Materials & Linked Private Notes:', {
    x: 48,
    y: coverY,
    size: 12,
    font: boldFont,
    color: rgb(0.09, 0.09, 0.11),
  });
  coverY -= 20;
  for (const doc of docs) {
    if (coverY < 90) break;
    const docNotesCount = includePrivateNotes ? notesForDocument(privateNotes, doc.id).length : 0;
    const docCommentsCount = includeComments
      ? snapshot.questions.filter((q) => q.doc_id === doc.id).length
      : 0;
    const label =
      doc.kind === 'whiteboard' ? 'Shared Whiteboard' : `${doc.kind.toUpperCase()}: ${doc.title}`;
    cover.drawText(
      sanitizePdfText(
        `- ${label}  (${docNotesCount} private note(s), ${docCommentsCount} comment(s))`
      ),
      { x: 56, y: coverY, size: 10, font, color: rgb(0.24, 0.24, 0.28) }
    );
    coverY -= 16;
  }

  for (const doc of docs) {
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
        // Fallback to blank page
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
          } else if (ct.includes('jpeg') || ct.includes('jpg') || /\.(jpe?g)$/i.test(doc.title)) {
            embeddedImage = await outPdf.embedJpg(bytes);
          }
        }
      } catch {
        // Ignore unsupported image format (raw image is still bundled in ZIP)
      }
    }

    const liveEdit = snapshot.docEdits?.[doc.id];

    for (let p = 1; p <= sourcePagesCount; p++) {
      let page = outPdf.addPage([595, 842]);
      if (embeddedSource) {
        const [copied] = await outPdf.copyPages(embeddedSource, [p - 1]);
        outPdf.removePage(outPdf.getPageCount() - 1);
        page = outPdf.addPage(copied);
      } else if (embeddedImage && p === 1) {
        const { width, height } = page.getSize();
        const scale = Math.min(
          (width - 64) / embeddedImage.width,
          (height - 120) / embeddedImage.height,
          1
        );
        const drawW = embeddedImage.width * scale;
        const drawH = embeddedImage.height * scale;
        page.drawText(sanitizePdfText(doc.title), {
          x: 32,
          y: height - 34,
          size: 12,
          font: boldFont,
        });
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
        let previewText = liveEdit?.textContent ?? '';
        if (!previewText && liveEdit?.isTable && Array.isArray(liveEdit.tableRows)) {
          previewText = liveEdit.tableRows
            .slice(0, 45)
            .map((r) => r.join(' | '))
            .join('\n');
        }
        let y = height - 64;
        if (previewText) {
          for (const line of wrapTextLines(previewText, 86).slice(0, 44)) {
            if (y < 140) break;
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
            y,
            size: 10,
            font,
            color: rgb(0.4, 0.4, 0.45),
          });
          y -= 20;
        }
        if (liveEdit?.runResult && y > 90) {
          y -= 10;
          page.drawText(
            sanitizePdfText(
              `Program Output (${liveEdit.runResult.runtimeLabel ?? 'Runner'} · ${liveEdit.runResult.durationMs}ms):`
            ),
            { x: 40, y, size: 9.5, font: boldFont, color: rgb(0.08, 0.5, 0.24) }
          );
          y -= 14;
          const combined = [liveEdit.runResult.stdout, liveEdit.runResult.stderr]
            .filter(Boolean)
            .join('\n');
          for (const line of wrapTextLines(combined || '(no output)', 86).slice(0, 12)) {
            if (y < 44) break;
            page.drawText(sanitizePdfText(line), {
              x: 44,
              y,
              size: 8.5,
              font: monoFont,
              color: rgb(0.22, 0.22, 0.26),
            });
            y -= 11;
          }
        }
      }

      if (includeInkOverlays) {
        const { width, height } = page.getSize();
        const resolvedOps = parseDocPageOps(snapshot, doc.id, doc.version, p);
        for (const op of resolvedOps) {
          try {
            if (op.kind === 'stroke' || op.kind === 'highlighter') {
              const payload = op.payload as {
                points?: NormalizedPoint[];
                color?: string;
                size?: number;
              };
              if (!Array.isArray(payload.points) || payload.points.length === 0) continue;
              const pdfPoints = payload.points.map(([nx, ny, pr]) => [
                nx * width,
                ny * height,
                pr,
              ]);
              const baseSize = Number(payload.size) || 4;
              const outline = getStroke(pdfPoints, {
                size: op.kind === 'highlighter' ? baseSize * 3 : baseSize,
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
                shape?: 'rect' | 'arrow';
                x1: number;
                y1: number;
                x2: number;
                y2: number;
                color?: string;
                size?: number;
              };
              const [r, g, b] = hexToRgbTuple(s.color);
              const sw = Number(s.size) || 3;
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
                  borderWidth: sw,
                });
              } else {
                page.drawLine({
                  start: { x: px1, y: py1 },
                  end: { x: px2, y: py2 },
                  color: rgb(r, g, b),
                  thickness: sw,
                });
              }
            } else if (op.kind === 'text') {
              const t = op.payload as {
                x: number;
                y: number;
                text?: string;
                color?: string;
                fontSize?: number;
              };
              if (!t.text) continue;
              const [r, g, b] = hexToRgbTuple(t.color);
              page.drawText(sanitizePdfText(t.text), {
                x: t.x * width,
                y: (1 - t.y) * height,
                size: Number(t.fontSize) || 14,
                font: boldFont,
                color: rgb(r, g, b),
              });
            }
          } catch {
            // Skip any malformed ink op without aborting PDF generation
          }
        }
      }

      // Append OCR text, Private Notes & Comments directly underneath each respective file!
      const pageQuestions = includeComments
        ? snapshot.questions.filter(
            (q) => q.doc_id === doc.id && q.doc_version === doc.version && q.page === p
          )
        : [];
      const docPrivateNotes =
        includePrivateNotes && p === sourcePagesCount ? notesForDocument(privateNotes, doc.id) : [];
      const imageOcrText =
        doc.kind === 'image' && p === 1 && liveEdit?.textContent?.trim()
          ? liveEdit.textContent.trim()
          : '';

      if (pageQuestions.length > 0 || docPrivateNotes.length > 0 || imageOcrText) {
        const notesPage = outPdf.addPage([595, 842]);
        let cursorY = 790;
        const docLabel = doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title;

        if (imageOcrText) {
          notesPage.drawText(sanitizePdfText(`Extracted Image Text (OCR) - ${docLabel}`), {
            x: 48,
            y: cursorY,
            size: 12,
            font: boldFont,
            color: rgb(0.1, 0.45, 0.35),
          });
          cursorY -= 20;
          for (const line of wrapTextLines(imageOcrText, 86).slice(0, 18)) {
            if (cursorY < 100) break;
            notesPage.drawText(sanitizePdfText(line), {
              x: 52,
              y: cursorY,
              size: 9,
              font: monoFont,
              color: rgb(0.2, 0.2, 0.24),
            });
            cursorY -= 12;
          }
          cursorY -= 14;
        }

        if (docPrivateNotes.length > 0 && cursorY > 120) {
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
              sanitizePdfText(
                `[${q.author_display}] (${q.resolution_status}, +${q.supporter_count}): ${q.body.slice(
                  0,
                  95
                )}`
              ),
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
              notesPage.drawText(
                sanitizePdfText(`${prefix}${rep.author_display}: ${rep.body.slice(0, 82)}`),
                { x: 54, y: cursorY, size: 9.5, font, color: rgb(0.32, 0.32, 0.36) }
              );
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

function formatMentionsHtml(raw: string): string {
  return escapeHtml(raw).replace(/(@[A-Za-z0-9_.-]+)/g, '<span class="mention">$1</span>');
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
        <div class="reply-meta"><strong>${escapeHtml(r.author_display)}</strong> <span class="reply-to">↪ ${escapeHtml(
        parentAuthor
      )}</span></div>
        <div class="reply-body">${formatMentionsHtml(r.body)}${
        r.attachment_r2_key
          ? ` <em>(Attachment: <code>04-qa-attachments/${escapeHtml(
              cleanFilename(r.attachment_r2_key, 'file')
            )}</code>)</em>`
          : ''
      }</div>
        ${nested}
      </div>`;
    })
    .join('')}</div>`;
}

export function buildAnkiFlashcardsCsv(
  snapshot: ExportSnapshot,
  privateNotes: PrivateNoteRecord[] = [],
  savedFlashcards: FlashcardRecord[] = []
): string {
  const docNameMap = new Map(
    snapshot.documents.map((d) => [d.id, d.kind === 'whiteboard' ? 'Whiteboard' : d.title])
  );
  const rows: string[][] = [['Front', 'Back', 'Tags']];

  for (const fc of savedFlashcards) {
    rows.push([fc.front, fc.back, 'studytogether saved-card']);
  }
  for (const q of snapshot.questions) {
    const qReplies = snapshot.replies.filter((r) => r.question_id === q.id);
    if (qReplies.length > 0) {
      const ans = qReplies.map((r) => `${r.author_display}: ${r.body}`).join('\n');
      rows.push([q.body, ans, `studytogether comment ${(docNameMap.get(q.doc_id) ?? 'board').replace(/\s+/g, '-')}`]);
    }
  }
  for (const n of privateNotes) {
    if (!n.text.trim()) continue;
    const links = n.linkedDocIds && n.linkedDocIds.length > 0 ? n.linkedDocIds : [n.docId];
    const label = links.map((id) => docNameMap.get(id) ?? id).join(', ');
    rows.push([`Key takeaway from ${label}`, n.text.trim(), 'studytogether private-note']);
  }

  return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}

export function buildObsidianStudyMarkdown(
  snapshot: ExportSnapshot,
  privateNotes: PrivateNoteRecord[] = [],
  bookmarks: BookmarkRecord[] = [],
  options: ExportOptions = {}
): string {
  const {
    selectedDocIds,
    includePrivateNotes = true,
    includeComments = true,
  } = options;
  const docs = filterDocs(snapshot, selectedDocIds);
  const lines: string[] = [
    `# ${snapshot.roomTitle}`,
    '',
    `> StudyTogether Study Pack · Snapshot #${snapshot.snapshotSeq} · ${docs.length} material(s)`,
    '',
  ];

  for (const doc of docs) {
    const title = doc.kind === 'whiteboard' ? 'Shared Whiteboard' : doc.title;
    const liveEdit = snapshot.docEdits?.[doc.id];
    lines.push(`## ${title} (\`${doc.kind}\`)`, '');

    if (doc.kind === 'image' && doc.r2_key) {
      const imgPath = `02-images/slot-${doc.slot_index}-v${doc.version}-${cleanFilename(doc.r2_key, doc.title)}`;
      lines.push(`![${title}](${imgPath})`, '');
      if (liveEdit?.textContent?.trim()) {
        lines.push('### Extracted Image Text (OCR)', '', '```text', liveEdit.textContent.trim(), '```', '');
      }
    } else if (doc.kind === 'other' && doc.r2_key) {
      const fPath = `05-shared-files-others/${cleanFilename(doc.r2_key, doc.title)}`;
      lines.push(`- File: [${title}](${fPath})`, '');
      if (liveEdit?.textContent) {
        const ext = title.split('.').pop()?.toLowerCase() ?? '';
        lines.push(`\`\`\`${ext}`, liveEdit.textContent.slice(0, 8000), '```', '');
      }
      if (liveEdit?.runResult) {
        const out = [liveEdit.runResult.stdout, liveEdit.runResult.stderr].filter(Boolean).join('\n');
        lines.push(
          `### Program Output (${liveEdit.runResult.runtimeLabel ?? 'Runner'} · ${liveEdit.runResult.durationMs}ms)`,
          '',
          '```text',
          out || '(no output)',
          '```',
          ''
        );
      }
    }

    if (includePrivateNotes) {
      const linked = notesForDocument(privateNotes, doc.id);
      if (linked.length > 0) {
        lines.push('### 🔒 Your Private Notes', '');
        for (const n of linked) {
          lines.push(`> ${n.text.replace(/\n/g, '\n> ')}`, '');
        }
      }
    }

    if (includeComments) {
      const docComments = snapshot.questions.filter((q) => q.doc_id === doc.id);
      if (docComments.length > 0) {
        lines.push('### Comments', '');
        for (const q of docComments) {
          lines.push(`- **${q.author_display}** (p.${q.page}): ${q.body}`);
          const qReplies = snapshot.replies.filter((r) => r.question_id === q.id);
          for (const r of qReplies) {
            lines.push(`  - **${r.author_display}**: ${r.body}`);
          }
        }
        lines.push('');
      }
    }
    lines.push('---', '');
  }

  if (bookmarks.length > 0) {
    lines.push('## Saved Moments (Bookmarks)', '');
    for (const b of bookmarks) {
      lines.push(`- **${b.docTitle}** (p.${b.page}): ${b.label}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function buildReadableIndexHtml(
  snapshot: ExportSnapshot,
  privateNotes: PrivateNoteRecord[] = [],
  bookmarks: BookmarkRecord[] = [],
  options: ExportOptions = {}
): string {
  const {
    selectedDocIds,
    includePrivateNotes = true,
    includeComments = true,
    includeInkOverlays = true,
  } = options;
  const docs = filterDocs(snapshot, selectedDocIds);

  // Build flip flashcards from Private Notes + Resolved Comments + Bookmarks
  const deckCards: Array<{ front: string; back: string; tag: string }> = [];
  if (includePrivateNotes) {
    for (const doc of docs) {
      const title = doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title;
      for (const n of notesForDocument(privateNotes, doc.id)) {
        deckCards.push({ front: `Review Note: ${title}`, back: n.text.trim(), tag: 'Private Note' });
      }
    }
  }
  if (includeComments) {
    for (const q of snapshot.questions) {
      const qReplies = snapshot.replies.filter((r) => r.question_id === q.id);
      if (qReplies.length > 0) {
        deckCards.push({
          front: q.body,
          back: qReplies.map((r) => `${r.author_display}: ${r.body}`).join('\n'),
          tag: 'Comment Thread',
        });
      }
    }
  }

  const tocHtml = docs
    .map((doc, i) => {
      const title = doc.kind === 'whiteboard' ? 'Shared Whiteboard' : doc.title;
      const nCount = includePrivateNotes ? notesForDocument(privateNotes, doc.id).length : 0;
      return `<a class="toc-link" href="#doc-${i}">${escapeHtml(title)}${
        nCount > 0 ? `<span class="toc-pill">${nCount}</span>` : ''
      }</a>`;
    })
    .join('');

  const docFilesHtml = docs
    .map((doc, idx) => {
      const title = doc.kind === 'whiteboard' ? 'Shared Whiteboard' : doc.title;
      const linkedNotes = includePrivateNotes ? notesForDocument(privateNotes, doc.id) : [];
      const docComments = includeComments
        ? snapshot.questions.filter((q) => q.doc_id === doc.id)
        : [];
      const liveEdit = snapshot.docEdits?.[doc.id];
      const page1Ops = includeInkOverlays ? parseDocPageOps(snapshot, doc.id, doc.version, 1) : [];

      const zipRelPath =
        doc.kind === 'image' && doc.r2_key
          ? `02-images/slot-${doc.slot_index}-v${doc.version}-${cleanFilename(doc.r2_key, doc.title)}`
          : doc.kind === 'other' && doc.r2_key
          ? `05-shared-files-others/${cleanFilename(doc.r2_key, doc.title)}`
          : doc.kind === 'pdf' || doc.kind === 'whiteboard'
          ? '01-annotated-notes-and-qa.pdf'
          : '';

      // Visual Surface + Baked Layer 2 SVG Teacher Ink Overlay
      let visualBodyHtml = '';
      if (doc.kind === 'whiteboard' && page1Ops.length > 0) {
        const svg = renderOpsToSvgOverlay(page1Ops, 900, 562);
        visualBodyHtml = `<div class="stage-box wb-stage">${svg}</div>`;
      } else if (doc.kind === 'image' && zipRelPath) {
        const svg = renderOpsToSvgOverlay(page1Ops, 900, 560);
        visualBodyHtml = `<div class="stage-box img-stage"><img src="${escapeHtml(zipRelPath)}" alt="${escapeHtml(
          title
        )}" />${svg}</div>`;
      } else if (doc.kind === 'other' && liveEdit?.textContent) {
        const codeText = liveEdit.textContent.slice(0, 6000);
        const lineCount = Math.max(12, codeText.split('\n').length);
        const stageH = lineCount * 22 + 24;
        const svg = renderOpsToSvgOverlay(page1Ops, 880, stageH);
        visualBodyHtml = `<div class="stage-box code-stage"><pre class="code-box">${escapeHtml(
          codeText
        )}</pre>${svg}</div>`;
      } else if (doc.kind === 'other' && liveEdit?.isTable && Array.isArray(liveEdit.tableRows)) {
        const rowsHtml = liveEdit.tableRows
          .slice(0, 40)
          .map(
            (r, ri) =>
              `<tr>${r
                .map((c) => (ri === 0 ? `<th>${escapeHtml(c)}</th>` : `<td>${escapeHtml(c)}</td>`))
                .join('')}</tr>`
          )
          .join('');
        visualBodyHtml = `<div class="table-wrap"><table>${rowsHtml}</table></div>`;
      }

      // Code execution output console (stdout / stderr / stdin)
      const outputHtml =
        liveEdit?.runResult
          ? `<div class="output-box">
              <div class="output-label">▶ Program Output (${escapeHtml(
                liveEdit.runResult.runtimeLabel ?? 'Runner'
              )} · ${liveEdit.runResult.durationMs}ms)</div>
              ${
                liveEdit.stdinText?.trim()
                  ? `<div class="stdin-line"><strong>stdin:</strong> <code>${escapeHtml(
                      liveEdit.stdinText
                    )}</code></div>`
                  : ''
              }
              ${
                liveEdit.runResult.stdout
                  ? `<pre class="stdout">${escapeHtml(liveEdit.runResult.stdout)}</pre>`
                  : ''
              }
              ${
                liveEdit.runResult.stderr
                  ? `<pre class="stderr">${escapeHtml(liveEdit.runResult.stderr)}</pre>`
                  : ''
              }
            </div>`
          : '';

      // Image OCR searchable text
      const ocrHtml =
        doc.kind === 'image' && liveEdit?.textContent?.trim()
          ? `<div class="ocr-box">
              <div class="ocr-label">Extracted Text (OCR)</div>
              <pre>${escapeHtml(liveEdit.textContent.trim())}</pre>
            </div>`
          : '';

      // Private Notes right underneath this respective file!
      const notesHtml =
        linkedNotes.length > 0
          ? `<div class="private-note-box">
              <div class="note-label">🔒 Your Private Notes for ${escapeHtml(title)}</div>
              ${linkedNotes
                .map((n) => `<p class="note-text">${escapeHtml(n.text).replace(/\n/g, '<br/>')}</p>`)
                .join('')}
            </div>`
          : '';

      // Threaded Comments for this file
      const commentsHtml =
        docComments.length > 0
          ? `<div class="doc-comments">${docComments
              .map((q) => {
                const qReplies = snapshot.replies.filter((r) => r.question_id === q.id);
                const treeHtml = renderReplyTreeHtml(qReplies, null, q.author_display);
                return `<div class="qa">
                  <div class="meta"><strong>${escapeHtml(q.author_display)}</strong> · p.${
                  q.page
                } · ${escapeHtml(q.resolution_status)} · +${q.supporter_count}</div>
                  <p>${formatMentionsHtml(q.body)}</p>
                  ${
                    q.attachment_r2_key
                      ? `<p class="att">Attachment: <code>04-qa-attachments/${escapeHtml(
                          cleanFilename(q.attachment_r2_key, 'file')
                        )}</code></p>`
                      : ''
                  }
                  ${treeHtml ? `<div class="answers">${treeHtml}</div>` : ''}
                </div>`;
              })
              .join('')}</div>`
          : '';

      return `<section id="doc-${idx}" class="card file-card searchable">
        <div class="file-header">
          <div>
            <span class="badge">${escapeHtml(doc.kind.toUpperCase())}</span>
            <strong>${escapeHtml(title)}</strong>
            ${liveEdit ? '<span class="badge edited">Edited</span>' : ''}
            ${page1Ops.length > 0 ? `<span class="badge ink">${page1Ops.length} ink</span>` : ''}
          </div>
          ${zipRelPath ? `<a class="file-link" href="${escapeHtml(zipRelPath)}">Open file ↗</a>` : ''}
        </div>
        ${visualBodyHtml}
        ${outputHtml}
        ${ocrHtml}
        ${notesHtml}
        ${commentsHtml}
      </section>`;
    })
    .join('');

  const flashcardsHtml =
    deckCards.length > 0
      ? `<section id="flashcards" class="card">
          <h2 style="margin-top:0;">Offline Flashcards (${deckCards.length})</h2>
          <p class="meta">Click any card to flip between prompt and answer.</p>
          <div class="fc-grid">${deckCards
            .map(
              (c) => `<div class="fc-card" tabindex="0">
                <div class="fc-tag">${escapeHtml(c.tag)}</div>
                <div class="fc-front">${escapeHtml(c.front)}</div>
                <div class="fc-back">${escapeHtml(c.back).replace(/\n/g, '<br/>')}</div>
              </div>`
            )
            .join('')}</div>
        </section>`
      : '';

  const bookmarksHtml =
    bookmarks.length > 0
      ? `<section id="bookmarks" class="card searchable"><h2 style="margin-top:0;">Saved Moments (${bookmarks.length})</h2><ul>${bookmarks
          .map(
            (b) =>
              `<li><strong>${escapeHtml(b.docTitle)}</strong> (p.${b.page}): ${escapeHtml(
                b.label
              )}</li>`
          )
          .join('')}</ul></section>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(snapshot.roomTitle)} — StudyTogether Study Pack</title>
<style>
  :root { --bg:#f8f7f4; --card:#ffffff; --text:#18181b; --muted:#52525b; --border:#e2dfd7; --accent:#2563eb; --code-bg:#141417; --note-bg:#fffbeb; --note-border:#fde68a; }
  body.dark { --bg:#0f0f12; --card:#18181d; --text:#f4f4f5; --muted:#a1a1aa; --border:#27272a; --note-bg:#2a2210; --note-border:#854d0e; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, sans-serif; margin: 0; color: var(--text); background: var(--bg); line-height: 1.55; }
  .layout { display: flex; max-width: 1180px; margin: 0 auto; gap: 24px; padding: 20px 18px; }
  .sidebar { width: 230px; flex-shrink: 0; position: sticky; top: 20px; align-self: flex-start; max-height: calc(100vh - 40px); overflow-y: auto; }
  .main { flex: 1; min-width: 0; }
  .toc-link { display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; border-radius: 8px; color: var(--muted); text-decoration: none; font-size: 12px; font-weight: 500; margin-bottom: 2px; }
  .toc-link:hover { background: var(--card); color: var(--text); }
  .toc-pill { background: #fef3c7; color: #92400e; border-radius: 999px; padding: 0 6px; font-size: 10px; font-weight: 700; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 12px 0 18px; }
  .search { flex: 1; min-width: 180px; padding: 8px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--text); font-size: 13px; }
  .btn { background: var(--card); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 7px 12px; font-size: 12px; font-weight: 600; cursor: pointer; }
  .btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
  .card, .qa { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px; margin-bottom: 14px; }
  .file-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
  .badge { display: inline-block; font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px; background: rgba(120,120,128,0.12); color: var(--muted); margin-right: 6px; }
  .badge.edited { background: #fef3c7; color: #92400e; }
  .badge.ink { background: #eff6ff; color: #2563eb; }
  .file-link { font-size: 12px; font-weight: 600; color: var(--accent); text-decoration: none; }
  .stage-box { position: relative; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; margin-bottom: 10px; }
  .wb-stage { aspect-ratio: 16/10; background: #fff; }
  .img-stage img { display: block; max-width: 100%; height: auto; }
  .code-stage { overflow-x: auto; background: var(--code-bg); }
  .code-box { margin: 0; padding: 12px; color: #f4f4f5; font-size: 12px; line-height: 22px; min-width: 880px; }
  .ink-layer { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  body.hide-ink .ink-layer { display: none; }
  .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 10px; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th, td { border: 1px solid var(--border); padding: 5px 8px; text-align: left; }
  .output-box { background: #0f172a; color: #e2e8f0; border-radius: 8px; padding: 10px 12px; margin-top: 8px; font-size: 12px; }
  .output-label { font-size: 11px; font-weight: 700; color: #34d399; margin-bottom: 4px; }
  .stdout { margin: 4px 0 0; white-space: pre-wrap; color: #f8fafc; }
  .stderr { margin: 4px 0 0; white-space: pre-wrap; color: #fca5a5; }
  .ocr-box { background: rgba(37,99,235,0.06); border: 1px solid rgba(37,99,235,0.2); border-radius: 8px; padding: 10px 12px; margin-top: 8px; font-size: 12px; }
  .ocr-label { font-size: 11px; font-weight: 700; color: var(--accent); margin-bottom: 4px; }
  .private-note-box { background: var(--note-bg); border: 1px solid var(--note-border); border-left: 4px solid #f59e0b; border-radius: 8px; padding: 12px 14px; margin-top: 10px; }
  .note-label { font-size: 11px; font-weight: 700; color: #b45309; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.03em; }
  .note-text { margin: 4px 0 0; font-size: 13px; }
  .meta { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .mention { background: #eff6ff; color: #2563eb; padding: 1px 5px; border-radius: 4px; font-weight: 600; }
  .reply-branch { margin-left: 14px; padding-left: 14px; border-left: 2px solid var(--border); margin-top: 8px; }
  .reply-item { margin-bottom: 8px; }
  .reply-to { font-size: 11px; color: var(--muted); background: rgba(120,120,128,0.12); padding: 1px 6px; border-radius: 4px; margin-left: 4px; }
  .quiz-on .answers { filter: blur(6px); user-select: none; cursor: pointer; transition: filter .2s; }
  .quiz-on .answers.revealed { filter: none; user-select: auto; }
  .fc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
  .fc-card { border: 1px solid var(--border); border-radius: 10px; padding: 12px; cursor: pointer; background: var(--bg); }
  .fc-tag { font-size: 10px; font-weight: 700; color: var(--accent); margin-bottom: 6px; }
  .fc-front { font-size: 13px; font-weight: 600; }
  .fc-back { display: none; margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--border); font-size: 12px; color: var(--muted); }
  .fc-card.flipped .fc-back { display: block; }
  @media (max-width: 820px) { .layout { flex-direction: column; } .sidebar { position: static; width: 100%; max-height: none; display: flex; flex-wrap: wrap; gap: 4px; } }
  @media print { .sidebar, .toolbar, #quizHint { display: none !important; } body { background: #fff; color: #000; } .card { break-inside: avoid; border: 1px solid #ddd; } }
</style>
</head>
<body>
  <div class="layout">
    <aside class="sidebar">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);padding:4px 10px;">Contents</div>
      ${tocHtml}
      ${deckCards.length > 0 ? '<a class="toc-link" href="#flashcards">Flashcards</a>' : ''}
      ${bookmarks.length > 0 ? '<a class="toc-link" href="#bookmarks">Saved Moments</a>' : ''}
    </aside>
    <main class="main">
      <h1 style="margin:0;">${escapeHtml(snapshot.roomTitle)}</h1>
      <p class="meta">StudyTogether Offline Study Hub · Snapshot #${snapshot.snapshotSeq} · ${docs.length} file(s) · ${
        includePrivateNotes ? privateNotes.filter((n) => n.text.trim()).length : 0
      } private note(s)</p>

      <div class="toolbar">
        <input id="searchInput" class="search" type="search" placeholder="Search code, OCR text, comments & private notes..." />
        <button id="inkBtn" class="btn" type="button">Ink: ON</button>
        <button id="quizBtn" class="btn primary" type="button">Self-Test Mode</button>
        <button id="themeBtn" class="btn" type="button">Dark Mode</button>
        <button id="printBtn" class="btn" type="button">Print / PDF</button>
      </div>
      <p id="quizHint" class="meta" style="display:none;">Self-Test Mode active: replies are blurred. Click any blurred reply branch to reveal.</p>

      <div id="qaList">${docFilesHtml || '<p>No files selected.</p>'}</div>
      ${flashcardsHtml}
      ${bookmarksHtml}
      ${
        snapshot.captions && snapshot.captions.length > 0
          ? `<section class="card searchable"><h2 style="margin-top:0;">Live Captions (${snapshot.captions.length})</h2>${snapshot.captions
              .map((c) => `<p class="meta"><strong>p.${c.page}:</strong> ${escapeHtml(c.text)}</p>`)
              .join('')}</section>`
          : ''
      }
    </main>
  </div>
  <script>
    (function(){
      var quizBtn = document.getElementById('quizBtn');
      var inkBtn = document.getElementById('inkBtn');
      var themeBtn = document.getElementById('themeBtn');
      var printBtn = document.getElementById('printBtn');
      var search = document.getElementById('searchInput');
      var list = document.getElementById('qaList');
      var hint = document.getElementById('quizHint');
      var quizOn = false;
      var inkOn = true;
      if (localStorage.getItem('st-export-dark') === '1') { document.body.classList.add('dark'); themeBtn.textContent = 'Light Mode'; }
      themeBtn.addEventListener('click', function(){
        var dark = document.body.classList.toggle('dark');
        themeBtn.textContent = dark ? 'Light Mode' : 'Dark Mode';
        localStorage.setItem('st-export-dark', dark ? '1' : '0');
      });
      inkBtn.addEventListener('click', function(){
        inkOn = !inkOn;
        document.body.classList.toggle('hide-ink', !inkOn);
        inkBtn.textContent = inkOn ? 'Ink: ON' : 'Ink: OFF';
      });
      printBtn.addEventListener('click', function(){ window.print(); });
      quizBtn.addEventListener('click', function(){
        quizOn = !quizOn;
        list.classList.toggle('quiz-on', quizOn);
        hint.style.display = quizOn ? 'block' : 'none';
        quizBtn.textContent = quizOn ? 'Exit Self-Test' : 'Self-Test Mode';
        document.querySelectorAll('.answers').forEach(function(el){ el.classList.remove('revealed'); });
      });
      list.addEventListener('click', function(e){
        if (!quizOn) return;
        var ans = e.target.closest('.answers');
        if (ans) ans.classList.toggle('revealed');
      });
      document.querySelectorAll('.fc-card').forEach(function(card){
        card.addEventListener('click', function(){ card.classList.toggle('flipped'); });
      });
      search.addEventListener('input', function(){
        var q = search.value.trim().toLowerCase();
        document.querySelectorAll('.searchable').forEach(function(sec){
          sec.style.display = !q || sec.textContent.toLowerCase().indexOf(q) !== -1 ? '' : 'none';
        });
      });
    })();
  </script>
</body>
</html>`;
}

export async function buildFullZipPackage(
  roomId: string,
  snapshot: ExportSnapshot,
  options: ExportOptions = {}
): Promise<Blob> {
  const {
    selectedDocIds,
    includePrivateNotes = true,
    includePrivateFiles = false,
    includeComments = true,
    includeLargeMedia = false,
    onProgress,
  } = options;

  const docs = filterDocs(snapshot, selectedDocIds);
  onProgress?.(10, 'Preparing offline study pack...');

  const [{ downloadZip }, pdfBytes, privateNotes, bookmarks, savedFlashcards, privateFiles] =
    await Promise.all([
      import('client-zip'),
      buildAnnotatedNotesPdf(roomId, snapshot, options),
      includePrivateNotes ? getPrivateNotesForRoom(roomId) : Promise.resolve([]),
      getBookmarksForRoom(roomId),
      getFlashcardsForRoom(roomId),
      includePrivateFiles ? getPrivateFilesForRoom(roomId) : Promise.resolve([]),
    ]);

  onProgress?.(45, 'Building interactive Study Hub & Obsidian Markdown...');

  const entries: Array<{ name: string; input: Blob | Uint8Array | string }> = [
    {
      name: '00-START-HERE.html',
      input: buildReadableIndexHtml(snapshot, privateNotes, bookmarks, options),
    },
    { name: '01-annotated-notes-and-qa.pdf', input: pdfBytes },
    {
      name: 'study-pack.md',
      input: buildObsidianStudyMarkdown(snapshot, privateNotes, bookmarks, options),
    },
  ];

  const ankiCsv = buildAnkiFlashcardsCsv(snapshot, privateNotes, savedFlashcards);
  if (ankiCsv.split('\n').length > 1) {
    entries.push({ name: '08-anki-flashcards.csv', input: ankiCsv });
  }

  const fetchMedia = async (r2Key: string): Promise<Uint8Array | null> => {
    try {
      const res = await fetch(`/api/rooms/${roomId}/media?key=${encodeURIComponent(r2Key)}`, {
        credentials: 'include',
      });
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    } catch {
      return null;
    }
  };

  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i];
    onProgress?.(
      45 + Math.round(((i + 1) / Math.max(1, docs.length)) * 35),
      `Bundling ${doc.title}...`
    );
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
        entries.push({ name: `05-shared-files-others/${fname}`, input: liveEdit.textContent });
      } else if (liveEdit?.isTable && Array.isArray(liveEdit.tableRows)) {
        const csvOut = liveEdit.tableRows
          .map((row) => row.map(csvCell).join(','))
          .join('\n');
        entries.push({
          name: `05-shared-files-others/${fname.replace(/\.xlsx$/i, '.csv')}`,
          input: csvOut,
        });
      } else {
        const res = await fetchMedia(doc.r2_key);
        if (res) {
          entries.push({ name: `05-shared-files-others/${fname}`, input: res });
        }
      }
    }
  }

  if (includeLargeMedia) {
    for (const chunk of snapshot.recordingChunks) {
      const res = await fetchMedia(chunk.r2_key);
      if (res) {
        entries.push({
          name: `03-videos-and-screenshares/screenshare-part-${String(chunk.chunk_index + 1).padStart(
            3,
            '0'
          )}.webm`,
          input: res,
        });
      }
    }
  }

  if (includeComments) {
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
  }

  if (includePrivateNotes) {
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
      entries.push({ name: '06-my-private-notes-and-bookmarks.md', input: notesMd + bmMd });
    }
  }

  if (includePrivateFiles && privateFiles.length > 0) {
    onProgress?.(88, `Adding ${privateFiles.length} private file(s)...`);
    for (const pf of privateFiles) {
      entries.push({ name: `07-my-private-files/${pf.name}`, input: pf.blob });
    }
  }

  onProgress?.(96, 'Compressing ZIP archive...');
  const blob = await downloadZip(entries).blob();
  onProgress?.(100, 'Ready!');
  return blob;
}
