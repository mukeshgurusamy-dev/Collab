import { Download, FileText } from 'lucide-react';

interface AttachmentPreviewProps {
  roomId: string;
  r2Key: string;
}

export default function AttachmentPreview({ roomId, r2Key }: AttachmentPreviewProps) {
  const url = `/api/rooms/${roomId}/media?key=${encodeURIComponent(r2Key)}`;
  const rawName = r2Key.split('/').pop() ?? 'attachment';
  // Strip leading UUID prefix if present
  const displayName = rawName.replace(/^[0-9a-f-]{36}-/i, '');
  const lower = displayName.toLowerCase();

  if (/\.(png|jpe?g|webp|gif|bmp|avif|ico|jfif)$/i.test(lower)) {
    return (
      <a href={url} target="_blank" rel="noreferrer" className="mt-2 block cursor-pointer">
        <img
          src={url}
          alt={displayName}
          className="max-h-40 rounded border border-[#E2DFD7] object-contain dark:border-zinc-700"
        />
      </a>
    );
  }

  if (/\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|weba)$/i.test(lower)) {
    return (
      <div className="mt-2 rounded border border-[#E2DFD7] bg-white p-2 dark:border-zinc-700 dark:bg-zinc-900">
        <p className="mb-1 truncate text-[11px] font-medium text-[#52525B] dark:text-zinc-300">{displayName}</p>
        <audio controls preload="metadata" src={url} className="h-8 w-full" />
      </div>
    );
  }

  if (/\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(lower)) {
    return (
      <div className="mt-2 rounded border border-[#E2DFD7] bg-black p-1 dark:border-zinc-700">
        <video controls playsInline preload="metadata" src={url} className="max-h-44 w-full rounded" />
      </div>
    );
  }

  return (
    <a
      href={`${url}&download=1`}
      download={displayName}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 inline-flex max-w-full cursor-pointer items-center gap-2 rounded-md border border-[#E2DFD7] bg-white px-2.5 py-1.5 text-xs font-medium text-[#18181B] hover:bg-[#F1EFEA] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
    >
      <FileText className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
      <span className="truncate">{displayName}</span>
      <Download className="h-3 w-3 shrink-0 text-[#52525B] dark:text-zinc-400" />
    </a>
  );
}
