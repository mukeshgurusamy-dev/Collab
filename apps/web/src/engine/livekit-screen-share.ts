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
 * Open-Source LiveKit SFU Multi-Presenter Screen Share Engine (`livekit-client`).
 * - ONE unified LiveKit Room (`collab-${roomId}-screen`) per participant so a user can BOTH
 *   publish their own 1 screen share AND watch multiple remote screen shares simultaneously
 *   with ZERO `DUPLICATE_IDENTITY` conflicts!
 * - GESTURE-SAFE CAPTURE: Acquires `getDisplayMedia` BEFORE connecting/publishing.
 * - ISOLATED RECORDING STREAM: Clones captured tracks for `SessionRecorder` so continuous DVR
 *   recording never stalls or interferes with LiveKit's live published `LocalVideoTrack`.
 * - ZERO-BLACK-SCREEN VIEWING: Disables `adaptiveStream` & `dynacast`, explicitly subscribes
 *   to every remote participant's screen video + stereo cinema audio tracks keyed by `participant.identity`.
 */
export class LiveKitScreenShareEngine {
  private room: Room | null = null;
  private localVideoTrack: LocalVideoTrack | null = null;
  private localAudioTrack: LocalAudioTrack | null = null;
  private remoteTracksMap = new Map<string, LiveKitScreenTracks>();
  private clonedRecordingTracks: MediaStreamTrack[] = [];
  private connectedUrl: string | null = null;
  private connectedWithPublish = false;

  private onRemoteTracksCb?: (tracksByParticipant: Record<string, LiveKitScreenTracks>) => void;
  private onAutoplayBlockedCb?: (blocked: boolean) => void;
  private onStatusCb?: (status: string) => void;

  private emitRemoteTracks(): void {
    const out: Record<string, LiveKitScreenTracks> = {};
    for (const [pid, tracks] of this.remoteTracksMap.entries()) {
      if (tracks.videoTrack || tracks.audioTrack) {
        out[pid] = { ...tracks };
      }
    }
    this.onRemoteTracksCb?.(out);
  }

  private scanRemoteTracks(): void {
    const room = this.room;
    if (!room) return;
    this.remoteTracksMap.clear();
    let anyVideo = false;
    for (const participant of room.remoteParticipants.values()) {
      const pid = participant.identity;
      let vTrack: RemoteVideoTrack | null = null;
      let aTrack: RemoteAudioTrack | null = null;
      for (const pub of participant.videoTrackPublications.values()) {
        if (!pub.isSubscribed) pub.setSubscribed(true);
        if (pub.track && pub.track instanceof RemoteVideoTrack) {
          vTrack = pub.track;
          anyVideo = true;
        }
      }
      for (const pub of participant.audioTrackPublications.values()) {
        if (!pub.isSubscribed) pub.setSubscribed(true);
        if (pub.track && pub.track instanceof RemoteAudioTrack) {
          aTrack = pub.track;
        }
      }
      if (vTrack || aTrack) {
        this.remoteTracksMap.set(pid, { videoTrack: vTrack, audioTrack: aTrack });
      }
    }
    if (anyVideo) {
      this.onStatusCb?.('Live on LiveKit HD');
    }
    this.emitRemoteTracks();
  }

  private async ensureRoomConnected(params: {
    url: string;
    token: string;
    requirePublish: boolean;
  }): Promise<Room> {
    if (
      this.room &&
      this.connectedUrl === params.url &&
      (!params.requirePublish || this.connectedWithPublish)
    ) {
      return this.room;
    }

    // Reconnect with upgraded publish token if we previously connected subscribe-only
    if (this.room) {
      try {
        await this.room.disconnect();
      } catch {
        // ignore
      }
      this.room = null;
      this.remoteTracksMap.clear();
    }

    setLogLevel(LogLevel.warn);
    const room = new Room({
      adaptiveStream: false,
      dynacast: false,
      publishDefaults: {
        videoCodec: 'vp9',
        scalabilityMode: 'L2T2_KEY',
        backupCodec: {
          codec: 'h264',
          encoding: { maxBitrate: 1_500_000, maxFramerate: 15 },
        },
        screenShareEncoding: {
          maxBitrate: 2_000_000,
          maxFramerate: 20,
        },
        degradationPreference: 'maintain-resolution',
      },
    });
    this.room = room;

    room.on(RoomEvent.TrackPublished, (pub) => {
      if (!pub.isSubscribed) {
        pub.setSubscribed(true);
      }
    });

    room.on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
      const pid = participant.identity;
      const cur = this.remoteTracksMap.get(pid) ?? { videoTrack: null, audioTrack: null };
      if (track.kind === Track.Kind.Video && track instanceof RemoteVideoTrack) {
        cur.videoTrack = track;
        this.onStatusCb?.('Live on LiveKit HD');
      } else if (track.kind === Track.Kind.Audio && track instanceof RemoteAudioTrack) {
        cur.audioTrack = track;
      }
      this.remoteTracksMap.set(pid, cur);
      this.emitRemoteTracks();
    });

    room.on(RoomEvent.TrackUnsubscribed, (track, _pub, participant) => {
      const pid = participant.identity;
      const cur = this.remoteTracksMap.get(pid);
      if (!cur) return;
      if (track.kind === Track.Kind.Video && cur.videoTrack === track) {
        cur.videoTrack = null;
      } else if (track.kind === Track.Kind.Audio && cur.audioTrack === track) {
        cur.audioTrack = null;
      }
      if (!cur.videoTrack && !cur.audioTrack) {
        this.remoteTracksMap.delete(pid);
      } else {
        this.remoteTracksMap.set(pid, cur);
      }
      this.emitRemoteTracks();
    });

    room.on(RoomEvent.ParticipantDisconnected, (participant) => {
      this.remoteTracksMap.delete(participant.identity);
      this.emitRemoteTracks();
    });

    room.on(RoomEvent.Reconnected, () => {
      this.scanRemoteTracks();
      this.unlockPlayback();
    });

    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      this.onAutoplayBlockedCb?.(!room.canPlaybackAudio);
    });

    await room.connect(params.url, params.token, { autoSubscribe: true });
    this.connectedUrl = params.url;
    this.connectedWithPublish = params.requirePublish;
    void room.startAudio().catch(() => {});
    void room.startVideo().catch(() => {});
    this.scanRemoteTracks();
    return room;
  }

  /**
   * Connect to the room's LiveKit screen-share channel to watch all remote screen shares.
   */
  async startWatching(params: {
    url: string;
    token: string;
    onRemoteTracks: (tracksByParticipant: Record<string, LiveKitScreenTracks>) => void;
    onAutoplayBlocked?: (blocked: boolean) => void;
    onStatus?: (status: string) => void;
  }): Promise<void> {
    this.onRemoteTracksCb = params.onRemoteTracks;
    this.onAutoplayBlockedCb = params.onAutoplayBlocked;
    this.onStatusCb = params.onStatus;
    params.onStatus?.('Connecting to LiveKit...');
    await this.ensureRoomConnected({
      url: params.url,
      token: params.token,
      requirePublish: false,
    });
    // Always re-scan remote tracks even if ensureRoomConnected reused an already-connected Room!
    this.scanRemoteTracks();
    params.onStatus?.(this.remoteTracksMap.size > 0 ? 'Live on LiveKit HD' : 'Waiting for screen...');
  }

  /**
   * Capture local screen + stereo system/tab audio FIRST (gesture-safe), then publish on the
   * unified LiveKit screen-share room without interrupting any watched remote screen shares!
   */
  async publishLocalScreen(params: {
    getToken: () => Promise<{ url: string; token: string }>;
    onEnded?: () => void;
    onRemoteTracks?: (tracksByParticipant: Record<string, LiveKitScreenTracks>) => void;
    onAutoplayBlocked?: (blocked: boolean) => void;
    onStatus?: (status: string) => void;
  }): Promise<{ recordingStream: MediaStream; tracks: LiveKitScreenTracks }> {
    if (params.onRemoteTracks) this.onRemoteTracksCb = params.onRemoteTracks;
    if (params.onAutoplayBlocked) this.onAutoplayBlockedCb = params.onAutoplayBlocked;
    if (params.onStatus) this.onStatusCb = params.onStatus;

    // Stop any previous local share first (strict 1 share per user)
    await this.stopLocalScreen();

    setLogLevel(LogLevel.warn);
    params.onStatus?.('Choosing screen...');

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
      await this.stopLocalScreen();
      throw new Error('No screen video track selected.');
    }

    if (params.onEnded) {
      this.localVideoTrack.mediaStreamTrack.addEventListener('ended', params.onEnded, {
        once: true,
      });
    }

    params.onStatus?.('Connecting to LiveKit...');
    try {
      const { url, token } = await params.getToken();
      const room = await this.ensureRoomConnected({
        url,
        token,
        requirePublish: true,
      });
      params.onStatus?.('Publishing screen...');

      // Explicitly hint 'detail' so libwebrtc prioritizes crisp text/code edges over motion blur
      try {
        if ('contentHint' in this.localVideoTrack.mediaStreamTrack) {
          this.localVideoTrack.mediaStreamTrack.contentHint = 'detail';
        }
      } catch {
        // ignore
      }

      // Phase 1: VP9 SVC (L2T2_KEY) for crisp text + spatial/temporal scaling on weak networks,
      // paired with automatic H.264 hardware backup codec for old laptops & legacy mobile GPUs!
      await room.localParticipant.publishTrack(this.localVideoTrack, {
        source: Track.Source.ScreenShare,
        videoCodec: 'vp9',
        scalabilityMode: 'L2T2_KEY',
        backupCodec: {
          codec: 'h264',
          encoding: { maxBitrate: 1_500_000, maxFramerate: 15 },
        },
        videoEncoding: {
          maxBitrate: 2_000_000,
          maxFramerate: 20,
        },
        degradationPreference: 'maintain-resolution',
      });

      if (this.localAudioTrack) {
        try {
          await this.localAudioTrack.mediaStreamTrack.applyConstraints({
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          });
        } catch {
          // Ignore browser constraint rejection
        }
        await room.localParticipant.publishTrack(this.localAudioTrack, {
          source: Track.Source.ScreenShareAudio,
          audioPreset: { maxBitrate: 128_000, priority: 'high' },
          forceStereo: true,
          dtx: false,
          red: false,
        });
      }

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
      const fallbackStream = new MediaStream();
      if (this.localVideoTrack) {
        fallbackStream.addTrack(this.localVideoTrack.mediaStreamTrack);
      }
      if (this.localAudioTrack) {
        fallbackStream.addTrack(this.localAudioTrack.mediaStreamTrack);
      }
      this.localVideoTrack = null;
      this.localAudioTrack = null;
      throw Object.assign(
        err instanceof Error ? err : new Error('LiveKit screen share connect failed'),
        { fallbackStream: fallbackStream.getTracks().length > 0 ? fallbackStream : undefined }
      );
    }
  }

  /**
   * Unpublish and stop ONLY the local user's screen share while keeping remote screen shares alive!
   */
  async stopLocalScreen(): Promise<void> {
    for (const t of this.clonedRecordingTracks) {
      try {
        t.stop();
      } catch {
        // ignore
      }
    }
    this.clonedRecordingTracks = [];

    if (this.room && this.localVideoTrack) {
      try {
        await this.room.localParticipant.unpublishTrack(this.localVideoTrack);
      } catch {
        // ignore
      }
    }
    if (this.room && this.localAudioTrack) {
      try {
        await this.room.localParticipant.unpublishTrack(this.localAudioTrack);
      } catch {
        // ignore
      }
    }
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
    this.localVideoTrack = null;
    this.localAudioTrack = null;
  }

  unlockPlayback(): void {
    if (!this.room) return;
    void this.room.startAudio().catch(() => {});
    void this.room.startVideo().catch(() => {});
  }

  destroy(): void {
    void this.stopLocalScreen();
    for (const tracks of this.remoteTracksMap.values()) {
      try {
        tracks.videoTrack?.detach();
        tracks.audioTrack?.detach();
      } catch {
        // ignore
      }
    }
    this.remoteTracksMap.clear();
    if (this.room) {
      void this.room.disconnect().catch(() => {});
      this.room = null;
    }
    this.connectedUrl = null;
    this.connectedWithPublish = false;
  }
}
