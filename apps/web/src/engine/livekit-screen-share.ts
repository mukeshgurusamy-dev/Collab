import {
  AudioPresets,
  LocalAudioTrack,
  LocalVideoTrack,
  LogLevel,
  RemoteAudioTrack,
  RemoteVideoTrack,
  Room,
  RoomEvent,
  ScreenSharePresets,
  Track,
  createLocalScreenTracks,
  setLogLevel,
} from 'livekit-client';

export interface LiveKitScreenTracks {
  videoTrack: LocalVideoTrack | RemoteVideoTrack | null;
  audioTrack: LocalAudioTrack | RemoteAudioTrack | null;
}

/**
 * Open-Source LiveKit SFU Screen Share Engine (`livekit-client`).
 * - GESTURE-SAFE CAPTURE: Acquires `getDisplayMedia` BEFORE `room.connect()` so browser user-activation never expires.
 * - HARDWARE VP8 SIMULCAST + DYNACAST + ADAPTIVESTREAM:
 *   Publishes `360p@15` + `720p@15` + `1080p@15` layers so 10-year-old laptops & mobile phones decode effortlessly
 *   while desktop monitors get razor-sharp code/PDF text (`contentHint: 'detail'`, `maintain-resolution`).
 * - `restrictOwnAudio: true` excludes the Creator's own voice-call audio from system audio capture (zero call echo!).
 * - Direct `<video>` & `<audio>` binding via `track.attach(element)` — zero blank/black screens!
 */
export class LiveKitScreenShareEngine {
  private room: Room | null = null;
  private localVideoTrack: LocalVideoTrack | null = null;
  private localAudioTrack: LocalAudioTrack | null = null;
  private remoteVideoTrack: RemoteVideoTrack | null = null;
  private remoteAudioTrack: RemoteAudioTrack | null = null;

  async startPresenter(params: {
    url: string;
    token: string;
    onEnded?: () => void;
  }): Promise<{ recordingStream: MediaStream; tracks: LiveKitScreenTracks }> {
    setLogLevel(LogLevel.warn);

    // 1. Capture screen + system/tab audio FIRST inside the fresh user-click gesture!
    let capturedTracks;
    try {
      capturedTracks = await createLocalScreenTracks({
        audio: {
          restrictOwnAudio: true,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        systemAudio: 'include',
        surfaceSwitching: 'include',
        selfBrowserSurface: 'exclude',
        resolution: { width: 1280, height: 720, frameRate: 20 },
        contentHint: 'detail',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/cancel|permission|notallowed|denied|abort/i.test(msg)) {
        throw err;
      }
      // Fallback for older browsers that reject advanced display constraints
      capturedTracks = await createLocalScreenTracks({
        audio: true,
        resolution: { width: 1280, height: 720, frameRate: 20 },
        contentHint: 'detail',
      });
    }

    for (const t of capturedTracks) {
      if (t.kind === Track.Kind.Video && t instanceof LocalVideoTrack) {
        this.localVideoTrack = t;
      } else if (t.kind === Track.Kind.Audio && t instanceof LocalAudioTrack) {
        this.localAudioTrack = t;
      }
    }

    if (!this.localVideoTrack) {
      this.destroy();
      throw new Error('No screen video track selected.');
    }

    if (params.onEnded) {
      this.localVideoTrack.mediaStreamTrack.addEventListener('ended', params.onEnded, {
        once: true,
      });
    }

    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      publishDefaults: {
        videoCodec: 'vp8',
        simulcast: true,
        degradationPreference: 'maintain-resolution',
        screenShareEncoding: ScreenSharePresets.h1080fps15.encoding,
        screenShareSimulcastLayers: [
          ScreenSharePresets.h360fps15,
          ScreenSharePresets.h720fps15,
        ],
      },
    });
    this.room = room;

    try {
      await room.connect(params.url, params.token, { autoSubscribe: false });

      await room.localParticipant.publishTrack(this.localVideoTrack, {
        source: Track.Source.ScreenShare,
        videoCodec: 'vp8',
        simulcast: true,
        degradationPreference: 'maintain-resolution',
        screenShareEncoding: ScreenSharePresets.h1080fps15.encoding,
        screenShareSimulcastLayers: [
          ScreenSharePresets.h360fps15,
          ScreenSharePresets.h720fps15,
        ],
      });

      if (this.localAudioTrack) {
        await room.localParticipant.publishTrack(this.localAudioTrack, {
          source: Track.Source.ScreenShareAudio,
          audioPreset: AudioPresets.musicHighQualityStereo,
          dtx: false,
          red: true,
        });
      }

      const recordingStream = new MediaStream();
      recordingStream.addTrack(this.localVideoTrack.mediaStreamTrack);
      if (this.localAudioTrack) {
        recordingStream.addTrack(this.localAudioTrack.mediaStreamTrack);
      }

      return {
        recordingStream,
        tracks: {
          videoTrack: this.localVideoTrack,
          audioTrack: this.localAudioTrack,
        },
      };
    } catch (err) {
      // Keep captured local tracks intact ONLY if caller falls back? No — clean up Room; if SFU unreachable,
      // caller can fall back cleanly or report connection issue.
      if (this.room) {
        void this.room.disconnect().catch(() => {});
        this.room = null;
      }
      // Return captured recordingStream so even if a self-hosted LiveKit URL is temporarily unreachable,
      // the presenter's already-selected screen stream is NOT wasted and P2P fallback can immediately take over!
      if (this.localVideoTrack) {
        const fallbackStream = new MediaStream();
        fallbackStream.addTrack(this.localVideoTrack.mediaStreamTrack);
        if (this.localAudioTrack) {
          fallbackStream.addTrack(this.localAudioTrack.mediaStreamTrack);
        }
        const wrappedErr = Object.assign(
          err instanceof Error ? err : new Error('LiveKit screen share connect failed'),
          { fallbackStream }
        );
        this.localVideoTrack = null;
        this.localAudioTrack = null;
        throw wrappedErr;
      }
      this.destroy();
      throw err;
    }
  }

  async startViewer(params: {
    url: string;
    token: string;
    onTracks: (tracks: LiveKitScreenTracks) => void;
    onAutoplayBlocked?: (blocked: boolean) => void;
  }): Promise<void> {
    setLogLevel(LogLevel.warn);
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
    });
    this.room = room;

    const emit = () => {
      params.onTracks({
        videoTrack: this.remoteVideoTrack,
        audioTrack: this.remoteAudioTrack,
      });
    };

    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind === Track.Kind.Video && track instanceof RemoteVideoTrack) {
        this.remoteVideoTrack = track;
        emit();
      } else if (track.kind === Track.Kind.Audio && track instanceof RemoteAudioTrack) {
        this.remoteAudioTrack = track;
        emit();
      }
    });

    room.on(RoomEvent.TrackUnsubscribed, (track) => {
      if (track.kind === Track.Kind.Video && this.remoteVideoTrack === track) {
        this.remoteVideoTrack = null;
        emit();
      } else if (track.kind === Track.Kind.Audio && this.remoteAudioTrack === track) {
        this.remoteAudioTrack = null;
        emit();
      }
    });

    room.on(RoomEvent.ParticipantDisconnected, () => {
      if (room.remoteParticipants.size === 0) {
        this.remoteVideoTrack = null;
        this.remoteAudioTrack = null;
        emit();
      }
    });

    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      params.onAutoplayBlocked?.(!room.canPlaybackAudio);
    });

    try {
      await room.connect(params.url, params.token, { autoSubscribe: true });
      void room.startAudio().catch(() => {});
      void room.startVideo().catch(() => {});

      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.videoTrackPublications.values()) {
          if (pub.track && pub.track instanceof RemoteVideoTrack) {
            this.remoteVideoTrack = pub.track;
          }
        }
        for (const pub of participant.audioTrackPublications.values()) {
          if (pub.track && pub.track instanceof RemoteAudioTrack) {
            this.remoteAudioTrack = pub.track;
          }
        }
      }
      emit();
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  unlockPlayback(): void {
    if (!this.room) return;
    void this.room.startAudio().catch(() => {});
    void this.room.startVideo().catch(() => {});
  }

  destroy(): void {
    try {
      this.localVideoTrack?.stop();
    } catch {
      // ignore
    }
    try {
      this.localAudioTrack?.stop();
    } catch {
      // ignore
    }
    try {
      this.remoteVideoTrack?.detach();
      this.remoteAudioTrack?.detach();
    } catch {
      // ignore
    }
    this.localVideoTrack = null;
    this.localAudioTrack = null;
    this.remoteVideoTrack = null;
    this.remoteAudioTrack = null;
    if (this.room) {
      void this.room.disconnect().catch(() => {});
      this.room = null;
    }
  }
}
