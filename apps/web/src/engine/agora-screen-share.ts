import AgoraRTC, {
  type IAgoraRTCClient,
  type IAgoraRTCRemoteUser,
  type ILocalAudioTrack,
  type ILocalVideoTrack,
  type IRemoteAudioTrack,
  type IRemoteVideoTrack,
} from 'agora-rtc-sdk-ng';

export interface AgoraScreenTracks {
  videoTrack: ILocalVideoTrack | IRemoteVideoTrack | null;
  audioTrack: ILocalAudioTrack | IRemoteAudioTrack | null;
}

/**
 * Single-Upload Agora SFU Screen Share Engine.
 * - Uses official Agora `videoTrack.play(containerEl, { fit: 'contain' })` (eliminates black/blank screen bugs!)
 * - Presenter encodes ONCE (`720p_2` smooth hardware-friendly VP8, `optimizationMode: 'motion'`)
 * - Returns a clean `recordingStream` for `SessionRecorder` (auto-saved for Replay & Download Pack)
 */
export class AgoraScreenShareEngine {
  private client: IAgoraRTCClient | null = null;
  private localVideoTrack: ILocalVideoTrack | null = null;
  private localAudioTrack: ILocalAudioTrack | null = null;
  private remoteVideoTrack: IRemoteVideoTrack | null = null;
  private remoteAudioTrack: IRemoteAudioTrack | null = null;

  async startPresenter(params: {
    appId: string;
    channel: string;
    token: string | null;
    uid: string;
    onEnded?: () => void;
  }): Promise<{ recordingStream: MediaStream; tracks: AgoraScreenTracks }> {
    AgoraRTC.setLogLevel(3);
    const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
    this.client = client;

    try {
      const tracks = await AgoraRTC.createScreenVideoTrack(
        {
          encoderConfig: '720p_2',
          optimizationMode: 'motion',
        },
        'auto'
      );

      if (Array.isArray(tracks)) {
        this.localVideoTrack = tracks[0];
        this.localAudioTrack = tracks[1];
      } else {
        this.localVideoTrack = tracks;
        this.localAudioTrack = null;
      }

      if (params.onEnded) {
        this.localVideoTrack.on('track-ended', params.onEnded);
      }

      await client.join(params.appId, params.channel, params.token, params.uid);

      const toPublish = this.localAudioTrack
        ? [this.localVideoTrack, this.localAudioTrack]
        : [this.localVideoTrack];
      await client.publish(toPublish);

      const recordingStream = new MediaStream();
      recordingStream.addTrack(this.localVideoTrack.getMediaStreamTrack());
      if (this.localAudioTrack) {
        recordingStream.addTrack(this.localAudioTrack.getMediaStreamTrack());
      }
      return {
        recordingStream,
        tracks: {
          videoTrack: this.localVideoTrack,
          audioTrack: this.localAudioTrack,
        },
      };
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  async startViewer(params: {
    appId: string;
    channel: string;
    token: string | null;
    uid: string;
    onTracks: (tracks: AgoraScreenTracks) => void;
  }): Promise<void> {
    AgoraRTC.setLogLevel(3);
    const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
    this.client = client;

    const emit = () => {
      params.onTracks({
        videoTrack: this.remoteVideoTrack,
        audioTrack: this.remoteAudioTrack,
      });
    };

    const subscribeUser = async (user: IAgoraRTCRemoteUser, mediaType: 'video' | 'audio') => {
      try {
        await client.subscribe(user, mediaType);
        if (mediaType === 'video' && user.videoTrack) {
          this.remoteVideoTrack = user.videoTrack;
        }
        if (mediaType === 'audio' && user.audioTrack) {
          this.remoteAudioTrack = user.audioTrack;
        }
        emit();
      } catch {
        // ignore transient subscribe error
      }
    };

    client.on('user-published', (user, mediaType) => {
      if (mediaType === 'video' || mediaType === 'audio') {
        void subscribeUser(user, mediaType);
      }
    });

    client.on('user-unpublished', (_user, mediaType) => {
      if (mediaType === 'video') this.remoteVideoTrack = null;
      if (mediaType === 'audio') this.remoteAudioTrack = null;
      emit();
    });

    client.on('user-left', () => {
      this.remoteVideoTrack = null;
      this.remoteAudioTrack = null;
      emit();
    });

    try {
      await client.join(params.appId, params.channel, params.token, params.uid);
      for (const user of client.remoteUsers) {
        if (user.hasVideo) await subscribeUser(user, 'video');
        if (user.hasAudio) await subscribeUser(user, 'audio');
      }
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  destroy(): void {
    try {
      this.localVideoTrack?.stop();
      this.localVideoTrack?.close();
    } catch {
      // ignore
    }
    try {
      this.localAudioTrack?.stop();
      this.localAudioTrack?.close();
    } catch {
      // ignore
    }
    try {
      this.remoteVideoTrack?.stop();
      this.remoteAudioTrack?.stop();
    } catch {
      // ignore
    }
    this.localVideoTrack = null;
    this.localAudioTrack = null;
    this.remoteVideoTrack = null;
    this.remoteAudioTrack = null;
    if (this.client) {
      void this.client.leave().catch(() => {});
      this.client = null;
    }
  }
}
