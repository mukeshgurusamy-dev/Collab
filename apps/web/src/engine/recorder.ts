import { ROOM_LIMITS } from '@studytogether/shared';

const SEGMENT_MS = 30_000;

function pickSupportedMimeType(): string {
  // Prefer hardware-friendly VP8/H.264 before heavy software VP9 so older laptops stay smooth!
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4',
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
}

export async function createScreenShareWithMixedAudio(options?: {
  skipMic?: boolean;
}): Promise<{
  combinedStream: MediaStream;
  cleanup: () => void;
}> {
  const displayStream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      frameRate: { ideal: 24, max: 30 },
      width: { ideal: 1280, max: 1920 },
      height: { ideal: 720, max: 1080 },
    },
    audio: true,
  });

  const videoTrack = displayStream.getVideoTracks()[0];
  if (videoTrack && 'contentHint' in videoTrack) {
    videoTrack.contentHint = 'motion';
  }

  let micStream: MediaStream | null = null;
  if (!options?.skipMic) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch {
      // Mic permission declined or unavailable; continue with system audio only
    }
  }

  const hasDisplayAudio = displayStream.getAudioTracks().length > 0;
  const hasMicAudio = Boolean(micStream && micStream.getAudioTracks().length > 0);
  let audioContext: AudioContext | null = null;
  const combinedStream = new MediaStream();
  displayStream.getVideoTracks().forEach((t) => combinedStream.addTrack(t));

  if (hasDisplayAudio && hasMicAudio && micStream) {
    audioContext = new AudioContext();
    if (audioContext.state === 'suspended') {
      await audioContext.resume().catch(() => {});
    }
    const destination = audioContext.createMediaStreamDestination();
    audioContext.createMediaStreamSource(displayStream).connect(destination);
    audioContext.createMediaStreamSource(micStream).connect(destination);
    destination.stream.getAudioTracks().forEach((t) => combinedStream.addTrack(t));
  } else if (hasDisplayAudio) {
    displayStream.getAudioTracks().forEach((t) => combinedStream.addTrack(t));
  } else if (hasMicAudio && micStream) {
    micStream.getAudioTracks().forEach((t) => combinedStream.addTrack(t));
  }

  const cleanup = () => {
    displayStream.getTracks().forEach((t) => t.stop());
    micStream?.getTracks().forEach((t) => t.stop());
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close();
    }
  };

  return { combinedStream, cleanup };
}

export class SessionRecorder {
  private stream: MediaStream | null = null;
  private ownsStream = false;
  private cleanupFn: (() => void) | null = null;
  private recorder: MediaRecorder | null = null;
  private chunkIndex = 0;
  private active = false;
  private segmentTimer: number | undefined;
  private maxTimer: number | undefined;

  constructor(
    private roomId: string,
    private onStatusChange: (recording: boolean) => void,
    private onError: (msg: string) => void
  ) {}

  async start() {
    if (this.active) return;
    try {
      const { combinedStream, cleanup } = await createScreenShareWithMixedAudio();
      this.ownsStream = true;
      this.cleanupFn = cleanup;
      this.beginRecording(combinedStream);
    } catch {
      this.onError('Recording permission was cancelled or is unsupported.');
    }
  }

  startWithStream(existingStream: MediaStream) {
    if (this.active) return;
    this.ownsStream = false;
    this.cleanupFn = null;
    this.beginRecording(existingStream);
  }

  private beginRecording(stream: MediaStream) {
    this.stream = stream;
    this.active = true;
    this.chunkIndex = 0;
    this.onStatusChange(true);

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack && this.ownsStream) {
      videoTrack.onended = () => this.stop();
    }

    this.maxTimer = window.setTimeout(
      () => this.stop(),
      ROOM_LIMITS.MAX_RECORDING_MINUTES * 60_000
    );

    this.startSegment();
  }

  private startSegment() {
    if (!this.active || !this.stream) return;
    const mimeType = pickSupportedMimeType();
    const recorder = mimeType
      ? new MediaRecorder(this.stream, {
          mimeType,
          videoBitsPerSecond: ROOM_LIMITS.SCREEN_RECORDING_BPS,
        })
      : new MediaRecorder(this.stream);
    this.recorder = recorder;

    const parts: Blob[] = [];
    const startedAt = Date.now();
    const currentIdx = this.chunkIndex++;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) parts.push(ev.data);
    };

    recorder.onstop = async () => {
      if (parts.length > 0) {
        const blob = new Blob(parts, { type: mimeType || 'video/webm' });
        await this.uploadSegment(currentIdx, blob, Date.now() - startedAt);
      }
      if (this.active) {
        this.startSegment();
      }
    };

    recorder.start();
    this.segmentTimer = window.setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, SEGMENT_MS);
  }

  private async uploadSegment(chunkIndex: number, blob: Blob, durationMs: number) {
    try {
      const upRes = await fetch(
        `/api/rooms/${this.roomId}/media?kind=recording_chunk&filename=part-${chunkIndex}.webm`,
        {
          method: 'PUT',
          credentials: 'include',
          headers: { 'Content-Type': blob.type || 'video/webm' },
          body: blob,
        }
      );
      if (!upRes.ok) return;
      const { r2Key } = await upRes.json();

      await fetch(`/api/rooms/${this.roomId}/recording-chunks`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chunkIndex, r2Key, durationMs }),
      });
    } catch {
      // Keep session running even if one chunk upload fails
    }
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.segmentTimer) clearTimeout(this.segmentTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    if (this.recorder && this.recorder.state === 'recording') {
      this.recorder.stop();
    }
    if (this.ownsStream) {
      this.cleanupFn?.();
    }
    this.stream = null;
    this.cleanupFn = null;
    this.onStatusChange(false);
  }
}
