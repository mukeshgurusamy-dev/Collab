import {
  AudioPresets,
  LocalAudioTrack,
  LogLevel,
  RemoteAudioTrack,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
  createLocalAudioTrack,
  setLogLevel,
} from 'livekit-client';
import type { VoiceTargetMode } from '@studytogether/shared';
import {
  formatMicError,
  isPeerTargetingMe,
  type VoiceEngineCallbacks,
  type VoiceEngineHandle,
  type VoiceEngineOptions,
  type VoicePeerSnapshot,
} from './voice-engine';

/**
 * Production Open-Source LiveKit SFU Voice Engine (`livekit-client`).
 * - JOIN-FIRST LISTEN-ONLY ARCHITECTURE:
 *   Connects to LiveKit room & subscribes to all remote speakers FIRST before touching the microphone.
 *   Even if Windows/OS blocks the mic (`NotAllowedError: Permission denied by system`), listening works 100%!
 * - Studio Opus RED + DTX + `AudioPresets.speech` + OS `voiceIsolation` + hardware C++ AEC3/NS/AGC.
 * - ZERO `AudioContext` created during calls -> 0% resampling buzz, keeps Android/iOS in hardware AEC3 mode.
 * - Selective routing & Teacher Priority Ducking (-12 dB) via native `RemoteAudioTrack.setVolume(0..1)`.
 * - Isolated off-screen public class audio mix (`MediaStreamAudioDestinationNode`) for Step-by-Step Replay.
 */
export class LiveKitVoiceEngine implements VoiceEngineHandle {
  private url: string;
  private token: string;
  private myId: string;
  private myRole: 'creator' | 'editor' | 'viewer';
  private callbacks: VoiceEngineCallbacks;
  private options: VoiceEngineOptions;

  private room: Room | null = null;
  private localTrack: LocalAudioTrack | null = null;
  private remoteTracks = new Map<string, { track: RemoteAudioTrack; el: HTMLMediaElement }>();

  private peers: VoicePeerSnapshot[] = [];
  private allowStudentsAll = true;
  private isMuted = true;
  private isSpeaking = false;
  private ancEnabled = true;
  private priorityDuckingEnabled = true;
  private meterTimer: number | null = null;
  private gestureUnlockCleanup: (() => void) | null = null;

  // Off-screen recording mix (ONLY created when Creator records public class audio — never connected to speakers!)
  private recCtx: AudioContext | null = null;
  private recDest: MediaStreamAudioDestinationNode | null = null;
  private recRemoteNodes = new Map<string, { src: MediaStreamAudioSourceNode; gain: GainNode }>();
  private audioRecorder: MediaRecorder | null = null;
  private audioRecChunks: Blob[] = [];
  private audioRecStartedAt = 0;

  constructor(
    url: string,
    token: string,
    myId: string,
    myRole: 'creator' | 'editor' | 'viewer',
    callbacks: VoiceEngineCallbacks,
    options: VoiceEngineOptions = {}
  ) {
    this.url = url;
    this.token = token;
    this.myId = myId;
    this.myRole = myRole;
    this.callbacks = callbacks;
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.room) return;

    setLogLevel(LogLevel.warn);

    const room = new Room({
      adaptiveStream: false,
      dynacast: true,
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: this.ancEnabled,
        autoGainControl: this.ancEnabled,
        voiceIsolation: this.ancEnabled,
        channelCount: 1,
        sampleRate: 48000,
      },
      publishDefaults: {
        audioPreset: AudioPresets.speech,
        dtx: true,
        red: true,
        stopMicTrackOnMute: false,
      },
    });
    this.room = room;

    try {
      const handleSubscribed = (
        track: RemoteTrack,
        _pub: RemoteTrackPublication,
        participant: RemoteParticipant
      ) => {
        if (track.kind !== Track.Kind.Audio || !(track instanceof RemoteAudioTrack)) return;
        this.attachRemoteAudioTrack(participant.identity, track);
      };

      room.on(RoomEvent.TrackSubscribed, handleSubscribed);

      room.on(RoomEvent.TrackUnsubscribed, (track, _pub, participant) => {
        if (track.kind !== Track.Kind.Audio) return;
        this.removeRemoteTrack(participant.identity);
      });

      room.on(RoomEvent.ParticipantDisconnected, (participant) => {
        this.removeRemoteTrack(participant.identity);
      });

      room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        const blocked = !room.canPlaybackAudio;
        this.options.onAutoplayBlocked?.(blocked);
      });

      room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        if (this.isMuted || !this.localTrack) return;
        const amISpeaking = speakers.some((s) => s.identity === this.myId);
        if (amISpeaking !== this.isSpeaking) {
          this.isSpeaking = amISpeaking;
          this.callbacks.onSpeakingChange(amISpeaking);
        }
      });

      const onGesture = () => {
        if (this.room && !this.room.canPlaybackAudio) {
          this.resumePlayback();
        }
      };
      window.addEventListener('pointerdown', onGesture, { passive: true });
      window.addEventListener('keydown', onGesture, { passive: true });
      this.gestureUnlockCleanup = () => {
        window.removeEventListener('pointerdown', onGesture);
        window.removeEventListener('keydown', onGesture);
      };

      // 1. JOIN FIRST so listening works 100% even if Windows/OS blocks the microphone!
      await room.connect(this.url, this.token, { autoSubscribe: true });

      void room.startAudio().then(() => {
        this.options.onAutoplayBlocked?.(!room.canPlaybackAudio);
      }).catch(() => {
        this.options.onAutoplayBlocked?.(!room.canPlaybackAudio);
      });

      // 2. Attach any already-subscribed remote audio tracks in the room
      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.audioTrackPublications.values()) {
          if (pub.track && pub.track instanceof RemoteAudioTrack) {
            this.attachRemoteAudioTrack(participant.identity, pub.track);
          }
        }
      }

      this.applySelectiveVolumesAndDucking();
      this.startMeterLoop();

      // 3. Acquire & publish microphone gracefully (never disconnects the call if OS blocks mic!)
      await this.tryAcquireAndPublishMic();
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  private attachRemoteAudioTrack(uid: string, remoteTrack: RemoteAudioTrack) {
    this.removeRemoteTrack(uid);
    const el = remoteTrack.attach();
    el.autoplay = true;
    el.setAttribute('playsinline', 'true');
    el.style.display = 'none';
    document.body.appendChild(el);
    this.remoteTracks.set(uid, { track: remoteTrack, el });
    this.applySelectiveVolumesAndDucking();
    this.attachRemoteToRecordingMix(uid, remoteTrack);
  }

  private removeRemoteTrack(uid: string) {
    const existing = this.remoteTracks.get(uid);
    if (existing) {
      try {
        existing.track.detach(existing.el);
        existing.el.pause();
        existing.el.srcObject = null;
        existing.el.remove();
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

  private startMeterLoop() {
    if (this.meterTimer !== null) return;
    let silenceFrames = 0;

    this.meterTimer = window.setInterval(() => {
      if (!this.room || this.isMuted || !this.localTrack) {
        this.callbacks.onMicLevel?.(0);
        if (this.isSpeaking) {
          this.isSpeaking = false;
          this.callbacks.onSpeakingChange(false);
        }
        return;
      }

      // LiveKit populates `localParticipant.audioLevel` (0..1) from C++ WebRTC stats with zero AudioContext!
      const rawLevel = this.room.localParticipant.audioLevel ?? 0;
      const scaled = Math.min(1, rawLevel * 2.2);
      this.callbacks.onMicLevel?.(scaled);

      if (rawLevel > 0.03) {
        silenceFrames = 0;
        if (!this.isSpeaking) {
          this.isSpeaking = true;
          this.callbacks.onSpeakingChange(true);
        }
      } else {
        silenceFrames++;
        if (this.isSpeaking && silenceFrames >= 4) {
          this.isSpeaking = false;
          this.callbacks.onSpeakingChange(false);
        }
      }
    }, 100);
  }

  private async tryAcquireAndPublishMic(): Promise<boolean> {
    if (!this.room) return false;
    if (this.localTrack) {
      this.options.onMicStateChange?.({ available: true, error: null });
      return true;
    }

    let track: LocalAudioTrack | null = null;
    let lastErr: unknown = null;

    // Stage 1: Native LiveKit hardware-processed speech track (AEC3 + NS + AGC + OS Voice Isolation)
    try {
      track = await createLocalAudioTrack({
        echoCancellation: true,
        noiseSuppression: this.ancEnabled,
        autoGainControl: this.ancEnabled,
        voiceIsolation: this.ancEnabled,
        channelCount: 1,
        sampleRate: 48000,
      });
    } catch (err1) {
      lastErr = err1;
      // Stage 2: Plain getUserMedia fallback for strict Windows/Bluetooth audio drivers
      try {
        const rawStream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        const rawTrack = rawStream.getAudioTracks()[0];
        if (rawTrack) {
          track = new LocalAudioTrack(rawTrack, undefined, false);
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
    await this.room.localParticipant.publishTrack(track, {
      source: Track.Source.Microphone,
      audioPreset: AudioPresets.speech,
      dtx: true,
      red: true,
    });
    if (this.isMuted) {
      await track.mute();
    }
    this.options.onMicStateChange?.({ available: true, error: null });
    return true;
  }

  async retryMicrophone(): Promise<boolean> {
    return this.tryAcquireAndPublishMic();
  }

  resumePlayback(): void {
    if (!this.room) return;
    void this.room
      .startAudio()
      .then(() => {
        this.options.onAutoplayBlocked?.(!this.room?.canPlaybackAudio);
      })
      .catch(() => {});
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.room && !this.room.canPlaybackAudio) {
      this.resumePlayback();
    }
    if (!muted && !this.localTrack) {
      void this.tryAcquireAndPublishMic().then((ok) => {
        if (ok && this.localTrack && !this.isMuted) {
          void this.localTrack.unmute().catch(() => {});
        }
      });
      return;
    }
    if (this.localTrack) {
      const op = muted ? this.localTrack.mute() : this.localTrack.unmute();
      void op.catch((err) => {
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
      if (this.localTrack) {
        void this.localTrack
          .applyConstraints({
            echoCancellation: true,
            noiseSuppression: this.ancEnabled,
            autoGainControl: this.ancEnabled,
            voiceIsolation: this.ancEnabled,
          })
          .catch(() => {});
      }
    }
  }

  async handleSignal(): Promise<void> {
    // LiveKit SFU manages all WebRTC signaling natively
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

    for (const [uid, entry] of this.remoteTracks.entries()) {
      const peer = this.peers.find((p) => p.participantId === uid);
      if (!peer) {
        entry.track.setVolume(1.0);
        continue;
      }
      const targetingMe = isPeerTargetingMe(peer, this.myId, this.myRole, this.allowStudentsAll);
      let vol = targetingMe ? 1.0 : 0.0;
      if (
        targetingMe &&
        this.priorityDuckingEnabled &&
        creatorBroadcasting &&
        peer.role !== 'creator'
      ) {
        vol = 0.25;
      }
      entry.track.setVolume(vol);

      const recNode = this.recRemoteNodes.get(uid);
      if (recNode && this.recCtx) {
        const isPublic = peer.targetMode === 'all' && !peer.isMuted ? 1.0 : 0.0;
        recNode.gain.gain.setTargetAtTime(isPublic, this.recCtx.currentTime, 0.03);
      }
    }
  }

  private attachRemoteToRecordingMix(uid: string, remoteTrack: RemoteAudioTrack) {
    if (!this.recCtx || !this.recDest || this.recRemoteNodes.has(uid)) return;
    try {
      const mst = remoteTrack.mediaStreamTrack;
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
    const mst = this.localTrack?.mediaStreamTrack;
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
        for (const [uid, entry] of this.remoteTracks.entries()) {
          this.attachRemoteToRecordingMix(uid, entry.track);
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
    this.options.onAutoplayBlocked?.(false);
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

    for (const uid of Array.from(this.remoteTracks.keys())) {
      this.removeRemoteTrack(uid);
    }

    if (this.localTrack) {
      try {
        this.localTrack.stop();
      } catch {
        // ignore
      }
      this.localTrack = null;
    }
    if (this.room) {
      void this.room.disconnect().catch(() => {});
      this.room = null;
    }
    this.isMuted = true;
    this.isSpeaking = false;
  }
}
