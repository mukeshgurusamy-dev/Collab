/**
 * In-memory instant local Blob URL cache for files just uploaded by this browser.
 * Gives the uploader 0ms instant rendering (PDF, Image, Video, Code) without waiting
 * to re-download the bytes they just uploaded!
 */
const MAX_ENTRIES = 24;
const keyToObjectUrl = new Map<string, string>();

export function rememberLocalMediaBlob(r2Key: string, blob: Blob): string {
  const existing = keyToObjectUrl.get(r2Key);
  if (existing) return existing;
  if (keyToObjectUrl.size >= MAX_ENTRIES) {
    const oldestKey = keyToObjectUrl.keys().next().value;
    if (oldestKey) {
      const oldUrl = keyToObjectUrl.get(oldestKey);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      keyToObjectUrl.delete(oldestKey);
    }
  }
  const objUrl = URL.createObjectURL(blob);
  keyToObjectUrl.set(r2Key, objUrl);
  return objUrl;
}

export function getLocalMediaUrl(r2Key: string | null | undefined): string | null {
  if (!r2Key) return null;
  return keyToObjectUrl.get(r2Key) ?? null;
}

export function resolveRoomMediaUrl(roomId: string, r2Key: string): string {
  return getLocalMediaUrl(r2Key) ?? `/api/rooms/${roomId}/media?key=${encodeURIComponent(r2Key)}`;
}
