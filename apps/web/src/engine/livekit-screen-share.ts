import {
  LocalAudioTrack,
  LocalVideoTrack,
  LogLevel,
  RemoteAudioTrack,
  RemoteVideoTrack,
  Room,
  RoomEvent,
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
 * - ISOLATED RECORDING STREAM: Clones the captured tracks for `SessionRecorder` so 30s MediaRecorder segments
 *   NEVER stall, pause, or interfere with LiveKit's live published `LocalVideoTrack`!
 * - ZERO-BLACK-SCREEN VIEWER: Disables `adaptiveStream` & `dynacast` so LiveKit SFU NEVER pauses frames on flex mount,
 *   explicitly subscribes on `TrackPublished`, and surfaces live status/errors instead of failing silently.
 */
export class LiveKitScreenShareEngine {
  private room: Room | null = null;
  private localVideoTrack: LocalVideoTrack | null = null;
  private localAudioTrack: LocalAudioTrack | null = null;
  private remoteVideoTrack: RemoteVideoTrack | null = null;
  private remoteAudioTrack: RemoteAudioTrack | null = null;
  private clonedRecordingTracks: MediaStreamTrack[] = [];

  async startPresenter(params: {
    url: string;
    token: string;
    onEnded?: () => void;
    onStatus?: (status: string) => void;
  }): Promise<{ recordingStream: MediaStream; tracks: LiveKitScreenTracks }> {
    setLogLevel(LogLevel.warn);
    params.onStatus?.('Choosing screen...');

    // 1. Capture screen + system/tab audio FIRST inside the fresh user-click gesture!
    let capturedTracks;
    try {
      capturedTracks = await createLocalScreenTracks({
        audio: true,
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
      capturedTracks = await createLocalScreenTracks({
        audio: true,
        resolution: { width: 1280, height: 720, frameRate: 15 },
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

    params.onStatus?.('Connecting to LiveKit...');
    const room = new Room({
      adaptiveStream: false,
      dynacast: false,
      publishDefaults: {
        videoCodec: 'vp8',
        simulcast: false,
        degradationPreference: 'maintain-resolution',
      },
    });
    this.room = room;

    try {
      await room.connect(params.url, params.token, { autoSubscribe: false });
      params.onStatus?.('Publishing screen...');

      await room.localParticipant.publishTrack(this.localVideoTrack, {
        source: Track.Source.ScreenShare,
        videoCodec: 'vp8',
        simulcast: false,
        degradationPreference: 'maintain-resolution',
      });

      if (this.localAudioTrack) {
        // Disable speech filters (AEC/NS/AGC) on screen/movie audio so VLC/YouTube/music plays pure stereo cinema sound!
        try {
          await this.localAudioTrack.mediaStreamTrack.applyConstraints({
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          });
        } catch {
          // Some browsers ignore post-capture display audio constraints
        }
        await room.localParticipant.publishTrack(this.localAudioTrack, {
          source: Track.Source.ScreenShareAudio,
          audioPreset: { maxBitrate: 128_000, priority: 'high' },
          forceStereo: true,
          dtx: false,
          red: false,
        });
      }

      // Clone tracks for SessionRecorder so 30s MediaRecorder segment restarts NEVER touch LiveKit's live stream!
      const recordingStream = new MediaStream();
      const vClone = this.localVideoTrack.mediaStreamTrack.clone();
      this.clonedRecordingTracks.push(vClone);
      recordingStream.addTrack(vClone);
      if (this.localAudioTrack) {
        const aClone = this.localAudioTrack.mediaStreamTrack.clone();
        this.clonedRecordingTracks.push(aClone);
        recordingStream.addTrack(aClone);
      }

      params.onStatus?.('Live on LiveKit HD');

      return {
        recordingStream,
        tracks: {
          videoTrack: this.localVideoTrack,
          audioTrack: this.localAudioTrack,
        },
      };
    } catch (err) {
      console.error('[Collab LiveKit Screen Presenter] Error:', err);
      if (this.room) {
        void this.room.disconnect().catch(() => {});
        this.room = null;
      }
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
    onStatus?: (status: string) => void;
  }): Promise<void> {
    setLogLevel(LogLevel.warn);
    params.onStatus?.('Connecting to LiveKit...');
    const room = new Room({
      adaptiveStream: false,
      dynacast: false,
    });
    this.room = room;

    const emit = () => {
      params.onTracks({
        videoTrack: this.remoteVideoTrack,
        audioTrack: this.remoteAudioTrack,
      });
    };

    const scanRemoteTracks = () => {
      let foundVideo: RemoteVideoTrack | null = null;
      let foundAudio: RemoteAudioTrack | null = null;
      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.videoTrackPublications.values()) {
          if (!pub.isSubscribed) pub.setSubscribed(true);
          if (pub.track && pub.track instanceof RemoteVideoTrack) {
            foundVideo = pub.track;
          }
        }
        for (const pub of participant.audioTrackPublications.values()) {
          if (!pub.isSubscribed) pub.setSubscribed(true);
          if (pub.track && pub.track instanceof RemoteAudioTrack) {
            foundAudio = pub.track;
          }
        }
      }
      this.remoteVideoTrack = foundVideo;
      this.remoteAudioTrack = foundAudio;
      if (foundVideo) {
        params.onStatus?.('Live on LiveKit HD');
      }
      emit();
    };

    room.on(RoomEvent.TrackPublished, (pub) => {
      if (!pub.isSubscribed) {
        pub.setSubscribed(true);
      }
    });

    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind === Track.Kind.Video && track instanceof RemoteVideoTrack) {
        this.remoteVideoTrack = track;
        params.onStatus?.('Live on LiveKit HD');
        emit();
      } else if (track.kind === Track.Kind.Audio && track instanceof RemoteAudioTrack) {
        this.remoteAudioTrack = track;
        emit();
      }
    });

    room.on(RoomEvent.TrackUnsubscribed, (track) => {
      if (track.kind === Track.Kind.Video && this.remoteVideoTrack === track) {
        this.remoteVideoTrack = null;
        params.onStatus?.('Waiting for presenter screen...');
        emit();
      } else if (track.kind === Track.Kind.Audio && this.remoteAudioTrack === track) {
        this.remoteAudioTrack = null;
        emit();
      }
    });

    room.on(RoomEvent.ParticipantDisconnected, () => {
      scanRemoteTracks();
    });

    room.on(RoomEvent.Reconnected, () => {
      scanRemoteTracks();
      this.unlockPlayback();
    });

    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      params.onAutoplayBlocked?.(!room.canPlaybackAudio);
    });

    try {
      await room.connect(params.url, params.token, { autoSubscribe: true });
      params.onStatus?.('Waiting for presenter screen...');
      void room.startAudio().catch(() => {});
      void room.startVideo().catch(() => {});
      scanRemoteTracks();
    } catch (err) {
      console.error('[Collab LiveKit Screen Viewer] Error:', err);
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
    for (const t of this.clonedRecordingTracks) {
      try {
        t.stop();
      } catch {
        // ignore
      }
    }
    this.clonedRecordingTracks = [];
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
