import {
  AudioPresets,
  createLocalAudioTrack,
  LocalAudioTrack,
  Room,
  RoomEvent,
  Track,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
} from 'livekit-client';
import type { VoiceTargetMode } from '@studytogether/shared';
import {
  isPeerTargetingMe,
  resolveAllowedTargetIds,
  type VoiceEngineCallbacks,
  type VoicePeerSnapshot,
} from './voice-engine';

export interface VoiceEngineHandle {
  start(): Promise<void>;
  setMuted(muted: boolean): void;
  setTarget(targetMode: VoiceTargetMode, targetIds: string[]): void;
  syncRoomState(peers: VoicePeerSnapshot[], allowStudentsAll: boolean): void;
  setAudioPreferences(prefs: {
    spatialEnabled?: boolean;
    priorityDuckingEnabled?: boolean;
    ancEnabled?: boolean;
  }): void;
  handleSignal(
    fromParticipantId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: unknown
  ): Promise<void>;
  startClassAudioRecording(): boolean;
  stopClassAudioRecording(): Promise<{
    blob: Blob;
    startedAt: number;
    durationMs: number;
  } | null>;
  destroy(): void;
}

/**
 * Production WebRTC SFU Voice Engine powered by LiveKit (`livekit/client-sdk-js`).
 * - Single edge SFU connection with built-in TURN/TCP-443, RED packet-loss recovery, DTX, & auto-reconnect
 * - 100% Hardware AEC3 + Neural Noise Suppression + AGC (ZERO AudioContext interference!)
 * - Server-enforced Selective Voice Routing via LiveKit `setTrackSubscriptionPermissions`
 * - Automatic mobile autoplay unlock (`room.startAudio()`) + Teacher Priority Ducking
 */
export class LiveKitVoiceEngine implements VoiceEngineHandle {
  private url: string;
  private token: string;
  private myId: string;
  private myRole: 'creator' | 'editor' | 'viewer';
  private callbacks: VoiceEngineCallbacks;

  private room: Room | null = null;
  private localTrack: LocalAudioTrack | null = null;
  private remoteAudioEls = new Map<string, HTMLAudioElement>();

  private peers: VoicePeerSnapshot[] = [];
  private allowStudentsAll = true;
  private isMuted = true;
  private isSpeaking = false;
  private targetMode: VoiceTargetMode = 'all';
  private targetIds: string[] = [];
  private ancEnabled = true;
  private priorityDuckingEnabled = true;

  private audioRecorder: MediaRecorder | null = null;
  private audioRecChunks: Blob[] = [];
  private audioRecStartedAt = 0;
  private meterTimer: number | null = null;
  private gestureUnlockCleanup: (() => void) | null = null;

  constructor(
    url: string,
    token: string,
    myId: string,
    myRole: 'creator' | 'editor' | 'viewer',
    callbacks: VoiceEngineCallbacks
  ) {
    this.url = url;
    this.token = token;
    this.myId = myId;
    this.myRole = myRole;
    this.targetMode = myRole === 'viewer' ? 'staff' : 'all';
    this.callbacks = callbacks;
  }

  async start(): Promise<void> {
    if (this.room) return;

    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: this.ancEnabled,
        autoGainControl: this.ancEnabled,
        channelCount: 1,
      },
      publishDefaults: {
        dtx: true,
        red: true,
        audioPreset: AudioPresets.speech,
      },
    });
    this.room = room;

    room.on(
      RoomEvent.TrackSubscribed,
      (track: RemoteTrack, _pub: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (track.kind !== Track.Kind.Audio) return;
        this.detachRemoteEl(participant.identity);
        const el = track.attach() as HTMLAudioElement;
        el.autoplay = true;
        el.setAttribute('playsinline', 'true');
        el.style.display = 'none';
        document.body.appendChild(el);
        this.remoteAudioEls.set(participant.identity, el);
        void el.play().catch(() => {});
        this.applyDuckingAndVolumes();
      }
    );

    room.on(
      RoomEvent.TrackUnsubscribed,
      (track: RemoteTrack, _pub: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (track.kind !== Track.Kind.Audio) return;
        track.detach().forEach((el) => el.remove());
        this.detachRemoteEl(participant.identity);
      }
    );

    room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
      this.detachRemoteEl(participant.identity);
    });

    room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      const speakingNow = !this.isMuted && speakers.some((s) => s.identity === this.myId);
      if (speakingNow !== this.isSpeaking) {
        this.isSpeaking = speakingNow;
        this.callbacks.onSpeakingChange(speakingNow);
      }
    });

    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      if (!room.canPlaybackAudio) {
        void room.startAudio().catch(() => {});
      }
    });

    room.on(RoomEvent.Disconnected, () => {
      if (this.isSpeaking) {
        this.isSpeaking = false;
        this.callbacks.onSpeakingChange(false);
      }
    });

    await room.connect(this.url, this.token, { autoSubscribe: true });
    void room.startAudio().catch(() => {});

    // Publish hardware-processed local mic track (starts muted until user unmutes or holds Space)
    const localTrack = await createLocalAudioTrack({
      echoCancellation: true,
      noiseSuppression: this.ancEnabled,
      autoGainControl: this.ancEnabled,
      channelCount: 1,
    });
    this.localTrack = localTrack;
    if (this.isMuted) {
      await localTrack.mute();
    }
    await room.localParticipant.publishTrack(localTrack, {
      dtx: true,
      red: true,
      audioPreset: AudioPresets.speech,
    });

    // Gesture autoplay recovery for strict mobile Safari/Chrome policies
    const onGesture = () => {
      if (this.room && !this.room.canPlaybackAudio) {
        void this.room.startAudio().catch(() => {});
      }
      for (const el of this.remoteAudioEls.values()) {
        if (el.paused) void el.play().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
    this.gestureUnlockCleanup = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

    // Lightweight mic level UI meter (reads LiveKit's own audioLevel — zero AudioContext!)
    this.meterTimer = window.setInterval(() => {
      if (!this.room || this.isMuted) {
        this.callbacks.onMicLevel?.(0);
        return;
      }
      const lvl = this.room.localParticipant.audioLevel ?? 0;
      this.callbacks.onMicLevel?.(Math.min(1, lvl * 2.5));
    }, 120);

    this.applySelectivePermissions();
    this.applyDuckingAndVolumes();
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.room && !this.room.canPlaybackAudio) {
      void this.room.startAudio().catch(() => {});
    }
    if (this.localTrack) {
      if (muted) {
        void this.localTrack.mute();
      } else {
        void this.localTrack.unmute();
      }
    }
    if (muted && this.isSpeaking) {
      this.isSpeaking = false;
      this.callbacks.onSpeakingChange(false);
    }
    this.applySelectivePermissions();
  }

  setTarget(targetMode: VoiceTargetMode, targetIds: string[]): void {
    this.targetMode = targetMode;
    this.targetIds = targetIds;
    this.applySelectivePermissions();
  }

  syncRoomState(peers: VoicePeerSnapshot[], allowStudentsAll: boolean): void {
    this.peers = peers;
    this.allowStudentsAll = allowStudentsAll;
    this.applySelectivePermissions();
    this.applyDuckingAndVolumes();
  }

  setAudioPreferences(prefs: {
    spatialEnabled?: boolean;
    priorityDuckingEnabled?: boolean;
    ancEnabled?: boolean;
  }): void {
    if (prefs.priorityDuckingEnabled !== undefined) {
      this.priorityDuckingEnabled = prefs.priorityDuckingEnabled;
      this.applyDuckingAndVolumes();
    }
    if (prefs.ancEnabled !== undefined && prefs.ancEnabled !== this.ancEnabled) {
      this.ancEnabled = prefs.ancEnabled;
      const mst = this.localTrack?.mediaStreamTrack;
      if (mst && typeof mst.applyConstraints === 'function') {
        void mst
          .applyConstraints({
            echoCancellation: true,
            noiseSuppression: this.ancEnabled,
            autoGainControl: this.ancEnabled,
          })
          .catch(() => {});
      }
    }
  }

  async handleSignal(): Promise<void> {
    // LiveKit SFU manages its own WebRTC signaling natively
  }

  private applySelectivePermissions() {
    if (!this.room || this.room.state !== 'connected') return;
    const effectiveMode: VoiceTargetMode =
      this.myRole === 'viewer' && this.targetMode === 'all' && !this.allowStudentsAll
        ? 'staff'
        : this.targetMode;

    try {
      if (effectiveMode === 'all') {
        this.room.localParticipant.setTrackSubscriptionPermissions(true);
      } else {
        const allowed = resolveAllowedTargetIds(
          this.myId,
          this.myRole,
          effectiveMode,
          this.targetIds,
          this.peers,
          this.allowStudentsAll
        );
        this.room.localParticipant.setTrackSubscriptionPermissions(
          false,
          Array.from(allowed).map((participantIdentity) => ({
            participantIdentity,
            allowAll: true,
          }))
        );
      }
    } catch {
      // Ignore transient permission updates while reconnecting
    }
  }

  private applyDuckingAndVolumes() {
    const creatorBroadcasting = this.peers.some(
      (p) =>
        p.role === 'creator' &&
        p.participantId !== this.myId &&
        p.isSpeaking &&
        !p.isMuted &&
        p.targetMode === 'all'
    );

    for (const [identity, el] of this.remoteAudioEls.entries()) {
      const peer = this.peers.find((p) => p.participantId === identity);
      if (!peer) {
        el.volume = 1.0;
        continue;
      }
      const targetingMe = isPeerTargetingMe(peer, this.myId, this.myRole, this.allowStudentsAll);
      let targetVol = targetingMe ? 1.0 : 0.0;
      if (
        targetingMe &&
        this.priorityDuckingEnabled &&
        creatorBroadcasting &&
        peer.role !== 'creator'
      ) {
        targetVol = 0.25;
      }
      el.volume = targetVol;
    }
  }

  private detachRemoteEl(identity: string) {
    const el = this.remoteAudioEls.get(identity);
    if (!el) return;
    try {
      el.pause();
      el.srcObject = null;
      el.remove();
    } catch {
      // ignore
    }
    this.remoteAudioEls.delete(identity);
  }

  startClassAudioRecording(): boolean {
    if (!this.localTrack?.mediaStreamTrack || this.audioRecorder) return false;
    if (typeof MediaRecorder === 'undefined') return false;
    try {
      const stream = new MediaStream([this.localTrack.mediaStreamTrack]);
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
      const rec = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 32_000,
      });
      this.audioRecChunks = [];
      this.audioRecStartedAt = Date.now();
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.audioRecChunks.push(ev.data);
      };
      rec.start(1000);
      this.audioRecorder = rec;
      return true;
    } catch {
      return false;
    }
  }

  async stopClassAudioRecording(): Promise<{
    blob: Blob;
    startedAt: number;
    durationMs: number;
  } | null> {
    const rec = this.audioRecorder;
    if (!rec) return null;
    this.audioRecorder = null;
    const startedAt = this.audioRecStartedAt;
    const durationMs = Math.max(500, Date.now() - startedAt);
    return new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(this.audioRecChunks, { type: rec.mimeType || 'audio/webm' });
        this.audioRecChunks = [];
        resolve(blob.size > 0 ? { blob, startedAt, durationMs } : null);
      };
      try {
        rec.stop();
      } catch {
        resolve(null);
      }
    });
  }

  destroy(): void {
    this.gestureUnlockCleanup?.();
    this.gestureUnlockCleanup = null;
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    if (this.audioRecorder) {
      try {
        this.audioRecorder.stop();
      } catch {
        // ignore
      }
      this.audioRecorder = null;
      this.audioRecChunks = [];
    }
    for (const id of Array.from(this.remoteAudioEls.keys())) {
      this.detachRemoteEl(id);
    }
    try {
      this.localTrack?.stop();
    } catch {
      // ignore
    }
    this.localTrack = null;
    if (this.room) {
      void this.room.disconnect();
      this.room = null;
    }
    this.isMuted = true;
    this.isSpeaking = false;
  }
}
