import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowUpRight,
  Bell,
  BellOff,
  CheckCircle2,
  ChevronDown,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileText,
  Hand,
  Headphones,
  HelpCircle,
  Highlighter,
  Image as ImageIcon,
  KeyRound,
  LayoutGrid,
  Lock,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  Moon,
  MoreHorizontal,
  MousePointer2,
  PenTool,
  Play,
  Plus,
  Radio,
  Redo2,
  Send,
  Sparkles,
  Square,
  StickyNote,
  Sun,
  ThumbsUp,
  Timer,
  Type,
  Undo2,
  Upload,
  Users,
  Video as VideoIcon,
  X,
} from 'lucide-react';
import { ROOM_LIMITS, type PanelConfig } from '@studytogether/shared';
import AttachmentPreview from '../components/AttachmentPreview';
import { BrandLogo } from '../components/BrandLogo';
import CommentsPanel from '../components/CommentsPanel';
import ConceptPollPanel, { type ConceptPollItem } from '../components/ConceptPollPanel';
import CreatorInviteCard from '../components/CreatorInviteCard';
import type { VoiceTargetMode } from '@studytogether/shared';
import FocusPomodoroBar, { formatTimerClock, type SyncedTimerState } from '../components/FocusPomodoroBar';
import NotificationToasts, {
  playNotificationChime,
  type RoomToast,
  type SoundEffectKind,
} from '../components/NotificationToasts';
import PanelGrid from '../components/PanelGrid';
import RichMathText from '../components/RichMathText';
import VoiceControlBar from '../components/VoiceControlBar';
import {
  SelectiveVoiceEngine,
  type VoiceEngineHandle,
  type VoicePeerSnapshot,
} from '../engine/voice-engine';
import { focusAudio, type FocusNoiseKind } from '../lib/focus-audio';
import { rememberLocalMediaBlob } from '../lib/local-media-cache';
import { saveRecentRoom } from '../lib/recent-rooms';
import type { RemoteCursorState } from '../engine/CursorOverlay';
import {
  clearEphemeralLiveDraw,
  resetEphemeralPresence,
  upsertEphemeralCursor,
  upsertEphemeralDocEdit,
  upsertEphemeralLineFocus,
  upsertEphemeralLiveDraw,
  upsertEphemeralScroll,
} from '../engine/live-presence';
import { recordClockSyncPong } from '../engine/clock-sync';
import { createScreenShareWithMixedAudio, SessionRecorder } from '../engine/recorder';
import ScreenShareSurface, { type PushedRecordingChunk } from '../engine/ScreenShareSurface';
import type { LiveKitScreenTracks } from '../engine/livekit-screen-share';
import AnnotationCanvas from '../engine/AnnotationCanvas';
import UniversalFileSurface from '../engine/UniversalFileSurface';
import VideoSurface from '../engine/VideoSurface';
import { useSmoothScrollSync } from '../hooks/useSmoothScrollSync';
import {
  deletePrivateFile,
  deletePrivateNote,
  enqueuePendingDraft,
  getPendingDrafts,
  getPrivateFilesForRoom,
  getPrivateNotesForRoom,
  removePendingDraft,
  savePrivateFile,
  savePrivateNote,
  type PrivateFileRecord,
  type PrivateNoteRecord,
} from '../lib/offline-db';
import { useRoomStore } from '../store/useRoomStore';

export default function RoomPage() {
  const { roomId = '' } = useParams();
  const navigate = useNavigate();
  const wsRef = useRef<WebSocket | null>(null);
  const mainScrollRef = useRef<HTMLElement>(null);

  const store = useRoomStore();
  const [drawerTab, setDrawerTab] = useState<'qa' | 'participants' | 'notes' | null>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 768 ? 'qa' : null
  );
  const drawerTabRef = useRef(drawerTab);
  drawerTabRef.current = drawerTab;
  const [toasts, setToasts] = useState<RoomToast[]>([]);
  const [unreadQaCount, setUnreadQaCount] = useState(0);
  const [notifMuted, setNotifMuted] = useState(false);
  const notifMutedRef = useRef(notifMuted);
  notifMutedRef.current = notifMuted;
  const myQuestionTempIdsRef = useRef<Set<string>>(new Set());
  const prevVoicePeerIdsRef = useRef<Set<string>>(new Set());
  const prevSlowDownCountRef = useRef(0);

  const pushToast = useCallback(
    (
      toast: Omit<RoomToast, 'id' | 'createdAt'>,
      chime: 'normal' | 'high' | SoundEffectKind = 'normal'
    ) => {
      const id = crypto.randomUUID();
      setToasts((prev) => [{ ...toast, id, createdAt: Date.now() }, ...prev].slice(0, 3));
      if (!notifMutedRef.current) {
        playNotificationChime(chime);
      }
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 6000);
    },
    []
  );

  // Auto-dismiss transient banner notices (keeps active upload % progress visible until finished)
  useEffect(() => {
    const notice = store.bannerNotice;
    if (!notice || /^Uploading .+ \(\d+%\)\.\.\.$/.test(notice)) return;
    const t = window.setTimeout(() => {
      if (useRoomStore.getState().bannerNotice === notice) {
        useRoomStore.getState().setBannerNotice(null);
      }
    }, 4500);
    return () => window.clearTimeout(t);
  }, [store.bannerNotice]);

  useEffect(() => {
    if (drawerTab === 'qa') {
      setUnreadQaCount(0);
    }
  }, [drawerTab]);
  const [qaFilter, setQaFilter] = useState<'unanswered' | 'supported' | 'mine'>('unanswered');
  const [questionBody, setQuestionBody] = useState('');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [pendingPin, setPendingPin] = useState<{ x: number; y: number } | null>(null);
  const [pendingAttachmentKey, setPendingAttachmentKey] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [replyAttachmentKey, setReplyAttachmentKey] = useState<string | null>(null);
  const [myNoteText, setMyNoteText] = useState('');
  const [privateNotesMap, setPrivateNotesMap] = useState<Record<string, string>>({});
  const [privateNoteRecords, setPrivateNoteRecords] = useState<PrivateNoteRecord[]>([]);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteLinkedDocIds, setNoteLinkedDocIds] = useState<string[]>([]);
  const [noteStatus, setNoteStatus] = useState<'Saved on this device' | 'Saving...'>('Saved on this device');
  const [polls, setPolls] = useState<ConceptPollItem[]>([]);
  const [privateFiles, setPrivateFiles] = useState<PrivateFileRecord[]>([]);
  const [openPrivateFile, setOpenPrivateFile] = useState<{
    file: PrivateFileRecord;
    objectUrl: string;
  } | null>(null);
  const openPrivateFileRef = useRef(openPrivateFile);
  openPrivateFileRef.current = openPrivateFile;
  const [remoteCursors, setRemoteCursors] = useState<Record<string, RemoteCursorState>>({});
  const [editRequest, setEditRequest] = useState<{ participantId: string; displayName: string } | null>(null);
  const [templateRequest, setTemplateRequest] = useState<{
    requesterId: string;
    requesterName: string;
    template: 'blank' | 'dot' | 'grid' | 'ruled' | 'cornell';
  } | null>(null);
  const [deleteDocRequest, setDeleteDocRequest] = useState<{
    docId: string;
    docTitle: string;
    requesterId: string;
    requesterName: string;
  } | null>(null);
  const [speakingQueue, setSpeakingQueue] = useState<Array<{ participantId: string; displayName: string; skipped: boolean }>>([]);
  const [autoAdmit, setAutoAdmit] = useState(false);
  const [lowDataMode, setLowDataMode] = useState(false);
  const [confusionHeatmap, setConfusionHeatmap] = useState<Record<string, number>>({});
  const [liveCaption, setLiveCaption] = useState<string | null>(null);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [showCaptions, setShowCaptions] = useState(true);
  const speechRef = useRef<any>(null);
  const [flagCounts, setFlagCounts] = useState<Record<string, number>>({});
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [showHostMenu, setShowHostMenu] = useState(false);
  const [showTimerMenu, setShowTimerMenu] = useState(false);
  const [showInviteMenu, setShowInviteMenu] = useState(false);
  const [showStyleMenu, setShowStyleMenu] = useState(false);
  const [showDraftPushModal, setShowDraftPushModal] = useState(false);
  const [switchToLiveAfterModal, setSwitchToLiveAfterModal] = useState(false);
  const [roomTitle, setRoomTitle] = useState('');
  const [roomPasscode, setRoomPasscode] = useState('');
  const [focusNoise, setFocusNoise] = useState<FocusNoiseKind>('off');
  const [timerState, setTimerState] = useState<SyncedTimerState>({
    mode: 'focus',
    running: false,
    remainingSec: 25 * 60,
    durationSec: 25 * 60,
    updatedAt: Date.now(),
  });
  const [displayRemainingSec, setDisplayRemainingSec] = useState(25 * 60);
  const timerDoneChimeRef = useRef(false);
  const [focusedPanelId, setFocusedPanelId] = useState<string | null>(null);
  const supportsScreenShare =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices);
  const isIosNonStandalone =
    typeof window !== 'undefined' &&
    /iphone|ipad|ipod/i.test(window.navigator.userAgent) &&
    !window.matchMedia('(display-mode: standalone)').matches;
  const [pendingVideoTs, setPendingVideoTs] = useState<number | null>(null);
  const [videoSyncMap, setVideoSyncMap] = useState<
    Record<
      string,
      {
        isPlaying: boolean;
        currentTime: number;
        playbackRate?: number;
        updatedAt?: number;
        serverTime?: number;
      }
    >
  >({});
  const [videoSeekRequest, setVideoSeekRequest] = useState<{
    docId: string;
    time: number;
    nonce: number;
  } | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  screenStreamRef.current = screenStream;
  const sendOfferToViewerRef = useRef<(viewerId: string, stream: MediaStream) => Promise<void>>(
    async () => {}
  );
  const [isScreenShareActive, setIsScreenShareActive] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [slowDownCount, setSlowDownCount] = useState(0);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const screenPendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const [voiceJoined, setVoiceJoined] = useState(false);
  const [voiceJoining, setVoiceJoining] = useState(false);
  const [micMuted, setMicMuted] = useState(true);
  const [voiceSpeaking, setVoiceSpeaking] = useState(false);
  const [voiceMicLevel, setVoiceMicLevel] = useState(0);
  const [voicePttMode, setVoicePttMode] = useState(false);
  const [voiceTargetMode, setVoiceTargetMode] = useState<VoiceTargetMode>('all');
  const [voiceTargetIds, setVoiceTargetIds] = useState<string[]>([]);
  const voiceStateRef = useRef({
    targetMode: voiceTargetMode,
    targetIds: voiceTargetIds,
    isMuted: micMuted,
  });
  voiceStateRef.current = {
    targetMode: voiceTargetMode,
    targetIds: voiceTargetIds,
    isMuted: micMuted,
  };
  const [voicePeers, setVoicePeers] = useState<VoicePeerSnapshot[]>([]);
  const [voiceAllowStudentsAll, setVoiceAllowStudentsAll] = useState(true);
  const [voiceSpatial, setVoiceSpatial] = useState(false);
  const [voiceDucking, setVoiceDucking] = useState(false);
  const [voiceAiAnc, setVoiceAiAnc] = useState(false);
  const [voiceRecordingAudio, setVoiceRecordingAudio] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceAutoplayBlocked, setVoiceAutoplayBlocked] = useState(false);
  const [voiceMicAvailable, setVoiceMicAvailable] = useState(true);
  const [livekitScreenTracks, setLivekitScreenTracks] = useState<LiveKitScreenTracks | null>(null);
  const [remoteScreenTracksMap, setRemoteScreenTracksMap] = useState<
    Record<string, LiveKitScreenTracks>
  >({});
  const [activeScreenShares, setActiveScreenShares] = useState<
    Array<{
      participantId: string;
      displayName: string;
      role: string;
      transport: 'livekit' | 'p2p';
      startChunkIndex: number;
      startedAt: number;
    }>
  >([]);
  const [approvedScreenSharers, setApprovedScreenSharers] = useState<string[]>([]);
  const [screenShareRequest, setScreenShareRequest] = useState<{
    participantId: string;
    displayName: string;
  } | null>(null);
  const [roomExpiryWarning, setRoomExpiryWarning] = useState<{ autoEndAt: number } | null>(null);
  const [zenMode, setZenMode] = useState(false);
  const [livekitScreenAudioBlocked, setLivekitScreenAudioBlocked] = useState(false);
  const [livekitScreenStatus, setLivekitScreenStatus] = useState<string | null>(null);
  const [screenTransportMode, setScreenTransportMode] = useState<'idle' | 'livekit' | 'p2p'>('idle');
  const [presenterScreenTransport, setPresenterScreenTransport] = useState<'livekit' | 'p2p' | null>(null);
  const [screenShareStartChunkIndex, setScreenShareStartChunkIndex] = useState<number>(0);
  const [pushedChunksByPresenter, setPushedChunksByPresenter] = useState<
    Record<string, PushedRecordingChunk[]>
  >({});
  const prevP1DocBeforeScreenRef = useRef<{ docId: string; page: number } | null>(null);
  const usingLiveKitScreenRef = useRef(false);
  const [confirmLeaveKind, setConfirmLeaveKind] = useState<'leave' | 'end' | null>(null);
  const leavingIntentionallyRef = useRef(false);
  const [fileActivity, setFileActivity] = useState<
    Array<{
      participantId: string;
      displayName: string;
      role: 'creator' | 'editor' | 'viewer';
      docId: string;
      page: number;
      isEditing: boolean;
      updatedAt: number;
    }>
  >([]);
  const voiceEngineRef = useRef<VoiceEngineHandle | null>(null);
  const screenEngineRef = useRef<
    import('../engine/livekit-screen-share').LiveKitScreenShareEngine | null
  >(null);
  const recorderRef = useRef<SessionRecorder | null>(null);
  const screenCleanupRef = useRef<(() => void) | null>(null);
  const lastSeenSeqRef = useRef<number>(0);
  const wasDisconnectedRef = useRef<boolean>(false);

  const isCreator = store.me?.role === 'creator';
  const canEdit = Boolean(store.me?.can_edit);
  const canIScreenShare = Boolean(
    isCreator || canEdit || (store.me && approvedScreenSharers.includes(store.me.id))
  );
  const isMyScreenSharing = Boolean(
    store.me && activeScreenShares.some((s) => s.participantId === store.me?.id)
  );
  const activeDoc =
    store.documents.find((d) => d.id === store.activeDocId) ??
    store.documents[0] ?? {
      id: 'wb-default',
      kind: 'whiteboard' as const,
      slot_index: 1,
      version: 1,
      title: 'Shared Whiteboard',
      r2_key: null,
      page_count: 1,
      is_active: 1,
    };

  const sendWs = useCallback((payload: unknown) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  }, []);

  useEffect(() => {
    let closedByUser = false;
    let everOpened = false;
    let reconnectTimer: number | undefined;
    useRoomStore.getState().resetRoomState();
    resetEphemeralPresence();
    lastSeenSeqRef.current = 0;
    wasDisconnectedRef.current = false;

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/rooms/${roomId}`);
      wsRef.current = ws;

      ws.onopen = async () => {
        everOpened = true;
        useRoomStore.getState().setConnectionState('saved');
        // Phase 3: 5-pulse NTP clock calibration for +/-15ms synchronized video playback
        for (let i = 0; i < 5; i++) {
          window.setTimeout(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'CLOCK_SYNC_PING', t0: Date.now() }));
            }
          }, i * 180);
        }
        const drafts = await getPendingDrafts(roomId);
        for (const d of drafts) {
          if (d.kind === 'question' && d.id !== undefined) {
            ws.send(d.payloadJson);
            await removePendingDraft(d.id);
          }
        }
      };

      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        const s = useRoomStore.getState();
        switch (msg.type) {
          case 'ROOM_STATE': {
            if (wasDisconnectedRef.current) {
              const prevSeq = lastSeenSeqRef.current;
              const newOps = (msg.state.operations ?? []).filter((o: any) => o.seq > prevSeq).length;
              const newQs = (msg.state.questions ?? []).filter((q: any) => q.seq > prevSeq).length;
              if (newOps > 0 || newQs > 0) {
                s.setBannerNotice(
                  `What you missed while offline: ${newOps} new annotation(s) and ${newQs} new question(s).`
                );
              }
              wasDisconnectedRef.current = false;
            }
            s.hydrateRoomState(msg.state);
            if (msg.state.docEdits && typeof msg.state.docEdits === 'object') {
              for (const [did, ed] of Object.entries(msg.state.docEdits)) {
                if (ed && typeof ed === 'object') {
                  upsertEphemeralDocEdit(did, ed as Record<string, any>, false);
                }
              }
            }
            if (msg.state.presenterScrolls && typeof msg.state.presenterScrolls === 'object') {
              for (const [pid, sc] of Object.entries(msg.state.presenterScrolls)) {
                if (sc && typeof sc === 'object') {
                  upsertEphemeralScroll(pid, sc as any);
                }
              }
            }
            if (typeof msg.state.title === 'string') {
              setRoomTitle(msg.state.title);
            }
            if (typeof msg.state.passcode === 'string') {
              setRoomPasscode(msg.state.passcode);
            }
            setIsScreenShareActive(Boolean(msg.state.screenShare?.active));
            setPresenterScreenTransport(
              msg.state.screenShare?.active
                ? msg.state.screenShare?.transport === 'p2p'
                  ? 'p2p'
                  : 'livekit'
                : null
            );
            if (typeof msg.state.screenShare?.startChunkIndex === 'number') {
              setScreenShareStartChunkIndex(msg.state.screenShare.startChunkIndex);
            }
            if (Array.isArray(msg.state.screenShares)) {
              setActiveScreenShares(msg.state.screenShares);
              setIsScreenShareActive(msg.state.screenShares.length > 0);
            }
            if (Array.isArray(msg.state.approvedScreenSharers)) {
              setApprovedScreenSharers(msg.state.approvedScreenSharers);
            }
            if (msg.state.timer) {
              setTimerState(msg.state.timer);
            }
            if (Array.isArray(msg.state.polls)) {
              setPolls(msg.state.polls);
            }
            if (msg.state.voiceRoom) {
              const vPeers: VoicePeerSnapshot[] = msg.state.voiceRoom.peers ?? [];
              const vAllow = Boolean(msg.state.voiceRoom.allowStudentsAll ?? true);
              prevVoicePeerIdsRef.current = new Set(vPeers.map((p) => p.participantId));
              setVoicePeers(vPeers);
              setVoiceAllowStudentsAll(vAllow);
              if (
                !voiceEngineRef.current &&
                msg.state.me?.id &&
                vPeers.some((p) => p.participantId === msg.state.me.id)
              ) {
                // Purge stale zombie voice entry left behind by a rapid page refresh/reconnect
                ws.send(JSON.stringify({ type: 'VOICE_LEAVE' }));
              } else if (
                voiceEngineRef.current &&
                msg.state.me?.id &&
                !vPeers.some((p) => p.participantId === msg.state.me.id)
              ) {
                // Auto-restore voice presence with CURRENT whisper target & mute state (never stale mount closure!)
                ws.send(
                  JSON.stringify({
                    type: 'VOICE_JOIN',
                    targetMode: voiceStateRef.current.targetMode,
                    targetIds: voiceStateRef.current.targetIds,
                    isMuted: voiceStateRef.current.isMuted,
                  })
                );
              }
              voiceEngineRef.current?.syncRoomState(vPeers, vAllow);
            }
            if (msg.state.lifecycle?.phase === 'warned' && msg.state.lifecycle?.autoEndAt) {
              setRoomExpiryWarning({
                autoEndAt: Number(msg.state.lifecycle.autoEndAt),
              });
            }
            if (Array.isArray(msg.state.fileActivity)) {
              setFileActivity(msg.state.fileActivity);
            }
            if (msg.state.roomId) {
              saveRecentRoom({
                roomId: msg.state.roomId,
                title: msg.state.title || `Room ${msg.state.roomId}`,
                ...(msg.state.passcode ? { passcode: msg.state.passcode } : {}),
                displayName: msg.state.me?.display_name,
                role: msg.state.me?.role,
              });
            }
            if (msg.state.me?.role === 'viewer' && !msg.state.voiceRoom?.allowStudentsAll) {
              setVoiceTargetMode((prev) => (prev === 'all' ? 'staff' : prev));
            }
            const maxOp = (msg.state.operations ?? []).reduce((m: number, o: any) => Math.max(m, o.seq), 0);
            const maxQ = (msg.state.questions ?? []).reduce((m: number, q: any) => Math.max(m, q.seq), 0);
            lastSeenSeqRef.current = Math.max(lastSeenSeqRef.current, maxOp, maxQ);
            break;
          }
          case 'PARTICIPANT_WAITING':
            s.addWaitingParticipant(msg.participant);
            pushToast(
              {
                kind: 'waiting',
                title: `${msg.participant.displayName} wants to join`,
                body: 'Waiting in the lobby for admission.',
                actionTab: 'participants',
              },
              'waiting_knock'
            );
            break;
          case 'PARTICIPANTS_UPDATED':
            s.setParticipants(msg.participants);
            if (
              s.me?.role === 'creator' &&
              screenStreamRef.current &&
              !usingLiveKitScreenRef.current
            ) {
              const activeStream = screenStreamRef.current;
              for (const p of msg.participants ?? []) {
                if (
                  p.status === 'admitted' &&
                  p.id !== s.me.id &&
                  !peersRef.current.has(p.id)
                ) {
                  void sendOfferToViewerRef.current(p.id, activeStream);
                }
              }
            }
            break;
          case 'PERMISSION_CHANGED':
            s.updatePermission(msg.participantId, msg.canEdit);
            if (msg.participantId === s.me?.id && !notifMutedRef.current) {
              playNotificationChime('turn_change');
            }
            break;
          case 'VOICE_ROOM_STATE': {
            const vPeers: VoicePeerSnapshot[] = msg.voiceRoom?.peers ?? [];
            const vAllow = Boolean(msg.voiceRoom?.allowStudentsAll ?? true);
            const prevIds = prevVoicePeerIdsRef.current;
            const newCallers = vPeers.filter(
              (p) => p.participantId !== s.me?.id && !prevIds.has(p.participantId)
            );
            prevVoicePeerIdsRef.current = new Set(vPeers.map((p) => p.participantId));
            setVoicePeers(vPeers);
            setVoiceAllowStudentsAll(vAllow);
            voiceEngineRef.current?.syncRoomState(vPeers, vAllow);
            const myVoice = vPeers.find((p) => p.participantId === s.me?.id);
            if (myVoice) {
              setVoiceTargetMode(myVoice.targetMode);
              setVoiceTargetIds(myVoice.targetIds);
            } else if (newCallers.length > 0 && prevIds.size === 0) {
              // Someone just started a Voice Call while you're not in it yet -> play cinematic call ringtone!
              pushToast(
                {
                  kind: 'info',
                  title: `${newCallers[0].displayName} started Voice Call`,
                  body: 'Live audio room is active.',
                  actionType: 'join_voice',
                  actionLabel: 'Click to join Voice →',
                },
                'voice_call_ring'
              );
            }
            break;
          }
          case 'VOICE_SIGNAL_RELAY': {
            void voiceEngineRef.current?.handleSignal(
              msg.fromParticipantId,
              msg.signalType,
              msg.payload
            );
            break;
          }
          case 'VOICE_FORCE_MUTE': {
            voiceEngineRef.current?.setMuted(true);
            setMicMuted(true);
            setVoiceSpeaking(false);
            s.setBannerNotice(`Your microphone was muted by ${msg.by || 'Creator'}.`);
            break;
          }
          case 'OP_BROADCAST':
            lastSeenSeqRef.current = Math.max(lastSeenSeqRef.current, msg.op.seq ?? 0);
            s.addOperation(msg.op);
            break;
          case 'OP_UNDONE':
            s.markOpUndone(msg.opId);
            break;
          case 'OP_REDONE':
            lastSeenSeqRef.current = Math.max(lastSeenSeqRef.current, msg.op.seq ?? 0);
            s.addOperation(msg.op);
            break;
          case 'OP_MOVED':
            s.updateOperationPayload(msg.opId, msg.payload);
            break;
          case 'CURSOR_BROADCAST':
            upsertEphemeralCursor({
              participantId: msg.participantId,
              displayName: msg.displayName,
              docId: msg.docId,
              page: msg.page,
              x: msg.x,
              y: msg.y,
              isLaser: Boolean(msg.isLaser),
              updatedAt: Date.now(),
            });
            break;
          case 'LIVE_DRAW_BROADCAST':
            if (msg.kind === 'clear') {
              clearEphemeralLiveDraw(msg.participantId);
            } else {
              upsertEphemeralLiveDraw({
                participantId: msg.participantId,
                docId: msg.docId,
                docVersion: msg.docVersion,
                page: msg.page,
                kind: msg.kind,
                payload: msg.payload,
                updatedAt: Date.now(),
              });
            }
            break;
          case 'DOCUMENT_ADDED': {
            const newDoc = {
              ...msg.document,
              slot_index: msg.document.slotIndex,
              r2_key: msg.document.r2Key,
              page_count: msg.document.pageCount,
            };
            s.addDocument(newDoc);
            const isSource = msg.actorId && msg.actorId === s.me?.id;
            // Only auto-focus if the uploader is me, OR if the creator uploaded and I'm following.
            // Never hijack the creator's view when an editor drops a new file!
            if (isSource) {
              s.setActiveView(newDoc.id, 1);
              if (s.me?.role === 'creator') {
                s.applyPresenterNavigate(newDoc.id, 1);
              }
            } else if (msg.actorRole === 'creator') {
              s.applyPresenterNavigate(newDoc.id, 1);
            }
            if (!isSource) {
              pushToast(
                {
                  kind: 'info',
                  title: `${msg.actorName || 'Member'} added ${newDoc.title}`,
                  body: 'Available now in Class Materials.',
                  actionDocId: newDoc.id,
                  actionPage: 1,
                  actionLabel: `Click to open ${newDoc.title} →`,
                },
                'file_added'
              );
            }
            break;
          }
          case 'DOCUMENT_DELETED': {
            s.removeDocument(msg.docId);
            setDeleteDocRequest((prev) => (prev?.docId === msg.docId ? null : prev));
            pushToast(
              {
                kind: 'info',
                title: `${msg.docTitle || 'File'} deleted by ${msg.actorName || 'Member'}`,
                body: 'Removed from Class Materials.',
              },
              'file_removed'
            );
            break;
          }
          case 'DELETE_DOC_REQUESTED': {
            setDeleteDocRequest({
              docId: msg.docId,
              docTitle: msg.docTitle || 'file',
              requesterId: msg.requesterId,
              requesterName: msg.requesterName || 'Editor',
            });
            pushToast(
              {
                kind: 'waiting',
                title: `${msg.requesterName || 'Editor'} requested to delete ${msg.docTitle || 'file'}`,
                body: 'Approve or decline in the top bar.',
              },
              'waiting_knock'
            );
            break;
          }
          case 'DELETE_DOC_REQUEST_SENT': {
            pushToast(
              {
                kind: 'info',
                title: 'Deletion request sent',
                body: `Waiting for creator approval to delete "${msg.docTitle || 'file'}".`,
              },
              'comment_new'
            );
            break;
          }
          case 'DELETE_DOC_DECLINED': {
            pushToast(
              {
                kind: 'info',
                title: 'Deletion request declined',
                body: `Creator kept "${msg.docTitle || 'file'}" in the room.`,
              },
              'comment_new'
            );
            break;
          }
          case 'DOC_CONTENT_UPDATED': {
            // Route straight through per-doc ephemeral bus (0 RoomPage re-renders while typing!)
            upsertEphemeralDocEdit(msg.docId, msg.edit, false);
            break;
          }
          case 'DOC_COLLAB_UPDATED': {
            const prevCollab = s.docCollab[msg.docId];
            s.setDocCollab(msg.docId, msg.collab);
            if (
              msg.collab?.holderId &&
              msg.collab.holderId !== prevCollab?.holderId &&
              !notifMutedRef.current
            ) {
              playNotificationChime('turn_change');
            }
            break;
          }
          case 'LINE_FOCUS_BROADCAST': {
            // Route straight through per-doc ephemeral bus (0 RoomPage re-renders on line moves!)
            upsertEphemeralLineFocus({
              participantId: msg.participantId,
              displayName: msg.displayName,
              role: msg.role ?? 'editor',
              docId: msg.docId,
              line: msg.line,
              updatedAt: Date.now(),
            });
            break;
          }
          case 'PRESENTER_NAVIGATED':
            s.applyPresenterNavigate(msg.presenter.docId, msg.presenter.page);
            break;
          case 'PRESENTER_SCROLLED': {
            const prevScroll = s.presenterScrolls[msg.panelId];
            const nextZoom =
              typeof msg.zoom === 'number'
                ? msg.zoom
                : prevScroll?.docId === msg.docId
                ? prevScroll?.zoom
                : undefined;
            // Push straight into zero-React-render 120-240fps scroll bus!
            upsertEphemeralScroll(msg.panelId, {
              docId: msg.docId,
              scrollRatioY: msg.scrollRatioY,
              scrollRatioX: msg.scrollRatioX,
              zoom: nextZoom,
              updatedAt: Date.now(),
            });
            // Only touch Zustand (React state) when zoom actually changes, NEVER on continuous scroll frames!
            if (
              typeof msg.zoom === 'number' &&
              (prevScroll?.docId !== msg.docId || prevScroll?.zoom !== msg.zoom)
            ) {
              s.setPresenterScroll(msg.panelId, {
                docId: msg.docId,
                scrollRatioY: msg.scrollRatioY,
                scrollRatioX: msg.scrollRatioX,
                zoom: msg.zoom,
                updatedAt: Date.now(),
              });
            }
            break;
          }
          case 'LAYOUT_UPDATED':
            s.applyPresenterLayout(msg.layout);
            break;
          case 'BOARD_TEMPLATE_UPDATED':
            s.setBoardTemplate(msg.template);
            break;
          case 'BOARD_TEMPLATE_REQUESTED':
            setTemplateRequest({
              requesterId: msg.requesterId,
              requesterName: msg.requesterName,
              template: msg.template,
            });
            pushToast(
              {
                kind: 'waiting',
                title: `${msg.requesterName} requested board style`,
                body: `Wants to switch the shared board to "${msg.template}".`,
              },
              'high'
            );
            break;
          case 'BOARD_TEMPLATE_PENDING':
            pushToast(
              {
                kind: 'info',
                title: 'Board style request sent',
                body: `Waiting for creator to approve "${msg.template}" layout.`,
              },
              'normal'
            );
            break;
          case 'BOARD_TEMPLATE_DECLINED':
            pushToast(
              {
                kind: 'info',
                title: 'Board style request declined',
                body: `Creator kept the current board style.`,
              },
              'normal'
            );
            break;
          case 'CLOCK_SYNC_PONG':
            if (typeof msg.t0 === 'number' && typeof msg.serverTime === 'number') {
              recordClockSyncPong(msg.t0, msg.serverTime);
            }
            break;
          case 'VIDEO_SYNCED':
            setVideoSyncMap((prev) => ({
              ...prev,
              [msg.docId]: {
                isPlaying: msg.isPlaying,
                currentTime: msg.currentTime,
                playbackRate: typeof msg.playbackRate === 'number' ? msg.playbackRate : 1,
                updatedAt: Date.now(),
                serverTime: typeof msg.serverTime === 'number' ? msg.serverTime : undefined,
              },
            }));
            break;
          case 'ROOM_EXPIRY_WARNING': {
            const autoEndAt =
              typeof msg.autoEndAt === 'number' ? msg.autoEndAt : Date.now() + 10 * 60 * 1000;
            setRoomExpiryWarning({ autoEndAt });
            pushToast(
              {
                kind: 'waiting',
                title: 'Class reaching 3-hour limit',
                body:
                  s.me?.role === 'creator'
                    ? 'Click "Extend +1 hr" to keep going, or the class will auto-end in 10 minutes (with a 20-min download window).'
                    : 'This class will auto-end in ~10 minutes unless the Creator extends it. You will have 20 minutes to download files.',
              },
              'high'
            );
            break;
          }
          case 'ROOM_EXTENDED': {
            setRoomExpiryWarning(null);
            s.setBannerNotice('Creator extended this classroom by +1 hour.');
            break;
          }
          case 'SCREEN_SHARE_UPDATED': {
            const nextShares = Array.isArray(msg.shares) ? msg.shares : [];
            setActiveScreenShares(nextShares);
            setIsScreenShareActive(nextShares.length > 0 || Boolean(msg.active));
            setPresenterScreenTransport(
              nextShares.length > 0 || msg.active
                ? msg.transport === 'p2p'
                  ? 'p2p'
                  : 'livekit'
                : null
            );
            if (typeof msg.startChunkIndex === 'number') {
              setScreenShareStartChunkIndex(msg.startChunkIndex);
            }
            if (msg.actorActive && msg.actorId && msg.actorId !== s.me?.id) {
              const shareDocId = `__screen_share__:${msg.actorId}`;
              pushToast(
                {
                  kind: 'info',
                  title: `${msg.actorName || 'Member'} started Screen Share`,
                  body: 'Open in any grid (1–4) to watch simultaneously.',
                  actionDocId: shareDocId,
                  actionPage: 1,
                  actionLabel: `Watch ${msg.actorName || 'Screen'} →`,
                },
                'normal'
              );
            }
            if (nextShares.length === 0 && !msg.active) {
              setScreenStream(null);
              peersRef.current.forEach((pc) => pc.close());
              peersRef.current.clear();
            }
            break;
          }
          case 'SCREEN_SHARE_REQUESTED': {
            setScreenShareRequest({
              participantId: msg.participantId,
              displayName: msg.displayName || 'Student',
            });
            pushToast(
              {
                kind: 'waiting',
                title: `${msg.displayName || 'Student'} wants to share their screen`,
                body: 'Approve or decline in the top bar.',
              },
              'waiting_knock'
            );
            break;
          }
          case 'SCREEN_SHARE_PERMISSIONS_UPDATED': {
            const list = Array.isArray(msg.approvedScreenSharers) ? msg.approvedScreenSharers : [];
            setApprovedScreenSharers(list);
            if (msg.targetParticipantId === s.me?.id) {
              s.setBannerNotice(
                msg.approved
                  ? 'Creator approved your Screen Share! Click "Screen Share" to start.'
                  : 'Creator declined your Screen Share request.'
              );
              if (msg.approved && !notifMutedRef.current) {
                playNotificationChime('turn_change');
              }
            }
            break;
          }
          case 'RECORDING_CHUNK_ADDED':
            if (msg.chunk && typeof msg.chunk.chunk_index === 'number' && msg.chunk.r2_key) {
              const key = msg.chunk.presenter_id || '__default__';
              setPushedChunksByPresenter((prev) => ({
                ...prev,
                [key]: [...(prev[key] ?? []), msg.chunk],
              }));
            }
            break;
          case 'RTC_SIGNALED': {
            void handleRtcSignal(msg.fromParticipantId, msg.signalType, msg.payload);
            break;
          }
          case 'QUESTION_ADDED': {
            lastSeenSeqRef.current = Math.max(lastSeenSeqRef.current, msg.question.seq ?? 0);
            const isMineByTemp = Boolean(
              msg.clientTempId && myQuestionTempIdsRef.current.has(msg.clientTempId)
            );
            if (isMineByTemp && msg.clientTempId) {
              myQuestionTempIdsRef.current.delete(msg.clientTempId);
            }
            const isMine =
              isMineByTemp ||
              Boolean(s.me?.id && msg.question.author_id && msg.question.author_id === s.me.id);
            s.addQuestion({ ...msg.question, isMine });
            if (!isMine) {
              if (drawerTabRef.current !== 'qa') {
                setUnreadQaCount((c) => c + 1);
              }
              const asker = msg.question.is_anonymous
                ? 'Anonymous student'
                : msg.question.author_display || 'A member';
              const myName = s.me?.display_name?.trim().toLowerCase();
              const taggedMe = Boolean(
                myName && msg.question.body?.toLowerCase().includes(`@${myName}`)
              );
              pushToast(
                {
                  kind: 'question',
                  title: taggedMe ? `${asker} tagged you in Comments` : `New comment from ${asker}`,
                  body: msg.question.body,
                  actionTab: 'qa',
                },
                taggedMe || s.me?.role === 'creator' ? 'high' : 'normal'
              );
            }
            break;
          }
          case 'QUESTION_REPLIED': {
            s.addReply(msg.reply);
            const isMyReply = Boolean(
              s.me?.id && msg.reply.author_id && msg.reply.author_id === s.me.id
            );
            if (!isMyReply) {
              if (drawerTabRef.current !== 'qa') {
                setUnreadQaCount((c) => c + 1);
              }
              const parentQ = s.questions.find((q) => q.id === msg.reply.question_id);
              const parentR = msg.reply.parent_reply_id
                ? s.replies.find((r) => r.id === msg.reply.parent_reply_id)
                : undefined;
              const replier = msg.reply.is_anonymous
                ? 'Anonymous'
                : msg.reply.author_display || 'A member';
              const myName = s.me?.display_name?.trim().toLowerCase();
              const taggedMe = Boolean(
                myName && msg.reply.body?.toLowerCase().includes(`@${myName}`)
              );
              const repliedToMyReply = Boolean(
                s.me?.id && parentR?.author_id && parentR.author_id === s.me.id
              );
              if (taggedMe || repliedToMyReply || parentQ?.isMine) {
                pushToast(
                  {
                    kind: 'reply',
                    title: taggedMe
                      ? `${replier} tagged you in a reply`
                      : repliedToMyReply
                      ? `${replier} replied to your comment`
                      : `${replier} replied to your thread`,
                    body: msg.reply.body,
                    actionTab: 'qa',
                  },
                  'high'
                );
                break;
              }
              if (false) {
                pushToast(
                  {
                    kind: 'reply_mine',
                    title: `${replier} answered your question`,
                    body: msg.reply.body,
                    actionTab: 'qa',
                  },
                  'high'
                );
              } else {
                pushToast(
                  {
                    kind: 'reply',
                    title: `${replier} replied in Q&A`,
                    body: msg.reply.body,
                    actionTab: 'qa',
                  },
                  'normal'
                );
              }
            }
            break;
          }
          case 'QUESTION_SUPPORTED':
            s.updateQuestionSupport(msg.questionId, msg.supporterCount);
            break;
          case 'QUESTION_RESOLVED':
            s.updateQuestionResolution(msg.questionId, msg.status);
            break;
          case 'ERROR_PERMISSION_REVOKED':
            s.markOpUndone(msg.opId);
            s.setBannerNotice(msg.message);
            void enqueuePendingDraft({
              roomId,
              kind: 'revoked_op',
              payloadJson: JSON.stringify({ opId: msg.opId }),
              createdAt: Date.now(),
            });
            break;
          case 'SLOW_DOWN_COUNT':
            if (msg.count > prevSlowDownCountRef.current && !notifMutedRef.current) {
              playNotificationChime('need_more_time');
            }
            prevSlowDownCountRef.current = msg.count;
            setSlowDownCount(msg.count);
            break;
          case 'EDIT_REQUESTED':
            setEditRequest({ participantId: msg.participantId, displayName: msg.displayName });
            if (!notifMutedRef.current) {
              playNotificationChime('waiting_knock');
            }
            break;
          case 'SPEAKING_QUEUE_UPDATED':
            setSpeakingQueue(msg.queue);
            break;
          case 'QUESTION_FLAGGED':
            setFlagCounts((prev) => ({ ...prev, [msg.questionId]: msg.flagCount }));
            break;
          case 'AUTO_ADMIT_UPDATED':
            setAutoAdmit(Boolean(msg.enabled));
            break;
          case 'CONFUSION_HEATMAP_UPDATED':
            setConfusionHeatmap(msg.heatmap ?? {});
            break;
          case 'CAPTION_BROADCAST':
            setLiveCaption(msg.caption?.text ?? null);
            break;
          case 'TIMER_UPDATED':
            if (msg.timer) {
              timerDoneChimeRef.current = false;
              setTimerState(msg.timer);
            }
            break;
          case 'POLLS_UPDATED':
            if (Array.isArray(msg.polls)) {
              setPolls(msg.polls);
              if (msg.event === 'created' && msg.polls[0]) {
                if (drawerTabRef.current !== 'qa') setUnreadQaCount((c) => c + 1);
                pushToast(
                  {
                    kind: 'question',
                    title: 'New Room Poll',
                    body: msg.polls[0].question,
                    actionTab: 'qa',
                    actionLabel: 'Click to view & vote in Poll →',
                  },
                  'poll_launch'
                );
              }
            }
            break;
          case 'BANNER_NOTICE':
          case 'ERROR':
            if (msg.message) s.setBannerNotice(msg.message);
            break;
          case 'WAITING_ROOM':
          case 'ADMISSION_DECLINED':
            closedByUser = true;
            navigate(`/join/${roomId}`, { replace: true });
            break;
          case 'REMOVED_FROM_ROOM':
            closedByUser = true;
            s.setBannerNotice(`Removed from classroom: ${msg.reason}. Your download snapshot is ready.`);
            navigate(`/export/${roomId}`);
            break;
          case 'LEFT_SNAPSHOT_READY':
          case 'FILE_ACTIVITY_UPDATED':
            if (Array.isArray(msg.fileActivity)) {
              setFileActivity(msg.fileActivity);
            }
            break;
          case 'ROOM_ENDED':
            closedByUser = true;
            navigate(`/export/${roomId}`);
            break;
        }
      };

      ws.onclose = () => {
        if (closedByUser) return;
        if (!everOpened) {
          void fetch(`/api/rooms/${roomId}/status`, { credentials: 'include' })
            .then(async (res) => {
              if (closedByUser) return;
              if (res.status === 401 || res.status === 403 || res.status === 404) {
                closedByUser = true;
                navigate(`/join/${roomId}`, { replace: true });
                return;
              }
              if (res.ok) {
                const info = (await res.json()) as { status?: string };
                if (info.status === 'waiting' || info.status === 'declined') {
                  closedByUser = true;
                  navigate(`/join/${roomId}`, { replace: true });
                  return;
                }
                if (info.status === 'removed') {
                  closedByUser = true;
                  navigate(`/export/${roomId}`, { replace: true });
                  return;
                }
              }
              wasDisconnectedRef.current = true;
              useRoomStore.getState().setConnectionState('reconnecting');
              reconnectTimer = window.setTimeout(connect, 1500);
            })
            .catch(() => {
              if (!closedByUser) {
                wasDisconnectedRef.current = true;
                useRoomStore.getState().setConnectionState('reconnecting');
                reconnectTimer = window.setTimeout(connect, 1500);
              }
            });
          return;
        }
        wasDisconnectedRef.current = true;
        useRoomStore.getState().setConnectionState('reconnecting');
        reconnectTimer = window.setTimeout(connect, 1500);
      };
    };

    connect();
    void getPrivateFilesForRoom(roomId).then(setPrivateFiles);
    void getPrivateNotesForRoom(roomId).then((notes) => {
      const map: Record<string, string> = {};
      for (const n of notes) {
        map[n.id] = n.text;
      }
      setPrivateNotesMap(map);
      setPrivateNoteRecords(notes.sort((a, b) => b.updatedAt - a.updatedAt));
    });
    void navigator.storage?.persist?.().catch(() => {});
    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      resetEphemeralPresence();
    };
  }, [roomId, navigate]);

  // Local smooth 1s countdown derived from synced Pomodoro timestamp
  useEffect(() => {
    const computeRemaining = () => {
      if (!timerState.running) return timerState.remainingSec;
      const elapsed = Math.floor((Date.now() - timerState.updatedAt) / 1000);
      return Math.max(0, timerState.remainingSec - elapsed);
    };
    setDisplayRemainingSec(computeRemaining());
    if (!timerState.running) return;
    const id = window.setInterval(() => {
      const rem = computeRemaining();
      setDisplayRemainingSec(rem);
      if (rem === 0 && !timerDoneChimeRef.current) {
        timerDoneChimeRef.current = true;
        if (!notifMutedRef.current) playNotificationChime('timer_complete');
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [timerState]);

  // Clean up media streams, recorder, SpeechRecognition, peer connections, focus audio, and private object URLs on unmount
  useEffect(() => {
    return () => {
      focusAudio.stop();
      if (openPrivateFileRef.current) {
        URL.revokeObjectURL(openPrivateFileRef.current.objectUrl);
      }
      recorderRef.current?.stop();
      if (speechRef.current) {
        const rec = speechRef.current;
        speechRef.current = null;
        try {
          rec.stop();
        } catch {
          // ignore
        }
      }
      screenCleanupRef.current?.();
      screenCleanupRef.current = null;
      peersRef.current.forEach((pc) => pc.close());
      peersRef.current.clear();
    };
  }, []);

  // Whiteboard Pro keyboard shortcuts (Ctrl+S Private Draft Push, V/P/H/A/R/T/E/L, Ctrl+Z/Y)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const s = useRoomStore.getState();

      // Ctrl+S / Cmd+S: Open Push Live / Don't Push dialog for Private Draft (works even inside code editor!)
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!s.me?.can_edit) return;
        const hasStaged =
          s.stagedOps.length > 0 || Object.keys(s.stagedDocEdits).length > 0;
        if (hasStaged) {
          setSwitchToLiveAfterModal(false);
          setShowDraftPushModal(true);
        } else if (s.draftMode) {
          s.setBannerNotice('No private draft changes yet. Draw or edit first, then press Ctrl+S to Push Live.');
          window.setTimeout(() => {
            if (useRoomStore.getState().bannerNotice?.startsWith('No private draft changes')) {
              useRoomStore.getState().setBannerNotice(null);
            }
          }, 2800);
        }
        return;
      }

      if (e.key === 'Escape') {
        const hadOpenOverlay =
          showDraftPushModal ||
          showStyleMenu ||
          showHostMenu ||
          showAddMenu ||
          showTimerMenu ||
          showInviteMenu ||
          Boolean(drawerTab) ||
          Boolean(confirmLeaveKind);
        if (hadOpenOverlay) {
          setShowDraftPushModal(false);
          setSwitchToLiveAfterModal(false);
          setShowStyleMenu(false);
          setShowHostMenu(false);
          setShowAddMenu(false);
          setShowTimerMenu(false);
          setShowInviteMenu(false);
          setDrawerTab(null);
          setConfirmLeaveKind(null);
          return;
        }
        if (e.defaultPrevented || document.fullscreenElement) return;
        if (
          document.querySelector(
            '[data-panel-options-menu="true"], [data-voice-popover="true"]'
          )
        ) {
          return;
        }
        if (focusedPanelId) {
          setFocusedPanelId(null);
          return;
        }
        // Desktop & Tablet Zen Mode shortcut: Esc toggles distraction-free Zen Mode (never while typing!)
        const activeEl = document.activeElement as HTMLElement | null;
        const isTyping =
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable);
        if (!isTyping) {
          setZenMode((z) => !z);
        }
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const viewingPrivate = Boolean(openPrivateFileRef.current);
      if (!s.me?.can_edit && !viewingPrivate) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (viewingPrivate && openPrivateFileRef.current) {
          const pDocId = `private:${openPrivateFileRef.current.file.id}`;
          const lastOp = [...s.operations].reverse().find((o) => o.docId === pDocId);
          if (lastOp) {
            s.markOpUndone(lastOp.opId);
          }
          return;
        }
        if (e.shiftKey) {
          if (!s.redoStagedOperation()) {
            sendWs({ type: 'OP_REDO', docId: s.activeDocId });
          }
        } else {
          if (!s.undoStagedOperation()) {
            sendWs({ type: 'OP_UNDO', docId: s.activeDocId });
          }
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        if (!s.redoStagedOperation()) {
          sendWs({ type: 'OP_REDO', docId: s.activeDocId });
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const shortcutMap: Record<string, Parameters<typeof s.setTool>[0]> = {
        v: 'select',
        p: 'pen',
        h: 'highlighter',
        a: 'arrow',
        r: 'rect',
        t: 'text',
        e: 'eraser',
        l: 'laser',
      };
      const tool = shortcutMap[e.key.toLowerCase()];
      if (tool) {
        e.preventDefault();
        s.setTool(tool);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    sendWs,
    zenMode,
    showDraftPushModal,
    showStyleMenu,
    showHostMenu,
    showAddMenu,
    showTimerMenu,
    showInviteMenu,
    drawerTab,
    confirmLeaveKind,
  ]);

  const handleAddPrivateFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      store.setBannerNotice('Private file exceeds 50 MB local browser storage limit.');
      return;
    }
    const record: PrivateFileRecord = {
      id: crypto.randomUUID(),
      roomId,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      blob: file,
      createdAt: Date.now(),
    };
    try {
      await savePrivateFile(record);
    } catch {
      store.setBannerNotice('Browser local storage is full; opened private file in memory only.');
    }
    setPrivateFiles((prev) => [record, ...prev]);
    handleOpenPrivateFile(record);
  };

  const handleOpenPrivateFile = (file: PrivateFileRecord) => {
    // Hydrate any saved local private annotations from IndexedDB into store (isolated under `private:<id>`)
    if (file.operationsJson) {
      try {
        const savedOps = JSON.parse(file.operationsJson);
        if (Array.isArray(savedOps)) {
          for (const op of savedOps) {
            if (op && typeof op.opId === 'string') {
              useRoomStore.getState().addOperation(op);
            }
          }
        }
      } catch {
        // ignore malformed local strokes
      }
    }
    setOpenPrivateFile((prev) => {
      if (prev) URL.revokeObjectURL(prev.objectUrl);
      return { file, objectUrl: URL.createObjectURL(file.blob) };
    });
  };

  const handleClosePrivateFile = () => {
    setOpenPrivateFile((prev) => {
      if (prev) URL.revokeObjectURL(prev.objectUrl);
      return null;
    });
  };

  const handleDeletePrivateFile = async (id: string) => {
    await deletePrivateFile(id);
    setPrivateFiles((prev) => prev.filter((f) => f.id !== id));
    setOpenPrivateFile((prev) => {
      if (prev && prev.file.id === id) {
        URL.revokeObjectURL(prev.objectUrl);
        return null;
      }
      return prev;
    });
  };

  const handleUploadMaterial = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'pdf' | 'image' | 'video' | 'other'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const maxBytes =
      kind === 'pdf'
        ? ROOM_LIMITS.MAX_PDF_BYTES
        : kind === 'image'
        ? ROOM_LIMITS.MAX_IMAGE_BYTES
        : kind === 'video'
        ? ROOM_LIMITS.MAX_VIDEO_BYTES
        : ROOM_LIMITS.MAX_OTHER_BYTES;
    if (file.size > maxBytes) {
      store.setBannerNotice(`File exceeds ${maxBytes / (1024 * 1024)} MB limit.`);
      return;
    }

    const totalUploadedFiles = store.documents.filter((d) => d.kind !== 'whiteboard').length;
    if (totalUploadedFiles >= ROOM_LIMITS.MAX_TOTAL_FILES) {
      store.setBannerNotice(
        `Room file limit reached (${ROOM_LIMITS.MAX_TOTAL_FILES} files max). Delete an existing file first.`
      );
      return;
    }

    const maxSlots =
      kind === 'pdf'
        ? ROOM_LIMITS.MAX_PDF_SLOTS
        : kind === 'image'
        ? ROOM_LIMITS.MAX_IMAGE_SLOTS
        : kind === 'video'
        ? ROOM_LIMITS.MAX_VIDEO_SLOTS
        : ROOM_LIMITS.MAX_OTHER_SLOTS;
    const usedSlots = new Set(
      store.documents.filter((d) => d.kind === kind).map((d) => d.slot_index)
    );
    let slotIndex = 0;
    for (let sIdx = 1; sIdx <= maxSlots; sIdx++) {
      if (!usedSlots.has(sIdx)) {
        slotIndex = sIdx;
        break;
      }
    }
    if (slotIndex === 0) {
      const label = kind === 'other' ? 'code/document' : kind.toUpperCase();
      store.setBannerNotice(
        `All ${maxSlots} ${label} slots are currently in use. Remove an existing file first.`
      );
      return;
    }

    const CHUNK_SIZE = ROOM_LIMITS.UPLOAD_CHUNK_BYTES; // 2 MB fallback slices keep Cloudflare Worker RAM flat!
    const EDGE_FAST_THRESHOLD = 8 * 1024 * 1024; // <= 8 MB uploads via Cloudflare India Edge (skips 2.7s US CORS/TLS cold-start & warms Edge Cache!)
    let r2Key = '';
    const resolvedCt = file.type || 'application/octet-stream';

    try {
      // 1. Fast Edge Upload for files <= 8 MB (uploads to nearest Cloudflare India Edge in ~70ms,
      // warms Edge Cache immediately, and writes through to Backblaze B2 over Cloudflare's backbone!)
      if (file.size <= EDGE_FAST_THRESHOLD) {
        store.setBannerNotice(`Uploading ${file.name}...`);
        const uploadRes = await fetch(
          `/api/rooms/${roomId}/media?kind=${kind}&filename=${encodeURIComponent(file.name)}`,
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': resolvedCt },
            body: file,
          }
        );
        if (!uploadRes.ok) {
          const errData = (await uploadRes.json().catch(() => ({}))) as { error?: string };
          store.setBannerNotice(errData.error ?? 'Could not upload file. Please try again.');
          return;
        }
        const data = (await uploadRes.json()) as { r2Key: string };
        r2Key = data.r2Key;
        rememberLocalMediaBlob(r2Key, file);
        store.setBannerNotice(`Uploaded ${file.name} (100%)`);
      }

      // 2. Large Files (> 8 MB up to 150 MB): Direct Browser -> Backblaze B2 Presigned PUT (0 Worker RAM + 0-100% progress!)
      if (!r2Key) {
        try {
          const preRes = await fetch(`/api/rooms/${roomId}/media/presign`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              kind,
              filename: file.name,
              contentType: resolvedCt,
              sizeBytes: file.size,
            }),
          });
          if (preRes.ok) {
            const pre = (await preRes.json()) as
              | { mode: 'presigned'; uploadUrl: string; r2Key: string; contentType: string }
              | { mode: 'proxy' };
            if (pre.mode === 'presigned' && pre.uploadUrl && pre.r2Key) {
              store.setBannerNotice(`Uploading ${file.name} (0%)...`);
              const directOk = await new Promise<boolean>((resolve) => {
                const xhr = new XMLHttpRequest();
                xhr.open('PUT', pre.uploadUrl, true);
                xhr.withCredentials = false;
                xhr.setRequestHeader('Content-Type', pre.contentType || resolvedCt);
                xhr.upload.onprogress = (ev) => {
                  if (ev.lengthComputable && ev.total > 0) {
                    const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
                    store.setBannerNotice(`Uploading ${file.name} (${pct}%)...`);
                  }
                };
                xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
                xhr.onerror = () => resolve(false);
                xhr.onabort = () => resolve(false);
                xhr.send(file);
              });
              if (directOk) {
                r2Key = pre.r2Key;
                rememberLocalMediaBlob(r2Key, file);
                store.setBannerNotice(`Uploaded ${file.name} (100%)`);
              }
            }
          } else if (preRes.status === 409 || preRes.status === 413 || preRes.status === 507 || preRes.status === 403) {
            const errData = (await preRes.json().catch(() => ({}))) as { error?: string };
            store.setBannerNotice(errData.error ?? 'Could not upload file. Please try again.');
            return;
          }
        } catch {
          // Fall through cleanly to chunked Worker upload
        }
      }

      // 3. Chunked fallback if direct presigned PUT was blocked by firewall
      if (!r2Key) {
        const totalSize = file.size;
        let offset = 0;
        while (offset < totalSize) {
          const end = Math.min(totalSize, offset + CHUNK_SIZE);
          const isLast = end >= totalSize;
          const pct = Math.min(99, Math.round((offset / totalSize) * 100));
          store.setBannerNotice(`Uploading ${file.name} (${pct}%)...`);

          const qs = new URLSearchParams({
            kind,
            filename: file.name,
            offset: String(offset),
            totalSize: String(totalSize),
            isLast: isLast ? '1' : '0',
            ...(r2Key ? { key: r2Key } : {}),
          });
          const chunkRes = await fetch(`/api/rooms/${roomId}/media/chunk?${qs.toString()}`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': resolvedCt },
            body: file.slice(offset, end),
          });
          if (!chunkRes.ok) {
            const errData = (await chunkRes.json().catch(() => ({}))) as { error?: string };
            store.setBannerNotice(errData.error ?? 'Chunked upload failed. Please retry.');
            return;
          }
          const chunkData = (await chunkRes.json()) as { r2Key: string };
          r2Key = chunkData.r2Key;
          offset = end;
        }
        rememberLocalMediaBlob(r2Key, file);
        store.setBannerNotice(`Uploaded ${file.name} (100%)`);
      }

      // Register immediately (PdfSurface detects exact numPages instantaneously on open with 0 upload delay!)
      const regRes = await fetch(`/api/rooms/${roomId}/documents`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind,
          slotIndex,
          title: file.name,
          r2Key,
          pageCount: 1,
        }),
      });
      if (!regRes.ok) {
        const errData = (await regRes.json().catch(() => ({}))) as { error?: string };
        store.setBannerNotice(errData.error ?? 'Could not register uploaded file.');
      }
    } catch (err) {
      store.setBannerNotice(
        err instanceof Error ? `Upload failed: ${err.message}` : 'Upload failed. Please retry.'
      );
    }
  };

  const handleAskQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!questionBody.trim() && !pendingAttachmentKey) return;
    const clientTempId = crypto.randomUUID();
    myQuestionTempIdsRef.current.add(clientTempId);
    const payload = {
      type: 'QUESTION_ADD',
      clientTempId,
      docId: activeDoc.id,
      docVersion: activeDoc.version,
      page: store.activePage,
      anchorX: pendingPin?.x ?? null,
      anchorY: pendingPin?.y ?? null,
      videoTimestamp: pendingVideoTs,
      body: questionBody.trim() || 'Attached file',
      isAnonymous,
      attachmentR2Key: pendingAttachmentKey,
    };

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      sendWs(payload);
    } else {
      await enqueuePendingDraft({
        roomId,
        kind: 'question',
        payloadJson: JSON.stringify(payload),
        createdAt: Date.now(),
      });
      store.setBannerNotice('Offline: question saved on this device and will send on reconnect.');
    }

    setQuestionBody('');
    setPendingPin(null);
    setPendingVideoTs(null);
    setPendingAttachmentKey(null);
    if (store.tool === 'ask_pin') store.setTool('pen');
  };

  const handleUploadAttachment = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'question' | 'reply' = 'question'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > ROOM_LIMITS.MAX_OTHER_BYTES) {
      store.setBannerNotice(
        `Attachment exceeds ${Math.round(ROOM_LIMITS.MAX_OTHER_BYTES / (1024 * 1024))} MB limit.`
      );
      return;
    }
    const resolvedCt = file.type || 'application/octet-stream';
    try {
      let r2Key = '';
      try {
        const preRes = await fetch(`/api/rooms/${roomId}/media/presign`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'attachment',
            filename: file.name,
            contentType: resolvedCt,
            sizeBytes: file.size,
          }),
        });
        if (preRes.ok) {
          const pre = (await preRes.json()) as
            | { mode: 'presigned'; uploadUrl: string; r2Key: string; contentType: string }
            | { mode: 'proxy' };
          if (pre.mode === 'presigned' && pre.uploadUrl && pre.r2Key) {
            const putRes = await fetch(pre.uploadUrl, {
              method: 'PUT',
              headers: { 'Content-Type': pre.contentType || resolvedCt },
              body: file,
            });
            if (putRes.ok) r2Key = pre.r2Key;
          }
        }
      } catch {
        // Fallback to Worker proxy
      }

      if (!r2Key) {
        const res = await fetch(
          `/api/rooms/${roomId}/media?kind=attachment&filename=${encodeURIComponent(file.name)}`,
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': resolvedCt },
            body: file,
          }
        );
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          store.setBannerNotice(errData.error ?? 'Could not upload attachment.');
          return;
        }
        const data = (await res.json()) as { r2Key: string };
        r2Key = data.r2Key;
      }

      if (target === 'reply') {
        setReplyAttachmentKey(r2Key);
      } else {
        setPendingAttachmentKey(r2Key);
      }
    } catch {
      store.setBannerNotice('Attachment upload failed. Please retry.');
    }
  };

  const captureMomentSnapshot = (): string | undefined => {
    try {
      const stage =
        document.querySelector<HTMLElement>('[data-grid-slot="0"]') ??
        document.querySelector<HTMLElement>('main');
      if (!stage) return undefined;
      const stageRect = stage.getBoundingClientRect();
      if (stageRect.width < 40 || stageRect.height < 40) return undefined;
      const scale = Math.min(1.5, 1280 / Math.max(1, stageRect.width));
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(stageRect.width * scale));
      out.height = Math.max(1, Math.round(stageRect.height * scale));
      const ctx = out.getContext('2d');
      if (!ctx) return undefined;
      ctx.fillStyle = isDarkUi ? '#18181B' : '#FFFFFF';
      ctx.fillRect(0, 0, out.width, out.height);

      // Draw visible images first, then canvases (PDF/ink layers) in DOM order
      const mediaNodes = stage.querySelectorAll<HTMLImageElement | HTMLCanvasElement>('img, canvas');
      for (const node of mediaNodes) {
        const r = node.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        if (r.bottom < stageRect.top || r.top > stageRect.bottom) continue;
        const dx = (r.left - stageRect.left) * scale;
        const dy = (r.top - stageRect.top) * scale;
        const dw = r.width * scale;
        const dh = r.height * scale;
        try {
          if (node instanceof HTMLImageElement && (!node.complete || node.naturalWidth === 0)) {
            continue;
          }
          ctx.drawImage(node, dx, dy, dw, dh);
        } catch {
          // Ignore tainted/unready node
        }
      }
      return out.toDataURL('image/png');
    } catch {
      return undefined;
    }
  };

  const noteKey = editingNoteId ?? `${roomId}:${activeDoc.id}:${store.activePage}`;
  const noteHydratedKeyRef = useRef<string>('');

  useEffect(() => {
    const existing = privateNoteRecords.find((n) => n.id === noteKey);
    if (existing) {
      if (noteHydratedKeyRef.current !== `${noteKey}:loaded`) {
        noteHydratedKeyRef.current = `${noteKey}:loaded`;
        setMyNoteText(existing.text);
        setNoteLinkedDocIds(
          existing.linkedDocIds && existing.linkedDocIds.length > 0
            ? existing.linkedDocIds
            : [existing.docId]
        );
      }
    } else if (noteHydratedKeyRef.current !== noteKey) {
      noteHydratedKeyRef.current = noteKey;
      setMyNoteText(privateNotesMap[noteKey] ?? '');
      setNoteLinkedDocIds([activeDoc.id]);
    }
  }, [noteKey, activeDoc.id, privateNoteRecords]);

  const persistPrivateNoteRecord = async (text: string, linkedIds: string[]) => {
    const cleanLinks = linkedIds.length > 0 ? linkedIds : [activeDoc.id];
    const record: PrivateNoteRecord = {
      id: noteKey,
      roomId,
      docId: cleanLinks[0],
      linkedDocIds: cleanLinks,
      page: store.activePage,
      text,
      strokesJson: '[]',
      updatedAt: Date.now(),
    };
    setMyNoteText(text);
    setNoteLinkedDocIds(cleanLinks);
    setPrivateNotesMap((prev) => ({ ...prev, [noteKey]: text }));
    setPrivateNoteRecords((prev) => {
      const filtered = prev.filter((n) => n.id !== noteKey);
      return text.trim() ? [record, ...filtered] : filtered;
    });
    setNoteStatus('Saving...');
    await savePrivateNote(record);
    setNoteStatus('Saved on this device');
  };

  const handleSaveNote = async (text: string) => {
    await persistPrivateNoteRecord(text, noteLinkedDocIds);
  };

  const handleToggleNoteDoc = (docId: string) => {
    const next = noteLinkedDocIds.includes(docId)
      ? noteLinkedDocIds.length > 1
        ? noteLinkedDocIds.filter((id) => id !== docId)
        : noteLinkedDocIds
      : [...noteLinkedDocIds, docId];
    setNoteLinkedDocIds(next);
    if (myNoteText.trim()) {
      void persistPrivateNoteRecord(myNoteText, next);
    }
  };

  const handleDeletePrivateNote = async (id: string) => {
    await deletePrivateNote(id);
    setPrivateNoteRecords((prev) => prev.filter((n) => n.id !== id));
    setPrivateNotesMap((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (editingNoteId === id || noteKey === id) {
      setEditingNoteId(null);
      setMyNoteText('');
    }
  };

  const handleRtcSignal = async (
    fromId: string,
    signalType: 'offer' | 'answer' | 'ice' | 'request',
    payload: unknown
  ) => {
    const isVoice = Boolean(payload && typeof payload === 'object' && '__voice' in (payload as any));
    if (isVoice) return;
    const inner = payload;
    const targetMap = peersRef.current;

    if (signalType === 'request') {
      const activeStream = screenStreamRef.current;
      if (
        useRoomStore.getState().me?.role === 'creator' &&
        activeStream &&
        !usingLiveKitScreenRef.current
      ) {
        const oldPc = targetMap.get(fromId);
        if (oldPc) {
          try { oldPc.close(); } catch {}
          targetMap.delete(fromId);
        }
        screenPendingIceRef.current.delete(fromId);
        await sendOfferToViewerRef.current(fromId, activeStream);
      }
      return;
    }

    let pc = targetMap.get(fromId);
    if (signalType === 'offer') {
      if (pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) {
        try { pc.close(); } catch {}
        targetMap.delete(fromId);
        pc = undefined;
      }
      if (!pc) {
        pc = new RTCPeerConnection({
          iceServers: [
            { urls: 'stun:stun.cloudflare.com:3478' },
            { urls: 'stun:stun.l.google.com:19302' },
          ],
        });
        targetMap.set(fromId, pc);
        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            sendWs({
              type: 'RTC_SIGNAL',
              targetParticipantId: fromId,
              signalType: 'ice',
              payload: ev.candidate,
            });
          }
        };
        pc.ontrack = (ev) => {
          const stream = ev.streams[0] ?? new MediaStream([ev.track]);
          setScreenStream(stream);
        };
        pc.onconnectionstatechange = () => {
          if (pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) {
            if (targetMap.get(fromId) === pc) {
              targetMap.delete(fromId);
              screenPendingIceRef.current.delete(fromId);
            }
          }
        };
      }
    }
    if (!pc) {
      if (signalType === 'ice' && inner) {
        const q = screenPendingIceRef.current.get(fromId) ?? [];
        q.push(inner as RTCIceCandidateInit);
        screenPendingIceRef.current.set(fromId, q);
      }
      return;
    }

    try {
      if (signalType === 'offer') {
        await pc.setRemoteDescription(new RTCSessionDescription(inner as RTCSessionDescriptionInit));
        const queued = screenPendingIceRef.current.get(fromId) ?? [];
        screenPendingIceRef.current.delete(fromId);
        for (const cand of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendWs({
          type: 'RTC_SIGNAL',
          targetParticipantId: fromId,
          signalType: 'answer',
          payload: answer,
        });
      } else if (signalType === 'answer') {
        if (pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(inner as RTCSessionDescriptionInit));
          const queued = screenPendingIceRef.current.get(fromId) ?? [];
          screenPendingIceRef.current.delete(fromId);
          for (const cand of queued) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
        }
      } else if (signalType === 'ice') {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(inner as RTCIceCandidateInit)).catch(() => {});
        } else {
          const q = screenPendingIceRef.current.get(fromId) ?? [];
          q.push(inner as RTCIceCandidateInit);
          screenPendingIceRef.current.set(fromId, q);
        }
      }
    } catch {
      // Ignore transient WebRTC negotiation races for individual peers
    }
  };

  const joinQuietVoice = async () => {
    if (voiceJoined || voiceJoining || !store.me) return;
    setVoiceJoining(true);
    setVoiceError(null);
    const defaultTarget: VoiceTargetMode =
      store.me.role === 'viewer' && !voiceAllowStudentsAll ? 'staff' : 'all';
    const initialMode =
      store.me.role === 'viewer' && voiceTargetMode === 'all' && !voiceAllowStudentsAll
        ? 'staff'
        : voiceTargetMode || defaultTarget;

    try {
      const callbacks = {
        onSignal: (targetParticipantId: string, signalType: 'offer' | 'answer' | 'ice', payload: unknown) => {
          sendWs({
            type: 'VOICE_SIGNAL',
            targetParticipantId,
            signalType,
            payload,
          });
        },
        onSpeakingChange: (speaking: boolean) => {
          setVoiceSpeaking(speaking);
          sendWs({ type: 'VOICE_STATE_UPDATE', isSpeaking: speaking });
        },
        onMicLevel: (level: number) => setVoiceMicLevel(level),
        onError: (msg: string) => setVoiceError(msg),
      };

      const engineOptions = {
        onAutoplayBlocked: (blocked: boolean) => setVoiceAutoplayBlocked(blocked),
        onMicStateChange: ({ available, error }: { available: boolean; error: string | null }) => {
          setVoiceMicAvailable(available);
          setVoiceError(error);
          if (!available && error) {
            store.setBannerNotice(error);
          }
        },
      };

      const startMuted = voicePttMode;

      // Fetch Voice SFU config from Cloudflare Worker (Open-Source LiveKit SFU primary, Listen-Only P2P fallback)
      let engine: VoiceEngineHandle | null = null;
      let usingLiveKit = false;
      try {
        const tokenRes = await fetch(`/api/rooms/${roomId}/voice-token`, {
          method: 'POST',
          credentials: 'include',
        });
        if (tokenRes.ok) {
          const tokenData = (await tokenRes.json()) as
            | { mode: 'livekit'; url: string; token: string }
            | { mode: 'p2p' };
          if (tokenData.mode === 'livekit' && tokenData.url && tokenData.token) {
            const { LiveKitVoiceEngine } = await import('../engine/livekit-voice-engine');
            // Retry LiveKit once on transient connect blip instead of falling back to P2P split-brain!
            let lastLkErr: unknown = null;
            for (let attempt = 0; attempt < 2; attempt++) {
              const lkEngine = new LiveKitVoiceEngine(
                tokenData.url,
                tokenData.token,
                store.me.id,
                store.me.role,
                callbacks,
                engineOptions,
                startMuted
              );
              try {
                await lkEngine.start();
                engine = lkEngine;
                usingLiveKit = true;
                lastLkErr = null;
                break;
              } catch (lkErr) {
                lastLkErr = lkErr;
                console.warn(`[Collab LiveKit Voice] Attempt ${attempt + 1} failed:`, lkErr);
                lkEngine.destroy();
                if (attempt === 0) {
                  await new Promise((r) => setTimeout(r, 600));
                }
              }
            }
            if (lastLkErr && !engine) {
              throw lastLkErr;
            }
          }
        }
      } catch {
        // Fallback to Join-First P2P WebRTC if token endpoint unreachable
      }

      if (!engine) {
        engine = new SelectiveVoiceEngine(store.me.id, store.me.role, callbacks, engineOptions);
        await engine.start();
      }
      engine.setAudioPreferences({
        spatialEnabled: voiceSpatial,
        priorityDuckingEnabled: voiceDucking,
      });
      engine.setTarget(initialMode, voiceTargetIds);
      if (!usingLiveKit) {
        engine.setMuted(startMuted);
      }
      voiceEngineRef.current = engine;

      setVoiceTargetMode(initialMode);
      setMicMuted(startMuted);
      setVoiceJoined(true);
      sendWs({
        type: 'VOICE_JOIN',
        targetMode: initialMode,
        targetIds: voiceTargetIds,
        isMuted: startMuted,
      });
      if (!startMuted) {
        sendWs({ type: 'VOICE_STATE_UPDATE', isMuted: false });
      }
      engine.syncRoomState(voicePeers, voiceAllowStudentsAll);
      if (store.me.role === 'creator') {
        const startedRec = engine.startClassAudioRecording();
        setVoiceRecordingAudio(startedRec);
      }
      store.setBannerNotice(
        store.me.role === 'creator'
          ? `Joined ${usingLiveKit ? 'LiveKit HD' : 'Studio'} Voice (${startMuted ? 'Hold SPACE to talk' : 'Mic Live — tap Muted/Live to toggle'} · Public audio saved for Replay).`
          : `Joined ${usingLiveKit ? 'LiveKit HD' : 'Studio'} Voice (${startMuted ? 'Hold SPACE to talk' : 'Mic Live — tap Live/Muted to toggle'}).`
      );
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Microphone access declined or unavailable.';
      setVoiceError(msg);
      store.setBannerNotice(msg);
    } finally {
      setVoiceJoining(false);
    }
  };

  const applyVoiceMute = useCallback(
    (nextMuted: boolean) => {
      voiceEngineRef.current?.setMuted(nextMuted);
      setMicMuted(nextMuted);
      if (nextMuted) setVoiceSpeaking(false);
      sendWs({
        type: 'VOICE_STATE_UPDATE',
        isMuted: nextMuted,
        ...(nextMuted ? { isSpeaking: false } : {}),
      });
    },
    [sendWs]
  );

  const toggleVoiceMute = () => {
    applyVoiceMute(!micMuted);
  };

  const handleSetVoiceTarget = (mode: VoiceTargetMode, ids: string[]) => {
    setVoiceTargetMode(mode);
    setVoiceTargetIds(ids);
    voiceEngineRef.current?.setTarget(mode, ids);
    sendWs({
      type: 'VOICE_STATE_UPDATE',
      targetMode: mode,
      targetIds: ids,
    });
  };

  const uploadRecordedVoiceClip = async (clip: {
    blob: Blob;
    startedAt: number;
    durationMs: number;
  }) => {
    const fd = new FormData();
    fd.append('audio', clip.blob, 'class-audio.webm');
    fd.append('startedAt', String(clip.startedAt));
    fd.append('durationMs', String(clip.durationMs));
    try {
      const res = await fetch(`/api/rooms/${roomId}/voice-audio`, {
        method: 'POST',
        credentials: 'include',
        body: fd,
      });
      if (res.ok) {
        store.setBannerNotice('Saved class audio track for Step-by-Step Replay.');
      }
    } catch {
      // non-fatal
    }
  };

  const handleToggleVoiceRecordAudio = async () => {
    const engine = voiceEngineRef.current;
    if (!engine) return;
    if (!voiceRecordingAudio) {
      const ok = engine.startClassAudioRecording();
      if (ok) {
        setVoiceRecordingAudio(true);
        store.setBannerNotice('Recording public class audio for Replay (private whispers stay excluded).');
      } else {
        store.setBannerNotice('Audio recording is not supported in this browser.');
      }
    } else {
      setVoiceRecordingAudio(false);
      const clip = await engine.stopClassAudioRecording();
      if (clip) void uploadRecordedVoiceClip(clip);
    }
  };

  const flushVoiceRecordingBeforeExit = async () => {
    const engine = voiceEngineRef.current;
    if (engine && voiceRecordingAudio) {
      setVoiceRecordingAudio(false);
      try {
        const clip = await engine.stopClassAudioRecording();
        if (clip) {
          await uploadRecordedVoiceClip(clip);
        }
      } catch {
        // non-fatal
      }
    }
  };

  const leaveQuietVoice = () => {
    const engine = voiceEngineRef.current;
    if (engine && voiceRecordingAudio) {
      setVoiceRecordingAudio(false);
      void engine.stopClassAudioRecording().then((clip) => {
        if (clip) void uploadRecordedVoiceClip(clip);
        engine.destroy();
      });
    } else {
      engine?.destroy();
    }
    voiceEngineRef.current = null;
    sendWs({ type: 'VOICE_LEAVE' });
    setVoiceJoined(false);
    setMicMuted(true);
    setVoiceSpeaking(false);
    setVoiceMicLevel(0);
    setVoiceError(null);
  };

  // Hold SPACE for instant Push-to-Talk (safely ignored while typing in inputs, textareas, or code editors)
  useEffect(() => {
    if (!voiceJoined || !voicePttMode) return;
    let pttHeld = false;
    const isTypingTarget = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (el.isContentEditable) return true;
      return Boolean(el.closest('[contenteditable="true"], .monaco-editor, .cm-editor'));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      if (!pttHeld) {
        pttHeld = true;
        applyVoiceMute(false);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !pttHeld) return;
      e.preventDefault();
      pttHeld = false;
      applyVoiceMute(true);
    };
    const onBlur = () => {
      if (pttHeld) {
        pttHeld = false;
        applyVoiceMute(true);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [voiceJoined, voicePttMode, applyVoiceMute]);

  useEffect(() => {
    return () => {
      voiceEngineRef.current?.destroy();
      voiceEngineRef.current = null;
    };
  }, []);

  const sendOfferToViewer = useCallback(
    async (viewerId: string, stream: MediaStream) => {
      const existing = peersRef.current.get(viewerId);
      if (
        existing &&
        existing.connectionState !== 'failed' &&
        existing.connectionState !== 'closed' &&
        existing.connectionState !== 'disconnected'
      ) {
        return;
      }
      if (existing) {
        try { existing.close(); } catch {}
        peersRef.current.delete(viewerId);
      }
      screenPendingIceRef.current.delete(viewerId);

      try {
        const pc = new RTCPeerConnection({
          iceServers: [
            { urls: 'stun:stun.cloudflare.com:3478' },
            { urls: 'stun:stun.l.google.com:19302' },
          ],
        });
        peersRef.current.set(viewerId, pc);
        stream.getTracks().forEach((track) => {
          const sender = pc.addTrack(track, stream);
          if (track.kind === 'video') {
            const params = sender.getParameters();
            if (!params.encodings || params.encodings.length === 0) {
              params.encodings = [{}];
            }
            params.encodings[0].maxBitrate = 1_200_000;
            params.encodings[0].maxFramerate = 15;
            (params as any).degradationPreference = 'maintain-resolution';
            void sender.setParameters(params).catch(() => {});
          }
        });
        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            sendWs({
              type: 'RTC_SIGNAL',
              targetParticipantId: viewerId,
              signalType: 'ice',
              payload: ev.candidate,
            });
          }
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
            if (peersRef.current.get(viewerId) === pc) {
              peersRef.current.delete(viewerId);
              screenPendingIceRef.current.delete(viewerId);
            }
          }
        };
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendWs({
          type: 'RTC_SIGNAL',
          targetParticipantId: viewerId,
          signalType: 'offer',
          payload: offer,
        });
      } catch {
        peersRef.current.delete(viewerId);
      }
    },
    [sendWs]
  );
  sendOfferToViewerRef.current = sendOfferToViewer;

  // Viewer-side P2P resilience: ONLY run if token explicitly selected P2P mode (NEVER interfere with LiveKit!)
  useEffect(() => {
    if (
      !isScreenShareActive ||
      screenTransportMode !== 'p2p' ||
      screenStream ||
      livekitScreenTracks?.videoTrack ||
      isCreator
    ) {
      return;
    }
    const creator = store.participants.find((p) => p.role === 'creator' && p.status === 'admitted');
    if (!creator) return;
    const requestOffer = () => {
      sendWs({
        type: 'RTC_SIGNAL',
        targetParticipantId: creator.id,
        signalType: 'request',
        payload: {},
      });
    };
    const t1 = window.setTimeout(requestOffer, 1200);
    const t2 = window.setInterval(requestOffer, 4000);
    return () => {
      window.clearTimeout(t1);
      window.clearInterval(t2);
    };
  }, [
    isScreenShareActive,
    screenTransportMode,
    screenStream,
    livekitScreenTracks?.videoTrack,
    isCreator,
    store.participants,
    sendWs,
  ]);

  // Unified Multi-Presenter LiveKit Screen Share Watcher:
  // Connects ONE LiveKit room (`collab-${roomId}-screen`) whenever ANY remote participant is sharing,
  // so every user can watch MULTIPLE simultaneous screen shares AND publish their own 1 screen share
  // with ZERO `DUPLICATE_IDENTITY` conflicts!
  const hasRemoteActiveShare = useMemo(
    () => activeScreenShares.some((s) => s.participantId !== store.me?.id),
    [activeScreenShares, store.me?.id]
  );

  useEffect(() => {
    if (!store.me) return;
    // If nobody is sharing (neither me nor anyone remote), tear down cleanly
    if (!hasRemoteActiveShare && !isMyScreenSharing) {
      screenEngineRef.current?.destroy();
      screenEngineRef.current = null;
      setRemoteScreenTracksMap({});
      setLivekitScreenStatus(null);
      setScreenTransportMode('idle');
      return;
    }
    // If only I am sharing, startScreenShare already owns the engine
    if (!hasRemoteActiveShare) return;
    if (presenterScreenTransport === 'p2p' && !isMyScreenSharing) {
      setScreenTransportMode('p2p');
      setLivekitScreenStatus('Connecting via P2P...');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/rooms/${roomId}/voice-token?scope=screen`, {
          method: 'POST',
          credentials: 'include',
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as
          | { mode: 'livekit'; url: string; token: string }
          | { mode: 'p2p' };
        if (cancelled) return;
        if (data.mode !== 'livekit' || !data.url || !data.token) {
          setScreenTransportMode('p2p');
          setLivekitScreenStatus('Connecting via P2P...');
          return;
        }
        setScreenTransportMode('livekit');
        if (!screenEngineRef.current) {
          const { LiveKitScreenShareEngine } = await import('../engine/livekit-screen-share');
          if (cancelled) return;
          screenEngineRef.current = new LiveKitScreenShareEngine();
        }
        await screenEngineRef.current.startWatching({
          url: data.url,
          token: data.token,
          // NEVER guard with `if (!cancelled)` — the engine stays alive across effect re-runs and MUST keep emitting!
          onRemoteTracks: (tracksMap) => {
            setRemoteScreenTracksMap(tracksMap);
          },
          onAutoplayBlocked: (blocked) => {
            setLivekitScreenAudioBlocked(blocked);
          },
          onStatus: (status) => {
            setLivekitScreenStatus(status);
          },
        });
      } catch (err) {
        console.error('[Collab LiveKit Screen Watcher] Failed:', err);
        if (!cancelled) {
          setLivekitScreenStatus('LiveKit failed, retrying P2P...');
          setScreenTransportMode('p2p');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hasRemoteActiveShare, isMyScreenSharing, presenterScreenTransport, roomId, store.me?.id]);

  // Clean up unified screen share engine on unmount
  useEffect(() => {
    return () => {
      screenEngineRef.current?.destroy();
      screenEngineRef.current = null;
    };
  }, []);

  const startScreenShare = async () => {
    if (!canIScreenShare) {
      sendWs({ type: 'REQUEST_SCREEN_SHARE' });
      store.setBannerNotice('Screen Share request sent to the Creator for approval.');
      return;
    }
    // Rule: 1 active screen share per user
    if (isMyScreenSharing) return;

    try {
      let recordingStream: MediaStream | null = null;
      let usingLiveKitScreen = false;

      try {
        if (!screenEngineRef.current) {
          const { LiveKitScreenShareEngine } = await import('../engine/livekit-screen-share');
          screenEngineRef.current = new LiveKitScreenShareEngine();
        }
        const res = await screenEngineRef.current.publishLocalScreen({
          getToken: async () => {
            const tokenRes = await fetch(`/api/rooms/${roomId}/voice-token?scope=screen`, {
              method: 'POST',
              credentials: 'include',
            });
            if (!tokenRes.ok) throw new Error('Could not get LiveKit screen token');
            const tokenData = (await tokenRes.json()) as
              | { mode: 'livekit'; url: string; token: string }
              | { mode: 'p2p' };
            if (tokenData.mode !== 'livekit' || !tokenData.url || !tokenData.token) {
              throw new Error('LiveKit unavailable');
            }
            return { url: tokenData.url, token: tokenData.token };
          },
          onEnded: () => void stopScreenShare(),
          onRemoteTracks: (tracksMap) => setRemoteScreenTracksMap(tracksMap),
          onAutoplayBlocked: (blocked) => setLivekitScreenAudioBlocked(blocked),
          onStatus: (status) => setLivekitScreenStatus(status),
        });
        recordingStream = res.recordingStream;
        setLivekitScreenTracks(res.tracks);
        usingLiveKitScreen = true;
        usingLiveKitScreenRef.current = true;
        setScreenTransportMode('livekit');
      } catch (lkErr) {
        setLivekitScreenTracks(null);
        usingLiveKitScreenRef.current = false;
        const fallback = (lkErr as { fallbackStream?: MediaStream })?.fallbackStream;
        const errMsg = lkErr instanceof Error ? lkErr.message : String(lkErr);
        if (fallback) {
          store.setBannerNotice(`LiveKit Screen Share issue (${errMsg}) — using P2P backup.`);
          recordingStream = fallback;
          recordingStream.getVideoTracks()[0]?.addEventListener('ended', () => void stopScreenShare(), {
            once: true,
          });
        } else {
          if (/cancel|permission|notallowed|denied|abort/i.test(errMsg)) {
            throw lkErr;
          }
          store.setBannerNotice(`LiveKit Screen Share issue (${errMsg}) — using P2P backup.`);
        }
      }

      if (!recordingStream) {
        const { combinedStream, cleanup } = await createScreenShareWithMixedAudio({
          skipMic: voiceJoined,
        });
        screenCleanupRef.current = cleanup;
        recordingStream = combinedStream;
        recordingStream.getVideoTracks()[0].onended = () => void stopScreenShare();
      }

      // ONLY expose P2P screenStream when NOT using LiveKit (prevents encoding P2P + LiveKit twice!)
      if (!usingLiveKitScreen) {
        setScreenTransportMode('p2p');
        screenStreamRef.current = recordingStream;
        setScreenStream(recordingStream);
      } else {
        screenStreamRef.current = null;
        setScreenStream(null);
      }

      // Start recording at a fresh session chunk index so old screen shares NEVER mix into live DVR!
      let nextStartChunkIdx = screenShareStartChunkIndex;
      try {
        const repRes = await fetch(`/api/rooms/${roomId}/replay`, { credentials: 'include' });
        if (repRes.ok) {
          const repData = (await repRes.json()) as { recordingChunks?: Array<{ chunk_index?: number }> };
          const existing = repData.recordingChunks ?? [];
          const maxExisting = existing.reduce((m, c) => Math.max(m, Number(c.chunk_index ?? -1)), -1);
          nextStartChunkIdx = maxExisting + 1;
        }
      } catch {
        // ignore
      }
      setScreenShareStartChunkIndex(nextStartChunkIdx);

      setIsScreenShareActive(true);
      sendWs({
        type: 'SCREEN_SHARE_STATE',
        active: true,
        transport: usingLiveKitScreen ? 'livekit' : 'p2p',
      });

      // Automatically record the cloned screen stream (1.5 Mbps continuous warm WebM) for MSE DVR, Download Pack & Replay
      if (!recorderRef.current) {
        recorderRef.current = new SessionRecorder(
          roomId,
          (active) => setIsRecording(active),
          (msg) => store.setBannerNotice(msg)
        );
      }
      recorderRef.current.startWithStream(recordingStream, nextStartChunkIdx);

      if (!usingLiveKitScreen) {
        const viewers = admittedParticipants.filter((p) => p.id !== store.me?.id);
        await Promise.allSettled(
          viewers.map((viewer) => sendOfferToViewer(viewer.id, recordingStream!))
        );
      }
    } catch {
      store.setBannerNotice('Screen sharing was cancelled or is unsupported on this browser.');
    }
  };

  const stopScreenShare = async () => {
    recorderRef.current?.stop();
    await screenEngineRef.current?.stopLocalScreen();
    usingLiveKitScreenRef.current = false;
    setLivekitScreenTracks(null);
    if (!hasRemoteActiveShare) {
      screenEngineRef.current?.destroy();
      screenEngineRef.current = null;
      setLivekitScreenStatus(null);
      setScreenTransportMode('idle');
    }
    screenCleanupRef.current?.();
    screenCleanupRef.current = null;
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
    setScreenStream(null);
    peersRef.current.forEach((pc) => pc.close());
    peersRef.current.clear();
    sendWs({ type: 'SCREEN_SHARE_STATE', active: false });
  };

  const togglePresenterCaptions = () => {
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      store.setBannerNotice(
        'Generating live captions requires Chrome, Edge, or Safari (students on any browser can still read them).'
      );
      return;
    }
    if (captionsEnabled) {
      speechRef.current?.stop();
      speechRef.current = null;
      setCaptionsEnabled(false);
      return;
    }
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = 'en-US';
    rec.onresult = (event: any) => {
      const last = event.results[event.results.length - 1];
      if (last?.isFinal) {
        const text = String(last[0]?.transcript ?? '').trim();
        if (text) {
          const liveState = useRoomStore.getState();
          sendWs({
            type: 'CAPTION_LINE',
            docId: liveState.activeDocId,
            page: liveState.activePage,
            text,
          });
        }
      }
    };
    rec.onend = () => {
      if (speechRef.current) {
        try {
          rec.start();
        } catch {
          // ignore restart error
        }
      }
    };
    speechRef.current = rec;
    rec.start();
    setCaptionsEnabled(true);
  };

  useEffect(() => {
    if (!screenStream || isCreator) return;
    screenStream.getVideoTracks().forEach((t) => {
      t.enabled = !lowDataMode;
    });
  }, [lowDataMode, screenStream, isCreator]);

  // Strong accidental-leave browser warning while inside an active classroom
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leavingIntentionallyRef.current) return;
      e.preventDefault();
      e.returnValue = 'You are about to leave the classroom. Are you sure?';
      return e.returnValue;
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Broadcast live file activity so Creator & peers immediately see who is working on which background file
  useEffect(() => {
    if (!activeDoc?.id || !store.me) return;
    sendWs({
      type: 'FILE_ACTIVITY',
      docId: activeDoc.id,
      page: store.activePage || 1,
      isEditing: Boolean(canEdit),
    });
  }, [activeDoc?.id, store.activePage, canEdit, store.me?.id, sendWs]);

  // Auto-place Creator's Live Screen Share (or my own started share) into a grid, and clean up stopped shares!
  useEffect(() => {
    const s = useRoomStore.getState();
    const activeDocIds = new Set(activeScreenShares.map((sh) => `__screen_share__:${sh.participantId}`));

    // 1. Clean up any grid still pointing to a screen share that stopped
    const hasStaleSharePanel = s.panels.some(
      (p) =>
        (p.docId === '__screen_share__' || p.docId.startsWith('__screen_share__:')) &&
        !activeDocIds.has(p.docId)
    );
    if (hasStaleSharePanel) {
      const fallbackDocId =
        prevP1DocBeforeScreenRef.current?.docId ?? s.documents[0]?.id ?? 'wb-default';
      const fallbackPage = prevP1DocBeforeScreenRef.current?.page ?? 1;
      if (activeScreenShares.length === 0) {
        prevP1DocBeforeScreenRef.current = null;
      }
      s.setLayout({
        panelCount: s.panelCount,
        panels: s.panels.map((p) =>
          (p.docId === '__screen_share__' || p.docId.startsWith('__screen_share__:')) &&
          !activeDocIds.has(p.docId)
            ? { ...p, docId: fallbackDocId, page: fallbackPage }
            : p
        ),
      });
    }

    // 2. Auto-place active screen shares so Creator ALWAYS sees Editor/Student shares immediately,
    //    and if multiple people share simultaneously, place the 2nd share in Grid 2!
    const creatorShare = activeScreenShares.find((sh) => sh.role === 'creator');
    const myShare = store.me
      ? activeScreenShares.find((sh) => sh.participantId === store.me?.id)
      : undefined;
    const priorityShare = myShare ?? creatorShare ?? activeScreenShares[0];
    if (priorityShare) {
      const targetDocId = `__screen_share__:${priorityShare.participantId}`;
      const latest = useRoomStore.getState();
      const alreadyShown = latest.panels.some((p) => p.docId === targetDocId);
      if (!alreadyShown) {
        const p1 = latest.panels.find((p) => p.panelId === 'p1') ?? latest.panels[0];
        if (p1) {
          const p1HasOtherShare =
            p1.docId.startsWith('__screen_share__:') && activeDocIds.has(p1.docId);
          const targetPanel =
            p1HasOtherShare && latest.panelCount > 1
              ? latest.panels.find((p) => p.panelId !== p1.panelId && !p.docId.startsWith('__screen_share__:')) ?? p1
              : p1;
          if (targetPanel.panelId === p1.panelId && !p1.docId.startsWith('__screen_share__:')) {
            prevP1DocBeforeScreenRef.current = { docId: p1.docId, page: p1.page };
          }
          latest.setLayout({
            panelCount: latest.panelCount,
            panels: latest.panels.map((p) =>
              p.panelId === targetPanel.panelId ? { ...p, docId: targetDocId, page: 1 } : p
            ),
          });
        }
      }
    }
  }, [activeScreenShares, store.me?.id]);

  // Expose EVERY active screen share as a selectable document so anyone can watch multiple screen shares in Grids 1-4!
  const panelDocuments = useMemo(() => {
    if (activeScreenShares.length === 0) return store.documents;
    const shareDocs = activeScreenShares.map((sh, i) => ({
      id: `__screen_share__:${sh.participantId}`,
      kind: 'video' as const,
      slot_index: i,
      version: 1,
      title: `${sh.displayName}'s Screen`,
      r2_key: null,
      page_count: 1,
      is_active: 1,
    }));
    return [...shareDocs, ...store.documents];
  }, [activeScreenShares, store.documents]);

  const handleSetPanelCount = (count: number) => {
    const existing = store.panels;
    const nextPanels: PanelConfig[] = Array.from({ length: count }, (_, idx) => {
      const pid = `p${idx + 1}`;
      return (
        existing[idx] ?? {
          panelId: pid,
          docId: store.documents[idx]?.id ?? activeDoc.id,
          page: 1,
          videoTime: 0,
          isPlaying: false,
        }
      );
    });
    store.setLayout({ panelCount: count, panels: nextPanels });
    // Only the Creator broadcasts LAYOUT_UPDATE as the room's presenter layout;
    // Editors & Students keep their own personal 1-4 multi-grid layout locally!
    if (isCreator) {
      sendWs({ type: 'LAYOUT_UPDATE', panelCount: count, panels: nextPanels });
    }
  };

  const handleChangePanelDoc = (panelId: string, docId: string, page = 1) => {
    const currentPanel = store.panels.find((p) => p.panelId === panelId);
    const isSameDocPageTurn = currentPanel?.docId === docId;
    const collab = store.docCollab[docId];
    const isTurnHolderOnThisDoc =
      Boolean(collab && collab.mode === 'turn_taking' && collab.holderId && collab.holderId === store.me?.id);

    const nextPanels = store.panels.map((p) =>
      p.panelId === panelId ? { ...p, docId, page } : p
    );
    store.setLayout({ panelCount: store.panelCount, panels: nextPanels });
    const isPrimaryLiveGrid = panelId === 'p1';
    if (isPrimaryLiveGrid) {
      store.setActiveView(docId, page);
    }
    if (isCreator) {
      sendWs({ type: 'LAYOUT_UPDATE', panelCount: store.panelCount, panels: nextPanels });
      if (isPrimaryLiveGrid) {
        sendWs({ type: 'PRESENTER_NAVIGATE', docId, page });
      }
    } else if (isPrimaryLiveGrid && isSameDocPageTurn && isTurnHolderOnThisDoc) {
      // Turn holder can navigate pages on THIS file only and broadcast to everyone (including Creator)
      sendWs({ type: 'PRESENTER_NAVIGATE', docId, page });
    } else if (isPrimaryLiveGrid && store.followPresenter) {
      // Only break Follow Live if the user manually changes Grid 1 (p1).
      // Changing personal Grids 2-4 keeps Grid 1 following the Creator live!
      store.setFollowPresenter(false);
    }
  };

  useSmoothScrollSync({
    containerRef: mainScrollRef,
    isCreator: isCreator && !openPrivateFile,
    followPresenter: store.followPresenter && !openPrivateFile,
    syncedScroll: openPrivateFile ? undefined : store.presenterScrolls['main'],
    onSendScroll:
      isCreator && !openPrivateFile
        ? (scrollRatioY, scrollRatioX) =>
            sendWs({
              type: 'PRESENTER_SCROLL',
              panelId: 'main',
              docId: activeDoc.id,
              scrollRatioY,
              scrollRatioX,
            })
        : undefined,
  });

  const waitingParticipants = store.participants.filter((p) => p.status === 'waiting');
  const admittedParticipants = store.participants.filter((p) => p.status === 'admitted');
  const filteredQuestions = store.questions.filter((q) => {
    if (qaFilter === 'unanswered') return q.resolution_status !== 'understood';
    if (qaFilter === 'mine') return q.isMine;
    return true;
  });

  const isDarkUi = store.boardTheme === 'dark';
  const stagedCount = store.stagedOps.length + Object.keys(store.stagedDocEdits).length;
  const stagedDocIds = Array.from(
    new Set([
      ...store.stagedOps.map((o) => o.docId),
      ...Object.keys(store.stagedDocEdits),
    ])
  );
  const blockingDraftCollab = stagedDocIds
    .map((id) => store.docCollab[id])
    .find(
      (c) =>
        c &&
        c.mode !== 'concurrent' &&
        c.holderId &&
        c.holderId !== store.me?.id
    );

  const publishStagedDrafts = () => {
    const { ops, docEdits } = store.consumeStagedDraftsForPublish();
    for (const op of ops) {
      sendWs({
        type: 'OP_COMMIT',
        opId: op.opId,
        docId: op.docId,
        docVersion: op.docVersion,
        page: op.page,
        kind: op.kind,
        payload: op.payload,
      });
    }
    for (const [docId, edit] of Object.entries(docEdits)) {
      const { updatedAt: _u, ...syncPayload } = edit;
      upsertEphemeralDocEdit(docId, edit, false);
      sendWs({
        type: 'DOC_CONTENT_SYNC',
        docId,
        ...syncPayload,
        isTable: Boolean(syncPayload.isTable),
      });
    }
  };

  return (
    <div
      className={`flex h-[var(--vvh,100dvh)] flex-col overflow-hidden transition-colors tv-safe-frame ${
        isDarkUi ? 'dark bg-[#0F0F12] text-zinc-100' : 'bg-[#F8F7F4] text-[#18181B]'
      }`}
    >
      {/* Zen Mode Minimal Top Bar (Collab Logo + Grid Switcher + Exit Zen ONLY) vs Full 2-Row Studio Header */}
      {zenMode ? (
        <header
          className={`flex h-10 shrink-0 items-center justify-between border-b px-3 transition-colors safe-top safe-x ${
            isDarkUi ? 'border-zinc-800 bg-[#141417]' : 'border-[#E2DFD7] bg-white'
          }`}
        >
          <BrandLogo size="sm" />
          <div className="flex items-center gap-2">
            {voiceJoined && (
              <button
                type="button"
                onClick={() => void applyVoiceMute(!micMuted)}
                title={micMuted ? 'Unmute microphone' : 'Mute microphone'}
                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition ${
                  micMuted
                    ? isDarkUi
                      ? 'border-zinc-700 bg-zinc-900 text-zinc-300'
                      : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#52525B]'
                    : 'border-emerald-500/40 bg-emerald-600 text-white'
                }`}
              >
                {micMuted ? <MicOff className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
                <span>{micMuted ? 'Muted' : 'Mic Live'}</span>
              </button>
            )}
            <div
              title="Switch 1–4 grids"
              className={`inline-flex h-7 items-center gap-0.5 rounded-lg border px-1 text-xs ${
                isDarkUi ? 'border-zinc-800 bg-zinc-900' : 'border-[#E2DFD7] bg-[#F8F7F4]'
              }`}
            >
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => handleSetPanelCount(n)}
                  className={`h-5 w-5 cursor-pointer rounded text-[11px] font-semibold transition ${
                    store.panelCount === n
                      ? isDarkUi
                        ? 'bg-zinc-100 text-[#18181B]'
                        : 'bg-[#18181B] text-white'
                      : isDarkUi
                      ? 'text-zinc-400 hover:bg-zinc-800'
                      : 'text-[#52525B] hover:bg-[#E2DFD7]/60'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setZenMode(false)}
              title="Exit Zen Mode (Esc)"
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-semibold transition ${
                isDarkUi
                  ? 'border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B] hover:bg-[#E2DFD7]'
              }`}
            >
              <X className="h-3 w-3" />
              <span>Exit Zen</span>
              <span className="hidden md:inline rounded bg-black/10 px-1 py-0.5 font-mono text-[9px] dark:bg-white/10">
                Esc
              </span>
            </button>
          </div>
        </header>
      ) : (
      <header
        className={`shrink-0 border-b transition-colors safe-top safe-x ${
          isDarkUi ? 'border-zinc-800 bg-[#141417]' : 'border-[#E2DFD7] bg-white'
        }`}
      >
        {/* Row 1: Brand + Live Status (Left) & 5 Essential Controls (Right) */}
        <div className="flex h-12 items-center justify-between gap-2 px-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <BrandLogo size="sm" hideWordmarkOnMobile />
            <span
              title={store.connectionState === 'saved' ? 'Connected & synced' : 'Reconnecting...'}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                store.connectionState === 'saved'
                  ? isDarkUi
                    ? 'bg-emerald-950/60 text-emerald-300'
                    : 'bg-[#F0FDF4] text-[#15803D]'
                  : isDarkUi
                  ? 'bg-amber-950/60 text-amber-300'
                  : 'bg-[#FFFBEB] text-[#B45309]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  store.connectionState === 'saved' ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span className="hidden sm:inline">
                {store.connectionState === 'saved' ? 'Live' : 'Reconnecting'}
              </span>
            </span>

            {waitingParticipants.length > 0 && isCreator && (
              <button
                onClick={() => setDrawerTab('participants')}
                className="shrink-0 cursor-pointer rounded-full bg-[#2563EB] px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-[#1D4ED8]"
              >
                {waitingParticipants.length} waiting
              </button>
            )}
            {slowDownCount > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FFFBEB] px-2 py-0.5 text-[11px] font-medium text-[#B45309]">
                <span>{slowDownCount} slow</span>
                {isCreator && (
                  <button onClick={() => sendWs({ type: 'SLOW_DOWN_CLEAR' })} className="underline">
                    Ack
                  </button>
                )}
              </span>
            )}
          </div>

          {/* Right Controls: Clean, spacious, zero crowding */}
          <div className="relative flex shrink-0 items-center gap-1.5">
            {/* Compact 1-4 Grid Selector — Available to ALL Roles (Creator, Editors & Students) on Desktop, Tablet & Mobile */}
            <div
              title="Choose 1–4 resizable grids (Grid 1 is the Live Board; Grids 2–4 are your personal multitasking grids)"
              className={`inline-flex h-8 items-center gap-0.5 rounded-lg border px-1 text-xs ${
                isDarkUi ? 'border-zinc-800 bg-zinc-900' : 'border-[#E2DFD7] bg-[#F8F7F4]'
              }`}
            >
              <LayoutGrid className={`mx-0.5 hidden h-3.5 w-3.5 sm:block ${isDarkUi ? 'text-zinc-400' : 'text-[#52525B]'}`} />
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => handleSetPanelCount(n)}
                  className={`h-6 w-5 sm:w-6 cursor-pointer rounded-md text-[11px] sm:text-xs font-semibold transition ${
                    store.panelCount === n
                      ? isDarkUi
                        ? 'bg-zinc-100 text-[#18181B]'
                        : 'bg-[#18181B] text-white'
                      : isDarkUi
                      ? 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
                      : 'text-[#52525B] hover:bg-[#E2DFD7]/60'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>

            {/* Follow Live / Following (Always visible, 1-click for Editors & Students) */}
            {!isCreator && (
              <button
                onClick={() => {
                  const next = !store.followPresenter;
                  if (next) handleClosePrivateFile();
                  store.setFollowPresenter(next);
                }}
                title={
                  store.followPresenter
                    ? 'Following presenter live — click to explore in Free View'
                    : 'Free View — click to snap smoothly back to presenter live flow'
                }
                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition ${
                  store.followPresenter
                    ? isDarkUi
                      ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/60'
                      : 'border-[#15803D]/30 bg-[#F0FDF4] text-[#15803D] hover:bg-emerald-100'
                    : isDarkUi
                    ? 'border-blue-500/40 bg-blue-950/50 text-blue-300 hover:bg-blue-900/60'
                    : 'border-[#2563EB]/30 bg-[#EFF6FF] text-[#2563EB] hover:bg-blue-100'
                }`}
              >
                <Radio className="h-3.5 w-3.5" />
                <span>{store.followPresenter ? 'Following' : 'Follow Live'}</span>
              </button>
            )}

            {/* Invite (Creator) */}
            {isCreator && (
              <div className="relative">
                <button
                  onClick={() => {
                    setShowInviteMenu((v) => !v);
                    setShowTimerMenu(false);
                    setShowHostMenu(false);
                    setShowAddMenu(false);
                  }}
                  title="Class join link & 6-character password"
                  className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition ${
                    showInviteMenu
                      ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                      : isDarkUi
                      ? 'border-zinc-800 bg-zinc-900 text-zinc-100 hover:bg-zinc-800'
                      : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5 text-[#2563EB]" />
                  <span className="hidden sm:inline">Invite</span>
                </button>
                {showInviteMenu && (
                  <CreatorInviteCard
                    roomId={roomId}
                    roomTitle={roomTitle || undefined}
                    passcode={roomPasscode}
                    onPasscodeGenerated={setRoomPasscode}
                    variant="popover"
                    onClose={() => setShowInviteMenu(false)}
                  />
                )}
              </div>
            )}

            {/* People */}
            <button
              onClick={() => setDrawerTab(drawerTab === 'participants' ? null : 'participants')}
              className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
                drawerTab === 'participants'
                  ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                  : isDarkUi
                  ? 'border-zinc-800 bg-zinc-900 text-zinc-100 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
              }`}
              title="Participants & permissions"
            >
              <Users className="h-3.5 w-3.5" />
              <span>{admittedParticipants.length}</span>
            </button>

            {/* Personal Light / Dark Theme (Single clean toggle) */}
            {store.me && (
              <VoiceControlBar
                myId={store.me.id}
                myRole={store.me.role}
                isDark={isDarkUi}
                joined={voiceJoined}
                joining={voiceJoining}
                isMuted={micMuted}
                isSpeaking={voiceSpeaking}
                micLevel={voiceMicLevel}
                pttMode={voicePttMode}
                targetMode={voiceTargetMode}
                targetIds={voiceTargetIds}
                peers={voicePeers}
                allowStudentsAll={voiceAllowStudentsAll}
                spatialEnabled={voiceSpatial}
                priorityDuckingEnabled={voiceDucking}
                aiAncEnabled={voiceAiAnc}
                onSetAiAnc={(enabled) => {
                  setVoiceAiAnc(enabled);
                  void voiceEngineRef.current?.setNeuralAnc?.(enabled).then((ok) => {
                    if (enabled && !ok) setVoiceAiAnc(false);
                  });
                }}
                error={voiceError}
                autoplayBlocked={voiceAutoplayBlocked}
                micAvailable={voiceMicAvailable}
                onUnlockAudio={() => voiceEngineRef.current?.resumePlayback?.()}
                onRetryMic={() => void voiceEngineRef.current?.retryMicrophone?.()}
                onJoin={() => void joinQuietVoice()}
                onLeave={leaveQuietVoice}
                onToggleMute={toggleVoiceMute}
                onPttStart={() => applyVoiceMute(false)}
                onPttEnd={() => applyVoiceMute(true)}
                onSetPttMode={(ptt) => {
                  setVoicePttMode(ptt);
                  if (ptt) applyVoiceMute(true);
                }}
                onSetTarget={handleSetVoiceTarget}
                onSetSpatial={(enabled) => {
                  setVoiceSpatial(enabled);
                  voiceEngineRef.current?.setAudioPreferences({ spatialEnabled: enabled });
                }}
                onSetPriorityDucking={(enabled) => {
                  setVoiceDucking(enabled);
                  voiceEngineRef.current?.setAudioPreferences({ priorityDuckingEnabled: enabled });
                }}
                onMutePeer={
                  isCreator
                    ? (participantId) =>
                        sendWs({
                          type: 'VOICE_MODERATE',
                          action: 'mute_peer',
                          targetParticipantId: participantId,
                        })
                    : undefined
                }
                onToggleAllowStudentsAll={
                  isCreator
                    ? (enabled) =>
                        sendWs({
                          type: 'VOICE_MODERATE',
                          action: 'allow_students_all',
                          enabled,
                        })
                    : undefined
                }
                isRecordingAudio={voiceRecordingAudio}
                onToggleRecordAudio={
                  isCreator ? () => void handleToggleVoiceRecordAudio() : undefined
                }
              />
            )}

            <button
              type="button"
              onClick={() => {
                setDrawerTab(null);
                setShowHostMenu(false);
                setShowAddMenu(false);
                setShowInviteMenu(false);
                setShowTimerMenu(false);
                setZenMode(true);
              }}
              className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border px-2 text-xs font-semibold transition ${
                isDarkUi
                  ? 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#52525B] hover:bg-[#F1EFEA]'
              }`}
              title="Zen Mode — Hide all tools & focus on grids only (Shortcut: Esc)"
            >
              <Eye className="h-3.5 w-3.5 text-[#2563EB]" />
              <span className="hidden xl:inline">Zen</span>
            </button>

            <button
              onClick={() => store.setBoardTheme(isDarkUi ? 'paper' : 'dark')}
              className={`hidden sm:inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition ${
                isDarkUi
                  ? 'border-zinc-800 bg-zinc-900 text-amber-300 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#52525B] hover:bg-[#F1EFEA]'
              }`}
              title={isDarkUi ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {isDarkUi ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {/* Session Studio Menu (Timer, Voice, Audio, Captions, Record, Share, End Class) */}
            <div className="relative">
              <button
                onClick={() => {
                  setShowHostMenu((v) => !v);
                  setShowAddMenu(false);
                  setShowInviteMenu(false);
                  setShowTimerMenu(false);
                }}
                title="Session tools: Timer, Voice, Sound, Recording & Screen Share"
                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
                  showHostMenu || timerState.running || isRecording || isScreenShareActive || voiceJoined
                    ? 'border-[#2563EB]/50 bg-[#EFF6FF] text-[#2563EB] dark:bg-blue-950/40 dark:text-blue-300'
                    : isDarkUi
                    ? 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
                }`}
              >
                <MoreHorizontal className="h-4 w-4" />
                {timerState.running ? (
                  <span className="font-mono text-[11px] font-semibold">
                    {formatTimerClock(displayRemainingSec)}
                  </span>
                ) : isRecording ? (
                  <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />
                ) : (
                  <span className="hidden sm:inline">Tools</span>
                )}
              </button>

              {showHostMenu && (
                <>
                  <div
                    onClick={() => setShowHostMenu(false)}
                    className="fixed inset-0 z-30 bg-black/35 md:hidden"
                  />
                  <div
                    className={`fixed inset-x-3 bottom-3 z-40 max-h-[82dvh] space-y-1.5 overflow-y-auto rounded-2xl border p-2.5 text-xs shadow-2xl safe-pb-dock md:absolute md:inset-auto md:right-0 md:top-10 md:w-60 md:rounded-xl md:p-2 md:pb-2 ${
                      isDarkUi
                        ? 'border-zinc-700 bg-[#1B1B20] text-zinc-100'
                        : 'border-[#E2DFD7] bg-white text-[#18181B]'
                    }`}
                  >
                  <button
                    onClick={() => {
                      store.setBoardTheme(isDarkUi ? 'paper' : 'dark');
                      setShowHostMenu(false);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 sm:hidden ${
                      isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      {isDarkUi ? <Sun className="h-3.5 w-3.5 text-amber-300" /> : <Moon className="h-3.5 w-3.5" />}
                      {isDarkUi ? 'Light Mode' : 'Dark Mode'}
                    </span>
                    <span className="text-[11px] opacity-70">{isDarkUi ? 'Dark' : 'Light'}</span>
                  </button>
                  <p className="px-2 pt-0.5 text-[10px] font-semibold uppercase tracking-wider opacity-60">
                    Focus &amp; Audio
                  </p>
                  <button
                    onClick={() => {
                      setShowHostMenu(false);
                      setShowTimerMenu(true);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 ${
                      isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <Timer className="h-3.5 w-3.5 text-[#2563EB]" />
                      Focus Timer
                    </span>
                    <span className="font-mono text-[11px] font-semibold opacity-80">
                      {formatTimerClock(displayRemainingSec)}
                    </span>
                  </button>

                  <button
                    onClick={() => setNotifMuted((m) => !m)}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 ${
                      isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      {notifMuted ? <BellOff className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
                      Notification Sound
                    </span>
                    <span className="text-[11px] font-semibold opacity-75">
                      {notifMuted ? 'Muted' : 'On'}
                    </span>
                  </button>

                  {!isCreator && (
                    <button
                      onClick={() => setLowDataMode((v) => !v)}
                      className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 ${
                        isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                      }`}
                    >
                      <span>Low-Data Mode</span>
                      <span className="text-[11px] font-semibold text-emerald-600">
                        {lowDataMode ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  )}

                  {supportsScreenShare && (
                    <button
                      onClick={() => {
                        if (isMyScreenSharing) void stopScreenShare();
                        else void startScreenShare();
                        setShowHostMenu(false);
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 ${
                        isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <Monitor className="h-3.5 w-3.5 text-[#2563EB]" />
                        {canIScreenShare ? 'Screen Share' : 'Request Screen Share'}
                      </span>
                      <span
                        className={`text-[11px] font-semibold ${
                          isMyScreenSharing ? 'text-[#B91C1C]' : 'text-[#2563EB]'
                        }`}
                      >
                        {isMyScreenSharing ? 'Stop' : canIScreenShare ? 'Start' : 'Ask'}
                      </span>
                    </button>
                  )}

                  {isCreator && (
                    <>
                      <div className={`my-1 h-px ${isDarkUi ? 'bg-zinc-800' : 'bg-[#E2DFD7]'}`} />
                      <p className="px-2 pt-0.5 text-[10px] font-semibold uppercase tracking-wider opacity-60">
                        Host Studio
                      </p>
                      <button
                        onClick={() => {
                          setShowHostMenu(false);
                          setConfirmLeaveKind('end');
                        }}
                        className="mt-1 w-full cursor-pointer rounded-lg bg-[#FEF2F2] px-2.5 py-2 text-left font-semibold text-[#B91C1C] hover:bg-red-100"
                      >
                        End Class for All
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => {
                      setShowHostMenu(false);
                      setConfirmLeaveKind('leave');
                    }}
                    className={`mt-1 flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 font-medium sm:hidden ${
                      isDarkUi ? 'bg-zinc-800 text-zinc-100' : 'bg-[#F8F7F4] text-[#18181B]'
                    }`}
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Leave Classroom
                  </button>
                </div>
                </>
              )}

              {showTimerMenu && (
                <FocusPomodoroBar
                  roomId={roomId}
                  canControl={isCreator || canEdit}
                  timer={timerState}
                  displayRemainingSec={displayRemainingSec}
                  noise={focusNoise}
                  onChangeNoise={setFocusNoise}
                  onUpdateTimer={(next) => {
                    timerDoneChimeRef.current = false;
                    setTimerState({ ...next, updatedAt: Date.now() });
                    sendWs({ type: 'TIMER_UPDATE', ...next });
                  }}
                  onClose={() => setShowTimerMenu(false)}
                />
              )}
            </div>

            {/* Leave */}
            <button
              onClick={() => setConfirmLeaveKind('leave')}
              className={`hidden sm:inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
                isDarkUi
                  ? 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
              }`}
              title="Leave & Download Session Pack"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Leave</span>
            </button>
          </div>
        </div>

        {/* Row 2: Clean Class Materials & Private Files Strip */}
        <div
          className={`flex items-center justify-between gap-2 border-t px-3 py-1.5 sm:px-4 ${
            isDarkUi ? 'border-zinc-800 bg-[#18181D]' : 'border-[#E2DFD7] bg-[#F8F7F4]'
          }`}
        >
          <div
            onWheel={(e) => {
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                e.currentTarget.scrollLeft += e.deltaY;
              }
            }}
            className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
          >
            {store.documents.map((doc, idx) => {
              const isLive = !openPrivateFile && activeDoc.id === doc.id;
              const othersOnDoc = fileActivity.filter(
                (fa) => fa.docId === doc.id && fa.participantId !== store.me?.id
              );
              const activityTooltip =
                othersOnDoc.length > 0
                  ? `${doc.title} · Working here: ${othersOnDoc.map((o) => o.displayName).join(', ')}`
                  : doc.title;
              return (
                <div
                  key={doc.id}
                  className={`inline-flex shrink-0 items-center rounded-lg text-xs font-medium transition ${
                    isLive
                      ? isDarkUi
                        ? 'bg-zinc-100 text-[#18181B]'
                        : 'bg-[#18181B] text-white'
                      : othersOnDoc.length > 0
                      ? isDarkUi
                        ? 'border border-amber-500/60 bg-amber-950/30 text-amber-200 hover:text-white'
                        : 'border border-amber-400/80 bg-amber-50/70 text-[#18181B]'
                      : isDarkUi
                      ? 'border border-zinc-800 bg-zinc-900 text-zinc-300 hover:text-white'
                      : 'border border-[#E2DFD7] bg-white text-[#52525B] hover:text-[#18181B]'
                  }`}
                >
                  <button
                    onClick={() => {
                      handleClosePrivateFile();
                      handleChangePanelDoc(store.panels[0]?.panelId ?? 'p1', doc.id, 1);
                    }}
                    title={activityTooltip}
                    className="inline-flex cursor-pointer items-center gap-1.5 px-2.5 py-1"
                  >
                    <span className="max-w-[120px] truncate sm:max-w-[180px]">
                      {idx + 1}. {doc.kind === 'whiteboard' ? 'Whiteboard' : doc.title}
                    </span>
                    {isLive && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
                    {othersOnDoc.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
                        <span className="max-w-[68px] truncate">
                          {othersOnDoc.length === 1
                            ? othersOnDoc[0].displayName
                            : `${othersOnDoc[0].displayName} +${othersOnDoc.length - 1}`}
                        </span>
                      </span>
                    )}
                  </button>
                  {canEdit && doc.kind !== 'whiteboard' && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        const promptMsg = isCreator
                          ? `Delete "${doc.title}" from class materials?`
                          : `Request creator approval to delete "${doc.title}"?`;
                        if (window.confirm(promptMsg)) {
                          sendWs({ type: 'DELETE_DOCUMENT', docId: doc.id });
                        }
                      }}
                      title={isCreator ? `Delete ${doc.title}` : `Request to delete ${doc.title}`}
                      className={`mr-1 cursor-pointer rounded p-0.5 transition ${
                        isLive
                          ? isDarkUi
                            ? 'text-zinc-600 hover:bg-black/10 hover:text-black'
                            : 'text-zinc-300 hover:bg-white/15 hover:text-white'
                          : 'text-[#71717A] hover:bg-red-50 hover:text-red-600'
                      }`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}

            <span className={`mx-0.5 h-4 w-px shrink-0 ${isDarkUi ? 'bg-zinc-700' : 'bg-[#D4D0C5]'}`} />
            {privateFiles.map((pf) => {
              const isSelected = openPrivateFile?.file.id === pf.id;
              return (
                <div
                  key={pf.id}
                  className={`inline-flex shrink-0 items-center rounded-lg text-xs font-medium transition ${
                    isSelected
                      ? 'bg-emerald-700 text-white'
                      : isDarkUi
                      ? 'border border-emerald-800/60 bg-emerald-950/40 text-emerald-200 hover:bg-emerald-950/70'
                      : 'border border-emerald-200 bg-emerald-50/70 text-emerald-900 hover:bg-emerald-100/80'
                  }`}
                >
                  <button
                    onClick={() => handleOpenPrivateFile(pf)}
                    title={`Private file (only you can see): ${pf.name}`}
                    className="inline-flex cursor-pointer items-center gap-1.5 px-2.5 py-1"
                  >
                    <Lock className="h-3 w-3 shrink-0" />
                    <span className="max-w-[120px] truncate sm:max-w-[160px]">{pf.name}</span>
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (window.confirm(`Delete private file "${pf.name}" from this device?`)) {
                        void handleDeletePrivateFile(pf.id);
                      }
                    }}
                    title={`Delete private file ${pf.name}`}
                    className="mr-1 cursor-pointer rounded p-0.5 opacity-75 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
            <label
              title="Add a private file stored only on your device"
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-dashed px-2 py-1 text-xs font-medium transition ${
                isDarkUi
                  ? 'border-emerald-700 bg-transparent text-emerald-300 hover:bg-emerald-950/50'
                  : 'border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-50'
              }`}
            >
              <Lock className="h-3 w-3" /> + Private
              <input type="file" className="hidden" onChange={handleAddPrivateFile} />
            </label>
          </div>

          {canEdit && (
            <div className="relative shrink-0">
              <button
                onClick={() => {
                  setShowAddMenu((v) => !v);
                  setShowHostMenu(false);
                  setShowInviteMenu(false);
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#2563EB] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
              >
                <Plus className="h-3.5 w-3.5" /> Add File
              </button>
              {showAddMenu && (
                <>
                  <div
                    onClick={() => setShowAddMenu(false)}
                    className="fixed inset-0 z-30 bg-black/35 md:hidden"
                  />
                  <div
                    className={`fixed inset-x-3 bottom-3 z-40 space-y-1 rounded-2xl border p-2 text-xs shadow-2xl safe-pb-dock md:absolute md:inset-auto md:right-0 md:top-9 md:w-44 md:rounded-xl md:p-1.5 md:pb-1.5 ${
                      isDarkUi
                        ? 'border-zinc-700 bg-[#1B1B20] text-zinc-100'
                        : 'border-[#E2DFD7] bg-white text-[#18181B]'
                    }`}
                  >
                  <label
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                      isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5 text-[#2563EB]" /> Upload PDF
                    <input type="file" accept="application/pdf" className="hidden" onChange={(e) => { setShowAddMenu(false); void handleUploadMaterial(e, 'pdf'); }} />
                  </label>
                  <label
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                      isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-[#2563EB]" /> Upload Image
                    <input type="file" accept="image/*" className="hidden" onChange={(e) => { setShowAddMenu(false); void handleUploadMaterial(e, 'image'); }} />
                  </label>
                  <label
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                      isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <VideoIcon className="h-3.5 w-3.5 text-[#2563EB]" /> Upload Video
                    <input type="file" accept="video/*" className="hidden" onChange={(e) => { setShowAddMenu(false); void handleUploadMaterial(e, 'video'); }} />
                  </label>
                  <label
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 ${
                      isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5 text-[#2563EB]" /> Code / Any File
                    <input type="file" className="hidden" onChange={(e) => { setShowAddMenu(false); void handleUploadMaterial(e, 'other'); }} />
                  </label>
                </div>
                </>
              )}
            </div>
          )}
        </div>
      </header>
      )}

      {!zenMode && roomExpiryWarning && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/60 dark:text-amber-100">
          <span>
            <strong>3-Hour Safety Notice:</strong> This classroom will auto-end at{' '}
            <strong>
              {new Date(roomExpiryWarning.autoEndAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </strong>{' '}
            (followed by a 20-minute Download Window before files auto-clear).
          </span>
          <div className="flex items-center gap-2">
            {isCreator && (
              <button
                type="button"
                onClick={() => {
                  sendWs({ type: 'EXTEND_ROOM' });
                  setRoomExpiryWarning(null);
                }}
                className="cursor-pointer rounded-md bg-[#2563EB] px-2.5 py-1 font-semibold text-white hover:bg-[#1D4ED8]"
              >
                Extend +1 hr
              </button>
            )}
            <button
              type="button"
              onClick={() => setRoomExpiryWarning(null)}
              className="cursor-pointer rounded-md border border-amber-400/50 px-2 py-1 text-[11px] font-medium hover:bg-amber-100/60 dark:hover:bg-amber-900/40"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {!zenMode && screenShareRequest && isCreator && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-200 bg-[#EFF6FF] px-4 py-2 text-xs text-[#18181B] dark:border-blue-900/60 dark:bg-blue-950/50 dark:text-zinc-100">
          <span>
            <strong>{screenShareRequest.displayName}</strong> wants to share their screen.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                sendWs({
                  type: 'DECIDE_SCREEN_SHARE',
                  participantId: screenShareRequest.participantId,
                  approve: true,
                });
                setScreenShareRequest(null);
              }}
              className="cursor-pointer rounded-md bg-[#2563EB] px-2.5 py-1 font-semibold text-white hover:bg-[#1D4ED8]"
            >
              Approve
            </button>
            <button
              type="button"
              onClick={() => {
                sendWs({
                  type: 'DECIDE_SCREEN_SHARE',
                  participantId: screenShareRequest.participantId,
                  approve: false,
                });
                setScreenShareRequest(null);
              }}
              className="cursor-pointer rounded-md border border-[#E2DFD7] bg-white px-2.5 py-1 font-medium text-[#52525B] hover:text-[#18181B] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
            >
              Decline
            </button>
          </div>
        </div>
      )}
      {!zenMode && deleteDocRequest && isCreator && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-[#18181B] dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-zinc-100">
          <span>
            <strong>{deleteDocRequest.requesterName}</strong> made a deletion request for{' '}
            <strong>{deleteDocRequest.docTitle}</strong>.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                sendWs({
                  type: 'DELETE_DOC_DECISION',
                  docId: deleteDocRequest.docId,
                  requesterId: deleteDocRequest.requesterId,
                  requesterName: deleteDocRequest.requesterName,
                  approve: true,
                });
                setDeleteDocRequest(null);
              }}
              className="cursor-pointer rounded-md bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700"
            >
              Approve
            </button>
            <button
              type="button"
              onClick={() => {
                sendWs({
                  type: 'DELETE_DOC_DECISION',
                  docId: deleteDocRequest.docId,
                  requesterId: deleteDocRequest.requesterId,
                  requesterName: deleteDocRequest.requesterName,
                  approve: false,
                });
                setDeleteDocRequest(null);
              }}
              className="cursor-pointer rounded-md border border-[#E2DFD7] bg-white px-2.5 py-1 font-medium text-[#52525B] hover:text-[#18181B] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
            >
              Decline
            </button>
          </div>
        </div>
      )}
      {editRequest && isCreator && (
        <div className="flex items-center justify-between bg-[#EFF6FF] px-4 py-1.5 text-xs text-[#18181B] border-b border-[#E2DFD7]">
          <span>
            <strong>{editRequest.displayName}</strong> is requesting editing access.
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                sendWs({
                  type: 'TOGGLE_EDIT',
                  participantId: editRequest.participantId,
                  canEdit: true,
                });
                setEditRequest(null);
              }}
              className="rounded bg-[#2563EB] px-2.5 py-0.5 font-semibold text-white"
            >
              Grant
            </button>
            <button onClick={() => setEditRequest(null)} className="text-[#52525B]">
              Dismiss
            </button>
          </div>
        </div>
      )}
      {templateRequest && isCreator && (
        <div className="flex items-center justify-between border-b border-[#E2DFD7] bg-[#EFF6FF] px-4 py-1.5 text-xs text-[#18181B]">
          <span>
            <strong>{templateRequest.requesterName}</strong> wants to switch the shared board to{' '}
            <strong className="capitalize">{templateRequest.template}</strong>.
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                sendWs({
                  type: 'BOARD_TEMPLATE_DECIDE',
                  requesterId: templateRequest.requesterId,
                  template: templateRequest.template,
                  approved: true,
                });
                setTemplateRequest(null);
              }}
              className="cursor-pointer rounded bg-[#15803D] px-2.5 py-0.5 font-semibold text-white hover:bg-emerald-700"
            >
              Approve
            </button>
            <button
              onClick={() => {
                sendWs({
                  type: 'BOARD_TEMPLATE_DECIDE',
                  requesterId: templateRequest.requesterId,
                  template: templateRequest.template,
                  approved: false,
                });
                setTemplateRequest(null);
              }}
              className="cursor-pointer text-[#52525B] hover:text-[#18181B]"
            >
              Decline
            </button>
          </div>
        </div>
      )}
      {store.bannerNotice && (
        <div className="flex items-center justify-between bg-[#FFFBEB] px-4 py-1.5 text-xs text-[#B45309] border-b border-[#E2DFD7]">
          <span>{store.bannerNotice}</span>
          <button onClick={() => store.setBannerNotice(null)} className="font-semibold">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Workspace + Collapsible Side Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main
          ref={mainScrollRef}
          className={`relative flex min-h-0 flex-1 flex-col overflow-hidden p-2 sm:p-2.5 transition-colors ${
            isDarkUi ? 'bg-[#0F0F12]' : 'bg-[#F8F7F4]'
          }`}
        >
          {/* Adaptive Studio Toolbar: Top Floating Bar on Tablet/Desktop (>=768px), Thumb-Zone Bottom Dock on Mobile (<768px) — Hidden in Zen Mode */}
          {!zenMode && (canEdit || Boolean(openPrivateFile)) && (
            <div className="relative z-20 order-last mx-auto mt-1.5 flex w-full max-w-full shrink-0 items-center justify-center safe-bottom lg:order-first lg:mb-2 lg:mt-0 lg:w-auto lg:pb-0">
              <div
                className={`no-scrollbar flex max-w-full flex-nowrap items-center gap-0.5 overflow-x-auto rounded-xl border px-1.5 py-1 shadow-xs lg:flex-wrap lg:justify-center lg:overflow-visible ${
                  isDarkUi
                    ? 'border-zinc-800 bg-[#1B1B20] text-zinc-100'
                    : 'border-[#E2DFD7] bg-white text-[#18181B]'
                }`}
              >
                {[
                  { id: 'select', icon: MousePointer2, label: 'Select, Move & Edit Text (V)' },
                  { id: 'pen', icon: PenTool, label: 'Pen (P)' },
                  { id: 'highlighter', icon: Highlighter, label: 'Highlighter (H)' },
                  { id: 'arrow', icon: ArrowUpRight, label: 'Arrow (A)' },
                  { id: 'rect', icon: Square, label: 'Rectangle (R)' },
                  { id: 'text', icon: Type, label: 'Text Label (T)' },
                  { id: 'eraser', icon: Eraser, label: 'Eraser (E)' },
                  { id: 'laser', icon: Sparkles, label: 'Laser Pointer (L)' },
                ].map((t) => (
                  <button
                    key={t.id}
                    onClick={() => store.setTool(t.id as any)}
                    title={t.label}
                    className={`cursor-pointer rounded-lg p-1.5 transition ${
                      store.tool === t.id
                        ? isDarkUi
                          ? 'bg-blue-500/20 text-blue-400'
                          : 'bg-[#EFF6FF] text-[#2563EB]'
                        : isDarkUi
                        ? 'text-zinc-300 hover:bg-zinc-800'
                        : 'text-[#52525B] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <t.icon className="h-4 w-4" />
                  </button>
                ))}

                <div className={`mx-1 h-4 w-px ${isDarkUi ? 'bg-zinc-700' : 'bg-[#E2DFD7]'}`} />

                {/* Compact Style Popover Trigger (Color + Size + Paper Template) */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setShowStyleMenu((v) => !v)}
                    title="Color, stroke thickness, text size & paper template"
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                      showStyleMenu
                        ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB] dark:bg-blue-950/40 dark:text-blue-300'
                        : isDarkUi
                        ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                        : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <span
                      className="h-3 w-3 rounded-full border border-black/15"
                      style={{
                        backgroundColor:
                          isDarkUi && store.color === '#18181B' ? '#F4F4F5' : store.color,
                      }}
                    />
                    <span className="font-mono text-[10px]">
                      {store.tool === 'text' ? `${store.fontSize}px` : `${store.strokeSize}px`}
                    </span>
                    <ChevronDown className="h-3 w-3 opacity-65" />
                  </button>

                  {showStyleMenu && (
                    <>
                      <div
                        onClick={() => setShowStyleMenu(false)}
                        className="fixed inset-0 z-30 bg-black/35 lg:hidden"
                      />
                      <div
                        className={`fixed inset-x-3 bottom-16 z-40 max-h-[75dvh] space-y-3 overflow-y-auto rounded-2xl border p-3.5 text-xs shadow-2xl safe-pb-dock lg:absolute lg:inset-auto lg:left-1/2 lg:top-10 lg:w-64 lg:-translate-x-1/2 lg:rounded-xl lg:p-3 lg:pb-3 ${
                          isDarkUi
                            ? 'border-zinc-700 bg-[#1B1B20] text-zinc-100'
                            : 'border-[#E2DFD7] bg-white text-[#18181B]'
                        }`}
                      >
                      <div>
                        <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider opacity-60">
                          Color
                        </p>
                        <div className="flex items-center gap-2">
                          {['#18181B', '#2563EB', '#DC2626', '#16A34A'].map((c) => {
                            const displayColor = isDarkUi && c === '#18181B' ? '#F4F4F5' : c;
                            return (
                              <button
                                key={c}
                                onClick={() => store.setColor(c)}
                                className={`h-6 w-6 cursor-pointer rounded-full border ${
                                  store.color === c
                                    ? 'ring-2 ring-[#2563EB] ring-offset-2'
                                    : isDarkUi
                                    ? 'border-zinc-600'
                                    : 'border-[#E2DFD7]'
                                }`}
                                style={{ backgroundColor: displayColor }}
                              />
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="text-[10px] font-semibold uppercase tracking-wider opacity-60">
                            {store.tool === 'text' ? 'Text Size' : 'Thickness'}
                          </span>
                          <span className="font-mono text-[11px] font-semibold">
                            {store.tool === 'text' ? `${store.fontSize}px` : `${store.strokeSize}px`}
                          </span>
                        </div>
                        {store.tool === 'text' ? (
                          <input
                            type="range"
                            min={10}
                            max={56}
                            step={2}
                            value={store.fontSize}
                            onChange={(e) => store.setFontSize(Number(e.target.value))}
                            className="h-1.5 w-full cursor-pointer accent-[#2563EB]"
                          />
                        ) : (
                          <div className="space-y-2">
                            <div className="flex items-center gap-1.5">
                              {[2, 4, 8, 14].map((sz) => (
                                <button
                                  key={sz}
                                  type="button"
                                  onClick={() => store.setStrokeSize(sz)}
                                  className={`flex h-7 flex-1 cursor-pointer items-center justify-center rounded-md border text-[10px] font-semibold ${
                                    store.strokeSize === sz
                                      ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]'
                                      : isDarkUi
                                      ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                                      : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                                  }`}
                                >
                                  {sz}px
                                </button>
                              ))}
                            </div>
                            <input
                              type="range"
                              min={1}
                              max={28}
                              step={1}
                              value={store.strokeSize}
                              onChange={(e) => store.setStrokeSize(Number(e.target.value))}
                              className="h-1.5 w-full cursor-pointer accent-[#2563EB]"
                            />
                          </div>
                        )}
                      </div>

                      <div>
                        <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider opacity-60">
                          Board Paper
                        </p>
                        <select
                          value={store.boardTemplate}
                          onChange={(e) => {
                            const nextTemplate = e.target.value as
                              | 'blank'
                              | 'dot'
                              | 'grid'
                              | 'ruled'
                              | 'cornell';
                            if (isCreator) {
                              store.setBoardTemplate(nextTemplate);
                            }
                            sendWs({ type: 'BOARD_TEMPLATE_SET', template: nextTemplate });
                          }}
                          className={`w-full rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                            isDarkUi
                              ? 'border-zinc-700 bg-zinc-900 text-zinc-100 [color-scheme:dark]'
                              : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B] [color-scheme:light]'
                          }`}
                        >
                          <option value="blank">Blank</option>
                          <option value="dot">Dot grid</option>
                          <option value="grid">Square grid</option>
                          <option value="ruled">Ruled</option>
                          <option value="cornell">Cornell notes</option>
                        </select>
                      </div>
                    </div>
                    </>
                  )}
                </div>

                <div className={`mx-1 h-4 w-px ${isDarkUi ? 'bg-zinc-700' : 'bg-[#E2DFD7]'}`} />

                <button
                  onClick={() => {
                    const live = useRoomStore.getState();
                    if (!live.undoStagedOperation()) {
                      sendWs({ type: 'OP_UNDO', docId: live.activeDocId });
                    }
                  }}
                  title="Undo my last action on this file (Ctrl+Z)"
                  className={`cursor-pointer rounded-lg p-1.5 ${
                    isDarkUi ? 'text-zinc-300 hover:bg-zinc-800' : 'text-[#52525B] hover:bg-[#F1EFEA]'
                  }`}
                >
                  <Undo2 className="h-4 w-4" />
                </button>
                <button
                  onClick={() => {
                    const live = useRoomStore.getState();
                    if (!live.redoStagedOperation()) {
                      sendWs({ type: 'OP_REDO', docId: live.activeDocId });
                    }
                  }}
                  title="Redo my last undone action on this file (Ctrl+Y)"
                  className={`cursor-pointer rounded-lg p-1.5 ${
                    isDarkUi ? 'text-zinc-300 hover:bg-zinc-800' : 'text-[#52525B] hover:bg-[#F1EFEA]'
                  }`}
                >
                  <Redo2 className="h-4 w-4" />
                </button>

                <div className={`mx-1 h-4 w-px ${isDarkUi ? 'bg-zinc-700' : 'bg-[#E2DFD7]'}`} />

                {/* Clean Private Draft / Live Direct Pill (Press Ctrl+S when done to Push Live) */}
                <button
                  type="button"
                  onClick={() => {
                    if (store.draftMode && stagedCount > 0) {
                      setSwitchToLiveAfterModal(true);
                      setShowDraftPushModal(true);
                      return;
                    }
                    store.setDraftMode(!store.draftMode);
                  }}
                  title={
                    store.draftMode
                      ? 'Private Draft ON — Work silently without showing others. Press Ctrl+S when done to Push Live or Discard.'
                      : 'Live Direct ON — Changes reflect live immediately. Click to work in Private Draft mode.'
                  }
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    store.draftMode
                      ? isDarkUi
                        ? 'border-violet-500/50 bg-violet-950/50 text-violet-200 hover:bg-violet-900/60'
                        : 'border-violet-300 bg-violet-50 text-violet-800 hover:bg-violet-100'
                      : isDarkUi
                      ? 'border-emerald-500/50 bg-emerald-950/50 text-emerald-200 hover:bg-emerald-900/60'
                      : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  }`}
                >
                  {store.draftMode ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" />
                      <span>Draft</span>
                    </>
                  ) : (
                    <>
                      <Radio className="h-3.5 w-3.5" />
                      <span>Live</span>
                    </>
                  )}
                </button>

                {store.draftMode && stagedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSwitchToLiveAfterModal(false);
                      setShowDraftPushModal(true);
                    }}
                    title="Press Ctrl+S anytime to Push Live or Discard your private draft"
                    className="ml-0.5 inline-flex cursor-pointer items-center gap-1 rounded-lg bg-violet-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-violet-700"
                  >
                    <span>{stagedCount}</span>
                    <kbd className="hidden rounded bg-white/20 px-1 font-mono text-[9px] sm:inline">
                      Ctrl+S
                    </kbd>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Ctrl+S Private Draft Modal: Push Live vs Don't Push (Zero auto-nagging!) */}
          {showDraftPushModal && canEdit && stagedCount > 0 && (
            <div
              onClick={() => {
                setShowDraftPushModal(false);
                setSwitchToLiveAfterModal(false);
              }}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className={`w-full max-w-sm rounded-2xl border p-5 shadow-2xl ${
                  isDarkUi
                    ? 'border-zinc-700 bg-[#1B1B20] text-zinc-100'
                    : 'border-[#E2DFD7] bg-white text-[#18181B]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="inline-flex items-center gap-1 rounded-full bg-violet-600/15 px-2.5 py-0.5 text-[11px] font-semibold text-violet-600 dark:text-violet-300">
                      <EyeOff className="h-3 w-3" />
                      Private Draft · {stagedCount} {stagedCount === 1 ? 'change' : 'changes'}
                    </span>
                    <h3 className="mt-2 font-display text-base font-bold">
                      Push your draft live?
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowDraftPushModal(false);
                      setSwitchToLiveAfterModal(false);
                    }}
                    className="cursor-pointer rounded-lg p-1 opacity-60 hover:opacity-100"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <p className={`mt-2 text-xs leading-relaxed ${isDarkUi ? 'text-zinc-400' : 'text-[#52525B]'}`}>
                  Your work is still private and hidden from Creator &amp; Students. Nothing will
                  reflect to others unless you click <strong>Push Live</strong>.
                </p>

                {blockingDraftCollab && (
                  <p className="mt-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    <strong>{blockingDraftCollab.holderName || 'A member'}</strong> currently holds
                    the turn on this file. Wait until they click <strong>Stop Turn</strong> before
                    pushing live.
                  </p>
                )}

                <div className="mt-4 flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={Boolean(blockingDraftCollab)}
                    onClick={() => {
                      publishStagedDrafts();
                      if (switchToLiveAfterModal) {
                        store.setDraftMode(false);
                      }
                      setShowDraftPushModal(false);
                      setSwitchToLiveAfterModal(false);
                    }}
                    className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Push Live to Everyone
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        store.discardStagedDrafts();
                        if (switchToLiveAfterModal) {
                          store.setDraftMode(false);
                        }
                        setShowDraftPushModal(false);
                        setSwitchToLiveAfterModal(false);
                      }}
                      className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-xl border px-3 py-2 text-xs font-semibold ${
                        isDarkUi
                          ? 'border-red-500/40 bg-red-950/30 text-red-300 hover:bg-red-950/60'
                          : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                      }`}
                    >
                      Don&apos;t Push
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowDraftPushModal(false);
                        setSwitchToLiveAfterModal(false);
                      }}
                      className={`inline-flex cursor-pointer items-center justify-center rounded-xl border px-3 py-2 text-xs font-medium ${
                        isDarkUi
                          ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                          : 'border-[#E2DFD7] bg-white text-[#52525B] hover:bg-[#F1EFEA]'
                      }`}
                    >
                      Keep Drafting
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 1-4 Panel Collaborative Grid (Live Screen Share lives inside Grid Slot 1 -> zero scroll lock + multi-grid multitasking!) */}
          <div className="mx-auto flex min-h-0 w-full max-w-full flex-1 flex-col gap-3 3xl:max-w-[1680px] 4xl:max-w-[2160px] 5xl:max-w-[3200px]">
            {openPrivateFile ? (
              <div
                className={`flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-xl border shadow-sm ${
                  store.boardTheme === 'dark'
                    ? 'border-emerald-800 bg-[#141417]'
                    : 'border-emerald-200 bg-white'
                }`}
              >
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-emerald-900/15 bg-emerald-950 px-3.5 py-2 text-xs text-white">
                  <div className="flex items-center gap-2 min-w-0">
                    <Lock className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span className="font-semibold">Private Files View</span>
                    <span className="text-emerald-200/80">·</span>
                    <span className="truncate text-emerald-100">{openPrivateFile.file.name}</span>
                    <span className="hidden sm:inline rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200">
                      Only visible to you
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const pf = openPrivateFile.file;
                        let dlUrl = openPrivateFile.objectUrl;
                        let shouldRevoke = false;
                        if (pf.editedText !== undefined) {
                          dlUrl = URL.createObjectURL(
                            new Blob([pf.editedText], { type: 'text/plain;charset=utf-8' })
                          );
                          shouldRevoke = true;
                        } else if (pf.editedTableRows && pf.editedTableRows.length > 0) {
                          const csv = pf.editedTableRows
                            .map((row) =>
                              row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')
                            )
                            .join('\n');
                          dlUrl = URL.createObjectURL(
                            new Blob([csv], { type: 'text/csv;charset=utf-8' })
                          );
                          shouldRevoke = true;
                        }
                        const a = document.createElement('a');
                        a.href = dlUrl;
                        a.download = pf.name;
                        a.click();
                        if (shouldRevoke) setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      <Download className="h-3 w-3" /> Download
                    </button>
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/20">
                      <Plus className="h-3 w-3" /> Add private
                      <input type="file" className="hidden" onChange={handleAddPrivateFile} />
                    </label>
                    <button
                      onClick={handleClosePrivateFile}
                      className="cursor-pointer rounded-md bg-white px-2.5 py-1 text-[11px] font-semibold text-[#18181B] hover:bg-emerald-50"
                    >
                      Back to Class View
                    </button>
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-auto">
                  <UniversalFileSurface
                    url={openPrivateFile.objectUrl}
                    filename={openPrivateFile.file.name}
                    docId={`private:${openPrivateFile.file.id}`}
                    darkMode={store.boardTheme === 'dark'}
                    canLiveEdit={true}
                    hasEditRole={true}
                    canAnnotate={true}
                    syncedEdit={
                      openPrivateFile.file.editedText !== undefined ||
                      openPrivateFile.file.editedTableRows !== undefined
                        ? {
                            textContent: openPrivateFile.file.editedText,
                            tableRows: openPrivateFile.file.editedTableRows,
                            isTable: Boolean(openPrivateFile.file.editedTableRows?.length),
                          }
                        : undefined
                    }
                    onSyncEdit={(edit) => {
                      const updated = {
                        ...openPrivateFile.file,
                        ...(edit.textContent !== undefined ? { editedText: edit.textContent } : {}),
                        ...(edit.tableRows !== undefined ? { editedTableRows: edit.tableRows } : {}),
                        updatedAt: Date.now(),
                      };
                      setOpenPrivateFile((prev) =>
                        prev && prev.file.id === updated.id ? { ...prev, file: updated } : prev
                      );
                      setPrivateFiles((prev) =>
                        prev.map((f) => (f.id === updated.id ? updated : f))
                      );
                      void savePrivateFile(updated);
                    }}
                    annotationOverlay={
                      <AnnotationCanvas
                        docId={`private:${openPrivateFile.file.id}`}
                        docVersion={1}
                        page={1}
                        canEdit={true}
                        onCommitOp={() => {
                          // Persist 100% local private annotations in IndexedDB (never broadcast over WS!)
                          const pDocId = `private:${openPrivateFile.file.id}`;
                          const localOps = useRoomStore
                            .getState()
                            .operations.filter((o) => o.docId === pDocId);
                          const updated = {
                            ...openPrivateFile.file,
                            operationsJson: JSON.stringify(localOps),
                            updatedAt: Date.now(),
                          };
                          setOpenPrivateFile((prev) =>
                            prev && prev.file.id === updated.id ? { ...prev, file: updated } : prev
                          );
                          setPrivateFiles((prev) =>
                            prev.map((f) => (f.id === updated.id ? updated : f))
                          );
                          void savePrivateFile(updated).catch(() => {});
                        }}
                        onCursorMove={() => {}}
                        onAskPin={() => {}}
                      />
                    }
                  />
                </div>
              </div>
            ) : (
              <PanelGrid
                roomId={roomId}
                panelCount={store.panelCount}
                panels={store.panels}
                documents={panelDocuments}
                docEdits={store.docEdits}
                stagedDocEdits={store.stagedDocEdits}
                docCollab={store.docCollab}
                linePresence={store.linePresence}
                draftMode={store.draftMode}
                myParticipantId={store.me?.id}
                presenterScrolls={store.presenterScrolls}
                followPresenter={store.followPresenter}
                remoteCursors={Object.values(remoteCursors)}
                isCreator={isCreator}
                canEdit={canEdit}
                focusedPanelId={focusedPanelId}
                onToggleFocus={setFocusedPanelId}
                onChangePanelDoc={handleChangePanelDoc}
                onCommitOp={(op) => sendWs({ type: 'OP_COMMIT', ...op })}
                onMoveOp={(opId, dx, dy) => sendWs({ type: 'OP_MOVE', opId, dx, dy })}
                onLiveDraw={(docId, docVersion, page, kind, payload) =>
                  sendWs({ type: 'LIVE_DRAW', docId, docVersion, page, kind, payload })
                }
                onCursorMove={(docId, page, x, y, isLaser) =>
                  sendWs({ type: 'CURSOR_MOVE', docId, page, x, y, isLaser })
                }
                onAskPin={(docId, _docVersion, page, x, y) => {
                  store.setActiveView(docId, page);
                  setPendingPin({ x, y });
                  setDrawerTab('qa');
                }}
                onRequestFollow={() => store.setFollowPresenter(true)}
                onSetDocCollabMode={(docId, mode) =>
                  sendWs({ type: 'DOC_COLLAB_MODE_SET', docId, mode })
                }
                onDocTurnAction={(docId, action) => {
                  if (action === 'start') {
                    store.setFollowPresenter(true);
                    store.setDraftMode(false);
                  }
                  sendWs({ type: 'DOC_TURN_ACTION', docId, action });
                }}
                onLineFocus={(docId, line) => {
                  const me = useRoomStore.getState().me;
                  if (me) {
                    upsertEphemeralLineFocus({
                      participantId: me.id,
                      displayName: me.display_name,
                      role: me.role,
                      docId,
                      line,
                      updatedAt: Date.now(),
                    });
                  }
                  if (!useRoomStore.getState().draftMode) {
                    sendWs({ type: 'LINE_FOCUS', docId, line });
                  }
                }}
                onSyncDocEdit={(docId, edit) => {
                  const liveState = useRoomStore.getState();
                  if (liveState.draftMode) {
                    const base = liveState.stagedDocEdits[docId] ?? liveState.docEdits[docId];
                    store.setStagedDocEdit(docId, {
                      ...base,
                      ...edit,
                      isTable: Boolean(edit.isTable ?? base?.isTable),
                      updatedAt: Date.now(),
                    });
                    return;
                  }
                  upsertEphemeralDocEdit(docId, { ...edit, updatedAt: Date.now() }, true);
                  sendWs({ type: 'DOC_CONTENT_SYNC', docId, ...edit });
                }}
                onPresenterScroll={(panelId, docId, scrollRatioY, scrollRatioX, zoom) => {
                  // Only 1st Grid (p1 / p1:inner) is the Shared Live Board broadcast to followers
                  if (!panelId.startsWith('p1')) return;
                  const liveScrolls = useRoomStore.getState().presenterScrolls;
                  const prevScroll = liveScrolls[panelId];
                  const resolvedZoom =
                    typeof zoom === 'number'
                      ? zoom
                      : prevScroll?.docId === docId
                      ? prevScroll?.zoom
                      : undefined;
                  upsertEphemeralScroll(panelId, {
                    docId,
                    scrollRatioY,
                    scrollRatioX,
                    zoom: resolvedZoom,
                    updatedAt: Date.now(),
                  });
                  // Only update Zustand when zoom changes (0 React re-renders while scrolling!)
                  if (
                    typeof zoom === 'number' &&
                    (prevScroll?.docId !== docId || prevScroll?.zoom !== zoom)
                  ) {
                    store.setPresenterScroll(panelId, {
                      docId,
                      scrollRatioY,
                      scrollRatioX,
                      zoom,
                      updatedAt: Date.now(),
                    });
                  }
                  sendWs({
                    type: 'PRESENTER_SCROLL',
                    panelId,
                    docId,
                    scrollRatioY,
                    scrollRatioX,
                    ...(typeof resolvedZoom === 'number' ? { zoom: resolvedZoom } : {}),
                  });
                }}
                renderMediaPanel={(_panel, doc) => {
                  if (doc.id === '__screen_share__' || doc.id.startsWith('__screen_share__:')) {
                    const shareParticipantId = doc.id.startsWith('__screen_share__:')
                      ? doc.id.slice('__screen_share__:'.length)
                      : activeScreenShares[0]?.participantId ?? '';
                    const shareMeta = activeScreenShares.find(
                      (sh) => sh.participantId === shareParticipantId
                    );
                    const isSelfShare = Boolean(store.me && shareParticipantId === store.me.id);
                    const tracksForShare = isSelfShare
                      ? livekitScreenTracks
                      : remoteScreenTracksMap[shareParticipantId] ?? null;

                    if (lowDataMode && !isSelfShare) {
                      return (
                        <div className="flex h-full w-full items-center justify-center p-4">
                          <div className="max-w-md rounded-xl border border-[#15803D]/30 bg-[#F0FDF4] p-4 text-xs text-[#15803D]">
                            <strong>Low-Data Mode Active:</strong> Live screen video is paused to save
                            ~87% cellular data. Screen audio, whiteboard ink, PDFs, and Q&amp;A stay
                            live.{' '}
                            <button
                              onClick={() => setLowDataMode(false)}
                              className="ml-1 cursor-pointer font-semibold underline"
                            >
                              Resume video
                            </button>
                          </div>
                        </div>
                      );
                    }
                    return (
                      <ScreenShareSurface
                        key={shareParticipantId || 'screen-share'}
                        roomId={roomId}
                        stream={isSelfShare || !tracksForShare ? screenStream : null}
                        livekitTracks={tracksForShare}
                        livekitStatus={livekitScreenStatus}
                        livekitAudioBlocked={livekitScreenAudioBlocked}
                        startChunkIndex={shareMeta?.startChunkIndex ?? screenShareStartChunkIndex}
                        pushedChunks={
                          pushedChunksByPresenter[shareParticipantId] ??
                          pushedChunksByPresenter['__default__']
                        }
                        onUnlockLiveKitPlayback={() => {
                          setLivekitScreenAudioBlocked(false);
                          screenEngineRef.current?.unlockPlayback?.();
                        }}
                        isCreator={isSelfShare}
                        presenterId={shareParticipantId}
                        presenterName={shareMeta?.displayName}
                        isRecording={isSelfShare ? isRecording : false}
                        onStopShare={isSelfShare ? () => void stopScreenShare() : undefined}
                      />
                    );
                  }
                  return doc.kind === 'video' && doc.r2_key ? (
                    <VideoSurface
                      url={`/api/rooms/${roomId}/media?key=${encodeURIComponent(doc.r2_key)}`}
                      isCreator={isCreator}
                      followPresenter={store.followPresenter}
                      syncState={videoSyncMap[doc.id]}
                      seekRequest={
                        videoSeekRequest && videoSeekRequest.docId === doc.id
                          ? { time: videoSeekRequest.time, nonce: videoSeekRequest.nonce }
                          : null
                      }
                      onSyncChange={(isPlaying, currentTime, playbackRate) =>
                        sendWs({
                          type: 'VIDEO_SYNC',
                          docId: doc.id,
                          isPlaying,
                          currentTime,
                          playbackRate,
                        })
                      }
                      onAskAtTimestamp={(seconds) => {
                        store.setActiveView(doc.id, 1);
                        setPendingVideoTs(seconds);
                        setDrawerTab('qa');
                      }}
                    />
                  ) : null;
                }}
              />
            )}
          </div>
        </main>

        {/* Responsive Drawer: Slide-Up Bottom Sheet on Mobile (<768px), Right Dock on Tablet/Desktop/4K (>=768px) — Hidden in Zen Mode */}
        {!zenMode && drawerTab && (
          <>
            <div
              onClick={() => setDrawerTab(null)}
              className="fixed inset-0 z-30 bg-black/30 lg:hidden"
            />
            <aside className="fixed inset-x-0 bottom-0 z-40 flex h-[min(76dvh,calc(var(--vvh,100dvh)-3.25rem))] flex-col rounded-t-2xl border-t border-[#E2DFD7] bg-white shadow-2xl safe-bottom dark:border-zinc-800 dark:bg-[#141417] dark:text-zinc-100 lg:static lg:z-auto lg:h-auto lg:w-80 lg:shrink-0 lg:rounded-none lg:border-l lg:border-t-0 lg:pb-0 lg:shadow-none xl:w-96 4xl:w-[420px] 5xl:w-[480px]">
              <div className="mx-auto mt-2 mb-0.5 h-1 w-10 shrink-0 rounded-full bg-zinc-300 dark:bg-zinc-700 lg:hidden" />
              <div className="flex items-center justify-between border-b border-[#E2DFD7] pr-2 text-xs font-medium dark:border-zinc-800">
                <div className="flex flex-1">
                  <button
                    onClick={() => setDrawerTab('qa')}
                    className={`flex-1 py-2.5 ${drawerTab === 'qa' ? 'border-b-2 border-[#2563EB] text-[#2563EB] dark:text-blue-400' : 'text-[#52525B] dark:text-zinc-400'}`}
                  >
                    <MessageSquare className="mr-1 inline h-3.5 w-3.5" /> Comments ({store.questions.length})
                  </button>
                  <button
                    onClick={() => setDrawerTab('notes')}
                    className={`flex-1 py-2.5 ${drawerTab === 'notes' ? 'border-b-2 border-[#2563EB] text-[#2563EB] dark:text-blue-400' : 'text-[#52525B] dark:text-zinc-400'}`}
                  >
                    <FileText className="mr-1 inline h-3.5 w-3.5" /> Notes
                  </button>
                  <button
                    onClick={() => setDrawerTab('participants')}
                    className={`flex-1 py-2.5 ${drawerTab === 'participants' ? 'border-b-2 border-[#2563EB] text-[#2563EB] dark:text-blue-400' : 'text-[#52525B] dark:text-zinc-400'}`}
                  >
                    <Users className="mr-1 inline h-3.5 w-3.5" /> People
                  </button>
                </div>
                <button
                  onClick={() => setDrawerTab(null)}
                  title="Close panel"
                  className="rounded-md p-1.5 text-[#52525B] hover:bg-[#F1EFEA] dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

            {drawerTab === 'qa' && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
                <div className="max-h-[48%] shrink-0 overflow-y-auto">
                  <ConceptPollPanel
                    polls={polls}
                    canManage={isCreator || canEdit}
                    onCreatePoll={(question, options) =>
                      sendWs({ type: 'POLL_CREATE', question, options })
                    }
                    onVote={(pollId, optionIndex) =>
                      sendWs({ type: 'POLL_VOTE', pollId, optionIndex })
                    }
                    onReveal={(pollId, correctIndex) =>
                      sendWs({ type: 'POLL_REVEAL', pollId, correctIndex })
                    }
                    onClosePoll={(pollId) => sendWs({ type: 'POLL_CLOSE', pollId })}
                  />
                </div>
                <CommentsPanel
                  roomId={roomId}
                  questions={filteredQuestions}
                  replies={store.replies}
                  participants={store.participants}
                  documents={store.documents}
                  isCreator={isCreator}
                  darkMode={isDarkUi}
                  qaFilter={qaFilter}
                  onChangeFilter={setQaFilter}
                  flagCounts={flagCounts}
                  onResetFlags={(qId) => setFlagCounts((p) => ({ ...p, [qId]: 0 }))}
                  onSupport={(qId) => sendWs({ type: 'QUESTION_SUPPORT', questionId: qId })}
                  onResolve={(qId) =>
                    sendWs({ type: 'QUESTION_RESOLVE', questionId: qId, status: 'understood' })
                  }
                  onFlag={(qId) => sendWs({ type: 'FLAG_QUESTION', questionId: qId })}
                  onMuteAuthor={(qId) =>
                    sendWs({ type: 'MUTE_QUESTION_AUTHOR', questionId: qId })
                  }
                  onJumpToVideoTimestamp={(docId, seconds) => {
                    handleClosePrivateFile();
                    handleChangePanelDoc(store.panels[0]?.panelId ?? 'p1', docId, 1);
                    setVideoSeekRequest({ docId, time: seconds, nonce: Date.now() });
                  }}
                  onPostReply={({ questionId, parentReplyId, body, attachmentR2Key }) =>
                    sendWs({
                      type: 'QUESTION_REPLY',
                      questionId,
                      parentReplyId,
                      body,
                      isAnonymous: false,
                      attachmentR2Key,
                    })
                  }
                  replyAttachmentKey={replyAttachmentKey}
                  onUploadReplyAttachment={(e) => handleUploadAttachment(e, 'reply')}
                  onClearReplyAttachment={() => setReplyAttachmentKey(null)}
                  questionBody={questionBody}
                  onChangeQuestionBody={setQuestionBody}
                  isAnonymous={isAnonymous}
                  onChangeAnonymous={setIsAnonymous}
                  pendingPin={pendingPin}
                  pendingVideoTs={pendingVideoTs}
                  pendingAttachmentKey={pendingAttachmentKey}
                  onUploadQuestionAttachment={(e) => handleUploadAttachment(e, 'question')}
                  onSubmitComment={handleAskQuestion}
                  myNoteText={myNoteText}
                />
              </div>
            )}

            {drawerTab === 'notes' && (
              <div className="flex flex-1 flex-col overflow-y-auto p-3">
                <div className="mb-2 flex items-center justify-between gap-2 text-xs text-[#52525B] dark:text-zinc-400">
                  <span className="font-semibold text-[#18181B] dark:text-zinc-100">Private Notes</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteId(`note:${roomId}:${crypto.randomUUID()}`);
                        setMyNoteText('');
                        setNoteLinkedDocIds([activeDoc.id]);
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#2563EB]/40 bg-[#EFF6FF] px-2 py-0.5 font-semibold text-[#2563EB] hover:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-300"
                    >
                      <Plus className="h-3 w-3" /> New Note
                    </button>
                  </div>
                </div>

                {/* Multi-File Attachment Selector: Choose 1 or multiple room files for this Private Note */}
                <div className="mb-2 rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-2 dark:border-zinc-800 dark:bg-[#1B1B20]">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#52525B] dark:text-zinc-400">
                      Attach note to file(s) ({noteLinkedDocIds.length} selected)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const allIds = store.documents.map((d) => d.id);
                        setNoteLinkedDocIds(allIds);
                        if (myNoteText.trim()) void persistPrivateNoteRecord(myNoteText, allIds);
                      }}
                      className="cursor-pointer text-[10px] font-semibold text-[#2563EB] hover:underline dark:text-blue-400"
                    >
                      Select all
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {store.documents.map((d) => {
                      const selected = noteLinkedDocIds.includes(d.id);
                      const label = d.kind === 'whiteboard' ? 'Whiteboard' : d.title;
                      return (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => handleToggleNoteDoc(d.id)}
                          title={label}
                          className={`inline-flex max-w-[140px] cursor-pointer items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
                            selected
                              ? 'border-[#2563EB] bg-[#2563EB] text-white'
                              : 'border-[#E2DFD7] bg-white text-[#52525B] hover:border-[#2563EB]/50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                          }`}
                        >
                          <span className="truncate">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {isIosNonStandalone && (
                  <p className="mb-2 rounded bg-[#FFFBEB] px-2 py-1 text-[11px] text-[#B45309] dark:bg-amber-950/50 dark:text-amber-300">
                    iOS Safari clears web notes after 7 inactive days—download your Study Pack or install the app to keep forever.
                  </p>
                )}
                <div className="mb-1 flex items-center justify-between text-[10px] text-[#71717A] dark:text-zinc-400">
                  <span>{noteStatus}</span>
                  <span>Appears under linked file(s) in Download Pack</span>
                </div>
                <textarea
                  value={myNoteText}
                  onChange={(e) => void handleSaveNote(e.target.value)}
                  placeholder="Write your private notes for the selected file(s)... Automatically placed under each linked file when you Download Pack."
                  className="min-h-[120px] rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-2.5 text-xs leading-relaxed focus:border-[#2563EB] focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-[#1B1B20] dark:text-zinc-100 dark:focus:bg-zinc-900"
                />

                {/* Saved Multi-File Private Notes List */}
                {privateNoteRecords.filter((n) => n.text.trim().length > 0).length > 0 && (
                  <div className="mt-3 border-t border-[#E2DFD7] pt-2.5 dark:border-zinc-800">
                    <p className="mb-1.5 text-[11px] font-semibold text-[#18181B] dark:text-zinc-100">
                      Saved Private Notes ({privateNoteRecords.filter((n) => n.text.trim().length > 0).length})
                    </p>
                    <div className="max-h-36 space-y-1.5 overflow-y-auto">
                      {privateNoteRecords
                        .filter((n) => n.text.trim().length > 0)
                        .map((n) => {
                          const linkedIds =
                            n.linkedDocIds && n.linkedDocIds.length > 0 ? n.linkedDocIds : [n.docId];
                          const linkedTitles = linkedIds
                            .map((id) => {
                              const d = store.documents.find((x) => x.id === id);
                              return d ? (d.kind === 'whiteboard' ? 'Whiteboard' : d.title) : id;
                            })
                            .join(', ');
                          const isCurrent = n.id === noteKey;
                          return (
                            <div
                              key={n.id}
                              className={`flex items-start justify-between gap-1.5 rounded-lg border p-2 text-xs ${
                                isCurrent
                                  ? 'border-[#2563EB] bg-[#EFF6FF]/60 dark:bg-blue-950/40'
                                  : 'border-[#E2DFD7] bg-[#F8F7F4] dark:border-zinc-800 dark:bg-[#1B1B20]'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingNoteId(n.id);
                                  setMyNoteText(n.text);
                                  setNoteLinkedDocIds(linkedIds);
                                }}
                                className="min-w-0 flex-1 cursor-pointer text-left"
                              >
                                <p className="truncate text-[10px] font-semibold text-[#2563EB] dark:text-blue-400">
                                  {linkedTitles}
                                </p>
                                <p className="mt-0.5 line-clamp-2 text-[11px] text-[#18181B] dark:text-zinc-200">
                                  {n.text}
                                </p>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeletePrivateNote(n.id)}
                                title="Delete note"
                                className="cursor-pointer rounded p-0.5 text-[#71717A] hover:bg-red-50 hover:text-red-600 dark:text-zinc-400 dark:hover:bg-red-950/40"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}

                {/* Private Personal Files (100% local IndexedDB — never uploaded or visible to anyone else) */}
                <div className="mt-3 border-t border-[#E2DFD7] pt-2.5 dark:border-zinc-800">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#18181B] dark:text-zinc-100">
                      <Lock className="h-3 w-3 text-[#2563EB]" /> Private Files ({privateFiles.length})
                    </span>
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#E2DFD7] bg-white px-2 py-0.5 text-[11px] font-medium text-[#18181B] hover:bg-[#F1EFEA] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800">
                      <Plus className="h-3 w-3" /> Add private file
                      <input type="file" className="hidden" onChange={handleAddPrivateFile} />
                    </label>
                  </div>
                  <p className="mb-2 text-[10px] text-[#71717A] dark:text-zinc-400">
                    Stored only on your device. Never visible to the host, editors, or other students.
                  </p>
                  {privateFiles.length === 0 ? (
                    <p className="rounded border border-dashed border-[#E2DFD7] bg-[#F8F7F4] px-2.5 py-2 text-center text-[11px] text-[#71717A] dark:border-zinc-700 dark:bg-[#1B1B20] dark:text-zinc-400">
                      Keep personal PDFs, code, JSON, CSV, DOCX, images, or audio here.
                    </p>
                  ) : (
                    <div className="max-h-36 space-y-1 overflow-y-auto">
                      {privateFiles.map((pf) => (
                        <div
                          key={pf.id}
                          className="flex items-center justify-between gap-1.5 rounded border border-[#E2DFD7] bg-[#F8F7F4] px-2 py-1 text-xs dark:border-zinc-800 dark:bg-[#1B1B20]"
                        >
                          <button
                            onClick={() => handleOpenPrivateFile(pf)}
                            title={`Open ${pf.name}`}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-[#2563EB] dark:hover:text-blue-400"
                          >
                            <FileText className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                            <span className="truncate font-medium">{pf.name}</span>
                            <span className="shrink-0 text-[10px] text-[#71717A] dark:text-zinc-400">
                              {pf.size >= 1024 * 1024
                                ? `${(pf.size / (1024 * 1024)).toFixed(1)} MB`
                                : `${Math.max(1, Math.round(pf.size / 1024))} KB`}
                            </span>
                          </button>
                          <button
                            onClick={() => {
                              if (window.confirm(`Delete private file "${pf.name}" from this device?`)) {
                                void handleDeletePrivateFile(pf.id);
                              }
                            }}
                            title={`Delete ${pf.name}`}
                            className="rounded p-0.5 text-[#71717A] hover:bg-red-50 hover:text-red-600 dark:text-zinc-400 dark:hover:bg-red-950/40"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {drawerTab === 'participants' && (
              <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
                {isCreator && (
                  <CreatorInviteCard
                    roomId={roomId}
                    roomTitle={roomTitle || undefined}
                    passcode={roomPasscode}
                    onPasscodeGenerated={setRoomPasscode}
                    variant="panel"
                  />
                )}
                {isCreator && (
                  <label className="flex items-center justify-between rounded-md border border-[#E2DFD7] bg-[#F8F7F4] px-2.5 py-2 font-medium dark:border-zinc-800 dark:bg-[#1B1B20]">
                    <span>Auto-admit anyone with password</span>
                    <input
                      type="checkbox"
                      checked={autoAdmit}
                      onChange={(e) =>
                        sendWs({ type: 'TOGGLE_AUTO_ADMIT', enabled: e.target.checked })
                      }
                    />
                  </label>
                )}
                <button
                  onClick={() => {
                    const inQueue = speakingQueue.some(
                      (q) => q.participantId === store.me?.id && !q.skipped
                    );
                    sendWs({ type: inQueue ? 'VOICE_QUEUE_LEAVE' : 'VOICE_QUEUE_JOIN' });
                  }}
                  className={`flex w-full items-center justify-center gap-1.5 rounded-md border py-2 font-medium ${
                    speakingQueue.some((q) => q.participantId === store.me?.id && !q.skipped)
                      ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB] dark:bg-blue-950/50 dark:text-blue-300'
                      : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B] hover:bg-[#F1EFEA] dark:border-zinc-800 dark:bg-[#1B1B20] dark:text-zinc-100 dark:hover:bg-zinc-800'
                  }`}
                >
                  <Hand className="h-3.5 w-3.5" />
                  {speakingQueue.some((q) => q.participantId === store.me?.id && !q.skipped)
                    ? 'Lower Hand'
                    : 'Raise Hand (Join Speaking Queue)'}
                </button>
                {isCreator && waitingParticipants.length > 0 && (
                  <div className="space-y-2 rounded-lg border border-[#2563EB]/30 bg-[#EFF6FF] p-2.5 dark:bg-blue-950/40">
                    <p className="font-semibold text-[#2563EB] dark:text-blue-300">Waiting Room</p>
                    {waitingParticipants.map((p) => (
                      <div key={p.id} className="flex items-center justify-between">
                        <span className="font-medium">{p.display_name}</span>
                        <div className="flex gap-1">
                          <button
                            onClick={() => sendWs({ type: 'ADMIT_PARTICIPANT', participantId: p.id })}
                            className="rounded bg-[#15803D] px-2 py-0.5 text-white"
                          >
                            Admit
                          </button>
                          <button
                            onClick={() => sendWs({ type: 'DECLINE_PARTICIPANT', participantId: p.id })}
                            className="rounded border border-[#E2DFD7] bg-white px-2 py-0.5 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {speakingQueue.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-2.5 dark:border-zinc-800 dark:bg-[#1B1B20]">
                    <p className="font-semibold text-[#18181B] dark:text-zinc-100">Speaking Queue</p>
                    {speakingQueue.map((q, idx) => (
                      <div key={q.participantId} className="flex items-center justify-between">
                        <span className={q.skipped ? 'line-through text-[#52525B] dark:text-zinc-500' : 'font-medium'}>
                          {idx + 1}. {q.displayName} {q.skipped ? '(skipped)' : ''}
                        </span>
                        {isCreator && !q.skipped && (
                          <button
                            onClick={() =>
                              sendWs({ type: 'VOICE_QUEUE_SKIP', participantId: q.participantId })
                            }
                            className="text-[11px] text-[#B45309] hover:underline dark:text-amber-300"
                          >
                            Skip
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <p className="font-semibold text-[#52525B] dark:text-zinc-400">In Classroom</p>
                  {admittedParticipants.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between rounded-md border border-[#E2DFD7] p-2.5 dark:border-zinc-800 dark:bg-[#1B1B20]"
                    >
                      <div>
                        <span className="font-medium">{p.display_name}</span>
                        <span className="ml-1.5 text-[10px] uppercase text-[#52525B] dark:text-zinc-400">{p.role}</span>
                      </div>
                      {isCreator && p.role !== 'creator' && (
                        <div className="flex items-center gap-2">
                          <label className="flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={Boolean(p.can_edit)}
                              onChange={(e) =>
                                sendWs({
                                  type: 'TOGGLE_EDIT',
                                  participantId: p.id,
                                  canEdit: e.target.checked,
                                })
                              }
                            />
                            Can edit
                          </label>
                          <button
                            onClick={() => {
                              const reason = window.prompt(
                                `Reason for removing ${p.display_name} (recorded for accountability):`
                              );
                              if (reason && reason.trim().length >= 2) {
                                sendWs({
                                  type: 'REMOVE_PARTICIPANT',
                                  participantId: p.id,
                                  reason: reason.trim(),
                                });
                              }
                            }}
                            className="text-[11px] font-medium text-[#B91C1C] hover:underline dark:text-red-400"
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </aside>
          </>
        )}

        {/* Dedicated Non-Overlapping Right Activity Rail (Desktop & Tablet >= 768px) — NEVER collides with grids, hidden in Zen Mode */}
        {!zenMode && (
        <nav
          aria-label="Classroom tools"
          className={`hidden md:flex w-12 shrink-0 flex-col items-center justify-between border-l py-2.5 transition-colors ${
            isDarkUi
              ? 'border-zinc-800 bg-[#141417] text-zinc-300'
              : 'border-[#E2DFD7] bg-white text-[#52525B]'
          }`}
        >
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (drawerTab === 'qa') {
                  setDrawerTab(null);
                } else {
                  store.setTool('ask_pin');
                  setDrawerTab('qa');
                  setUnreadQaCount(0);
                }
              }}
              title="Comments & Polls"
              className={`relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl transition ${
                drawerTab === 'qa'
                  ? 'bg-[#2563EB] text-white shadow-xs'
                  : isDarkUi
                  ? 'hover:bg-zinc-800 hover:text-white'
                  : 'hover:bg-[#EFF6FF] hover:text-[#2563EB]'
              }`}
            >
              <MessageSquare className="h-4 w-4" />
              {unreadQaCount > 0 && drawerTab !== 'qa' && (
                <span className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white">
                  {unreadQaCount > 9 ? '9+' : unreadQaCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setDrawerTab(drawerTab === 'notes' ? null : 'notes')}
              title="Private Notes"
              className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl transition ${
                drawerTab === 'notes'
                  ? 'bg-amber-500 text-white shadow-xs'
                  : isDarkUi
                  ? 'hover:bg-zinc-800 hover:text-amber-300'
                  : 'hover:bg-amber-50 hover:text-amber-600'
              }`}
            >
              <StickyNote className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => setDrawerTab(drawerTab === 'participants' ? null : 'participants')}
              title={`People (${admittedParticipants.length})`}
              className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl transition ${
                drawerTab === 'participants'
                  ? 'bg-[#2563EB] text-white shadow-xs'
                  : isDarkUi
                  ? 'hover:bg-zinc-800 hover:text-white'
                  : 'hover:bg-[#F1EFEA] hover:text-[#18181B]'
              }`}
            >
              <Users className="h-4 w-4" />
            </button>

            <div className={`my-1 h-px w-6 ${isDarkUi ? 'bg-zinc-800' : 'bg-[#E2DFD7]'}`} />

            <button
              type="button"
              onClick={() => sendWs({ type: 'SLOW_DOWN' })}
              title="Need More Time (anonymously signal the host)"
              className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-[#B45309] transition dark:text-amber-300 ${
                isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#FFFBEB]'
              }`}
            >
              <Hand className="h-4 w-4" />
            </button>

            {!canEdit && !isCreator && (
              <button
                type="button"
                onClick={() => {
                  sendWs({ type: 'REQUEST_EDIT' });
                  store.setBannerNotice('Editing request sent to the creator.');
                }}
                title="Request Edit Access"
                className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-[#2563EB] transition ${
                  isDarkUi ? 'hover:bg-zinc-800' : 'hover:bg-[#EFF6FF]'
                }`}
              >
                <PenTool className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={async () => {
                await flushVoiceRecordingBeforeExit();
                navigate(`/replay/${roomId}`);
              }}
              title="Step-by-Step Replay"
              className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl transition ${
                isDarkUi
                  ? 'text-blue-400 hover:bg-zinc-800'
                  : 'text-[#2563EB] hover:bg-[#EFF6FF]'
              }`}
            >
              <Play className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={async () => {
                await flushVoiceRecordingBeforeExit();
                navigate(`/export/${roomId}`);
              }}
              title="Download Pack"
              className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl transition ${
                isDarkUi
                  ? 'text-emerald-400 hover:bg-zinc-800'
                  : 'text-emerald-600 hover:bg-emerald-50'
              }`}
            >
              <Download className="h-4 w-4" />
            </button>
          </div>
        </nav>
        )}
      </div>

      {/* Dedicated Non-Overlapping Mobile Bottom Action Bar (< 768px) — NEVER floats over grids, hidden in Zen Mode */}
      {!zenMode && (
      <nav
        aria-label="Mobile classroom tools"
        className={`flex md:hidden shrink-0 items-center justify-around border-t px-1 py-1.5 text-[10px] font-medium safe-bottom ${
          isDarkUi
            ? 'border-zinc-800 bg-[#141417] text-zinc-300'
            : 'border-[#E2DFD7] bg-white text-[#52525B]'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            if (drawerTab === 'qa') {
              setDrawerTab(null);
            } else {
              store.setTool('ask_pin');
              setDrawerTab('qa');
              setUnreadQaCount(0);
            }
          }}
          className={`relative flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 ${
            drawerTab === 'qa' ? 'text-[#2563EB] dark:text-blue-400' : ''
          }`}
        >
          <MessageSquare className="h-4 w-4" />
          <span>Comments</span>
          {unreadQaCount > 0 && drawerTab !== 'qa' && (
            <span className="absolute right-0.5 top-0 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white">
              {unreadQaCount > 9 ? '9+' : unreadQaCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setDrawerTab(drawerTab === 'notes' ? null : 'notes')}
          className={`flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 ${
            drawerTab === 'notes' ? 'text-amber-600 dark:text-amber-400' : ''
          }`}
        >
          <StickyNote className="h-4 w-4" />
          <span>Notes</span>
        </button>

        <button
          type="button"
          onClick={() => setDrawerTab(drawerTab === 'participants' ? null : 'participants')}
          className={`flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 ${
            drawerTab === 'participants' ? 'text-[#2563EB] dark:text-blue-400' : ''
          }`}
        >
          <Users className="h-4 w-4" />
          <span>People</span>
        </button>

        <button
          type="button"
          onClick={() => sendWs({ type: 'SLOW_DOWN' })}
          className="flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[#B45309] dark:text-amber-300"
        >
          <Hand className="h-4 w-4" />
          <span>Slower</span>
        </button>

        {!canEdit && !isCreator ? (
          <button
            type="button"
            onClick={() => {
              sendWs({ type: 'REQUEST_EDIT' });
              store.setBannerNotice('Editing request sent to the creator.');
            }}
            className="flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[#2563EB] dark:text-blue-400"
          >
            <PenTool className="h-4 w-4" />
            <span>Edit</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={async () => {
              await flushVoiceRecordingBeforeExit();
              navigate(`/replay/${roomId}`);
            }}
            className="flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[#2563EB] dark:text-blue-400"
          >
            <Play className="h-4 w-4" />
            <span>Replay</span>
          </button>
        )}

        <button
          type="button"
          onClick={async () => {
            await flushVoiceRecordingBeforeExit();
            navigate(`/export/${roomId}`);
          }}
          className="flex flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-emerald-600 dark:text-emerald-400"
        >
          <Download className="h-4 w-4" />
          <span>Pack</span>
        </button>
      </nav>
      )}

      {/* Live Q&A / Reply / Lobby / File Toast Notifications */}
      <NotificationToasts
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
        onSelect={(toast) => {
          setToasts((prev) => prev.filter((t) => t.id !== toast.id));
          if (toast.actionDocId) {
            if (toast.actionDocId.startsWith('__screen_share__:')) {
              handleClosePrivateFile();
              const liveState = useRoomStore.getState();
              const existingPanel = liveState.panels.find((p) => p.docId === toast.actionDocId);
              if (!existingPanel) {
                const p1 = liveState.panels[0];
                const p1HasOtherShare = Boolean(p1?.docId.startsWith('__screen_share__:'));
                if (p1HasOtherShare && liveState.panelCount === 1) {
                  // Auto-expand to 2 grids so user watches BOTH screen shares side-by-side!
                  handleSetPanelCount(2);
                  window.setTimeout(() => {
                    handleChangePanelDoc('p2', toast.actionDocId!, 1);
                  }, 0);
                } else {
                  const targetPanel =
                    liveState.panels.find((p) => !p.docId.startsWith('__screen_share__:')) ??
                    liveState.panels[0];
                  if (targetPanel) {
                    handleChangePanelDoc(targetPanel.panelId, toast.actionDocId, 1);
                  }
                }
              }
            } else {
              const targetDoc = useRoomStore
                .getState()
                .documents.find((d) => d.id === toast.actionDocId);
              if (targetDoc) {
                handleClosePrivateFile();
                handleChangePanelDoc(
                  useRoomStore.getState().panels[0]?.panelId ?? 'p1',
                  targetDoc.id,
                  toast.actionPage ?? 1
                );
              }
            }
          }
          if (toast.actionType === 'join_voice') {
            void joinQuietVoice();
          }
          if (toast.actionTab) {
            setDrawerTab(toast.actionTab);
            if (toast.actionTab === 'qa') {
              setUnreadQaCount(0);
              if (toast.actionFilter) {
                setQaFilter(toast.actionFilter);
              } else if (toast.kind === 'reply_mine') {
                setQaFilter('mine');
              } else {
                setQaFilter('unanswered');
              }
            }
          }
        }}
      />
      {/* Strong Leave / End Class Confirmation Dialog */}
      {confirmLeaveKind && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => setConfirmLeaveKind(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm rounded-2xl border p-5 shadow-2xl ${
              isDarkUi
                ? 'border-zinc-700 bg-[#1B1B20] text-zinc-100'
                : 'border-[#E2DFD7] bg-white text-[#18181B]'
            }`}
          >
            <h3 className="font-display text-base font-bold">
              {confirmLeaveKind === 'end'
                ? 'End classroom for everyone?'
                : 'You are about to leave the classroom'}
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed opacity-80">
              {confirmLeaveKind === 'end'
                ? 'This will close the live session for all participants and open the Download Pack.'
                : 'Are you sure you want to leave? Your role and access are saved — you can come right back anytime without re-entering the password.'}
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmLeaveKind(null)}
                className={`cursor-pointer rounded-lg border px-3.5 py-2 text-xs font-semibold ${
                  isDarkUi
                    ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                }`}
              >
                Stay in Class
              </button>
              <button
                type="button"
                onClick={async () => {
                  const kind = confirmLeaveKind;
                  leavingIntentionallyRef.current = true;
                  setConfirmLeaveKind(null);
                  await flushVoiceRecordingBeforeExit();
                  sendWs({ type: kind === 'end' ? 'END_ROOM' : 'LEAVE_EARLY' });
                }}
                className="cursor-pointer rounded-lg bg-[#DC2626] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C]"
              >
                {confirmLeaveKind === 'end' ? 'Yes, End Class' : 'Yes, Leave Classroom'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
