export interface RecentRoomEntry {
  roomId: string;
  title: string;
  passcode?: string;
  displayName?: string;
  role?: 'creator' | 'editor' | 'viewer';
  lastVisitedAt: number;
}

const RECENT_ROOMS_KEY = 'collab_recent_rooms_v1';
const DISPLAY_NAME_KEY = 'collab_saved_display_name_v1';
const MAX_RECENT_ROOMS = 12;

export function getRecentRooms(): RecentRoomEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_ROOMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r) => r && typeof r.roomId === 'string' && r.roomId.length > 0)
      .sort((a, b) => (b.lastVisitedAt ?? 0) - (a.lastVisitedAt ?? 0))
      .slice(0, MAX_RECENT_ROOMS);
  } catch {
    return [];
  }
}

export function getRecentRoom(roomId: string): RecentRoomEntry | null {
  return getRecentRooms().find((r) => r.roomId === roomId) ?? null;
}

export function saveRecentRoom(entry: Partial<RecentRoomEntry> & { roomId: string }): void {
  try {
    const list = getRecentRooms();
    const existing = list.find((r) => r.roomId === entry.roomId);
    const merged: RecentRoomEntry = {
      roomId: entry.roomId,
      title: entry.title || existing?.title || `Room ${entry.roomId}`,
      passcode: entry.passcode ?? existing?.passcode,
      displayName: entry.displayName ?? existing?.displayName,
      role: entry.role ?? existing?.role,
      lastVisitedAt: Date.now(),
    };
    const next = [merged, ...list.filter((r) => r.roomId !== entry.roomId)].slice(
      0,
      MAX_RECENT_ROOMS
    );
    localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(next));
    if (entry.displayName?.trim()) {
      localStorage.setItem(DISPLAY_NAME_KEY, entry.displayName.trim());
    }
  } catch {
    // ignore storage quota errors
  }
}

export function getSavedDisplayName(): string {
  try {
    return localStorage.getItem(DISPLAY_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveDisplayName(name: string): void {
  try {
    if (name.trim()) {
      localStorage.setItem(DISPLAY_NAME_KEY, name.trim());
    }
  } catch {
    // ignore
  }
}
