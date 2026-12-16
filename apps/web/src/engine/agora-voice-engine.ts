import AgoraRTC, {
  type IAgoraRTCClient,
  type IAgoraRTCRemoteUser,
  type IMicrophoneAudioTrack,
  type IRemoteAudioTrack,
} from 'agora-rtc-sdk-ng';
import type { VoiceTargetMode } from '@studytogether/shared';
import {
  isPeerTargetingMe,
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
 * Production Voice Engine powered by Agora Web SDK (`agora-rtc-sdk-ng`).
 * - 10,000 free minutes/month, zero credit card required
 * - Global SD-RTN edge network (India PoPs) with automatic 4G/5G/Wi-Fi NAT traversal
 * - Hardware AEC + ANS (Noise Suppression) + AGC + speech_standard Opus preset
 * - Built-in active speaker / volume indicator (ZERO AudioContext!)
 * - Supports Collab Selective Voice Routing + Teacher Priority Ducking + Replay Recording
 */
export class AgoraVoiceEngine implements VoiceEngineHandle {
  private appId: string;
  private channel: string;
  private token: string | null;
  private myId: string;
  private myRole: 'creator' | 'editor' | 'viewer';
  private callbacks: VoiceEngineCallbacks;

  private client: IAgoraRTCClient | null = null;
  private localTrack: IMicrophoneAudioTrack | null = null;
  private remoteTracks = new Map<string, IRemoteAudioTrack>();

  private peers: VoicePeerSnapshot[] = [];
  private allowStudentsAll = true;
  private isMuted = true;
  private isSpeaking = false;
  private ancEnabled = true;
  private priorityDuckingEnabled = true;

  private audioRecorder: MediaRecorder | null = null;
  private audioRecChunks: Blob[] = [];
  private audioRecStartedAt = 0;
  private gestureUnlockCleanup: (() => void) | null = null;

  constructor(
    appId: string,
    channel: string,
    token: string | null,
    myId: string,
    myRole: 'creator' | 'editor' | 'viewer',
    callbacks: VoiceEngineCallbacks
  ) {
    this.appId = appId;
    this.channel = channel;
    this.token = token;
    this.myId = myId;
    this.myRole = myRole;
    this.callbacks = callbacks;
  }

  async start(): Promise<void> {
    if (this.client) return;

    AgoraRTC.setLogLevel(3); // Errors only in console

    const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
    this.client = client;

    client.on('user-published', async (user: IAgoraRTCRemoteUser, mediaType: 'audio' | 'video') => {
      if (mediaType !== 'audio') return;
      try {
        await client.subscribe(user, 'audio');
        const remoteTrack = user.audioTrack;
        if (!remoteTrack) return;
        const uid = String(user.uid);
        this.remoteTracks.set(uid, remoteTrack);
        remoteTrack.play();
        this.applySelectiveVolumesAndDucking();
      } catch (err) {
        this.callbacks.onError?.(
          err instanceof Error ? err.message : 'Failed to subscribe to remote audio'
        );
      }
    });

    client.on('user-unpublished', (user: IAgoraRTCRemoteUser, mediaType: 'audio' | 'video') => {
      if (mediaType !== 'audio') return;
      const uid = String(user.uid);
      const track = this.remoteTracks.get(uid);
      if (track) {
        try {
          track.stop();
        } catch {
          // ignore
        }
        this.remoteTracks.delete(uid);
      }
    });

    client.on('user-left', (user: IAgoraRTCRemoteUser) => {
      const uid = String(user.uid);
      const track = this.remoteTracks.get(uid);
      if (track) {
        try {
          track.stop();
        } catch {
          // ignore
        }
        this.remoteTracks.delete(uid);
      }
    });

    client.enableAudioVolumeIndicator();
    client.on('volume-indicator', (volumes) => {
      if (this.isMuted) {
        this.callbacks.onMicLevel?.(0);
        if (this.isSpeaking) {
          this.isSpeaking = false;
          this.callbacks.onSpeakingChange(false);
        }
        return;
      }
      const mine = volumes.find((v) => String(v.uid) === this.myId);
      const level = mine ? Math.min(1, mine.level / 60) : 0;
      this.callbacks.onMicLevel?.(level);
      const speakingNow = (mine?.level ?? 0) > 6;
      if (speakingNow !== this.isSpeaking) {
        this.isSpeaking = speakingNow;
        this.callbacks.onSpeakingChange(speakingNow);
      }
    });

    // Autoplay recovery for mobile Safari / Android Chrome
    AgoraRTC.onAutoplayFailed = () => {
      this.resumeAllRemoteTracks();
    };
    const onGesture = () => this.resumeAllRemoteTracks();
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
    this.gestureUnlockCleanup = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

    await client.join(this.appId, this.channel, this.token, this.myId);

    // Subscribe to any remote users already publishing audio in the channel
    for (const remoteUser of client.remoteUsers) {
      if (remoteUser.hasAudio) {
        try {
          await client.subscribe(remoteUser, 'audio');
          if (remoteUser.audioTrack) {
            this.remoteTracks.set(String(remoteUser.uid), remoteUser.audioTrack);
            remoteUser.audioTrack.play();
          }
        } catch {
          // ignore individual subscribe error
        }
      }
    }

    const localTrack = await AgoraRTC.createMicrophoneAudioTrack({
      AEC: true,
      ANS: this.ancEnabled,
      AGC: this.ancEnabled,
      encoderConfig: 'speech_standard',
    });
    this.localTrack = localTrack;
    await localTrack.setMuted(this.isMuted);
    await client.publish([localTrack]);

    this.applySelectiveVolumesAndDucking();
  }

  private resumeAllRemoteTracks() {
    for (const track of this.remoteTracks.values()) {
      try {
        if (!track.isPlaying) {
          track.play();
        }
      } catch {
        // ignore
      }
    }
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
    this.resumeAllRemoteTracks();
    if (this.localTrack) {
      void this.localTrack.setMuted(muted).catch(() => {});
    }
    if (muted && this.isSpeaking) {
      this.isSpeaking = false;
      this.callbacks.onSpeakingChange(false);
    }
  }

  setTarget(_targetMode: VoiceTargetMode, _targetIds: string[]): void {
    // Selective target metadata is broadcast via RoomDO VOICE_STATE_UPDATE;
    // listeners enforce exact target volume immediately in applySelectiveVolumesAndDucking().
    this.applySelectiveVolumesAndDucking();
  }

  syncRoomState(peers: VoicePeerSnapshot[], allowStudentsAll: boolean): void {
    this.peers = peers;
    this.allowStudentsAll = allowStudentsAll;
    this.applySelectiveVolumesAndDucking();
  }

  setAudioPreferences(prefs: {
    spatialEnabled?: boolean;
    priorityDuckingEnabled?: boolean;
    ancEnabled?: boolean;
  }): void {
    if (prefs.priorityDuckingEnabled !== undefined) {
      this.priorityDuckingEnabled = prefs.priorityDuckingEnabled;
      this.applySelectiveVolumesAndDucking();
    }
    if (prefs.ancEnabled !== undefined && prefs.ancEnabled !== this.ancEnabled) {
      this.ancEnabled = prefs.ancEnabled;
      const mst = this.localTrack?.getMediaStreamTrack();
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
    // Agora SD-RTN manages all WebRTC signaling natively
  }

  private applySelectiveVolumesAndDucking() {
    const creatorBroadcasting = this.peers.some(
      (p) =>
        p.role === 'creator' &&
        p.participantId !== this.myId &&
        p.isSpeaking &&
        !p.isMuted &&
        p.targetMode === 'all'
    );

    for (const [uid, track] of this.remoteTracks.entries()) {
      const peer = this.peers.find((p) => p.participantId === uid);
      if (!peer) {
        track.setVolume(100);
        continue;
      }
      const targetingMe = isPeerTargetingMe(peer, this.myId, this.myRole, this.allowStudentsAll);
      let vol = targetingMe ? 100 : 0;
      if (
        targetingMe &&
        this.priorityDuckingEnabled &&
        creatorBroadcasting &&
        peer.role !== 'creator'
      ) {
        vol = 25;
      }
      track.setVolume(vol);
    }
  }

  startClassAudioRecording(): boolean {
    const mst = this.localTrack?.getMediaStreamTrack();
    if (!mst || this.audioRecorder) return false;
    if (typeof MediaRecorder === 'undefined') return false;
    try {
      const stream = new MediaStream([mst]);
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
    if (this.audioRecorder) {
      try {
        this.audioRecorder.stop();
      } catch {
        // ignore
      }
      this.audioRecorder = null;
      this.audioRecChunks = [];
    }
    for (const track of this.remoteTracks.values()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    this.remoteTracks.clear();
    if (this.localTrack) {
      try {
        this.localTrack.stop();
        this.localTrack.close();
      } catch {
        // ignore
      }
      this.localTrack = null;
    }
    if (this.client) {
      void this.client.leave().catch(() => {});
      this.client = null;
    }
    this.isMuted = true;
    this.isSpeaking = false;
  }
}
