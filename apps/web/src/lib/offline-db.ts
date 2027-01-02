import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export interface PrivateNoteRecord {
  id: string;
  roomId: string;
  docId: string;
  linkedDocIds?: string[];
  title?: string;
  page: number;
  text: string;
  strokesJson: string;
  updatedAt: number;
}

export interface PendingDraftRecord {
  id?: number;
  roomId: string;
  kind: 'question' | 'revoked_op';
  payloadJson: string;
  createdAt: number;
}

export interface BookmarkRecord {
  id: string;
  roomId: string;
  docId: string;
  docTitle: string;
  page: number;
  label: string;
  snapshotDataUrl?: string;
  createdAt: number;
}

export interface PrivateFileRecord {
  id: string;
  roomId: string;
  name: string;
  mimeType: string;
  size: number;
  blob: Blob;
  editedText?: string;
  editedTableRows?: string[][];
  operationsJson?: string;
  updatedAt?: number;
  createdAt: number;
}

export interface FlashcardRecord {
  id: string;
  roomId: string;
  roomTitle: string;
  front: string;
  back: string;
  cardJson: string;
  dueAt: number;
  createdAt: number;
}

interface StudyDbSchema extends DBSchema {
  'private-notes': {
    key: string;
    value: PrivateNoteRecord;
    indexes: { 'by-room': string };
  };
  'pending-drafts': {
    key: number;
    value: PendingDraftRecord;
    indexes: { 'by-room': string };
  };
  'bookmarks': {
    key: string;
    value: BookmarkRecord;
    indexes: { 'by-room': string };
  };
  'private-files': {
    key: string;
    value: PrivateFileRecord;
    indexes: { 'by-room': string };
  };
  'flashcards': {
    key: string;
    value: FlashcardRecord;
    indexes: { 'by-room': string; 'by-due': number };
  };
}

let dbPromise: Promise<IDBPDatabase<StudyDbSchema>> | null = null;

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB<StudyDbSchema>('studytogether-local', 4, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('private-notes')) {
          const notes = db.createObjectStore('private-notes', { keyPath: 'id' });
          notes.createIndex('by-room', 'roomId');
        }
        if (!db.objectStoreNames.contains('pending-drafts')) {
          const drafts = db.createObjectStore('pending-drafts', {
            keyPath: 'id',
            autoIncrement: true,
          });
          drafts.createIndex('by-room', 'roomId');
        }
        if (!db.objectStoreNames.contains('bookmarks')) {
          const bm = db.createObjectStore('bookmarks', { keyPath: 'id' });
          bm.createIndex('by-room', 'roomId');
        }
        if (!db.objectStoreNames.contains('private-files')) {
          const pf = db.createObjectStore('private-files', { keyPath: 'id' });
          pf.createIndex('by-room', 'roomId');
        }
        if (!db.objectStoreNames.contains('flashcards')) {
          const fc = db.createObjectStore('flashcards', { keyPath: 'id' });
          fc.createIndex('by-room', 'roomId');
          fc.createIndex('by-due', 'dueAt');
        }
      },
      terminated() {
        dbPromise = null;
      },
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function savePrivateNote(note: PrivateNoteRecord): Promise<void> {
  const db = await getDb();
  await db.put('private-notes', note);
}

export async function deletePrivateNote(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('private-notes', id);
}

export async function getPrivateNotesForRoom(roomId: string): Promise<PrivateNoteRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('private-notes', 'by-room', roomId);
}

export async function enqueuePendingDraft(draft: Omit<PendingDraftRecord, 'id'>): Promise<number> {
  const db = await getDb();
  return db.add('pending-drafts', draft);
}

export async function getPendingDrafts(roomId: string): Promise<PendingDraftRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('pending-drafts', 'by-room', roomId);
}

export async function removePendingDraft(id: number): Promise<void> {
  const db = await getDb();
  await db.delete('pending-drafts', id);
}

export async function saveBookmark(bm: BookmarkRecord): Promise<void> {
  const db = await getDb();
  await db.put('bookmarks', bm);
}

export async function getBookmarksForRoom(roomId: string): Promise<BookmarkRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('bookmarks', 'by-room', roomId);
}

export async function deleteBookmark(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('bookmarks', id);
}

export async function savePrivateFile(file: PrivateFileRecord): Promise<void> {
  const db = await getDb();
  await db.put('private-files', file);
}

export async function getPrivateFilesForRoom(roomId: string): Promise<PrivateFileRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('private-files', 'by-room', roomId);
}

export async function deletePrivateFile(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('private-files', id);
}

export async function saveFlashcard(card: FlashcardRecord): Promise<void> {
  const db = await getDb();
  await db.put('flashcards', card);
}

export async function getAllFlashcards(): Promise<FlashcardRecord[]> {
  const db = await getDb();
  return db.getAll('flashcards');
}

export async function getFlashcardsForRoom(roomId: string): Promise<FlashcardRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('flashcards', 'by-room', roomId);
}

export async function deleteFlashcard(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('flashcards', id);
}
