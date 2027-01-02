import { useEffect, useMemo, useRef, useState } from 'react';
import { useRoomStore } from '../store/useRoomStore';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Layers,
  Music,
  PenTool,
  Play,
  Plus,
  RotateCcw,
  ScanText,
  Sparkles,
  Terminal,
  WrapText,
  X,
} from 'lucide-react';
import PdfSurface from './PdfSurface';
import RichMathText from '../components/RichMathText';
import {
  buildCssPreviewHtml,
  canRunFile,
  getLanguageInfo,
  runCodeInBrowser,
  type CodeRunResult,
} from './code-runner';
import { extractTextFromImageUrl } from './ocr-helper';
import {
  getEphemeralDocEdit,
  getEphemeralLineFocusForDoc,
  subscribeEphemeralDocEdit,
  subscribeEphemeralLineFocus,
} from './live-presence';
import { useSmoothScrollSync, type ScrollSyncTarget } from '../hooks/useSmoothScrollSync';

export interface SyncedFileEditPayload {
  isTable: boolean;
  textContent?: string;
  tableRows?: string[][];
  isEditing?: boolean;
  showWebPreview?: boolean;
  renderMarkdown?: boolean;
  showStdin?: boolean;
  stdinText?: string;
  isRunning?: boolean;
  runResult?: CodeRunResult | null;
  updatedAt?: number;
}

interface UniversalFileSurfaceProps {
  url: string;
  filename: string;
  pageNumber?: number;
  zoom?: number;
  darkMode?: boolean;
  isCreator?: boolean;
  followPresenter?: boolean;
  syncScrollSend?: boolean;
  syncScrollReceive?: boolean;
  isConcurrentMode?: boolean;
  isSharedBoard?: boolean;
  canLiveEdit?: boolean;
  hasEditRole?: boolean;
  onRequestFollow?: () => void;
  syncedScroll?: ScrollSyncTarget;
  scrollPanelId?: string;
  docId?: string;
  myParticipantId?: string;
  onSendScroll?: (ratioY: number, ratioX: number) => void;
  syncedEdit?: SyncedFileEditPayload;
  onSyncEdit?: (edit: Omit<SyncedFileEditPayload, 'updatedAt'>) => void;
  annotationOverlay?: React.ReactNode;
  canAnnotate?: boolean;
  activeLines?: Array<{
    participantId: string;
    displayName: string;
    role: string;
    line: number;
    isMe?: boolean;
  }>;
  onLineFocus?: (line: number) => void;
}

const PRESENCE_PALETTE = [
  '#2563EB', // Cobalt
  '#0D9488', // Teal
  '#7C3AED', // Violet
  '#EA580C', // Orange
  '#DB2777', // Pink
  '#059669', // Emerald
];
function getLinePresenceColor(participantId: string, _role: string): string {
  let hash = 0;
  for (let i = 0; i < participantId.length; i++) {
    hash = (hash * 31 + participantId.charCodeAt(i)) | 0;
  }
  return PRESENCE_PALETTE[Math.abs(hash) % PRESENCE_PALETTE.length];
}

type DetectedKind =
  | 'image'
  | 'audio'
  | 'video'
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'csv'
  | 'json'
  | 'xml'
  | 'mermaid'
  | 'code'
  | 'binary';

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif|ico|jfif)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|weba)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv|mkv)$/i;
const PDF_EXT = /\.pdf$/i;
const DOCX_EXT = /\.docx$/i;
const XLSX_EXT = /\.xlsx$/i;
const CSV_EXT = /\.(csv|tsv)$/i;
const JSON_EXT = /\.(json|geojson|har|ipynb)$/i;
const XML_EXT = /\.(xml|svg|html?|xhtml|plist|rss|atom|xaml)$/i;
const MERMAID_EXT = /\.(mmd|mermaid)$/i;
const CODE_EXT =
  /\.(md|markdown|txt|log|ini|env|cfg|conf|toml|ya?ml|js|jsx|mjs|cjs|ts|tsx|py|java|c|h|cpp|cc|cxx|hpp|cs|go|rs|rb|php|swift|kt|kts|scala|sql|sh|bash|zsh|ps1|bat|cmd|css|scss|sass|less|r|lua|dart|pl|hs|zig|graphql|gql|dockerfile|gitignore|tex|bib|properties)$/i;

function detectFileKind(filename: string): DetectedKind {
  const lower = filename.toLowerCase();
  if (IMAGE_EXT.test(lower)) return 'image';
  if (AUDIO_EXT.test(lower)) return 'audio';
  if (VIDEO_EXT.test(lower)) return 'video';
  if (PDF_EXT.test(lower)) return 'pdf';
  if (DOCX_EXT.test(lower)) return 'docx';
  if (XLSX_EXT.test(lower)) return 'xlsx';
  if (CSV_EXT.test(lower)) return 'csv';
  if (JSON_EXT.test(lower)) return 'json';
  if (XML_EXT.test(lower)) return 'xml';
  if (MERMAID_EXT.test(lower)) return 'mermaid';
  if (CODE_EXT.test(lower)) return 'code';
  return 'binary';
}

function getExtensionBadge(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot === -1 || dot === filename.length - 1) return 'FILE';
  return filename.slice(dot + 1).toUpperCase().slice(0, 10);
}

function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.replace(/\r$/, ''));
    rows.push(row);
  }
  return rows.slice(0, 500);
}

function serializeCsv(rows: string[][], delimiter = ','): string {
  return rows
    .map((r) =>
      r
        .map((val) => {
          const s = val ?? '';
          if (s.includes('"') || s.includes(delimiter) || s.includes('\n') || s.includes('\r')) {
            return `"${s.replace(/"/g, '""')}"`;
          }
          return s;
        })
        .join(delimiter)
    )
    .join('\n');
}

function formatXml(xml: string): string {
  try {
    const normalized = xml.replace(/>\s*</g, '>\n<').trim();
    const lines = normalized.split('\n');
    let indent = 0;
    const out: string[] = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^<\/[^>]+>/.test(line)) {
        indent = Math.max(0, indent - 1);
      }
      out.push(`${'  '.repeat(indent)}${line}`);
      if (
        /^<[^/?!][^>]*[^/]>$/.test(line) &&
        !/^<[^>]+>.*<\/[^>]+>$/.test(line)
      ) {
        indent++;
      }
    }
    return out.join('\n');
  } catch {
    return xml;
  }
}

function triggerBlobDownload(content: string, filename: string, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
}

export default function UniversalFileSurface({
  url,
  filename,
  pageNumber = 1,
  zoom = 1,
  darkMode = false,
  isCreator = false,
  followPresenter = false,
  syncScrollSend,
  syncScrollReceive,
  isConcurrentMode = false,
  isSharedBoard = false,
  canLiveEdit = true,
  hasEditRole = false,
  onRequestFollow,
  syncedScroll,
  scrollPanelId,
  docId,
  myParticipantId,
  onSendScroll,
  syncedEdit,
  onSyncEdit,
  annotationOverlay,
  canAnnotate = false,
  activeLines = [],
  onLineFocus,
}: UniversalFileSurfaceProps) {
  const kind = detectFileKind(filename);
  const badge = getExtensionBadge(filename);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const editorGutterRef = useRef<HTMLDivElement>(null);
  const lastLineSentRef = useRef<{ line: number; at: number }>({ line: 0, at: 0 });
  const [drawLayerActive, setDrawLayerActive] = useState(false);
  const [showInkOverlay, setShowInkOverlay] = useState(true);
  const activeBoardTool = useRoomStore((s) => s.tool);

  // Auto-activate draw layer on mobile/desktop whenever user selects a drawing/text/pin tool in the main toolbar!
  useEffect(() => {
    if (!canAnnotate) return;
    if (
      activeBoardTool === 'pen' ||
      activeBoardTool === 'highlighter' ||
      activeBoardTool === 'arrow' ||
      activeBoardTool === 'rect' ||
      activeBoardTool === 'text' ||
      activeBoardTool === 'eraser' ||
      activeBoardTool === 'laser' ||
      activeBoardTool === 'ask_pin' ||
      (activeBoardTool === 'select' && (kind === 'pdf' || kind === 'image'))
    ) {
      setDrawLayerActive(true);
      setShowInkOverlay(true);
    } else if (activeBoardTool === 'select') {
      setDrawLayerActive(false);
    }
  }, [activeBoardTool, canAnnotate, kind]);
  const [busActiveLines, setBusActiveLines] = useState<
    Array<{ participantId: string; displayName: string; role: string; line: number; isMe?: boolean }>
  >(() =>
    docId
      ? getEphemeralLineFocusForDoc(docId).map((lp) => ({
          ...lp,
          isMe: lp.participantId === myParticipantId,
        }))
      : []
  );

  useEffect(() => {
    if (!docId) return;
    const syncLines = () => {
      setBusActiveLines(
        getEphemeralLineFocusForDoc(docId).map((lp) => ({
          ...lp,
          isMe: lp.participantId === myParticipantId,
        }))
      );
    };
    syncLines();
    return subscribeEphemeralLineFocus(docId, syncLines);
  }, [docId, myParticipantId]);

  const effectiveActiveLines = docId ? busActiveLines : activeLines;
  const activeLinesByLine = useMemo(() => {
    const map = new Map<
      number,
      Array<{ participantId: string; displayName: string; role: string; line: number; isMe?: boolean }>
    >();
    for (const al of effectiveActiveLines) {
      const arr = map.get(al.line);
      if (arr) arr.push(al);
      else map.set(al.line, [al]);
    }
    return map;
  }, [effectiveActiveLines]);

  const emitActiveLine = (line: number, force = false) => {
    if (!onLineFocus) return;
    const now = performance.now();
    if (
      !force &&
      line === lastLineSentRef.current.line &&
      now - lastLineSentRef.current.at < 250
    ) {
      return;
    }
    if (!force && now - lastLineSentRef.current.at < 45) return;
    lastLineSentRef.current = { line, at: now };
    onLineFocus(line);
  };

  const getTextareaLine = (el: HTMLTextAreaElement): number => {
    const pos = el.selectionStart ?? 0;
    const before = el.value.slice(0, pos);
    let line = 1;
    for (let i = 0; i < before.length; i++) {
      if (before.charCodeAt(i) === 10) line++;
    }
    return line;
  };
  const syncTimerRef = useRef<number | null>(null);
  const lastSyncSentRef = useRef<number>(0);
  const pendingEditRef = useRef<Omit<SyncedFileEditPayload, 'updatedAt'> | null>(null);
  const onSyncEditRef = useRef(onSyncEdit);
  onSyncEditRef.current = onSyncEdit;
  const syncedEditRef = useRef(syncedEdit);
  syncedEditRef.current = syncedEdit;
  const hadSyncedEditRef = useRef(false);

  // Leading + trailing 28ms (~35 Hz) stream so continuous editor typing reflects immediately in real time!
  const scheduleSync = (edit: Omit<SyncedFileEditPayload, 'updatedAt'>) => {
    if (!onSyncEditRef.current) return;
    pendingEditRef.current = { ...(pendingEditRef.current ?? { isTable: edit.isTable }), ...edit };
    const now = performance.now();
    const elapsed = now - lastSyncSentRef.current;
    if (elapsed >= 28) {
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      lastSyncSentRef.current = now;
      const payload = pendingEditRef.current;
      pendingEditRef.current = null;
      if (payload) onSyncEditRef.current(payload);
    } else if (!syncTimerRef.current) {
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        lastSyncSentRef.current = performance.now();
        const payload = pendingEditRef.current;
        pendingEditRef.current = null;
        if (payload) onSyncEditRef.current?.(payload);
      }, 28 - elapsed);
    }
  };

  const [loading, setLoading] = useState(
    kind === 'docx' ||
      kind === 'xlsx' ||
      kind === 'csv' ||
      kind === 'json' ||
      kind === 'xml' ||
      kind === 'mermaid' ||
      kind === 'code'
  );
  const [error, setError] = useState<string | null>(null);
  const isMarkdown = /\.(md|markdown)$/i.test(filename);

  // Original + editable state
  const [originalText, setOriginalText] = useState<string>('');
  const [textContent, setTextContent] = useState<string>('');

  const editorLineCount = useMemo(() => {
    let count = 1;
    for (let i = 0; i < textContent.length; i++) {
      if (textContent.charCodeAt(i) === 10) count++;
    }
    return count;
  }, [textContent]);

  const memoizedEditorGutter = useMemo(() => {
    const nodes: React.ReactNode[] = new Array(editorLineCount);
    for (let i = 0; i < editorLineCount; i++) {
      const lineNum = i + 1;
      const usersOnLine = activeLinesByLine.get(lineNum);
      const leadColor =
        usersOnLine && usersOnLine.length > 0
          ? getLinePresenceColor(usersOnLine[0].participantId, usersOnLine[0].role)
          : undefined;
      nodes[i] = (
        <div
          key={i}
          className="h-[24px] pr-[8px] text-[10px] leading-[24px]"
          style={
            leadColor
              ? {
                  backgroundColor: `${leadColor}26`,
                  borderLeft: `3px solid ${leadColor}`,
                  color: leadColor,
                  fontWeight: 700,
                }
              : undefined
          }
        >
          {lineNum}
        </div>
      );
    }
    return nodes;
  }, [editorLineCount, activeLinesByLine]);
  const [originalRows, setOriginalRows] = useState<string[][]>([]);
  const [tableRows, setTableRows] = useState<string[][]>([]);
  const [docxHtml, setDocxHtml] = useState<string>('');
  const [mermaidSvg, setMermaidSvg] = useState<string>('');
  const [mermaidError, setMermaidError] = useState<string | null>(null);
  const [renderMarkdown, setRenderMarkdown] = useState(true);

  const [isEditing, setIsEditing] = useState(false);
  const [remoteIsEditing, setRemoteIsEditing] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [formatError, setFormatError] = useState<string | null>(null);
  const [wrapLines, setWrapLines] = useState(false);
  const [copied, setCopied] = useState(false);
  const runnableLang = canRunFile(filename);
  const langInfo = runnableLang ? getLanguageInfo(runnableLang) : null;
  const isWebPreview = runnableLang === 'html' || runnableLang === 'css';
  const [showWebPreview, setShowWebPreview] = useState(true);
  const [showStdin, setShowStdin] = useState(false);
  const [stdinText, setStdinText] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [runResult, setRunResult] = useState<CodeRunResult | null>(null);
  const [ocrProgress, setOcrProgress] = useState<number | null>(null);
  const [ocrText, setOcrText] = useState<string | null>(null);
  const [pdfPage, setPdfPage] = useState<number>(pageNumber);
  const [pdfTotalPages, setPdfTotalPages] = useState<number>(1);

  const scrollBindKey = `${url}-${kind}-${loading}-${isEditing}-${remoteIsEditing}-${showWebPreview}-${renderMarkdown}-${isDirty}-${textContent.length}-${tableRows.length}-${zoom}`;
  const shouldSendScroll = syncScrollSend ?? isCreator;
  const shouldReceiveScroll = syncScrollReceive ?? followPresenter;
  useSmoothScrollSync({
    containerRef: scrollRef,
    isCreator: shouldSendScroll,
    followPresenter: shouldReceiveScroll,
    panelId: scrollPanelId,
    docId,
    syncedScroll,
    onSendScroll,
    bindKey: scrollBindKey,
  });

  useSmoothScrollSync({
    containerRef: textareaRef,
    isCreator: kind === 'docx' ? shouldSendScroll : false,
    followPresenter: kind === 'docx' ? shouldReceiveScroll : false,
    panelId: kind === 'docx' ? scrollPanelId : undefined,
    docId,
    syncedScroll,
    onSendScroll,
    bindKey: scrollBindKey,
  });

  useEffect(() => {
    setPdfPage(pageNumber);
  }, [pageNumber, url]);

  const handleScanImageOcr = async () => {
    if (ocrProgress !== null) return;
    setOcrProgress(0);
    try {
      const text = await extractTextFromImageUrl(url, setOcrProgress);
      const finalText = text || 'No readable text detected in this image.';
      setOcrText(finalText);
      onSyncEditRef.current?.({ isTable: false, textContent: finalText });
    } catch (err) {
      setOcrText(err instanceof Error ? `OCR failed: ${err.message}` : 'OCR failed.');
    } finally {
      setOcrProgress(null);
    }
  };

  const handleRunCode = async () => {
    if (!runnableLang || isRunning || isWebPreview) return;
    if (isSharedBoard && !canLiveEdit) return;
    setIsRunning(true);
    onSyncEditRef.current?.({
      isTable: false,
      isRunning: true,
      stdinText,
      showStdin: showStdin || stdinText.trim().length > 0,
    });
    try {
      const result = await runCodeInBrowser(runnableLang, textContent, stdinText);
      setRunResult(result);
      onSyncEditRef.current?.({
        isTable: false,
        isRunning: false,
        runResult: result,
        stdinText,
      });
    } finally {
      setIsRunning(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    hadSyncedEditRef.current = false;
    setError(null);
    setFormatError(null);
    setIsEditing(false);
    setRemoteIsEditing(false);
    setIsDirty(false);
    setOriginalText('');
    setTextContent('');
    setOriginalRows([]);
    setTableRows([]);
    setDocxHtml('');
    setMermaidSvg('');
    setMermaidError(null);
    setShowWebPreview(true);
    setStdinText('');
    setRunResult(null);
    setOcrText(null);
    setOcrProgress(null);

    if (kind === 'image' || kind === 'audio' || kind === 'video' || kind === 'pdf' || kind === 'binary') {
      setLoading(false);
      return;
    }

    setLoading(true);
    (async () => {
      try {
        const res = await fetch(url, {
          credentials: url.startsWith('blob:') ? 'omit' : 'same-origin',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        if (kind === 'docx') {
          const buf = await res.arrayBuffer();
          const mammoth = await import('mammoth');
          const [htmlRes, rawRes] = await Promise.all([
            mammoth.convertToHtml({ arrayBuffer: buf }),
            mammoth.extractRawText({ arrayBuffer: buf }),
          ]);
          if (!cancelled) {
            const safeDoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
              body{font-family:Inter,system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.65;color:#18181B;padding:20px 24px;margin:0;background:#fff;}
              h1,h2,h3{color:#111827;margin-top:1.1em;}
              table{border-collapse:collapse;width:100%;margin:12px 0;}
              td,th{border:1px solid #E2DFD7;padding:6px 10px;text-align:left;}
              img{max-width:100%;height:auto;}
              pre{background:#F8F7F4;padding:10px;border-radius:6px;overflow:auto;}
            </style></head><body>${htmlRes.value}</body></html>`;
            setDocxHtml(safeDoc);
            setOriginalText(rawRes.value);
            const live = syncedEditRef.current ?? (docId ? getEphemeralDocEdit(docId) : undefined);
            if (live && typeof live.textContent === 'string') {
              hadSyncedEditRef.current = true;
              setTextContent(live.textContent);
              setIsDirty(live.textContent !== rawRes.value);
            } else {
              setTextContent(rawRes.value);
            }
          }
        } else if (kind === 'xlsx') {
          const blob = await res.blob();
          const { readSheet } = await import('read-excel-file/browser');
          const rows = await readSheet(blob);
          if (!cancelled) {
            const normalized = rows.slice(0, 500).map((r) =>
              r.map((cell) => (cell === null || cell === undefined ? '' : String(cell)))
            );
            setOriginalRows(normalized);
            const live = syncedEditRef.current ?? (docId ? getEphemeralDocEdit(docId) : undefined);
            if (live && Array.isArray(live.tableRows) && live.tableRows.length > 0) {
              hadSyncedEditRef.current = true;
              setTableRows(live.tableRows.map((r) => [...r]));
              setIsDirty(true);
            } else {
              setTableRows(normalized.map((r) => [...r]));
            }
          }
        } else if (kind === 'csv') {
          const raw = await res.text();
          const delimiter = filename.toLowerCase().endsWith('.tsv') ? '\t' : ',';
          const parsed = parseCsvRows(raw, delimiter);
          if (!cancelled) {
            setOriginalRows(parsed);
            const live = syncedEditRef.current ?? (docId ? getEphemeralDocEdit(docId) : undefined);
            if (live && Array.isArray(live.tableRows) && live.tableRows.length > 0) {
              hadSyncedEditRef.current = true;
              setTableRows(live.tableRows.map((r) => [...r]));
              setIsDirty(true);
            } else {
              setTableRows(parsed.map((r) => [...r]));
            }
          }
        } else {
          const raw = await res.text();
          const clipped =
            raw.length > 350_000
              ? `${raw.slice(0, 350_000)}\n\n… [Preview truncated at 350 KB — click Download for full file]`
              : raw;
          let formatted = clipped;
          if (kind === 'json') {
            try {
              formatted = JSON.stringify(JSON.parse(raw), null, 2);
              if (formatted.length > 350_000) {
                formatted = `${formatted.slice(0, 350_000)}\n\n… [Preview truncated at 350 KB — click Download for full file]`;
              }
            } catch {
              formatted = clipped;
            }
          } else if (kind === 'xml' && !/\.(html?|xhtml)$/i.test(filename)) {
            formatted = formatXml(clipped);
          }
          if (!cancelled) {
            setOriginalText(formatted);
            const live =
              syncedEditRef.current ??
              (docId ? (getEphemeralDocEdit(docId) as SyncedFileEditPayload | undefined) : undefined);
            if (live && !live.isTable && typeof live.textContent === 'string') {
              setTextContent(live.textContent);
              setIsDirty(live.textContent !== formatted);
            } else {
              setTextContent(formatted);
            }
            if (live) {
              if (typeof live.showWebPreview === 'boolean') setShowWebPreview(live.showWebPreview);
              if (typeof live.renderMarkdown === 'boolean') setRenderMarkdown(live.renderMarkdown);
              if (typeof live.showStdin === 'boolean') setShowStdin(live.showStdin);
              if (typeof live.stdinText === 'string') setStdinText(live.stdinText);
              if (typeof live.isRunning === 'boolean') setIsRunning(live.isRunning);
              if (live.runResult !== undefined) setRunResult(live.runResult);
              if (typeof live.isEditing === 'boolean') {
                setRemoteIsEditing(live.isEditing);
                if (canLiveEdit) setIsEditing(live.isEditing);
              }
            }
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to preview this file.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      if (pendingEditRef.current) {
        const pending = pendingEditRef.current;
        pendingEditRef.current = null;
        onSyncEditRef.current?.(pending);
      }
    };
  }, [url, filename, kind]);

  // Lazy-render Mermaid diagram whenever textContent or darkMode changes
  useEffect(() => {
    if (kind !== 'mermaid' || isEditing || !textContent.trim()) return;
    let cancelled = false;
    (async () => {
      try {
        const mermaid = (await import('mermaid')).default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: darkMode ? 'dark' : 'default',
        });
        const renderId = `mmd-${Math.random().toString(36).slice(2, 10)}`;
        const { svg } = await mermaid.render(renderId, textContent);
        if (!cancelled) {
          setMermaidSvg(svg);
          setMermaidError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setMermaidError(err instanceof Error ? err.message : 'Invalid Mermaid syntax');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, isEditing, textContent, darkMode]);

  // Helper to apply incoming collaborative edit without losing local textarea caret position
  const applyEditPayload = (edit: SyncedFileEditPayload) => {
    hadSyncedEditRef.current = true;
    if (edit.isTable && Array.isArray(edit.tableRows)) {
      setTableRows(edit.tableRows.map((r) => [...r]));
      setIsDirty(true);
    } else if (!edit.isTable && typeof edit.textContent === 'string') {
      const ta = textareaRef.current;
      const savedStart = ta ? ta.selectionStart : null;
      const savedEnd = ta ? ta.selectionEnd : null;
      setTextContent(edit.textContent);
      setIsDirty(edit.textContent !== originalText);
      if (ta && document.activeElement === ta && savedStart !== null && savedEnd !== null) {
        const nextLen = edit.textContent.length;
        window.requestAnimationFrame(() => {
          if (textareaRef.current && document.activeElement === textareaRef.current) {
            textareaRef.current.setSelectionRange(
              Math.min(savedStart, nextLen),
              Math.min(savedEnd, nextLen)
            );
          }
        });
      }
    }
    if (!isSharedBoard || followPresenter || isCreator) {
      if (typeof edit.showWebPreview === 'boolean') {
        setShowWebPreview(edit.showWebPreview);
      }
      if (typeof edit.renderMarkdown === 'boolean') {
        setRenderMarkdown(edit.renderMarkdown);
      }
      if (typeof edit.showStdin === 'boolean') {
        setShowStdin(edit.showStdin);
      }
      if (typeof edit.stdinText === 'string') {
        setStdinText(edit.stdinText);
      }
      if (typeof edit.isRunning === 'boolean') {
        setIsRunning(edit.isRunning);
      }
      if (edit.runResult !== undefined) {
        setRunResult(edit.runResult);
      }
      if (typeof edit.isEditing === 'boolean') {
        setRemoteIsEditing(edit.isEditing);
        if (!isConcurrentMode) {
          if (canLiveEdit) {
            setIsEditing(edit.isEditing);
          } else if (!edit.isEditing) {
            setIsEditing(false);
          }
        }
      }
    }
  };

  // Subscribe directly to per-doc live edits (0 RoomPage re-renders; ignores own echoes!)
  useEffect(() => {
    if (!docId) return;
    const initial = getEphemeralDocEdit(docId) as SyncedFileEditPayload | undefined;
    if (!syncedEditRef.current && initial) {
      applyEditPayload(initial);
    }
    return subscribeEphemeralDocEdit(docId, (ev) => {
      if (ev.fromSelf) return;
      if (syncedEditRef.current) return; // keep unpublished local private draft isolated
      applyEditPayload(ev.edit as SyncedFileEditPayload);
    });
  }, [docId, isSharedBoard, followPresenter, isCreator, canLiveEdit, isConcurrentMode, originalText]);

  // Apply staged Private Draft edits (and revert cleanly to live room edit or original file when discarded!)
  useEffect(() => {
    if (!syncedEdit) {
      if (hadSyncedEditRef.current) {
        const liveRoomEdit = docId
          ? (getEphemeralDocEdit(docId) as SyncedFileEditPayload | undefined)
          : undefined;
        if (liveRoomEdit) {
          applyEditPayload(liveRoomEdit);
        } else {
          hadSyncedEditRef.current = false;
          setTextContent(originalText);
          setTableRows(originalRows.map((r) => [...r]));
          setIsDirty(false);
          setIsEditing(false);
          setRemoteIsEditing(false);
          setRunResult(null);
          setIsRunning(false);
        }
      }
      return;
    }
    applyEditPayload(syncedEdit);
  }, [syncedEdit, docId, isSharedBoard, followPresenter, isCreator, canLiveEdit, isConcurrentMode, originalText]);

  // If editor leaves Follow Mode while editing a shared file, exit local edit mode cleanly
  useEffect(() => {
    if (isSharedBoard && !canLiveEdit && isEditing) {
      setIsEditing(false);
    }
  }, [isSharedBoard, canLiveEdit, isEditing]);

  const handleCopy = async () => {
    const contentToCopy =
      kind === 'xlsx' || kind === 'csv'
        ? serializeCsv(tableRows, filename.toLowerCase().endsWith('.tsv') ? '\t' : ',')
        : textContent;
    if (!contentToCopy) return;
    try {
      await navigator.clipboard.writeText(contentToCopy);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be blocked in non-HTTPS contexts
    }
  };

  const handleFormatContent = () => {
    setFormatError(null);
      if (kind === 'json') {
        try {
          const pretty = JSON.stringify(JSON.parse(textContent), null, 2);
          setTextContent(pretty);
          setIsDirty(pretty !== originalText);
          scheduleSync({ isTable: false, textContent: pretty });
        } catch (err) {
          setFormatError(err instanceof Error ? `Invalid JSON: ${err.message}` : 'Invalid JSON');
        }
      } else if (kind === 'xml') {
        const pretty = formatXml(textContent);
        setTextContent(pretty);
        setIsDirty(pretty !== originalText);
        scheduleSync({ isTable: false, textContent: pretty });
      }
  };

  const handleResetEdits = () => {
    setFormatError(null);
    if (kind === 'xlsx' || kind === 'csv') {
      const restored = originalRows.map((r) => [...r]);
      setTableRows(restored);
      scheduleSync({ isTable: true, tableRows: restored });
    } else {
      setTextContent(originalText);
      scheduleSync({ isTable: false, textContent: originalText });
    }
    setIsDirty(false);
  };

  const handleDownloadEdited = () => {
    if (kind === 'xlsx' || kind === 'csv') {
      const isTsv = filename.toLowerCase().endsWith('.tsv');
      const outName = filename.replace(/\.xlsx$/i, '.csv');
      const finalName = isDirty ? `edited-${outName}` : outName;
      triggerBlobDownload(
        serializeCsv(tableRows, isTsv ? '\t' : ','),
        finalName,
        isTsv ? 'text/tab-separated-values;charset=utf-8' : 'text/csv;charset=utf-8'
      );
      return;
    }
    if (kind === 'docx') {
      const outName = filename.replace(/\.docx$/i, '.txt');
      triggerBlobDownload(textContent, isDirty ? `edited-${outName}` : outName, 'text/plain;charset=utf-8');
      return;
    }
    const mime =
      kind === 'json'
        ? 'application/json;charset=utf-8'
        : kind === 'xml'
        ? 'application/xml;charset=utf-8'
        : 'text/plain;charset=utf-8';
    triggerBlobDownload(textContent, isDirty ? `edited-${filename}` : filename, mime);
  };

  const updateCell = (rowIdx: number, colIdx: number, value: string) => {
    setTableRows((prev) => {
      const next = prev.map((r, ri) => {
        if (ri !== rowIdx) return r;
        const copy = [...r];
        copy[colIdx] = value;
        return copy;
      });
      scheduleSync({ isTable: true, tableRows: next });
      return next;
    });
    setIsDirty(true);
  };

  const addRow = () => {
    setTableRows((prev) => {
      const cols = Math.max(1, prev[0]?.length ?? 3);
      const next = [...prev, Array.from({ length: cols }, () => '')];
      scheduleSync({ isTable: true, tableRows: next });
      return next;
    });
    setIsDirty(true);
  };

  const addColumn = () => {
    setTableRows((prev) => {
      const next =
        prev.length === 0
          ? [['Col 1']]
          : prev.map((r, ri) => [...r, ri === 0 ? `Col ${r.length + 1}` : '']);
      scheduleSync({ isTable: true, tableRows: next });
      return next;
    });
    setIsDirty(true);
  };

  if (kind === 'pdf') {
    return (
      <div className={`flex h-full min-h-[480px] flex-col ${darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-white text-[#18181B]'}`}>
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-xs ${
            darkMode ? 'border-zinc-800 bg-[#1B1B20]' : 'border-[#E2DFD7] bg-[#F8F7F4]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                darkMode ? 'bg-zinc-800 text-zinc-100' : 'bg-[#E2DFD7]/70 text-[#18181B]'
              }`}
            >
              PDF
            </span>
            <span className="truncate font-medium">{filename}</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={pdfPage <= 1}
                onClick={() => setPdfPage((p) => Math.max(1, p - 1))}
                title="Previous page"
                className={`cursor-pointer rounded border p-1 disabled:opacity-40 ${
                  darkMode
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-white text-[#52525B] hover:bg-[#F1EFEA]'
                }`}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="min-w-[64px] text-center font-medium">
                Page {pdfPage} / {pdfTotalPages}
              </span>
              <button
                type="button"
                disabled={pdfPage >= pdfTotalPages}
                onClick={() => setPdfPage((p) => Math.min(pdfTotalPages, p + 1))}
                title="Next page"
                className={`cursor-pointer rounded border p-1 disabled:opacity-40 ${
                  darkMode
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-white text-[#52525B] hover:bg-[#F1EFEA]'
                }`}
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <a
              href={url}
              download={filename}
              className="inline-flex cursor-pointer items-center gap-1 rounded bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8]"
            >
              <Download className="h-3 w-3" /> Download
            </a>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-auto">
          <div className="relative mx-auto">
            <PdfSurface
              url={url}
              pageNumber={pdfPage}
              darkMode={darkMode}
              onPageCount={(count) => {
                setPdfTotalPages(Math.max(1, count));
                setPdfPage((p) => Math.min(Math.max(1, p), Math.max(1, count)));
              }}
            />
            {annotationOverlay && showInkOverlay && (
              <div
                className={`absolute inset-0 z-20 ${
                  drawLayerActive ? 'pointer-events-auto' : 'pointer-events-none'
                }`}
              >
                {annotationOverlay}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (kind === 'image') {
    return (
      <div
        className={`flex min-h-[420px] flex-col items-center justify-center p-4 ${
          darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-[#F8F7F4] text-[#18181B]'
        }`}
      >
        <div className="relative inline-block max-w-full">
          <img
            src={url}
            alt={filename}
            className="block max-h-[70vh] max-w-full rounded-lg border border-[#E2DFD7] bg-white object-contain shadow-xs"
          />
          {annotationOverlay && showInkOverlay && (
            <div
              className={`absolute inset-0 z-20 ${
                drawLayerActive ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              {annotationOverlay}
            </div>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <button
            onClick={() => void handleScanImageOcr()}
            disabled={ocrProgress !== null}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold text-[#2563EB] disabled:opacity-50 ${
              darkMode
                ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                : 'border-[#E2DFD7] bg-white hover:bg-[#EFF6FF]'
            }`}
          >
            <ScanText className="h-3.5 w-3.5" />
            {ocrProgress !== null ? `Scanning… ${ocrProgress}%` : 'Scan Text (OCR)'}
          </button>
          <a
            href={url}
            download={filename}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
              darkMode
                ? 'border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800'
                : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
            }`}
          >
            <Download className="h-3.5 w-3.5" /> Download {badge}
          </a>
        </div>
        {(() => {
          const displayedOcr = ocrText ?? (syncedEdit?.textContent || null);
          if (!displayedOcr) return null;
          return (
            <div
              className={`mt-3 w-full max-w-xl rounded-lg border p-3 text-left text-xs shadow-xs ${
                darkMode
                  ? 'border-zinc-700 bg-[#1B1B20] text-zinc-100'
                  : 'border-[#E2DFD7] bg-white text-[#18181B]'
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-semibold">Extracted Text (Offline OCR)</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => void navigator.clipboard?.writeText(displayedOcr)}
                    className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] font-medium ${
                      darkMode
                        ? 'border-zinc-700 hover:bg-zinc-800'
                        : 'border-[#E2DFD7] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    Copy
                  </button>
                  <button
                    onClick={() => {
                      setOcrText(null);
                      onSyncEditRef.current?.({ isTable: false, textContent: '' });
                    }}
                    className="cursor-pointer opacity-70 hover:opacity-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px]">
                {displayedOcr}
              </pre>
            </div>
          );
        })()}
      </div>
    );
  }

  if (kind === 'audio') {
    return (
      <div
        className={`flex min-h-[340px] flex-col items-center justify-center gap-4 p-6 text-center ${
          darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-[#F8F7F4] text-[#18181B]'
        }`}
      >
        <div
          className={`flex h-14 w-14 items-center justify-center rounded-2xl text-[#2563EB] ${
            darkMode ? 'bg-blue-950/50' : 'bg-[#EFF6FF]'
          }`}
        >
          <Music className="h-7 w-7" />
        </div>
        <div>
          <p className="font-display text-sm font-semibold">{filename}</p>
          <p className={`mt-0.5 text-xs ${darkMode ? 'text-zinc-400' : 'text-[#52525B]'}`}>
            {badge} Audio File
          </p>
        </div>
        <audio controls preload="metadata" src={url} className="w-full max-w-md" />
        <a
          href={url}
          download={filename}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
        >
          <Download className="h-3.5 w-3.5" /> Download audio
        </a>
      </div>
    );
  }

  if (kind === 'video') {
    return (
      <div className="flex min-h-[380px] flex-col items-center justify-center gap-3 bg-[#111827] p-4">
        <video
          controls
          playsInline
          preload="metadata"
          src={url}
          className="max-h-[65vh] w-full rounded-lg bg-black"
        />
        <div className="flex w-full items-center justify-between text-xs text-zinc-300">
          <span className="inline-flex items-center gap-1.5 truncate">
            <Film className="h-3.5 w-3.5 shrink-0" /> {filename}
          </span>
          <a
            href={url}
            download={filename}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-white/10 px-2.5 py-1 text-white hover:bg-white/20"
          >
            <Download className="h-3 w-3" /> Download
          </a>
        </div>
      </div>
    );
  }

  if (kind === 'binary') {
    return (
      <div
        className={`flex min-h-[380px] flex-col items-center justify-center gap-3 p-6 text-center ${
          darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-[#F8F7F4] text-[#18181B]'
        }`}
      >
        <div
          className={`flex h-12 w-12 items-center justify-center rounded-xl border text-xs font-bold text-[#2563EB] ${
            darkMode ? 'border-zinc-700 bg-zinc-900' : 'border-[#E2DFD7] bg-white'
          }`}
        >
          {badge}
        </div>
        <p className="font-display text-base font-semibold">{filename}</p>
        <p className={`max-w-xs text-xs ${darkMode ? 'text-zinc-400' : 'text-[#52525B]'}`}>
          Preview is not available for {badge} binary files. Download to open on your device.
        </p>
        <a
          href={url}
          download={filename}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
        >
          <Download className="h-3.5 w-3.5" /> Download file
        </a>
      </div>
    );
  }

  // Interactive Viewer + In-Place Editor for Code, JSON, XML/Markup, CSV/XLSX, and DOCX
  return (
    <div
      className={`@container flex h-full min-h-0 flex-1 flex-col overflow-hidden ${
        darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-white text-[#18181B]'
      }`}
    >
      <div
        className={`no-scrollbar flex flex-nowrap items-center justify-between gap-2 overflow-x-auto border-b px-2.5 py-1.5 text-xs @[680px]:flex-wrap @[680px]:overflow-visible @[680px]:px-3 ${
          darkMode ? 'border-zinc-800 bg-[#1B1B20]' : 'border-[#E2DFD7] bg-[#F8F7F4]'
        }`}
      >
        <div className="flex shrink-0 items-center gap-1.5 @[680px]:min-w-0 @[680px]:shrink">
          {kind === 'xlsx' || kind === 'csv' ? (
            <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
          ) : kind === 'docx' ? (
            <FileText className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
          ) : (
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
          )}
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
              darkMode ? 'bg-zinc-800 text-zinc-100' : 'bg-[#E2DFD7]/70 text-[#18181B]'
            }`}
          >
            {badge}
          </span>
          <span className="max-w-[110px] truncate font-medium @[480px]:max-w-[200px] @[680px]:max-w-none">{filename}</span>
          {isDirty && (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
              Edited
            </span>
          )}
          {remoteIsEditing && !isEditing && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-200" />
              Live Editing
            </span>
          )}
          {isRunning && (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2 py-0.5 text-[10px] font-bold text-white">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-200" />
              Running…
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1.5 @[680px]:flex-wrap">
          {!isEditing && isWebPreview && (!isSharedBoard || canLiveEdit || !followPresenter) && (
            <button
              onClick={() => {
                const next = !showWebPreview;
                setShowWebPreview(next);
                if (canLiveEdit) {
                  onSyncEditRef.current?.({ isTable: false, showWebPreview: next });
                }
              }}
              title={`Toggle live ${langInfo?.label ?? 'Web'} preview`}
              className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${
                showWebPreview
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : darkMode
                  ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
              }`}
            >
              <Eye className="h-3 w-3" />
              {showWebPreview ? 'Source' : 'Live Preview'}
            </button>
          )}

          {runnableLang && !isWebPreview && (!isSharedBoard || canLiveEdit) && (
            <>
              <button
                onClick={() => void handleRunCode()}
                disabled={isRunning || loading}
                title={`Run ${langInfo?.label ?? runnableLang.toUpperCase()} (${langInfo?.mode === 'local' ? 'in browser' : 'sandboxed runner'})`}
                className="inline-flex cursor-pointer items-center gap-1 rounded bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Play className="h-3 w-3" />
                {isRunning ? 'Running…' : 'Run'}
              </button>
              <button
                onClick={() => {
                  const next = !showStdin;
                  setShowStdin(next);
                  if (canLiveEdit) {
                    onSyncEditRef.current?.({ isTable: false, showStdin: next });
                  }
                }}
                title="Toggle program stdin input"
                className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                  showStdin || stdinText.trim().length > 0
                    ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                    : darkMode
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-white text-[#52525B] hover:text-[#18181B]'
                }`}
              >
                <Terminal className="h-3 w-3" /> Stdin
              </button>
            </>
          )}

          {isSharedBoard && hasEditRole && !canLiveEdit ? (
            <span
              title="Another member currently holds the turn on this file — switch to Private Draft or wait for Stop Turn"
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300"
            >
              Turn Locked
            </span>
          ) : (!isSharedBoard || canLiveEdit) ? (
            <button
              onClick={() => {
                const next = !isEditing;
                setIsEditing(next);
                setRemoteIsEditing(next);
                if (next) {
                  setDrawLayerActive(false);
                }
                if (canLiveEdit) {
                  onSyncEditRef.current?.({
                    isTable: kind === 'xlsx' || kind === 'csv',
                    isEditing: next,
                  });
                }
              }}
              className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${
                isEditing
                  ? 'border-[#2563EB] bg-[#2563EB] text-white'
                  : darkMode
                  ? 'border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
              }`}
            >
              {isEditing ? <Eye className="h-3 w-3" /> : <Edit3 className="h-3 w-3" />}
              {isEditing ? 'Preview' : 'Edit'}
            </button>
          ) : null}

          {/* Two-Layer Switch: Layer 1 (Code/File) vs Layer 2 (Visual Teaching Ink Overlay — never alters code!) */}
          {annotationOverlay && (
            <div className="inline-flex items-center gap-1">
              {canAnnotate && (
                <div
                  title="Two-Layer Teaching Board: Layer 1 edits/runs file, Layer 2 draws visually on top without changing the code"
                  className={`inline-flex items-center rounded-md border p-0.5 text-[10px] font-semibold ${
                    darkMode ? 'border-zinc-700 bg-zinc-900' : 'border-[#E2DFD7] bg-white'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setDrawLayerActive(false)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 transition ${
                      !drawLayerActive
                        ? 'bg-[#18181B] text-white dark:bg-zinc-100 dark:text-[#18181B]'
                        : darkMode
                        ? 'text-zinc-300 hover:bg-zinc-800'
                        : 'text-[#52525B] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <Layers className="h-2.5 w-2.5" />
                    {kind === 'code' || kind === 'json' || kind === 'xml' ? 'Code' : 'File'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowInkOverlay(true);
                      setDrawLayerActive(true);
                    }}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 transition ${
                      drawLayerActive
                        ? 'bg-[#2563EB] text-white'
                        : darkMode
                        ? 'text-zinc-300 hover:bg-zinc-800'
                        : 'text-[#52525B] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <PenTool className="h-2.5 w-2.5" />
                    Draw
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => setShowInkOverlay((v) => !v)}
                title={
                  showInkOverlay
                    ? 'Hide Layer 2 visual teaching drawings'
                    : 'Show Layer 2 visual teaching drawings'
                }
                className={`inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                  showInkOverlay
                    ? darkMode
                      ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                      : 'border-[#E2DFD7] bg-white text-[#52525B] hover:bg-[#F1EFEA]'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                }`}
              >
                {showInkOverlay ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                Ink
              </button>
            </div>
          )}

          {isEditing && (kind === 'json' || kind === 'xml') && (
            <button
              onClick={handleFormatContent}
              title={`Format ${badge}`}
              className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                darkMode
                  ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <Sparkles className="h-3 w-3 text-[#2563EB]" /> Format
            </button>
          )}

          {isEditing && (kind === 'xlsx' || kind === 'csv') && (
            <>
              <button
                onClick={addRow}
                className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                  darkMode
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-white text-[#52525B] hover:text-[#18181B]'
                }`}
              >
                <Plus className="h-3 w-3" /> Row
              </button>
              <button
                onClick={addColumn}
                className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                  darkMode
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-white text-[#52525B] hover:text-[#18181B]'
                }`}
              >
                <Plus className="h-3 w-3" /> Col
              </button>
            </>
          )}

          {isDirty && (
            <button
              onClick={handleResetEdits}
              title="Reset to original"
              className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium hover:text-[#B91C1C] ${
                darkMode
                  ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#52525B]'
              }`}
            >
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          )}

          {!isEditing && isMarkdown && (!isSharedBoard || canLiveEdit || !followPresenter) && (
            <button
              onClick={() => {
                const next = !renderMarkdown;
                setRenderMarkdown(next);
                if (canLiveEdit) {
                  onSyncEditRef.current?.({ isTable: false, renderMarkdown: next });
                }
              }}
              className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                renderMarkdown
                  ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                  : darkMode
                  ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              {renderMarkdown ? 'Raw' : 'Rendered'}
            </button>
          )}

          {!isEditing &&
            (kind === 'json' || kind === 'xml' || kind === 'code') &&
            !(isMarkdown && renderMarkdown) &&
            !(isWebPreview && showWebPreview) && (
            <button
              onClick={() => setWrapLines((w) => !w)}
              title="Toggle line wrap"
              className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                wrapLines
                  ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                  : darkMode
                  ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <WrapText className="h-3 w-3" /> Wrap
            </button>
          )}

          <button
            onClick={handleCopy}
            className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
              darkMode
                ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                : 'border-[#E2DFD7] bg-white text-[#52525B] hover:text-[#18181B]'
            }`}
          >
            {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>

          {isDirty ? (
            <button
              onClick={handleDownloadEdited}
              className="inline-flex cursor-pointer items-center gap-1 rounded bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-700"
            >
              <Download className="h-3 w-3" /> Download edited
            </button>
          ) : (
            <a
              href={url}
              download={filename}
              className="inline-flex cursor-pointer items-center gap-1 rounded bg-[#2563EB] px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-[#1D4ED8]"
            >
              <Download className="h-3 w-3" /> Download
            </a>
          )}
        </div>
      </div>

      {formatError && (
        <div className="border-b border-red-200 bg-red-50 px-3 py-1.5 text-[11px] font-medium text-red-700">
          {formatError}
        </div>
      )}

      {/* Live Active-Line Presence Bar (shows exact line where Creator & Editors are working) */}
      {effectiveActiveLines.length > 0 &&
        (kind === 'code' || kind === 'json' || kind === 'xml' || kind === 'mermaid') && (
          <div
            className={`flex flex-wrap items-center gap-1.5 border-b px-3 py-1 text-[11px] ${
              darkMode
                ? 'border-zinc-800 bg-[#18181D] text-zinc-300'
                : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#52525B]'
            }`}
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider opacity-65">
              Active Line:
            </span>
            {effectiveActiveLines.map((al) => {
              const color = getLinePresenceColor(al.participantId, al.role);
              return (
                <span
                  key={al.participantId}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold text-white shadow-2xs"
                  style={{ backgroundColor: color }}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-white/85" />
                  {al.displayName}
                  {al.isMe ? ' (You)' : ''} · L{al.line}
                </span>
              );
            })}
          </div>
        )}

      {/* Two-Layer File Stage: Layer 1 (Interactive File/Code) + Layer 2 (Non-Destructive Visual Teaching Glass) */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {loading ? (
        <div className="flex flex-1 items-center justify-center p-8 text-xs text-[#52525B]">
          Loading {badge} preview…
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-[#B91C1C]">
          <p>Could not render preview ({error}).</p>
          <a
            href={url}
            download={filename}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#2563EB] px-3 py-1.5 font-semibold text-white"
          >
            <Download className="h-3.5 w-3.5" /> Download original file
          </a>
        </div>
      ) : kind === 'docx' ? (
        isEditing ? (
          <textarea
            ref={textareaRef}
            value={textContent}
            onChange={(e) => {
              const val = e.target.value;
              setTextContent(val);
              setIsDirty(val !== originalText);
              scheduleSync({ isTable: false, textContent: val });
            }}
            spellCheck
            className={`min-h-[480px] w-full flex-1 resize-none border-0 p-4 text-sm leading-relaxed focus:outline-none ${
              darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-white text-[#18181B]'
            }`}
          />
        ) : isDirty ? (
          <div
            ref={scrollRef}
            className={`min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-5 text-sm leading-relaxed ${
              darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-white text-[#18181B]'
            }`}
          >
            {textContent}
          </div>
        ) : (
          <iframe
            title={filename}
            sandbox=""
            srcDoc={docxHtml}
            style={darkMode ? { filter: 'invert(0.88) hue-rotate(180deg)' } : undefined}
            className="h-[520px] w-full flex-1 border-0 bg-white"
          />
        )
      ) : kind === 'xlsx' || kind === 'csv' ? (
        <div
          ref={scrollRef}
          className={`relative min-h-0 flex-1 overflow-auto ${
            darkMode ? 'bg-[#141417]' : 'bg-white'
          }`}
        >
          <div className="relative inline-block min-w-[880px]">
          {tableRows.length === 0 ? (
            <p className={`p-6 text-center text-xs ${darkMode ? 'text-zinc-400' : 'text-[#52525B]'}`}>
              Empty spreadsheet.
            </p>
          ) : (
            <table className="min-w-full border-collapse text-left text-xs">
              <thead
                className={`sticky top-0 ${
                  darkMode ? 'bg-[#1B1B20] text-zinc-100' : 'bg-[#F8F7F4] text-[#18181B]'
                }`}
              >
                <tr>
                  <th
                    className={`border px-2 py-1.5 text-[10px] font-semibold ${
                      darkMode ? 'border-zinc-800 text-zinc-400' : 'border-[#E2DFD7] text-[#71717A]'
                    }`}
                  >
                    #
                  </th>
                  {tableRows[0].map((cell, ci) => (
                    <th
                      key={ci}
                      className={`border px-2 py-1 font-semibold whitespace-nowrap ${
                        darkMode ? 'border-zinc-800' : 'border-[#E2DFD7]'
                      }`}
                    >
                      {isEditing ? (
                        <input
                          value={cell}
                          onChange={(e) => updateCell(0, ci, e.target.value)}
                          className={`w-full min-w-[80px] rounded border border-transparent bg-transparent px-1 py-0.5 font-semibold focus:border-[#2563EB] focus:outline-none ${
                            darkMode ? 'focus:bg-zinc-900' : 'focus:bg-white'
                          }`}
                        />
                      ) : (
                        cell || `Col ${ci + 1}`
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tableRows.slice(1).map((row, ri) => (
                  <tr
                    key={ri}
                    className={
                      darkMode
                        ? 'even:bg-zinc-900/50 hover:bg-blue-950/30'
                        : 'even:bg-[#FAFAF8] hover:bg-[#EFF6FF]/40'
                    }
                  >
                    <td
                      className={`border px-2 py-1 text-[10px] ${
                        darkMode ? 'border-zinc-800 text-zinc-400' : 'border-[#E2DFD7] text-[#71717A]'
                      }`}
                    >
                      {ri + 1}
                    </td>
                    {row.map((cell, ci) => (
                      <td
                        key={ci}
                        className={`border px-2 py-1 whitespace-pre-wrap ${
                          darkMode ? 'border-zinc-800 text-zinc-100' : 'border-[#E2DFD7] text-[#18181B]'
                        }`}
                      >
                        {isEditing ? (
                          <input
                            value={cell}
                            onChange={(e) => updateCell(ri + 1, ci, e.target.value)}
                            className={`w-full min-w-[80px] rounded border border-transparent bg-transparent px-1 py-0.5 focus:border-[#2563EB] focus:outline-none ${
                              darkMode ? 'focus:bg-zinc-900' : 'focus:bg-white'
                            }`}
                          />
                        ) : (
                          cell
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {annotationOverlay && showInkOverlay && (
            <div
              className={`absolute inset-0 z-20 ${
                drawLayerActive ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              {annotationOverlay}
            </div>
          )}
          </div>
        </div>
      ) : isEditing ? (
        (() => {
          const stageHeight = Math.max(420, editorLineCount * 24 + 24);
          const safeZoom = Math.max(0.5, Math.min(3, zoom || 1));
          return (
            <div
              ref={scrollRef}
              className={`relative min-h-0 flex-1 overflow-auto ${
                darkMode ? 'bg-[#141417]' : 'bg-[#FAFAFA]'
              }`}
            >
              {/* Zoom-scaled outer sizer so scrollbars & scrollRatio match 1:1 across PC & Mobile */}
              <div
                style={{
                  width: `${Math.round(880 * safeZoom)}px`,
                  height: `${Math.round(stageHeight * safeZoom)}px`,
                }}
              >
                {/* Canonical 880px Pixel-Locked Stage (ZERO rem units — identical 12px/24px metrics on 320px Mobile, Laptop & 4K TV!) */}
                <div
                  className="relative flex w-[880px] shrink-0"
                  style={{
                    height: `${stageHeight}px`,
                    transform: safeZoom !== 1 ? `scale(${safeZoom})` : undefined,
                    transformOrigin: 'top left',
                    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
                    fontSize: '12px',
                    lineHeight: '24px',
                  }}
                >
                  {/* Synchronized Line-Number Gutter + Live Collaborator Active-Line Highlighting */}
                  <div
                    ref={editorGutterRef}
                    className={`w-[48px] shrink-0 select-none border-r py-[12px] text-right ${
                      darkMode
                        ? 'border-zinc-800 bg-[#18181D] text-zinc-500'
                        : 'border-[#E2DFD7] bg-[#F4F3EE] text-[#71717A]'
                    }`}
                  >
                    {memoizedEditorGutter}
                  </div>
                  <textarea
                    ref={textareaRef}
                    value={textContent}
                    wrap="off"
                    onClick={(e) => emitActiveLine(getTextareaLine(e.currentTarget), true)}
                    onKeyUp={(e) => emitActiveLine(getTextareaLine(e.currentTarget))}
                    onSelect={(e) => emitActiveLine(getTextareaLine(e.currentTarget))}
                    onFocus={(e) => emitActiveLine(getTextareaLine(e.currentTarget), true)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTextContent(val);
                      setIsDirty(val !== originalText);
                      emitActiveLine(getTextareaLine(e.currentTarget));
                      scheduleSync({ isTable: false, textContent: val, isEditing: true });
                    }}
                    spellCheck={false}
                    className={`h-full w-full flex-1 resize-none overflow-hidden border-0 px-[12px] py-[12px] focus:outline-none ${
                      darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-[#FAFAFA] text-[#18181B]'
                    }`}
                    style={{
                      fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
                      fontSize: '12px',
                      lineHeight: '24px',
                    }}
                  />
                  {annotationOverlay && showInkOverlay && (
                    <div
                      className={`absolute inset-0 z-20 ${
                        drawLayerActive ? 'pointer-events-auto' : 'pointer-events-none'
                      }`}
                    >
                      {annotationOverlay}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()
      ) : isWebPreview && showWebPreview && !remoteIsEditing ? (
        <iframe
          title={filename}
          sandbox="allow-scripts"
          srcDoc={runnableLang === 'html' ? textContent : buildCssPreviewHtml(textContent)}
          className="min-h-[480px] w-full flex-1 border-0 bg-white"
        />
      ) : kind === 'mermaid' && !remoteIsEditing ? (
        <div
          ref={scrollRef}
          className={`relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto p-6 ${
            darkMode ? 'bg-[#141417] text-zinc-200' : 'bg-white text-[#18181B]'
          }`}
        >
          <div className="relative flex min-h-full min-w-full flex-col items-center justify-center">
          {mermaidError ? (
            <div className="max-w-md rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              {mermaidError}
            </div>
          ) : mermaidSvg ? (
            <div
              className="max-w-full overflow-auto"
              dangerouslySetInnerHTML={{ __html: mermaidSvg }}
            />
          ) : (
            <p className={`text-xs ${darkMode ? 'text-zinc-400' : 'text-[#52525B]'}`}>
              Rendering Mermaid diagram…
            </p>
          )}
          {annotationOverlay && showInkOverlay && (
            <div
              className={`absolute inset-0 z-20 ${
                drawLayerActive ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              {annotationOverlay}
            </div>
          )}
          </div>
        </div>
      ) : isMarkdown && renderMarkdown && !remoteIsEditing ? (
        <div
          ref={scrollRef}
          className={`relative min-h-0 flex-1 overflow-auto ${
            darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-white text-[#18181B]'
          }`}
        >
          <div
            className="relative min-h-[420px] w-[880px] shrink-0 space-y-[8px] p-[20px]"
            style={{
              fontSize: '14px',
              lineHeight: '22px',
              transform: zoom && Math.abs(zoom - 1) > 0.01 ? `scale(${Math.max(0.5, Math.min(3, zoom))})` : undefined,
              transformOrigin: 'top left',
            }}
          >
          {textContent.split('\n').map((line, i) => {
            if (line.startsWith('### ')) {
              return (
                <h3 key={i} className="font-display pt-2 text-base font-bold">
                  <RichMathText text={line.slice(4)} />
                </h3>
              );
            }
            if (line.startsWith('## ')) {
              return (
                <h2 key={i} className="font-display pt-2 text-lg font-bold">
                  <RichMathText text={line.slice(3)} />
                </h2>
              );
            }
            if (line.startsWith('# ')) {
              return (
                <h1 key={i} className="font-display pt-1 text-xl font-bold">
                  <RichMathText text={line.slice(2)} />
                </h1>
              );
            }
            if (line.startsWith('- ') || line.startsWith('* ')) {
              return (
                <div key={i} className="flex gap-2 pl-2">
                  <span>•</span>
                  <RichMathText text={line.slice(2)} />
                </div>
              );
            }
            if (!line.trim()) return <div key={i} className="h-2" />;
            return (
              <p key={i}>
                <RichMathText text={line} />
              </p>
            );
          })}
          {annotationOverlay && showInkOverlay && (
            <div
              className={`absolute inset-0 z-20 ${
                drawLayerActive ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            >
              {annotationOverlay}
            </div>
          )}
          </div>
        </div>
      ) : (
        (() => {
          const codeLines = textContent.split('\n');
          const stageHeight = Math.max(420, codeLines.length * 24 + 24);
          const safeZoom = Math.max(0.5, Math.min(3, zoom || 1));
          return (
            <div
              ref={scrollRef}
              className={`relative min-h-0 flex-1 overflow-auto ${
                darkMode ? 'bg-[#141417] text-zinc-100' : 'bg-[#FAFAFA] text-[#18181B]'
              }`}
            >
              {/* Zoom-scaled outer sizer so scrollbars & scrollRatio match 1:1 across PC & Mobile */}
              <div
                style={{
                  width: `${Math.round(880 * safeZoom)}px`,
                  height: `${Math.round(stageHeight * safeZoom)}px`,
                }}
              >
                {/* Canonical 880px Pixel-Locked Code Stage + Layer 2 Teaching Glass (ZERO rem units — 1:1 exact across 320px Mobile & 4K PC!) */}
                <div
                  className="relative w-[880px] shrink-0 py-[12px]"
                  style={{
                    height: `${stageHeight}px`,
                    transform: safeZoom !== 1 ? `scale(${safeZoom})` : undefined,
                    transformOrigin: 'top left',
                    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
                    fontSize: '12px',
                    lineHeight: '24px',
                  }}
                >
                  {codeLines.map((line, i) => {
                    const lineNum = i + 1;
                    const usersOnLine = activeLinesByLine.get(lineNum);
                    const leadColor =
                      usersOnLine && usersOnLine.length > 0
                        ? getLinePresenceColor(usersOnLine[0].participantId, usersOnLine[0].role)
                        : undefined;
                    return (
                      <div
                        key={i}
                        onClick={() => {
                          if (onLineFocus && !drawLayerActive) {
                            emitActiveLine(lineNum, true);
                          }
                        }}
                        className={`group flex h-[24px] items-center transition-colors ${
                          onLineFocus && !drawLayerActive ? 'cursor-pointer' : ''
                        } ${
                          !leadColor
                            ? darkMode
                              ? 'hover:bg-white/[0.03]'
                              : 'hover:bg-black/[0.025]'
                            : ''
                        }`}
                        style={
                          leadColor
                            ? {
                                backgroundColor: `${leadColor}1C`,
                                boxShadow: `inset 3px 0 0 0 ${leadColor}`,
                              }
                            : undefined
                        }
                      >
                        <span
                          className={`w-[48px] shrink-0 select-none border-r pr-[8px] text-right text-[10px] leading-[24px] ${
                            darkMode ? 'border-zinc-800/80' : 'border-[#E2DFD7]/80'
                          }`}
                          style={
                            leadColor
                              ? { color: leadColor, fontWeight: 700 }
                              : { color: '#A1A1AA' }
                          }
                        >
                          {lineNum}
                        </span>
                        <span className="min-w-0 flex-1 overflow-hidden whitespace-pre px-[12px]">
                          {line || ' '}
                        </span>
                        {usersOnLine && usersOnLine.length > 0 && (
                          <span className="mr-[8px] flex shrink-0 items-center gap-[4px]">
                            {usersOnLine.map((u) => {
                              const c = getLinePresenceColor(u.participantId, u.role);
                              return (
                                <span
                                  key={u.participantId}
                                  className="rounded-full px-[6px] py-[1px] text-[9px] font-bold text-white shadow-2xs"
                                  style={{ backgroundColor: c }}
                                >
                                  {u.displayName}
                                </span>
                              );
                            })}
                          </span>
                        )}
                      </div>
                    );
                  })}

                  {annotationOverlay && showInkOverlay && (
                    <div
                      className={`absolute inset-0 z-20 ${
                        drawLayerActive ? 'pointer-events-auto' : 'pointer-events-none'
                      }`}
                    >
                      {annotationOverlay}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()
      )}

      {/* Overlay for DOCX iframe only — never bleed code annotations onto HTML/CSS Live Preview output */}
      {annotationOverlay &&
        showInkOverlay &&
        kind === 'docx' && (
          <div
            className={`absolute inset-0 z-20 ${
              drawLayerActive ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            {annotationOverlay}
          </div>
        )}

      {/* Subtle Layer-2 Teaching Indicator Pill (non-blocking) */}
      {annotationOverlay && drawLayerActive && (
        <div className="pointer-events-none absolute bottom-2.5 right-3 z-30 inline-flex items-center gap-1.5 rounded-full bg-[#2563EB]/90 px-2.5 py-1 text-[10px] font-semibold text-white shadow-md backdrop-blur-xs">
          <PenTool className="h-3 w-3" />
          Layer 2 · Visual Teaching Ink (file untouched)
        </div>
      )}
      </div>

      {showStdin && runnableLang && !isWebPreview && (
        <div
          className={`border-t px-3 py-2 ${
            darkMode ? 'border-zinc-800 bg-[#1B1B20]' : 'border-[#E2DFD7] bg-[#F8F7F4]'
          }`}
        >
          <div
            className={`mb-1 flex items-center justify-between text-[11px] font-medium ${
              darkMode ? 'text-zinc-300' : 'text-[#52525B]'
            }`}
          >
            <span>Program Input (stdin)</span>
            {stdinText && (!isSharedBoard || canLiveEdit) && (
              <button
                onClick={() => {
                  setStdinText('');
                  if (canLiveEdit) {
                    onSyncEditRef.current?.({ isTable: false, stdinText: '' });
                  }
                }}
                className="cursor-pointer text-[10px] text-[#71717A] hover:text-[#2563EB]"
              >
                Clear
              </button>
            )}
          </div>
          <textarea
            rows={2}
            value={stdinText}
            readOnly={isSharedBoard && !canLiveEdit}
            onChange={(e) => {
              const val = e.target.value;
              setStdinText(val);
              if (canLiveEdit) {
                scheduleSync({ isTable: false, showStdin: true, stdinText: val });
              }
            }}
            placeholder="Program input (stdin) — e.g. numbers or lines for input() / scanf / cin / Scanner..."
            className={`w-full resize-y rounded border px-2.5 py-1.5 font-mono text-xs focus:border-[#2563EB] focus:outline-none ${
              darkMode
                ? 'border-zinc-700 bg-zinc-900 text-zinc-100'
                : 'border-[#E2DFD7] bg-white text-[#18181B]'
            }`}
          />
        </div>
      )}

      {runResult && (
        <div
          className="relative z-30 flex h-[210px] max-h-[50%] shrink-0 flex-col border-t border-zinc-700 bg-[#18181B] text-zinc-100 shadow-inner"
          onWheel={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-3 py-1.5 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
              <Terminal className="h-3.5 w-3.5" />
              Output ({langInfo?.label ?? runnableLang?.toUpperCase()}
              {runResult.runtimeLabel ? ` · ${runResult.runtimeLabel}` : ''} · {runResult.durationMs}ms)
            </span>
            {(!isSharedBoard || canLiveEdit) && (
              <button
                onClick={() => {
                  setRunResult(null);
                  if (canLiveEdit) {
                    onSyncEditRef.current?.({ isTable: false, runResult: null });
                  }
                }}
                title="Close output console"
                className="cursor-pointer rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div
            className="min-h-0 flex-1 overflow-y-scroll overflow-x-auto overscroll-contain p-3 font-mono text-xs leading-relaxed select-text touch-pan-y [color-scheme:dark]"
            style={{ WebkitOverflowScrolling: 'touch' }}
          >
            {runResult.stdout && (
              <pre className="whitespace-pre-wrap break-words text-zinc-100">{runResult.stdout}</pre>
            )}
            {runResult.stderr && (
              <pre className="whitespace-pre-wrap break-words text-rose-400">{runResult.stderr}</pre>
            )}
            {!runResult.stdout && !runResult.stderr && (
              <span className="text-zinc-400">Finished with no output.</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
