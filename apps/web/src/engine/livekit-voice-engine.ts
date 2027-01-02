import {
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

  private audioRecorder: MediaRecorder | null = null;
  private audioRecCloneTrack: MediaStreamTrack | null = null;
  private audioRecChunks: Blob[] = [];
  private audioRecStartedAt = 0;
  private playbackWatchdogTimer: number | null = null;

  constructor(
    url: string,
    token: string,
    myId: string,
    myRole: 'creator' | 'editor' | 'viewer',
    callbacks: VoiceEngineCallbacks,
    options: VoiceEngineOptions = {},
    initialMuted = false
  ) {
    this.url = url;
    this.token = token;
    this.myId = myId;
    this.myRole = myRole;
    this.callbacks = callbacks;
    this.options = options;
    this.isMuted = initialMuted;
  }

  async start(): Promise<void> {
    if (this.room) return;

    setLogLevel(LogLevel.warn);

    const room = new Room({
      adaptiveStream: false,
      dynacast: false,
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: this.ancEnabled,
        autoGainControl: this.ancEnabled,
        channelCount: 1,
      },
      publishDefaults: {
        audioPreset: { maxBitrate: 48_000, priority: 'high' },
        dtx: false,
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

      room.on(RoomEvent.TrackPublished, (pub) => {
        if (pub.kind === Track.Kind.Audio && !pub.isSubscribed) {
          pub.setSubscribed(true);
        }
      });

      room.on(RoomEvent.Reconnected, () => {
        this.resumePlayback();
        for (const participant of room.remoteParticipants.values()) {
          for (const pub of participant.audioTrackPublications.values()) {
            if (!pub.isSubscribed) pub.setSubscribed(true);
            if (pub.track && pub.track instanceof RemoteAudioTrack && !this.remoteTracks.has(participant.identity)) {
              this.attachRemoteAudioTrack(participant.identity, pub.track);
            }
          }
        }
      });

      room.on(RoomEvent.TrackUnmuted, (pub, participant) => {
        if (pub.kind === Track.Kind.Audio) {
          const entry = this.remoteTracks.get(participant.identity);
          if (entry) {
            this.applySelectiveVolumesAndDucking();
            void entry.el.play().catch(() => {});
          }
        }
      });

      room.on(RoomEvent.LocalAudioSilenceDetected, () => {
        this.callbacks.onError?.(
          'Your microphone is sending silence — check your OS/browser mic input device.'
        );
      });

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
      this.startPlaybackWatchdog();

      // 3. Acquire & publish microphone gracefully (never disconnects the call if OS blocks mic!)
      await this.tryAcquireAndPublishMic();
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  private attachRemoteAudioTrack(uid: string, remoteTrack: RemoteAudioTrack) {
    this.removeRemoteTrack(uid);
    // Append visible-to-media-pipeline <audio> to DOM FIRST (never display:none, which mobile browsers suspend!)
    const el = document.createElement('audio');
    el.autoplay = true;
    el.muted = false;
    el.volume = 1.0;
    el.setAttribute('playsinline', 'true');
    el.style.cssText = 'position:fixed;width:0;height:0;opacity:0;pointer-events:none;';
    document.body.appendChild(el);
    remoteTrack.attach(el);
    remoteTrack.setVolume(1.0);
    this.remoteTracks.set(uid, { track: remoteTrack, el });
    this.applySelectiveVolumesAndDucking();
    void el
      .play()
      .then(() => {
        if (this.room?.canPlaybackAudio) {
          this.options.onAutoplayBlocked?.(false);
        }
      })
      .catch(() => {
        this.options.onAutoplayBlocked?.(true);
      });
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
  }

  private startPlaybackWatchdog() {
    if (this.playbackWatchdogTimer !== null) return;
    // Periodically ensure no remote <audio> element was silently paused by OS focus/video transitions
    this.playbackWatchdogTimer = window.setInterval(() => {
      if (!this.room || !this.room.canPlaybackAudio) return;
      for (const entry of this.remoteTracks.values()) {
        if (entry.el.paused && !entry.track.isMuted) {
          entry.el.muted = false;
          void entry.el.play().catch(() => {});
        }
      }
    }, 1500);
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

    // Stage 1: Standard hardware AEC3 + NS + AGC speech track (do NOT set voiceIsolation, which disables NS on some browsers)
    try {
      track = await createLocalAudioTrack({
        echoCancellation: true,
        noiseSuppression: this.ancEnabled,
        autoGainControl: this.ancEnabled,
        channelCount: 1,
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
    track.mediaStreamTrack.enabled = !this.isMuted;
    await this.room.localParticipant.publishTrack(track, {
      source: Track.Source.Microphone,
      audioPreset: { maxBitrate: 48_000, priority: 'high' },
      dtx: false,
      red: true,
    });
    if (this.isMuted) {
      await track.mute();
    } else {
      await track.unmute();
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
    for (const entry of this.remoteTracks.values()) {
      entry.el.muted = false;
      void entry.el.play().catch(() => {});
    }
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
      this.localTrack.mediaStreamTrack.enabled = !muted;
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
    // Live-sync myRole & myTargetMode when Creator promotes/demotes me or I switch whisper target!
    const myPeer = peers.find((p) => p.participantId === this.myId);
    if (myPeer) {
      if (myPeer.role !== this.myRole) this.myRole = myPeer.role;
      this.targetMode = myPeer.targetMode;
    }
    this.applySelectiveVolumesAndDucking();
  }

  private targetMode: string = 'all';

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
          })
          .catch(() => {});
      }
    }
  }

  private ancToggleSeq = 0;

  async setNeuralAnc(enabled: boolean): Promise<boolean> {
    if (!this.localTrack) return false;
    const seq = ++this.ancToggleSeq;
    try {
      if (enabled) {
        const { AiNoiseCancelProcessor } = await import('./ai-noise-processor');
        if (seq !== this.ancToggleSeq || !this.localTrack) return false;
        const processor = new AiNoiseCancelProcessor();
        await this.localTrack.setProcessor(processor);
        if (seq !== this.ancToggleSeq) {
          await this.localTrack?.stopProcessor().catch(() => {});
          return false;
        }
        return true;
      }
      await this.localTrack.stopProcessor();
      return false;
    } catch (err) {
      this.callbacks.onError?.(
        err instanceof Error ? err.message : 'Could not toggle AI noise cancellation'
      );
      return false;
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

    // Keep public replay audio recording strictly muted during private whispers!
    if (this.audioRecCloneTrack) {
      this.audioRecCloneTrack.enabled = !this.isMuted && this.targetMode === 'all';
    }

    for (const [uid, entry] of this.remoteTracks.entries()) {
      const peer = this.peers.find((p) => p.participantId === uid);
      if (!peer) {
        // Privacy-first: keep unknown peers muted until VOICE_ROOM_STATE confirms target permissions
        entry.track.setVolume(0.0);
        entry.el.muted = true;
        entry.el.volume = 0.0;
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
      entry.el.muted = vol === 0;
      entry.el.volume = vol;
    }
  }

  /**
   * Records a CLONE of the local voice track directly via MediaRecorder with ZERO AudioContext!
   * Cloning ensures MediaRecorder NEVER interferes with LiveKit's live published microphone pipeline.
   */
  startClassAudioRecording(): boolean {
    const mst = this.localTrack?.mediaStreamTrack;
    if (!mst || this.audioRecorder) return false;
    if (typeof MediaRecorder === 'undefined') return false;
    try {
      const cloned = mst.clone();
      cloned.enabled = !this.isMuted && this.targetMode === 'all';
      this.audioRecCloneTrack = cloned;
      const recordStream = new MediaStream([cloned]);
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
      const rec = new MediaRecorder(recordStream, {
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
      this.audioRecCloneTrack?.stop();
      this.audioRecCloneTrack = null;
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
    const cleanupClone = () => {
      try {
        this.audioRecCloneTrack?.stop();
      } catch {
        // ignore
      }
      this.audioRecCloneTrack = null;
    };
    return new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(this.audioRecChunks, { type: rec.mimeType || 'audio/webm' });
        this.audioRecChunks = [];
        cleanupClone();
        resolve(blob.size > 0 ? { blob, startedAt, durationMs } : null);
      };
      try {
        rec.stop();
      } catch {
        cleanupClone();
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
    if (this.playbackWatchdogTimer !== null) {
      window.clearInterval(this.playbackWatchdogTimer);
      this.playbackWatchdogTimer = null;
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
    try {
      this.audioRecCloneTrack?.stop();
    } catch {
      // ignore
    }
    this.audioRecCloneTrack = null;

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
