import { create } from 'zustand';
import type { DocumentKind, PanelConfig, ResolutionStatus } from '@studytogether/shared';

export type DrawingTool = 'select' | 'pen' | 'highlighter' | 'eraser' | 'text' | 'arrow' | 'rect' | 'laser' | 'ask_pin';
export type BoardTheme = 'paper' | 'dark';
export type BoardTemplate = 'blank' | 'dot' | 'grid' | 'ruled' | 'cornell';

export interface RoomParticipant {
  id: string;
  display_name: string;
  role: 'creator' | 'editor' | 'viewer';
  status: 'waiting' | 'admitted' | 'declined' | 'removed' | 'left';
  can_edit: number | boolean;
}

export interface RoomDocument {
  id: string;
  kind: DocumentKind;
  slot_index: number;
  version: number;
  title: string;
  r2_key: string | null;
  page_count: number;
  is_active: number | boolean;
}

export interface RoomOperation {
  seq: number;
  opId: string;
  authorId: string;
  docId: string;
  docVersion: number;
  page: number;
  kind: string;
  payload: unknown;
}

export interface RoomQuestion {
  id: string;
  seq: number;
  author_id?: string;
  author_display: string;
  is_anonymous: number | boolean;
  isMine?: boolean;
  doc_id: string;
  doc_version: number;
  page: number;
  anchor_x: number | null;
  anchor_y: number | null;
  video_timestamp: number | null;
  body: string;
  attachment_r2_key: string | null;
  resolution_status: ResolutionStatus;
  supporter_count: number;
  created_at: number;
}

export interface RoomReply {
  id: string;
  question_id: string;
  parent_reply_id?: string | null;
  seq: number;
  author_id?: string;
  author_display: string;
  is_anonymous: number | boolean;
  body: string;
  attachment_r2_key: string | null;
  created_at: number;
}

export interface LiveDrawState {
  participantId: string;
  docId: string;
  docVersion: number;
  page: number;
  kind: 'stroke' | 'highlighter' | 'rect' | 'arrow' | 'move';
  payload: unknown;
  updatedAt: number;
}

export interface DocContentEdit {
  isTable: boolean;
  textContent?: string;
  tableRows?: string[][];
  isEditing?: boolean;
  showWebPreview?: boolean;
  renderMarkdown?: boolean;
  showStdin?: boolean;
  stdinText?: string;
  isRunning?: boolean;
  runResult?: {
    stdout: string;
    stderr: string;
    durationMs: number;
    runtimeLabel?: string;
  } | null;
  updatedAt: number;
}

export type DocCollabMode = 'concurrent' | 'turn_taking';

export interface DocCollabState {
  mode: DocCollabMode;
  holderId: string | null;
  holderName: string | null;
  updatedAt: number;
}

export interface LinePresenceState {
  participantId: string;
  displayName: string;
  role: 'creator' | 'editor' | 'viewer';
  docId: string;
  line: number;
  updatedAt: number;
}

export interface PresenterScrollState {
  docId: string;
  scrollRatioY: number;
  scrollRatioX: number;
  zoom?: number;
  updatedAt: number;
}

interface RoomStoreState {
  tool: DrawingTool;
  color: string;
  strokeSize: number;
  fontSize: number;
  boardTheme: BoardTheme;
  boardTemplate: BoardTemplate;
  connectionState: 'connecting' | 'saved' | 'saving' | 'reconnecting' | 'ended';
  followPresenter: boolean;
  draftMode: boolean;
  activeDocId: string;
  activePage: number;
  panelCount: number;
  panels: PanelConfig[];
  presenterDocId: string;
  presenterPage: number;
  presenterPanelCount: number;
  presenterPanels: PanelConfig[];
  presenterScrolls: Record<string, PresenterScrollState>;
  me: RoomParticipant | null;
  participants: RoomParticipant[];
  documents: RoomDocument[];
  docEdits: Record<string, DocContentEdit>;
  stagedDocEdits: Record<string, DocContentEdit>;
  docCollab: Record<string, DocCollabState>;
  linePresence: Record<string, LinePresenceState>;
  operations: RoomOperation[];
  stagedOps: RoomOperation[];
  stagedRedoOps: RoomOperation[];
  liveDraws: Record<string, LiveDrawState>;
  questions: RoomQuestion[];
  replies: RoomReply[];
  bannerNotice: string | null;

  setTool: (tool: DrawingTool) => void;
  setColor: (color: string) => void;
  setStrokeSize: (size: number) => void;
  setFontSize: (size: number) => void;
  setBoardTheme: (theme: BoardTheme) => void;
  setBoardTemplate: (template: BoardTemplate) => void;
  setConnectionState: (s: RoomStoreState['connectionState']) => void;
  setFollowPresenter: (follow: boolean) => void;
  setDraftMode: (draft: boolean) => void;
  setActiveView: (docId: string, page: number) => void;
  setBannerNotice: (msg: string | null) => void;
  hydrateRoomState: (state: any) => void;
  addOperation: (op: RoomOperation) => void;
  addStagedOperation: (op: RoomOperation) => void;
  undoStagedOperation: () => boolean;
  redoStagedOperation: () => boolean;
  setStagedDocEdit: (docId: string, edit: DocContentEdit) => void;
  discardStagedDrafts: (docId?: string) => void;
  consumeStagedDraftsForPublish: (
    docId?: string
  ) => { ops: RoomOperation[]; docEdits: Record<string, DocContentEdit> };
  updateOperationPayload: (opId: string, payload: unknown) => void;
  markOpUndone: (opId: string) => void;
  setLiveDraw: (draw: LiveDrawState) => void;
  clearLiveDraw: (participantId: string) => void;
  updatePermission: (participantId: string, canEdit: boolean) => void;
  setParticipants: (participants: RoomParticipant[]) => void;
  addWaitingParticipant: (p: { id: string; displayName: string }) => void;
  addDocument: (doc: RoomDocument) => void;
  removeDocument: (docId: string) => void;
  setDocEdit: (docId: string, edit: DocContentEdit) => void;
  setDocCollab: (docId: string, collab: DocCollabState) => void;
  setLinePresence: (entry: LinePresenceState) => void;
  setLayout: (layout: { panelCount: number; panels: PanelConfig[] }) => void;
  applyPresenterLayout: (layout: { panelCount: number; panels: PanelConfig[] }) => void;
  applyPresenterNavigate: (docId: string, page: number) => void;
  setPresenterScroll: (panelId: string, scroll: PresenterScrollState) => void;
  addQuestion: (q: RoomQuestion) => void;
  addReply: (r: RoomReply) => void;
  updateQuestionSupport: (questionId: string, count: number) => void;
  updateQuestionResolution: (questionId: string, status: ResolutionStatus) => void;
  resetRoomState: () => void;
}

export const useRoomStore = create<RoomStoreState>((set) => ({
  tool: 'pen',
  color: '#18181B',
  strokeSize: 4,
  fontSize: 18,
  boardTheme: 'paper',
  boardTemplate: 'blank',
  connectionState: 'connecting',
  followPresenter: true,
  draftMode: false,
  activeDocId: 'wb-default',
  activePage: 1,
  panelCount: 1,
  panels: [{ panelId: 'p1', docId: 'wb-default', page: 1, videoTime: 0, isPlaying: false }],
  presenterDocId: 'wb-default',
  presenterPage: 1,
  presenterPanelCount: 1,
  presenterPanels: [{ panelId: 'p1', docId: 'wb-default', page: 1, videoTime: 0, isPlaying: false }],
  presenterScrolls: {},
  me: null,
  participants: [],
  documents: [],
  docEdits: {},
  stagedDocEdits: {},
  docCollab: {},
  linePresence: {},
  operations: [],
  stagedOps: [],
  stagedRedoOps: [],
  liveDraws: {},
  questions: [],
  replies: [],
  bannerNotice: null,

  setTool: (tool) => set({ tool }),
  setColor: (color) => set({ color }),
  setStrokeSize: (strokeSize) => set({ strokeSize }),
  setFontSize: (fontSize) => set({ fontSize }),
  setBoardTheme: (boardTheme) => set({ boardTheme }),
  setBoardTemplate: (boardTemplate) => set({ boardTemplate }),
  setConnectionState: (connectionState) => set({ connectionState }),
  setDraftMode: (draftMode) => set({ draftMode }),
  setFollowPresenter: (followPresenter) =>
    set((state) => {
      if (!followPresenter) return { followPresenter: false };
      const isCreatorRole = state.me?.role === 'creator';
      const lead = state.presenterPanels[0] ?? {
        panelId: 'p1',
        docId: state.presenterDocId,
        page: state.presenterPage,
        videoTime: 0,
        isPlaying: false,
      };
      const syncedLead: PanelConfig = {
        ...lead,
        panelId: 'p1',
        docId: state.presenterDocId,
        page: state.presenterPage,
      };
      // Hybrid Coupled Multi-Viewport: re-sync ONLY Grid 1 (p1) to Live Board while preserving
      // the user's personal Grids 2-4 (p2..p4) and panelCount!
      const preservedPanels =
        state.panels.length > 0
          ? state.panels.map((p, i) => (i === 0 ? syncedLead : p))
          : [syncedLead];
      return {
        followPresenter: true,
        panelCount: isCreatorRole ? state.presenterPanelCount : Math.max(1, state.panelCount),
        panels: isCreatorRole ? state.presenterPanels.map((p) => ({ ...p })) : preservedPanels,
        activeDocId: state.presenterDocId,
        activePage: state.presenterPage,
      };
    }),
  setActiveView: (activeDocId, activePage) =>
    set((state) => ({
      activeDocId,
      activePage,
      panels: state.panels.map((p, i) =>
        i === 0 ? { ...p, docId: activeDocId, page: activePage } : p
      ),
    })),
  setBannerNotice: (bannerNotice) => set({ bannerNotice }),

  hydrateRoomState: (s) =>
    set((prev) => {
      const pCount = s.layout?.panelCount ?? 1;
      const pPanels: PanelConfig[] = s.layout?.panels ?? [
        { panelId: 'p1', docId: 'wb-default', page: 1, videoTime: 0, isPlaying: false },
      ];
      const pDocId = s.presenter?.docId ?? pPanels[0]?.docId ?? s.documents?.[0]?.id ?? 'wb-default';
      const pPage = s.presenter?.page ?? pPanels[0]?.page ?? 1;
      const isCreatorRole = s.me?.role === 'creator';
      const initialDocIsConcurrent = s.docCollab?.[pDocId]?.mode === 'concurrent';
      // When "At a Time" (concurrent) is active, default to Live Direct so Creator & Editors reflect together immediately.
      // Otherwise Editors default to Private Draft until Ctrl+S -> Push Live.
      const nextDraftMode = prev.me ? prev.draftMode : !isCreatorRole && !initialDocIsConcurrent;
      const leadPanel: PanelConfig = {
        ...(pPanels[0] ?? { panelId: 'p1', docId: pDocId, page: pPage, videoTime: 0, isPlaying: false }),
        panelId: 'p1',
        docId: pDocId,
        page: pPage,
      };
      // Preserve an editor/student's existing personal layout (1-grid Free View OR multi-grid) on reconnect
      const hasExistingPersonalLayout =
        !isCreatorRole && Boolean(prev.me) && (!prev.followPresenter || prev.panelCount > 1);
      const nextPanelCount = isCreatorRole
        ? pCount
        : hasExistingPersonalLayout
        ? prev.panelCount
        : 1;
      const nextPanels: PanelConfig[] = isCreatorRole
        ? pPanels
        : hasExistingPersonalLayout
        ? prev.panels.map((p, i) => (i === 0 && prev.followPresenter ? leadPanel : p))
        : [leadPanel];
      // Preserve any client-local Private File operations (`private:*`) across WS reconnects!
      const preservedPrivateOps = prev.operations.filter((o) => o.docId.startsWith('private:'));
      const serverOps = (s.operations ?? []).map((o: any) => ({
        seq: o.seq,
        opId: o.op_id,
        authorId: o.author_id,
        docId: o.doc_id,
        docVersion: o.doc_version,
        page: o.page,
        kind: o.kind,
        payload: typeof o.payload_json === 'string' ? JSON.parse(o.payload_json) : o.payload,
      }));
      return {
        me: s.me,
        draftMode: nextDraftMode,
        participants: s.participants ?? [],
        documents: s.documents ?? [],
        docEdits: s.docEdits ?? {},
        docCollab: s.docCollab ?? {},
        panelCount: nextPanelCount,
        panels: nextPanels,
        activeDocId: nextPanels[0]?.docId ?? pDocId,
        activePage: nextPanels[0]?.page ?? pPage,
        presenterPanelCount: pCount,
        presenterPanels: pPanels.map((p) => ({ ...p })),
        boardTemplate: (s.boardTemplate as BoardTemplate) ?? 'blank',
        presenterScrolls: s.presenterScrolls ?? {},
        presenterDocId: pDocId,
        presenterPage: pPage,
        operations: [...serverOps, ...preservedPrivateOps],
        questions: s.questions ?? [],
        replies: s.replies ?? [],
        connectionState: s.status === 'ended' ? 'ended' : 'saved',
      };
    }),

  addOperation: (op) =>
    set((state) => {
      const sortOps = (list: RoomOperation[]) =>
        [...list].sort((a, b) => {
          const sa = a.seq < 0 ? Number.MAX_SAFE_INTEGER : a.seq;
          const sb = b.seq < 0 ? Number.MAX_SAFE_INTEGER : b.seq;
          return sa - sb;
        });
      const idx = state.operations.findIndex((o) => o.opId === op.opId);
      if (idx !== -1) {
        const existing = state.operations[idx];
        if (existing.seq === op.seq) return state;
        const next = [...state.operations];
        next[idx] = { ...existing, seq: op.seq, payload: op.payload };
        return { operations: sortOps(next), connectionState: 'saved' };
      }
      return { operations: sortOps([...state.operations, op]), connectionState: 'saved' };
    }),

  addStagedOperation: (op) =>
    set((state) => ({
      stagedOps: [...state.stagedOps, op],
      stagedRedoOps: [],
    })),

  undoStagedOperation: () => {
    let handled = false;
    set((state) => {
      if (state.stagedOps.length === 0) return state;
      handled = true;
      const popped = state.stagedOps[state.stagedOps.length - 1];
      return {
        stagedOps: state.stagedOps.slice(0, -1),
        stagedRedoOps: [popped, ...state.stagedRedoOps],
      };
    });
    return handled;
  },

  redoStagedOperation: () => {
    let handled = false;
    set((state) => {
      if (state.stagedRedoOps.length === 0) return state;
      handled = true;
      const [restored, ...rest] = state.stagedRedoOps;
      return {
        stagedOps: [...state.stagedOps, restored],
        stagedRedoOps: rest,
      };
    });
    return handled;
  },

  setStagedDocEdit: (docId, edit) =>
    set((state) => ({
      stagedDocEdits: {
        ...state.stagedDocEdits,
        [docId]: { ...state.stagedDocEdits[docId], ...edit },
      },
    })),

  discardStagedDrafts: (docId) =>
    set((state) => {
      if (!docId) {
        return { stagedOps: [], stagedRedoOps: [], stagedDocEdits: {} };
      }
      const nextDocEdits = { ...state.stagedDocEdits };
      delete nextDocEdits[docId];
      return {
        stagedOps: state.stagedOps.filter((o) => o.docId !== docId),
        stagedRedoOps: state.stagedRedoOps.filter((o) => o.docId !== docId),
        stagedDocEdits: nextDocEdits,
      };
    }),

  consumeStagedDraftsForPublish: (docId) => {
    let publishedOps: RoomOperation[] = [];
    let publishedEdits: Record<string, DocContentEdit> = {};
    set((state) => {
      if (!docId) {
        publishedOps = [...state.stagedOps];
        publishedEdits = { ...state.stagedDocEdits };
        const mergedDocEdits = { ...state.docEdits };
        for (const [k, v] of Object.entries(publishedEdits)) {
          mergedDocEdits[k] = { ...mergedDocEdits[k], ...v };
        }
        return {
          operations: [...state.operations, ...publishedOps],
          docEdits: mergedDocEdits,
          stagedOps: [],
          stagedRedoOps: [],
          stagedDocEdits: {},
        };
      }
      publishedOps = state.stagedOps.filter((o) => o.docId === docId);
      if (state.stagedDocEdits[docId]) {
        publishedEdits = { [docId]: state.stagedDocEdits[docId] };
      }
      const remainingEdits = { ...state.stagedDocEdits };
      delete remainingEdits[docId];
      return {
        operations: [...state.operations, ...publishedOps],
        docEdits: publishedEdits[docId]
          ? {
              ...state.docEdits,
              [docId]: { ...state.docEdits[docId], ...publishedEdits[docId] },
            }
          : state.docEdits,
        stagedOps: state.stagedOps.filter((o) => o.docId !== docId),
        stagedRedoOps: state.stagedRedoOps.filter((o) => o.docId !== docId),
        stagedDocEdits: remainingEdits,
      };
    });
    return { ops: publishedOps, docEdits: publishedEdits };
  },

  updateOperationPayload: (opId, payload) =>
    set((state) => ({
      operations: state.operations.map((o) => (o.opId === opId ? { ...o, payload } : o)),
      connectionState: 'saved',
    })),

  markOpUndone: (opId) =>
    set((state) => ({
      operations: state.operations.filter((o) => o.opId !== opId),
    })),

  setLiveDraw: (draw) =>
    set((state) => ({
      liveDraws: { ...state.liveDraws, [draw.participantId]: draw },
    })),

  clearLiveDraw: (participantId) =>
    set((state) => {
      if (!(participantId in state.liveDraws)) return state;
      const next = { ...state.liveDraws };
      delete next[participantId];
      return { liveDraws: next };
    }),

  updatePermission: (participantId, canEdit) =>
    set((state) => {
      const updated = state.participants.map((p) =>
        p.id === participantId
          ? {
              ...p,
              can_edit: p.role === 'creator' ? 1 : canEdit ? 1 : 0,
              role:
                p.role === 'creator'
                  ? ('creator' as const)
                  : ((canEdit ? 'editor' : 'viewer') as 'editor' | 'viewer'),
            }
          : p
      );
      const isMe = state.me?.id === participantId;
      return {
        participants: updated,
        me:
          isMe && state.me
            ? {
                ...state.me,
                can_edit: canEdit ? 1 : 0,
                role: state.me.role === 'creator' ? 'creator' : canEdit ? 'editor' : 'viewer',
              }
            : state.me,
        bannerNotice: isMe
          ? canEdit
            ? 'Editing was enabled for you.'
            : 'Editing was turned off. You can still ask questions and use My Notes.'
          : state.bannerNotice,
      };
    }),

  setParticipants: (participants) => set({ participants }),

  addWaitingParticipant: (p) =>
    set((state) => {
      if (state.participants.some((x) => x.id === p.id)) return state;
      return {
        participants: [
          ...state.participants,
          { id: p.id, display_name: p.displayName, role: 'viewer', status: 'waiting', can_edit: 0 },
        ],
      };
    }),

  addDocument: (doc) =>
    set((state) => ({
      documents: [
        ...state.documents.filter((d) => !(d.kind === doc.kind && d.slot_index === doc.slot_index)),
        doc,
      ],
    })),

  removeDocument: (docId) =>
    set((state) => {
      const nextDocs = state.documents.filter((d) => d.id !== docId);
      const fallbackId = nextDocs[0]?.id ?? 'wb-default';
      const nextStagedEdits = { ...state.stagedDocEdits };
      delete nextStagedEdits[docId];
      return {
        documents: nextDocs,
        activeDocId: state.activeDocId === docId ? fallbackId : state.activeDocId,
        activePage: state.activeDocId === docId ? 1 : state.activePage,
        presenterDocId: state.presenterDocId === docId ? fallbackId : state.presenterDocId,
        presenterPage: state.presenterDocId === docId ? 1 : state.presenterPage,
        presenterPanels: state.presenterPanels.map((p) =>
          p.docId === docId ? { ...p, docId: fallbackId, page: 1 } : p
        ),
        panels: state.panels.map((p) =>
          p.docId === docId ? { ...p, docId: fallbackId, page: 1 } : p
        ),
        stagedOps: state.stagedOps.filter((o) => o.docId !== docId),
        stagedDocEdits: nextStagedEdits,
      };
    }),

  setDocEdit: (docId, edit) =>
    set((state) => ({
      docEdits: {
        ...state.docEdits,
        [docId]: { ...state.docEdits[docId], ...edit },
      },
    })),

  setDocCollab: (docId, collab) =>
    set((state) => {
      const hasStaged =
        state.stagedOps.length > 0 || Object.keys(state.stagedDocEdits).length > 0;
      const iJustTookTurn = Boolean(collab.holderId && collab.holderId === state.me?.id);
      const shouldSwitchToLive =
        iJustTookTurn ||
        (collab.mode === 'concurrent' && !hasStaged && state.activeDocId === docId);
      return {
        docCollab: {
          ...state.docCollab,
          [docId]: collab,
        },
        draftMode: shouldSwitchToLive ? false : state.draftMode,
      };
    }),

  setLinePresence: (entry) =>
    set((state) => {
      if (!entry.docId || entry.line <= 0) {
        if (!(entry.participantId in state.linePresence)) return state;
        const next = { ...state.linePresence };
        delete next[entry.participantId];
        return { linePresence: next };
      }
      return {
        linePresence: {
          ...state.linePresence,
          [entry.participantId]: entry,
        },
      };
    }),

  setLayout: (layout) => set({ panelCount: layout.panelCount, panels: layout.panels }),

  applyPresenterLayout: (layout) =>
    set((state) => {
      const nextPresenterPanels = layout.panels.map((p) => ({ ...p }));
      const lead = nextPresenterPanels[0];
      const nextDocId = lead?.docId ?? state.presenterDocId;
      const nextPage = lead?.page ?? state.presenterPage;
      if (!state.followPresenter) {
        return {
          presenterPanelCount: layout.panelCount,
          presenterPanels: nextPresenterPanels,
          presenterDocId: nextDocId,
          presenterPage: nextPage,
        };
      }
      const isCreatorRole = state.me?.role === 'creator';
      const followerLead: PanelConfig = {
        ...(lead ?? { panelId: 'p1', docId: nextDocId, page: nextPage, videoTime: 0, isPlaying: false }),
        panelId: 'p1',
        docId: nextDocId,
        page: nextPage,
      };
      // Hybrid Coupled Multi-Viewport: update ONLY Grid 1 (p1) for followers; NEVER destroy their personal Grids 2-4!
      const followerPanels =
        state.panels.length > 0
          ? state.panels.map((p, i) => (i === 0 ? followerLead : p))
          : [followerLead];
      return {
        presenterPanelCount: layout.panelCount,
        presenterPanels: nextPresenterPanels,
        presenterDocId: nextDocId,
        presenterPage: nextPage,
        panelCount: isCreatorRole ? layout.panelCount : Math.max(1, state.panelCount),
        panels: isCreatorRole ? nextPresenterPanels.map((p) => ({ ...p })) : followerPanels,
        activeDocId: nextDocId,
        activePage: nextPage,
      };
    }),

  applyPresenterNavigate: (docId, page) =>
    set((state) => {
      const nextPresenterPanels = state.presenterPanels.map((p, i) =>
        i === 0 ? { ...p, docId, page } : p
      );
      if (!state.followPresenter) {
        return {
          presenterDocId: docId,
          presenterPage: page,
          presenterPanels: nextPresenterPanels,
        };
      }
      return {
        presenterDocId: docId,
        presenterPage: page,
        presenterPanels: nextPresenterPanels,
        activeDocId: docId,
        activePage: page,
        panels: state.panels.map((p, i) => (i === 0 ? { ...p, docId, page } : p)),
      };
    }),

  setPresenterScroll: (panelId, scroll) =>
    set((state) => ({
      presenterScrolls: { ...state.presenterScrolls, [panelId]: scroll },
    })),

  addQuestion: (q) =>
    set((state) => ({
      questions: state.questions.some((x) => x.id === q.id) ? state.questions : [...state.questions, q],
    })),

  addReply: (r) =>
    set((state) => ({
      replies: state.replies.some((x) => x.id === r.id) ? state.replies : [...state.replies, r],
    })),

  updateQuestionSupport: (questionId, count) =>
    set((state) => ({
      questions: state.questions.map((q) =>
        q.id === questionId ? { ...q, supporter_count: count } : q
      ),
    })),

  updateQuestionResolution: (questionId, status) =>
    set((state) => ({
      questions: state.questions.map((q) =>
        q.id === questionId ? { ...q, resolution_status: status } : q
      ),
    })),

  resetRoomState: () =>
    set({
      tool: 'pen',
      color: '#18181B',
      strokeSize: 4,
      fontSize: 18,
      boardTheme: 'paper',
      boardTemplate: 'blank',
      connectionState: 'connecting',
      followPresenter: true,
      draftMode: false,
      activeDocId: 'wb-default',
      activePage: 1,
      panelCount: 1,
      panels: [{ panelId: 'p1', docId: 'wb-default', page: 1, videoTime: 0, isPlaying: false }],
      presenterDocId: 'wb-default',
      presenterPage: 1,
      presenterPanelCount: 1,
      presenterPanels: [{ panelId: 'p1', docId: 'wb-default', page: 1, videoTime: 0, isPlaying: false }],
      presenterScrolls: {},
      me: null,
      participants: [],
      documents: [],
      docEdits: {},
      stagedDocEdits: {},
      docCollab: {},
      linePresence: {},
      operations: [],
      stagedOps: [],
      stagedRedoOps: [],
      liveDraws: {},
      questions: [],
      replies: [],
      bannerNotice: null,
    }),
}));
