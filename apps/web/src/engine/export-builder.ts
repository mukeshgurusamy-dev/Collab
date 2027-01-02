import { getStroke } from 'perfect-freehand';
import {
  getBookmarksForRoom,
  getPrivateNotesForRoom,
  type BookmarkRecord,
  type PrivateNoteRecord,
} from '../lib/offline-db';
import {
  getSvgPathFromStroke,
  renderNormalizedStrokeToCanvas,
  type NormalizedPoint,
} from './ink-utils';
import {
  buildOfflineReplayHtml,
  type OfflineReplayDocMeta,
} from './offline-replay-html';
import { resolveDrawableOperations } from './op-resolver';
import type { ReplayEventRow } from './replay-engine';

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
  isCreator?: boolean;
  endedAt?: number | null;
  mediaExpiresAt?: number | null;
  mediaPurgedAt?: number | null;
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
    author_id?: string;
    doc_id: string;
    doc_version: number;
    page: number;
    kind: string;
    payload_json: string;
    undone?: number;
    created_at?: number;
  }>;
  replayEvents?: ReplayEventRow[];
  questions: Array<{
    id: string;
    seq?: number;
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
    created_at?: number;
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
  audioClips?: Array<{
    id: number;
    r2_key: string;
    started_at: number;
    duration_ms: number;
  }>;
}

export type PackMode = 'both' | 'annotated' | 'originals';

export interface ExportOptions {
  packMode?: PackMode;
  selectedDocIds?: string[];
  selectedRecordingKeys?: string[];
  includePrivateNotes?: boolean;
  includeReplay?: boolean;
  includeLargeMedia?: boolean;
  onProgress?: (pct: number, label: string) => void;
}

const TEXT_EXTENSIONS = new Set([
  'py', 'js', 'jsx', 'ts', 'tsx', 'c', 'cpp', 'cc', 'h', 'hpp', 'java', 'go', 'rs',
  'rb', 'php', 'cs', 'swift', 'kt', 'sql', 'sh', 'bash', 'html', 'htm', 'css', 'scss',
  'json', 'xml', 'yaml', 'yml', 'toml', 'md', 'markdown', 'txt', 'csv', 'tsv', 'log',
]);

function hexToRgbTuple(hex?: string): [number, number, number] {
  const clean = (hex || '#18181B').replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 0.1,
    Number.isFinite(g) ? g : 0.1,
    Number.isFinite(b) ? b : 0.1,
  ];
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

function safeName(raw: string, fallback = 'file'): string {
  const cleaned = raw
    .replace(/^[0-9a-f-]{36}-/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

function cleanFilename(r2Key: string | null, fallbackTitle: string): string {
  const fromKey = r2Key ? r2Key.split('/').pop() ?? '' : '';
  return safeName(fromKey || fallbackTitle, 'file');
}

function splitNameAndExt(filename: string): { base: string; ext: string } {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0 || idx === filename.length - 1) return { base: filename, ext: '' };
  return { base: filename.slice(0, idx), ext: filename.slice(idx + 1) };
}

function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function wrapTextLines(text: string, maxChars = 84): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.length <= maxChars) {
      out.push(rawLine);
    } else {
      let remaining = rawLine;
      while (remaining.length > maxChars) {
        let splitAt = remaining.lastIndexOf(' ', maxChars);
        if (splitAt < Math.floor(maxChars * 0.4)) splitAt = maxChars;
        out.push(remaining.slice(0, splitAt));
        remaining = remaining.slice(splitAt).trimStart();
      }
      if (remaining) out.push(remaining);
    }
  }
  return out;
}

function notesForDocument(notes: PrivateNoteRecord[], docId: string): PrivateNoteRecord[] {
  return notes.filter((n) => {
    if (!n.text.trim()) return false;
    const links = n.linkedDocIds && n.linkedDocIds.length > 0 ? n.linkedDocIds : [n.docId];
    return links.includes(docId);
  });
}

function parseDocPageOps(
  snapshot: ExportSnapshot,
  docId: string,
  docVersion: number,
  page: number
) {
  const rawOps = snapshot.operations.filter(
    (o) => o.doc_id === docId && o.doc_version === docVersion && o.page === page
  );
  const parsed = rawOps.map((o) => {
    let payload: unknown = {};
    try {
      payload = JSON.parse(o.payload_json);
    } catch {
      // ignore malformed payload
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
 * Renders resolved Layer 2 ink operations onto a 2D canvas with the exact same
 * scale & geometry as AnnotationCanvas.tsx for 1:1 visual fidelity.
 */
function renderOpsToCanvas(
  ctx: CanvasRenderingContext2D,
  ops: ReturnType<typeof resolveDrawableOperations>,
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0
) {
  if (ops.length === 0) return;
  const stageScale = Math.max(0.5, Math.min(1.5, width / 900));

  ctx.save();
  ctx.translate(offsetX, offsetY);

  for (const op of ops) {
    try {
      if (op.kind === 'stroke' || op.kind === 'highlighter') {
        const p = op.payload as {
          points?: NormalizedPoint[];
          color?: string;
          size?: number;
        };
        if (!Array.isArray(p.points) || p.points.length === 0) continue;
        renderNormalizedStrokeToCanvas(
          ctx,
          p.points,
          width,
          height,
          p.color || '#18181B',
          (Number(p.size) || 4) * stageScale,
          op.kind === 'highlighter'
        );
      } else if (op.kind === 'shape') {
        const s = op.payload as {
          shape?: 'rect' | 'circle' | 'line' | 'arrow';
          x1: number;
          y1: number;
          x2: number;
          y2: number;
          color?: string;
          size?: number;
        };
        const x1 = s.x1 * width;
        const y1 = s.y1 * height;
        const x2 = s.x2 * width;
        const y2 = s.y2 * height;
        const sw = (Number(s.size) || 4) * stageScale;
        ctx.save();
        ctx.strokeStyle = s.color || '#18181B';
        ctx.lineWidth = sw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (s.shape === 'rect') {
          ctx.strokeRect(
            Math.min(x1, x2),
            Math.min(y1, y2),
            Math.abs(x2 - x1),
            Math.abs(y2 - y1)
          );
        } else if (s.shape === 'circle') {
          ctx.beginPath();
          ctx.ellipse(
            (x1 + x2) / 2,
            (y1 + y2) / 2,
            Math.max(1, Math.abs(x2 - x1) / 2),
            Math.max(1, Math.abs(y2 - y1) / 2),
            0,
            0,
            Math.PI * 2
          );
          ctx.stroke();
        } else if (s.shape === 'line') {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          const angle = Math.atan2(y2 - y1, x2 - x1);
          const head = (10 + (Number(s.size) || 4)) * stageScale;
          ctx.beginPath();
          ctx.moveTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
          ctx.lineTo(x2, y2);
          ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
          ctx.stroke();
        }
        ctx.restore();
      } else if (op.kind === 'text') {
        const t = op.payload as {
          x: number;
          y: number;
          text?: string;
          color?: string;
          fontSize?: number;
        };
        if (!t.text) continue;
        const scaledFont = Math.max(9, (Number(t.fontSize) || 18) * stageScale);
        ctx.save();
        ctx.fillStyle = t.color || '#18181B';
        ctx.font = `600 ${scaledFont}px Inter, system-ui, -apple-system, sans-serif`;
        ctx.fillText(t.text, t.x * width, t.y * height);
        ctx.restore();
      }
    } catch {
      // Skip malformed op cleanly
    }
  }

  ctx.restore();
}

interface FooterSection {
  title: string;
  accent: string;
  bg: string;
  border: string;
  textColor: string;
  mono?: boolean;
  lines: string[];
}

function buildFooterSections(
  docTitle: string,
  notes: PrivateNoteRecord[],
  extra?: { ocrText?: string; runResult?: ExportDocEdit['runResult']; stdinText?: string }
): FooterSection[] {
  const sections: FooterSection[] = [];

  if (extra?.runResult) {
    const outLines: string[] = [];
    if (extra.stdinText?.trim()) {
      outLines.push(`stdin: ${extra.stdinText.trim()}`);
    }
    if (extra.runResult.stdout) {
      outLines.push(...wrapTextLines(extra.runResult.stdout, 96));
    }
    if (extra.runResult.stderr) {
      outLines.push(...wrapTextLines(`[stderr] ${extra.runResult.stderr}`, 96));
    }
    if (outLines.length === 0) outLines.push('(no output)');
    sections.push({
      title: `Program Output (${extra.runResult.runtimeLabel ?? 'Runner'} · ${extra.runResult.durationMs}ms)`,
      accent: '#047857',
      bg: '#F0FDF4',
      border: '#BBF7D0',
      textColor: '#14532D',
      mono: true,
      lines: outLines.slice(0, 40),
    });
  }

  if (extra?.ocrText?.trim()) {
    sections.push({
      title: 'Extracted Text (OCR)',
      accent: '#1D4ED8',
      bg: '#EFF6FF',
      border: '#BFDBFE',
      textColor: '#1E293B',
      mono: true,
      lines: wrapTextLines(extra.ocrText.trim(), 96).slice(0, 35),
    });
  }

  if (notes.length > 0) {
    const noteLines: string[] = [];
    notes.forEach((n, idx) => {
      if (idx > 0) noteLines.push('');
      noteLines.push(...wrapTextLines(n.text.trim(), 92));
    });
    sections.push({
      title: `My Private Notes — ${docTitle}`,
      accent: '#B45309',
      bg: '#FFFBEB',
      border: '#FDE68A',
      textColor: '#451A03',
      mono: false,
      lines: noteLines.slice(0, 80),
    });
  }

  return sections;
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not encode PNG snapshot');
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Appends clean footer cards (Program Output, OCR, Private Notes) directly underneath
 * a rendered visual canvas so the student opens ONE PNG and sees everything in place.
 */
async function finalizeCanvasWithFooter(
  baseCanvas: HTMLCanvasElement,
  sections: FooterSection[]
): Promise<Uint8Array> {
  if (sections.length === 0) {
    return canvasToPngBytes(baseCanvas);
  }

  const width = Math.max(baseCanvas.width, 960);
  const scale = Math.max(1, width / 960);
  const padX = Math.round(28 * scale);
  const padY = Math.round(20 * scale);
  const gap = Math.round(14 * scale);
  const titleFontSize = Math.round(14 * scale);
  const bodyFontSize = Math.round(13 * scale);
  const lineHeight = Math.round(20 * scale);
  const cardPad = Math.round(16 * scale);

  let footerHeight = padY;
  const cardHeights: number[] = [];
  for (const sec of sections) {
    const h = cardPad * 2 + titleFontSize + Math.round(10 * scale) + sec.lines.length * lineHeight;
    cardHeights.push(h);
    footerHeight += h + gap;
  }
  footerHeight += padY - gap;

  const out = document.createElement('canvas');
  out.width = width;
  out.height = baseCanvas.height + footerHeight;
  const ctx = out.getContext('2d');
  if (!ctx) return canvasToPngBytes(baseCanvas);

  ctx.fillStyle = '#F8F7F4';
  ctx.fillRect(0, 0, out.width, out.height);

  // Center base canvas horizontally if narrower than 960
  const baseX = Math.round((width - baseCanvas.width) / 2);
  ctx.drawImage(baseCanvas, baseX, 0);

  // Subtle divider line between visual stage and notes area
  ctx.fillStyle = '#E2DFD7';
  ctx.fillRect(0, baseCanvas.height, width, Math.max(1, Math.round(scale)));

  let cursorY = baseCanvas.height + padY;
  const cardW = width - padX * 2;
  const radius = Math.round(10 * scale);

  sections.forEach((sec, idx) => {
    const ch = cardHeights[idx];
    ctx.save();
    ctx.fillStyle = sec.bg;
    ctx.strokeStyle = sec.border;
    ctx.lineWidth = Math.max(1, Math.round(1.5 * scale));
    ctx.beginPath();
    ctx.roundRect(padX, cursorY, cardW, ch, radius);
    ctx.fill();
    ctx.stroke();

    // Accent bar on left
    ctx.fillStyle = sec.accent;
    ctx.fillRect(padX, cursorY + Math.round(10 * scale), Math.round(4 * scale), ch - Math.round(20 * scale));

    // Title
    ctx.fillStyle = sec.accent;
    ctx.font = `700 ${titleFontSize}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.fillText(sec.title, padX + cardPad, cursorY + cardPad + titleFontSize);

    // Body lines
    ctx.fillStyle = sec.textColor;
    ctx.font = sec.mono
      ? `500 ${bodyFontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
      : `400 ${bodyFontSize}px Inter, system-ui, -apple-system, sans-serif`;

    let textY = cursorY + cardPad + titleFontSize + Math.round(10 * scale) + lineHeight - Math.round(4 * scale);
    for (const line of sec.lines) {
      ctx.fillText(line, padX + cardPad, textY);
      textY += lineHeight;
    }
    ctx.restore();
    cursorY += ch + gap;
  });

  return canvasToPngBytes(out);
}

/**
 * Renders the Whiteboard page to a crisp high-res PNG with all Layer 2 ink + Private Notes below.
 */
async function renderWhiteboardPng(
  snapshot: ExportSnapshot,
  doc: ExportSnapshot['documents'][number],
  page: number,
  notes: PrivateNoteRecord[]
): Promise<Uint8Array> {
  const width = 1600;
  const height = 1000;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  // Clean white board surface with subtle dot grid
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#E4E4E7';
  for (let x = 32; x < width; x += 32) {
    for (let y = 32; y < height; y += 32) {
      ctx.fillRect(x, y, 2, 2);
    }
  }

  const ops = parseDocPageOps(snapshot, doc.id, doc.version, page);
  renderOpsToCanvas(ctx, ops, width, height);

  const sections = page === 1 ? buildFooterSections('Whiteboard', notes) : [];
  return finalizeCanvasWithFooter(canvas, sections);
}

/**
 * Decodes raw image bytes into an HTMLImageElement / ImageBitmap cleanly (no CORS tainting).
 */
async function decodeImageBytes(bytes: Uint8Array, mimeHint = 'image/png'): Promise<HTMLImageElement> {
  const blob = new Blob([bytes as BlobPart], { type: mimeHint });
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode image'));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Renders an uploaded Image with Layer 2 ink baked directly on top + OCR & Private Notes below.
 */
async function renderAnnotatedImagePng(
  snapshot: ExportSnapshot,
  doc: ExportSnapshot['documents'][number],
  rawBytes: Uint8Array,
  notes: PrivateNoteRecord[]
): Promise<Uint8Array> {
  const ext = splitNameAndExt(doc.title).ext.toLowerCase();
  const mime =
    ext === 'jpg' || ext === 'jpeg'
      ? 'image/jpeg'
      : ext === 'webp'
      ? 'image/webp'
      : ext === 'gif'
      ? 'image/gif'
      : 'image/png';
  const img = await decodeImageBytes(rawBytes, mime);

  const maxSide = 2000;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const width = Math.max(1, Math.round((img.naturalWidth || 1200) * scale));
  const height = Math.max(1, Math.round((img.naturalHeight || 800) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const ops = parseDocPageOps(snapshot, doc.id, doc.version, 1);
  renderOpsToCanvas(ctx, ops, width, height);

  const liveEdit = snapshot.docEdits?.[doc.id];
  const sections = buildFooterSections(doc.title, notes, {
    ocrText: liveEdit?.textContent?.trim(),
  });
  return finalizeCanvasWithFooter(canvas, sections);
}

/**
 * Renders a Code / Text / CSV file at the EXACT canonical 880px stage width (2x retina = 1760px)
 * so Layer 2 teacher drawings align 1:1 with the exact lines of code, plus Program Output & Private Notes below.
 */
async function renderAnnotatedCodePng(
  snapshot: ExportSnapshot,
  doc: ExportSnapshot['documents'][number],
  codeText: string,
  notes: PrivateNoteRecord[]
): Promise<Uint8Array> {
  const liveEdit = snapshot.docEdits?.[doc.id];
  const dpr = 2;
  const canonicalW = 880;
  const gutterW = 48;
  const lineH = 22;
  const padTop = 12;
  const padBottom = 16;

  const rawLines = codeText.split(/\r?\n/);
  const maxLines = Math.min(rawLines.length, 260);
  const displayLines = rawLines.slice(0, maxLines);
  if (rawLines.length > maxLines) {
    displayLines.push(`... (${rawLines.length - maxLines} more lines in the runnable file)`);
  }
  const stageH = Math.max(360, displayLines.length * lineH + padTop + padBottom);

  const canvas = document.createElement('canvas');
  canvas.width = canonicalW * dpr;
  canvas.height = stageH * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.save();
  ctx.scale(dpr, dpr);

  // Paper-clean code background + subtle gutter
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canonicalW, stageH);
  ctx.fillStyle = '#F8F7F4';
  ctx.fillRect(0, 0, gutterW, stageH);
  ctx.fillStyle = '#E2DFD7';
  ctx.fillRect(gutterW, 0, 1, stageH);

  // Line numbers + monospace code text
  ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < displayLines.length; i++) {
    const cy = padTop + i * lineH + lineH / 2;
    ctx.fillStyle = '#A1A1AA';
    ctx.textAlign = 'right';
    ctx.fillText(String(i + 1), gutterW - 8, cy);

    ctx.fillStyle = '#18181B';
    ctx.textAlign = 'left';
    const line = displayLines[i].replace(/\t/g, '  ');
    ctx.fillText(line.slice(0, 110), gutterW + 12, cy);
  }

  // Layer 2 Teacher Ink right over the exact canonical 880 x stageH coordinates!
  ctx.textBaseline = 'alphabetic';
  const ops = parseDocPageOps(snapshot, doc.id, doc.version, 1);
  renderOpsToCanvas(ctx, ops, canonicalW, stageH);
  ctx.restore();

  const sections = buildFooterSections(doc.title, notes, {
    runResult: liveEdit?.runResult ?? null,
    stdinText: liveEdit?.stdinText,
  });
  return finalizeCanvasWithFooter(canvas, sections);
}

/**
 * Builds a self-contained Annotated PDF for ONE PDF document:
 * original pages + baked Layer 2 ink on every page + linked Private Notes page right below!
 */
async function buildSingleAnnotatedPdf(
  snapshot: ExportSnapshot,
  doc: ExportSnapshot['documents'][number],
  originalPdfBytes: Uint8Array | null,
  notes: PrivateNoteRecord[]
): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const outPdf = await PDFDocument.create();
  const font = await outPdf.embedFont(StandardFonts.Helvetica);
  const boldFont = await outPdf.embedFont(StandardFonts.HelveticaBold);

  let sourcePdf: Awaited<ReturnType<typeof PDFDocument.load>> | null = null;
  let totalPages = doc.page_count || 1;
  if (originalPdfBytes) {
    try {
      sourcePdf = await PDFDocument.load(originalPdfBytes, { ignoreEncryption: true });
      totalPages = sourcePdf.getPageCount();
    } catch {
      sourcePdf = null;
    }
  }

  for (let p = 1; p <= totalPages; p++) {
    let page;
    if (sourcePdf) {
      const [copied] = await outPdf.copyPages(sourcePdf, [p - 1]);
      page = outPdf.addPage(copied);
    } else {
      page = outPdf.addPage([595, 842]);
    }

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
          const pdfPoints = payload.points.map(([nx, ny, pr]) => [nx * width, ny * height, pr]);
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
            shape?: 'rect' | 'circle' | 'line' | 'arrow';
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
          } else if (s.shape === 'circle') {
            page.drawEllipse({
              x: (px1 + px2) / 2,
              y: (py1 + py2) / 2,
              xScale: Math.max(1, Math.abs(px2 - px1) / 2),
              yScale: Math.max(1, Math.abs(py2 - py1) / 2),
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
            if (s.shape !== 'line') {
              const angle = Math.atan2(py2 - py1, px2 - px1);
              const head = 8 + sw;
              page.drawLine({
                start: { x: px2, y: py2 },
                end: {
                  x: px2 - head * Math.cos(angle - Math.PI / 6),
                  y: py2 - head * Math.sin(angle - Math.PI / 6),
                },
                color: rgb(r, g, b),
                thickness: sw,
              });
              page.drawLine({
                start: { x: px2, y: py2 },
                end: {
                  x: px2 - head * Math.cos(angle + Math.PI / 6),
                  y: py2 - head * Math.sin(angle + Math.PI / 6),
                },
                color: rgb(r, g, b),
                thickness: sw,
              });
            }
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
        // Skip single bad op cleanly
      }
    }
  }

  // Append your Private Notes directly at the end of THIS PDF
  if (notes.length > 0) {
    let notesPage = outPdf.addPage([595, 842]);
    let cursorY = 790;
    notesPage.drawText(sanitizePdfText(`My Private Notes — ${doc.title}`), {
      x: 48,
      y: cursorY,
      size: 15,
      font: boldFont,
      color: rgb(0.7, 0.32, 0.04),
    });
    cursorY -= 26;

    for (const note of notes) {
      for (const line of wrapTextLines(note.text.trim(), 84)) {
        if (cursorY < 60) {
          notesPage = outPdf.addPage([595, 842]);
          cursorY = 790;
        }
        notesPage.drawText(sanitizePdfText(line), {
          x: 48,
          y: cursorY,
          size: 10.5,
          font,
          color: rgb(0.12, 0.12, 0.15),
        });
        cursorY -= 15;
      }
      cursorY -= 12;
    }
  }

  return outPdf.save();
}

/**
 * Clean standalone PDF for threaded Class Comments & Replies (only added if the room has comments).
 */
async function buildCommentsPdf(snapshot: ExportSnapshot): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdf.embedFont(StandardFonts.HelveticaBold);

  const docNameMap = new Map(
    snapshot.documents.map((d) => [d.id, d.kind === 'whiteboard' ? 'Whiteboard' : d.title])
  );

  let page = pdf.addPage([595, 842]);
  let y = 790;
  page.drawText(sanitizePdfText(`${snapshot.roomTitle} — Class Comments`), {
    x: 48,
    y,
    size: 16,
    font: boldFont,
    color: rgb(0.09, 0.09, 0.11),
  });
  y -= 28;

  const ensureSpace = (needed = 40) => {
    if (y < needed) {
      page = pdf.addPage([595, 842]);
      y = 790;
    }
  };

  for (const q of snapshot.questions) {
    ensureSpace(70);
    const docLabel = docNameMap.get(q.doc_id) ?? 'Board';
    page.drawText(
      sanitizePdfText(`${q.author_display}  (${docLabel} · p.${q.page})`),
      { x: 48, y, size: 10.5, font: boldFont, color: rgb(0.14, 0.38, 0.92) }
    );
    y -= 15;

    for (const line of wrapTextLines(q.body, 84)) {
      ensureSpace(50);
      page.drawText(sanitizePdfText(line), {
        x: 48,
        y,
        size: 10,
        font,
        color: rgb(0.12, 0.12, 0.15),
      });
      y -= 14;
    }

    const qReplies = snapshot.replies.filter((r) => r.question_id === q.id);
    for (const rep of qReplies) {
      const parentRep = rep.parent_reply_id
        ? qReplies.find((x) => x.id === rep.parent_reply_id)
        : null;
      const prefix = parentRep ? `  |-- (to ${parentRep.author_display}) ` : '|-- ';
      for (const line of wrapTextLines(`${prefix}${rep.author_display}: ${rep.body}`, 78)) {
        ensureSpace(50);
        page.drawText(sanitizePdfText(line), {
          x: 62,
          y,
          size: 9.5,
          font,
          color: rgb(0.32, 0.32, 0.36),
        });
        y -= 13;
      }
    }
    y -= 12;
  }

  return pdf.save();
}

function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  try {
    const comma = dataUrl.indexOf(',');
    if (comma === -1) return null;
    const bin = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export async function buildStudyPackZip(
  roomId: string,
  snapshot: ExportSnapshot,
  options: ExportOptions = {}
): Promise<Blob> {
  const {
    packMode = 'both',
    selectedDocIds,
    selectedRecordingKeys,
    includePrivateNotes = true,
    includeReplay = true,
    includeLargeMedia = false,
    onProgress,
  } = options;
  const selectedRecSet = selectedRecordingKeys ? new Set(selectedRecordingKeys) : null;
  const shouldBundleRecKey = (key: string) =>
    selectedRecSet ? selectedRecSet.has(key) : includeLargeMedia;

  const includeOriginals = packMode === 'both' || packMode === 'originals';
  const includeAnnotated = packMode === 'both' || packMode === 'annotated';

  const docs =
    selectedDocIds && selectedDocIds.length > 0
      ? snapshot.documents.filter((d) => selectedDocIds.includes(d.id))
      : snapshot.documents;

  onProgress?.(6, 'Loading your notes & packager...');
  const [{ downloadZip }, privateNotes, bookmarks] = await Promise.all([
    import('client-zip'),
    includePrivateNotes ? getPrivateNotesForRoom(roomId) : Promise.resolve([] as PrivateNoteRecord[]),
    includePrivateNotes ? getBookmarksForRoom(roomId) : Promise.resolve([] as BookmarkRecord[]),
  ]);

  const entries: Array<{ name: string; input: Blob | Uint8Array | string }> = [];
  const usedPaths = new Set<string>();
  const addUniqueEntry = (path: string, input: Blob | Uint8Array | string) => {
    let finalPath = path;
    if (usedPaths.has(finalPath)) {
      const slash = path.lastIndexOf('/');
      const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
      const file = slash >= 0 ? path.slice(slash + 1) : path;
      const { base, ext } = splitNameAndExt(file);
      let n = 2;
      while (usedPaths.has(`${dir}${base}-${n}${ext ? `.${ext}` : ''}`)) n++;
      finalPath = `${dir}${base}-${n}${ext ? `.${ext}` : ''}`;
    }
    usedPaths.add(finalPath);
    entries.push({ name: finalPath, input });
  };

  const fetchMediaBytes = async (r2Key: string): Promise<Uint8Array | null> => {
    try {
      const res = await fetch(`/api/rooms/${roomId}/media?key=${encodeURIComponent(r2Key)}`, {
        credentials: 'same-origin',
      });
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    } catch {
      return null;
    }
  };

  const origDir = '1. Clean Originals/';
  const workDir = '2. With Class Work & Notes/';
  const decodedOtherTexts = new Map<string, { text?: string; rows?: string[][] }>();

  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i];
    const docLabel = doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title;
    onProgress?.(
      10 + Math.round(((i + 1) / Math.max(1, docs.length)) * 72),
      `Processing ${docLabel}...`
    );

    const docNotes = includePrivateNotes ? notesForDocument(privateNotes, doc.id) : [];

    // 1) Whiteboard
    if (doc.kind === 'whiteboard') {
      if (includeAnnotated) {
        const pagesWithOps = new Set<number>([1]);
        for (const op of snapshot.operations) {
          if (op.doc_id === doc.id && op.doc_version === doc.version) {
            pagesWithOps.add(op.page);
          }
        }
        const sortedPages = Array.from(pagesWithOps).sort((a, b) => a - b);
        for (const p of sortedPages) {
          const png = await renderWhiteboardPng(snapshot, doc, p, p === 1 ? docNotes : []);
          const fname = p === 1 ? 'Whiteboard.png' : `Whiteboard-page-${p}.png`;
          addUniqueEntry(`${workDir}${fname}`, png);
        }
      }
      continue;
    }

    // 2) Videos (bundled into 3. Recordings/ whenever checked in the Recordings Checklist across ALL 3 modes)
    if (doc.kind === 'video') {
      if (doc.r2_key && shouldBundleRecKey(doc.r2_key)) {
        const bytes = await fetchMediaBytes(doc.r2_key);
        if (bytes) {
          addUniqueEntry(`3. Recordings/${cleanFilename(doc.r2_key, doc.title)}`, bytes);
        }
      }
      continue;
    }

    // Fetch raw original file from R2 once (used for Clean Originals AND for compositing Annotated version)
    const rawBytes = doc.r2_key ? await fetchMediaBytes(doc.r2_key) : null;
    const origFilename = cleanFilename(doc.r2_key, doc.title);
    const { base, ext } = splitNameAndExt(origFilename);

    if (includeOriginals && rawBytes) {
      addUniqueEntry(`${origDir}${origFilename}`, rawBytes);
    }

    // Decode text/CSV baseline even in Clean Originals mode so optional offline Replay has full file contents!
    if (doc.kind === 'other' && rawBytes && TEXT_EXTENSIONS.has(ext.toLowerCase())) {
      try {
        const rawTxt = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
        const isCsvFile = ext.toLowerCase() === 'csv' || ext.toLowerCase() === 'tsv';
        decodedOtherTexts.set(doc.id, {
          text: rawTxt.slice(0, 120_000),
          rows: isCsvFile
            ? rawTxt
                .split(/\r?\n/)
                .filter((l) => l.trim().length > 0)
                .slice(0, 120)
                .map((l) => l.split(','))
            : undefined,
        });
      } catch {
        // ignore decode error
      }
    }

    if (!includeAnnotated) continue;

    // 3) PDF -> self-contained annotated PDF with drawings + Private Notes page right below
    if (doc.kind === 'pdf') {
      const annotatedPdf = await buildSingleAnnotatedPdf(snapshot, doc, rawBytes, docNotes);
      addUniqueEntry(`${workDir}${base} (annotated).pdf`, annotatedPdf);
      continue;
    }

    // 4) Image -> real PNG with drawings baked on top + OCR & Private Notes footer right below
    if (doc.kind === 'image' && rawBytes) {
      try {
        const annotatedPng = await renderAnnotatedImagePng(snapshot, doc, rawBytes, docNotes);
        addUniqueEntry(`${workDir}${base} (annotated).png`, annotatedPng);
      } catch {
        // Fallback: include raw image if browser couldn't decode exotic image format
        addUniqueEntry(`${workDir}${origFilename}`, rawBytes);
      }
      continue;
    }

    // 5) Code / CSV / Text / Other files
    const liveEdit = snapshot.docEdits?.[doc.id];
    let finalTextContent: string | null = null;
    if (rawBytes && TEXT_EXTENSIONS.has(ext.toLowerCase())) {
      try {
        const rawTxt = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
        const isCsvFile = ext.toLowerCase() === 'csv' || ext.toLowerCase() === 'tsv';
        decodedOtherTexts.set(doc.id, {
          text: rawTxt.slice(0, 120_000),
          rows: isCsvFile
            ? rawTxt
                .split(/\r?\n/)
                .filter((l) => l.trim().length > 0)
                .slice(0, 120)
                .map((l) => l.split(','))
            : undefined,
        });
      } catch {
        // ignore decode error
      }
    }

    if (liveEdit && !liveEdit.isTable && typeof liveEdit.textContent === 'string') {
      finalTextContent = liveEdit.textContent;
      addUniqueEntry(
        `${workDir}${base} (final)${ext ? `.${ext}` : ''}`,
        liveEdit.textContent
      );
    } else if (liveEdit?.isTable && Array.isArray(liveEdit.tableRows)) {
      const csvOut = liveEdit.tableRows.map((row) => row.map(csvCell).join(',')).join('\n');
      finalTextContent = liveEdit.tableRows
        .slice(0, 120)
        .map((row) => row.join('  |  '))
        .join('\n');
      addUniqueEntry(`${workDir}${base} (final).csv`, csvOut);
    } else if (rawBytes) {
      addUniqueEntry(`${workDir}${origFilename}`, rawBytes);
      if (TEXT_EXTENSIONS.has(ext.toLowerCase())) {
        try {
          finalTextContent = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
        } catch {
          finalTextContent = null;
        }
      }
    }

    // Visual snapshot of the Code/Text with teacher's Layer 2 drawings + Output + Private Notes right below!
    if (finalTextContent !== null) {
      const hasInk = parseDocPageOps(snapshot, doc.id, doc.version, 1).length > 0;
      const hasOutput = Boolean(liveEdit?.runResult);
      const hasNotes = docNotes.length > 0;
      if (hasInk || hasOutput || hasNotes || Boolean(liveEdit)) {
        const codePng = await renderAnnotatedCodePng(snapshot, doc, finalTextContent, docNotes);
        addUniqueEntry(`${workDir}${base} (with-drawings).png`, codePng);
      }
    }
  }

  // Bookmarked Moments snapshots
  if (includeAnnotated && includePrivateNotes && bookmarks.length > 0) {
    onProgress?.(85, 'Adding Saved Bookmarks...');
    bookmarks.forEach((bm, idx) => {
      if (!bm.snapshotDataUrl) return;
      const bytes = dataUrlToBytes(bm.snapshotDataUrl);
      if (bytes) {
        const num = String(idx + 1).padStart(2, '0');
        addUniqueEntry(
          `${workDir}Saved-Bookmarks/${num}-${safeName(bm.docTitle, 'moment')}-p${bm.page}.png`,
          bytes
        );
      }
    });
  }

  // Class Comments PDF (only if there are actual comments)
  if (includeAnnotated && snapshot.questions.length > 0) {
    onProgress?.(88, 'Adding Class Comments...');
    const commentsPdf = await buildCommentsPdf(snapshot);
    addUniqueEntry(`${workDir}Class-Comments.pdf`, commentsPdf);
  }

  // Optional Offline Step-by-Step Interactive Replay (available in ALL modes, including Clean Originals Only!)
  if (includeReplay) {
    onProgress?.(91, 'Building offline Step-by-Step Replay...');
    const replayPrefix = includeAnnotated ? workDir : '';
    const replayDocsMeta: OfflineReplayDocMeta[] = docs.map((d) => {
      const origFilename = cleanFilename(d.r2_key, d.title);
      const { base } = splitNameAndExt(origFilename);
      const baseDecoded = decodedOtherTexts.get(d.id);
      return {
        id: d.id,
        kind: d.kind,
        title: d.kind === 'whiteboard' ? 'Whiteboard' : d.title,
        imageSrc:
          d.kind === 'image' && d.r2_key
            ? includeOriginals
              ? includeAnnotated
                ? `../${origDir}${origFilename}`
                : `./${origDir}${origFilename}`
              : `./${base} (annotated).png`
            : undefined,
        initialText: baseDecoded?.text,
        initialTableRows: baseDecoded?.rows,
      };
    });
    let bundledAudioRelPath: string | undefined;
    const firstClip = snapshot.audioClips?.[0];
    if (firstClip?.r2_key) {
      const audioBytes = await fetchMediaBytes(firstClip.r2_key);
      if (audioBytes) {
        addUniqueEntry(`${replayPrefix}class-audio.webm`, audioBytes);
        bundledAudioRelPath = './class-audio.webm';
      }
    }
    const replayHtml = buildOfflineReplayHtml(
      {
        roomTitle: snapshot.roomTitle,
        snapshotSeq: snapshot.snapshotSeq,
        documents: docs.map((d) => ({ ...d, created_at: 0 })),
        docEdits: snapshot.docEdits,
        operations: snapshot.operations.map((o) => ({
          ...o,
          author_id: o.author_id ?? '',
          undone: o.undone ?? 0,
          created_at: o.created_at ?? o.seq * 100,
        })),
        replayEvents: snapshot.replayEvents ?? [],
        questions: snapshot.questions.map((q, idx) => ({
          id: q.id,
          seq: q.seq ?? idx + 1,
          author_display: q.author_display,
          is_anonymous: q.is_anonymous,
          doc_id: q.doc_id,
          page: q.page,
          body: q.body,
          created_at: q.created_at ?? (q.seq ?? idx + 1) * 100,
        })),
      },
      replayDocsMeta,
      includeAnnotated && includePrivateNotes ? bookmarks : [],
      bundledAudioRelPath
    );
    addUniqueEntry(`${replayPrefix}Step-by-Step-Replay.html`, replayHtml);
  }

  // Screen-share recordings & class voice audio recordings (available in ALL 3 pack modes via checklist!)
  const chunksToBundle = snapshot.recordingChunks.filter((c) => shouldBundleRecKey(c.r2_key));
  const audioClipsToBundle = (snapshot.audioClips ?? []).filter((a) => shouldBundleRecKey(a.r2_key));

  if (chunksToBundle.length > 0 || audioClipsToBundle.length > 0) {
    onProgress?.(92, 'Bundling selected recordings...');
    // Group chunks by presenter_id (preserving ascending chunk_index order) and concatenate into
    // single, self-contained VLC-playable .mp4 / .webm files (chunks 2..N are headerless fragments!)
    const sortedChunks = [...chunksToBundle].sort((a, b) => a.chunk_index - b.chunk_index);
    const groups = new Map<string, typeof sortedChunks>();
    for (const ch of sortedChunks) {
      const pid = String((ch as { presenter_id?: string }).presenter_id || 'presenter');
      const arr = groups.get(pid) ?? [];
      arr.push(ch);
      groups.set(pid, arr);
    }
    let sessionNum = 0;
    for (const [, grp] of groups.entries()) {
      sessionNum++;
      const buffers: Uint8Array[] = [];
      let totalLen = 0;
      for (const chunk of grp) {
        const bytes = await fetchMediaBytes(chunk.r2_key);
        if (bytes && bytes.byteLength > 0) {
          buffers.push(bytes);
          totalLen += bytes.byteLength;
        }
      }
      if (totalLen > 0) {
        const merged = new Uint8Array(totalLen);
        let offset = 0;
        for (const b of buffers) {
          merged.set(b, offset);
          offset += b.byteLength;
        }
        const firstKey = grp[0]?.r2_key?.toLowerCase() ?? '';
        const firstMime = String((grp[0] as { mime_type?: string }).mime_type ?? '').toLowerCase();
        const ext = firstKey.endsWith('.mp4') || firstMime.includes('mp4') ? 'mp4' : 'webm';
        addUniqueEntry(
          `3. Recordings/Screen-Recording-${String(sessionNum).padStart(2, '0')}.${ext}`,
          merged
        );
      }
    }
    for (let i = 0; i < audioClipsToBundle.length; i++) {
      const clip = audioClipsToBundle[i];
      const bytes = await fetchMediaBytes(clip.r2_key);
      if (bytes) {
        addUniqueEntry(
          `3. Recordings/class-voice-${String(i + 1).padStart(3, '0')}.webm`,
          bytes
        );
      }
    }
  }

  if (entries.length === 0) {
    throw new Error('Nothing selected to package. Please select at least one file.');
  }

  onProgress?.(96, 'Packaging ZIP...');
  const blob = await downloadZip(entries).blob();
  onProgress?.(100, 'Download ready!');
  return blob;
}
