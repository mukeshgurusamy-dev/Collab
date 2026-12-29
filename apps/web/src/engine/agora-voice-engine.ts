import AgoraRTC, {
  type IAgoraRTCClient,
  type IAgoraRTCRemoteUser,
  type ILocalAudioTrack,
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
  resumePlayback?(): void;
  retryMicrophone?(): Promise<boolean>;
  destroy(): void;
}

export interface AgoraVoiceOptions {
  onRenewToken?: () => Promise<string | null>;
  onAutoplayBlocked?: (blocked: boolean) => void;
  onMicStateChange?: (state: { available: boolean; error: string | null }) => void;
}

function formatMicError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/permission denied by system/i.test(raw)) {
    return 'OS blocked mic (Windows Settings → Privacy → Microphone → Allow browser). Listening still works!';
  }
  if (/permission|notallowed|denied/i.test(raw)) {
    return 'Browser blocked mic (click the lock icon in address bar → Allow Microphone). Listening still works!';
  }
  if (/notfound|device|no.*mic/i.test(raw)) {
    return 'No microphone detected on this device. Joined in Listen-Only mode.';
  }
  return raw || 'Microphone unavailable. Joined in Listen-Only mode.';
}

/**
 * Production Voice Engine powered by Agora Web SDK (`agora-rtc-sdk-ng`).
 * - JOIN-FIRST ARCHITECTURE (Google Meet / Discord pattern):
 *   Joins Agora channel & subscribes to remote speakers FIRST so Listen-Only ALWAYS works even if the OS blocks the mic!
 * - 2-Stage Mic Acquisition: tries hardware AEC/ANS/AGC speech preset, then plain getUserMedia fallback for older drivers.
 * - Live `retryMicrophone()` lets users enable their mic without leaving the call.
 * - Token renewal, gesture autoplay recovery, string/0 UID volume indicator, and mixed public class audio recording.
 */
export class AgoraVoiceEngine implements VoiceEngineHandle {
  private appId: string;
  private channel: string;
  private token: string | null;
  private myId: string;
  private myRole: 'creator' | 'editor' | 'viewer';
  private callbacks: VoiceEngineCallbacks;
  private options: AgoraVoiceOptions;

  private client: IAgoraRTCClient | null = null;
  private localTrack: ILocalAudioTrack | null = null;
  private remoteTracks = new Map<string, IRemoteAudioTrack>();

  private peers: VoicePeerSnapshot[] = [];
  private allowStudentsAll = true;
  private isMuted = true;
  private isSpeaking = false;
  private ancEnabled = true;
  private priorityDuckingEnabled = true;
  private autoplayBlocked = false;

  // Isolated off-screen recording mix (ONLY created when Creator records public class audio — never connected to speakers!)
  private recCtx: AudioContext | null = null;
  private recDest: MediaStreamAudioDestinationNode | null = null;
  private recRemoteNodes = new Map<string, { src: MediaStreamAudioSourceNode; gain: GainNode }>();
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
    callbacks: VoiceEngineCallbacks,
    options: AgoraVoiceOptions = {}
  ) {
    this.appId = appId;
    this.channel = channel;
    this.token = token;
    this.myId = myId;
    this.myRole = myRole;
    this.callbacks = callbacks;
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.client) return;

    AgoraRTC.setLogLevel(3); // Errors only in console

    const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
    this.client = client;

    try {
      client.on('user-published', async (user: IAgoraRTCRemoteUser, mediaType: 'audio' | 'video' | 'datachannel') => {
        if (mediaType !== 'audio') return;
        try {
          await client.subscribe(user, 'audio');
          const remoteTrack = user.audioTrack;
          if (!remoteTrack) return;
          const uid = String(user.uid);
          this.remoteTracks.set(uid, remoteTrack);
          remoteTrack.play();
          this.applySelectiveVolumesAndDucking();
          this.attachRemoteToRecordingMix(uid, remoteTrack);
        } catch (err) {
          this.callbacks.onError?.(
            err instanceof Error ? err.message : 'Failed to subscribe to remote audio'
          );
        }
      });

      client.on('user-unpublished', (user: IAgoraRTCRemoteUser, mediaType: 'audio' | 'video' | 'datachannel') => {
        if (mediaType !== 'audio') return;
        this.removeRemoteTrack(String(user.uid));
      });

      client.on('user-left', (user: IAgoraRTCRemoteUser) => {
        this.removeRemoteTrack(String(user.uid));
      });

      client.on('token-privilege-will-expire', async () => {
        if (!this.options.onRenewToken || !this.client) return;
        try {
          const nextToken = await this.options.onRenewToken();
          if (nextToken && this.client) {
            await this.client.renewToken(nextToken);
          }
        } catch {
          // ignore transient renewal errors
        }
      });

      client.enableAudioVolumeIndicator();
      client.on('volume-indicator', (volumes) => {
        if (this.isMuted || !this.localTrack) {
          this.callbacks.onMicLevel?.(0);
          if (this.isSpeaking) {
            this.isSpeaking = false;
            this.callbacks.onSpeakingChange(false);
          }
          return;
        }
        const mine = volumes.find(
          (v) => v.uid === 0 || String(v.uid) === '0' || String(v.uid) === this.myId
        );
        const level = mine ? Math.min(1, mine.level / 55) : 0;
        this.callbacks.onMicLevel?.(level);
        const speakingNow = (mine?.level ?? 0) > 5;
        if (speakingNow !== this.isSpeaking) {
          this.isSpeaking = speakingNow;
          this.callbacks.onSpeakingChange(speakingNow);
        }
      });

      AgoraRTC.onAutoplayFailed = () => {
        this.autoplayBlocked = true;
        this.options.onAutoplayBlocked?.(true);
      };
      const onGesture = () => {
        if (this.autoplayBlocked) {
          this.resumePlayback();
        }
      };
      window.addEventListener('pointerdown', onGesture, { passive: true });
      window.addEventListener('keydown', onGesture, { passive: true });
      this.gestureUnlockCleanup = () => {
        window.removeEventListener('pointerdown', onGesture);
        window.removeEventListener('keydown', onGesture);
      };

      // 1. JOIN FIRST so listening works 100% even if the OS blocks the microphone!
      await client.join(this.appId, this.channel, this.token, this.myId);

      // 2. Subscribe immediately to everyone already speaking in the room
      for (const remoteUser of client.remoteUsers) {
        if (remoteUser.hasAudio) {
          try {
            await client.subscribe(remoteUser, 'audio');
            if (remoteUser.audioTrack) {
              const uid = String(remoteUser.uid);
              this.remoteTracks.set(uid, remoteUser.audioTrack);
              remoteUser.audioTrack.play();
              this.attachRemoteToRecordingMix(uid, remoteUser.audioTrack);
            }
          } catch {
            // ignore individual subscribe error
          }
        }
      }

      this.applySelectiveVolumesAndDucking();

      // 3. Acquire & publish microphone gracefully (never aborts the call if OS/browser blocks mic!)
      await this.tryAcquireAndPublishMic();
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  private async tryAcquireAndPublishMic(): Promise<boolean> {
    if (!this.client) return false;
    if (this.localTrack) {
      this.options.onMicStateChange?.({ available: true, error: null });
      return true;
    }

    let track: ILocalAudioTrack | null = null;
    let lastErr: unknown = null;

    // Stage 1: Native Agora hardware-processed speech track
    try {
      track = await AgoraRTC.createMicrophoneAudioTrack({
        AEC: true,
        ANS: this.ancEnabled,
        AGC: this.ancEnabled,
        encoderConfig: 'speech_standard',
      });
    } catch (err1) {
      lastErr = err1;
      // Stage 2: Plain getUserMedia fallback (handles older Windows/Bluetooth audio drivers that reject speech_standard)
      try {
        const rawStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        const rawTrack = rawStream.getAudioTracks()[0];
        if (rawTrack) {
          track = AgoraRTC.createCustomAudioTrack({ mediaStreamTrack: rawTrack });
        }
      } catch (err2) {
        lastErr = err2;
      }
    }

    if (!track) {
      const friendly = formatMicError(lastErr);
      this.options.onMicStateChange?.({ available: false, error: friendly });
      this.callbacks.onError?.(friendly);
      return false;
    }

    this.localTrack = track;
    // Publish BEFORE muting so remote peers always receive `user-published` cleanly
    await this.client.publish([track]);
    if (this.isMuted) {
      await track.setMuted(true);
    }
    this.options.onMicStateChange?.({ available: true, error: null });
    return true;
  }

  async retryMicrophone(): Promise<boolean> {
    return this.tryAcquireAndPublishMic();
  }

  private removeRemoteTrack(uid: string) {
    const track = this.remoteTracks.get(uid);
    if (track) {
      try {
        track.stop();
      } catch {
        // ignore
      }
      this.remoteTracks.delete(uid);
    }
    const recNode = this.recRemoteNodes.get(uid);
    if (recNode) {
      try {
        recNode.src.disconnect();
        recNode.gain.disconnect();
      } catch {
        // ignore
      }
      this.recRemoteNodes.delete(uid);
    }
  }

  resumePlayback(): void {
    this.autoplayBlocked = false;
    this.options.onAutoplayBlocked?.(false);
    for (const track of this.remoteTracks.values()) {
      try {
        track.play();
      } catch {
        // ignore
      }
    }
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.autoplayBlocked) {
      this.resumePlayback();
    }
    if (!muted && !this.localTrack) {
      // User tried to unmute while in Listen-Only mode -> retry acquiring mic automatically!
      void this.tryAcquireAndPublishMic().then((ok) => {
        if (ok && this.localTrack && !this.isMuted) {
          void this.localTrack.setMuted(false).catch(() => {});
        }
      });
      return;
    }
    if (this.localTrack) {
      void this.localTrack.setMuted(muted).catch((err) => {
        this.callbacks.onError?.(
          err instanceof Error ? err.message : 'Could not toggle microphone mute'
        );
      });
    }
    if (muted && this.isSpeaking) {
      this.isSpeaking = false;
      this.callbacks.onSpeakingChange(false);
    }
  }

  setTarget(_targetMode: VoiceTargetMode, _targetIds: string[]): void {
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

      const recNode = this.recRemoteNodes.get(uid);
      if (recNode && this.recCtx) {
        const isPublic = peer.targetMode === 'all' && !peer.isMuted ? 1.0 : 0.0;
        recNode.gain.gain.setTargetAtTime(isPublic, this.recCtx.currentTime, 0.03);
      }
    }
  }

  private attachRemoteToRecordingMix(uid: string, track: IRemoteAudioTrack) {
    if (!this.recCtx || !this.recDest || this.recRemoteNodes.has(uid)) return;
    try {
      const mst = track.getMediaStreamTrack();
      if (!mst) return;
      const src = this.recCtx.createMediaStreamSource(new MediaStream([mst]));
      const gain = this.recCtx.createGain();
      const peer = this.peers.find((p) => p.participantId === uid);
      gain.gain.value = !peer || (peer.targetMode === 'all' && !peer.isMuted) ? 1.0 : 0.0;
      src.connect(gain);
      gain.connect(this.recDest);
      this.recRemoteNodes.set(uid, { src, gain });
    } catch {
      // ignore individual remote mix failure
    }
  }

  startClassAudioRecording(): boolean {
    const mst = this.localTrack?.getMediaStreamTrack();
    if (!mst || this.audioRecorder) return false;
    if (typeof MediaRecorder === 'undefined') return false;
    try {
      let recordStream: MediaStream = new MediaStream([mst]);
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const dest = ctx.createMediaStreamDestination();
        const localSrc = ctx.createMediaStreamSource(new MediaStream([mst]));
        localSrc.connect(dest);
        this.recCtx = ctx;
        this.recDest = dest;
        for (const [uid, remoteTrack] of this.remoteTracks.entries()) {
          this.attachRemoteToRecordingMix(uid, remoteTrack);
        }
        recordStream = dest.stream;
      }

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
      const rec = new MediaRecorder(recordStream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 36_000,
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
    const cleanupMix = () => {
      for (const node of this.recRemoteNodes.values()) {
        try {
          node.src.disconnect();
          node.gain.disconnect();
        } catch {
          // ignore
        }
      }
      this.recRemoteNodes.clear();
      if (this.recCtx) {
        void this.recCtx.close().catch(() => {});
        this.recCtx = null;
      }
      this.recDest = null;
    };
    return new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(this.audioRecChunks, { type: rec.mimeType || 'audio/webm' });
        this.audioRecChunks = [];
        cleanupMix();
        resolve(blob.size > 0 ? { blob, startedAt, durationMs } : null);
      };
      try {
        rec.stop();
      } catch {
        cleanupMix();
        resolve(null);
      }
    });
  }

  destroy(): void {
    this.gestureUnlockCleanup?.();
    this.gestureUnlockCleanup = null;
    AgoraRTC.onAutoplayFailed = undefined;
    this.autoplayBlocked = false;
    this.options.onAutoplayBlocked?.(false);
    if (this.audioRecorder) {
      try {
        this.audioRecorder.stop();
      } catch {
        // ignore
      }
      this.audioRecorder = null;
      this.audioRecChunks = [];
    }
    for (const node of this.recRemoteNodes.values()) {
      try {
        node.src.disconnect();
        node.gain.disconnect();
      } catch {
        // ignore
      }
    }
    this.recRemoteNodes.clear();
    if (this.recCtx) {
      void this.recCtx.close().catch(() => {});
      this.recCtx = null;
    }
    this.recDest = null;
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
