import { ROOM_LIMITS } from '@studytogether/shared';

const TIMESLICE_MS = 2_500; // 2.5s continuous warm WebM clusters for MSE live DVR

function pickSupportedMimeType(hasAudio: boolean): string {
  // Prefer hardware-accelerated VP8 (with Opus when audio is present) for universal MSE SourceBuffer compatibility
  const candidates = hasAudio
    ? [
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp9,opus',
        'video/webm',
      ]
    : [
        'video/webm;codecs=vp8',
        'video/webm;codecs=vp9',
        'video/webm',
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

/**
 * Continuous Warm 1.5 Mbps WebM SessionRecorder:
 * - Uses ONE continuous `MediaRecorder.start(2500)` instead of stopping/restarting every segment.
 *   1) Zero VP8 cold-start blur — rewind video stays 100% HD-sharp like LiveKit!
 *   2) Chunk `startChunkIndex + 0` contains the EBML init segment; subsequent chunks are continuous
 *      clusters ready for instant 0ms MediaSource Extensions (MSE) `SourceBuffer.appendBuffer()`.
 * - Strict sequential upload queue ensures chunks are registered in exact monotonic order.
 */
export class SessionRecorder {
  private stream: MediaStream | null = null;
  private ownsStream = false;
  private cleanupFn: (() => void) | null = null;
  private recorder: MediaRecorder | null = null;
  private chunkIndex = 0;
  private active = false;
  private maxTimer: number | undefined;
  private uploadChain: Promise<void> = Promise.resolve();
  private lastChunkTime = 0;

  constructor(
    private roomId: string,
    private onStatusChange: (recording: boolean) => void,
    private onError: (msg: string) => void
  ) {}

  async start(startChunkIndex = 0) {
    if (this.active) return;
    try {
      const { combinedStream, cleanup } = await createScreenShareWithMixedAudio();
      this.ownsStream = true;
      this.cleanupFn = cleanup;
      this.beginRecording(combinedStream, startChunkIndex);
    } catch {
      this.onError('Recording permission was cancelled or is unsupported.');
    }
  }

  startWithStream(existingStream: MediaStream, startChunkIndex = 0) {
    if (this.active) return;
    this.ownsStream = false;
    this.cleanupFn = null;
    this.beginRecording(existingStream, startChunkIndex);
  }

  private beginRecording(stream: MediaStream, startChunkIndex: number) {
    this.stream = stream;
    this.active = true;
    this.chunkIndex = Math.max(0, startChunkIndex);
    this.uploadChain = Promise.resolve();
    this.lastChunkTime = Date.now();
    this.onStatusChange(true);

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack && this.ownsStream) {
      videoTrack.onended = () => this.stop();
    }

    this.maxTimer = window.setTimeout(
      () => this.stop(),
      ROOM_LIMITS.MAX_RECORDING_MINUTES * 60_000
    );

    const hasAudio = stream.getAudioTracks().length > 0;
    const mimeType = pickSupportedMimeType(hasAudio);
    const recorder = mimeType
      ? new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: ROOM_LIMITS.SCREEN_RECORDING_BPS,
          ...(hasAudio ? { audioBitsPerSecond: 128_000 } : {}),
        })
      : new MediaRecorder(stream);
    this.recorder = recorder;

    recorder.ondataavailable = (ev) => {
      if (!ev.data || ev.data.size === 0) return;
      const now = Date.now();
      const durationMs = Math.max(500, now - this.lastChunkTime);
      this.lastChunkTime = now;
      const idx = this.chunkIndex++;
      const blob = ev.data;
      const resolvedMime = mimeType || blob.type || (hasAudio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8');

      // Enqueue in strict order so MSE viewers always receive init segment (idx 0) before clusters!
      this.uploadChain = this.uploadChain.then(() =>
        this.uploadSegment(idx, blob, durationMs, resolvedMime)
      );
    };

    try {
      recorder.start(TIMESLICE_MS);
    } catch {
      this.stop();
    }
  }

  private async uploadSegment(
    chunkIndex: number,
    blob: Blob,
    durationMs: number,
    mimeType: string
  ) {
    try {
      const upRes = await fetch(
        `/api/rooms/${this.roomId}/media?kind=recording_chunk&filename=part-${chunkIndex}.webm`,
        {
          method: 'PUT',
          credentials: 'include',
          headers: { 'Content-Type': mimeType || 'video/webm' },
          body: blob,
        }
      );
      if (!upRes.ok) return;
      const { r2Key } = await upRes.json();

      await fetch(`/api/rooms/${this.roomId}/recording-chunks`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chunkIndex, r2Key, durationMs, mimeType }),
      });
    } catch {
      // Keep session running even if one chunk upload fails
    }
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.maxTimer) clearTimeout(this.maxTimer);
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.recorder = null;
    if (this.ownsStream) {
      this.cleanupFn?.();
    }
    this.stream = null;
    this.cleanupFn = null;
    this.onStatusChange(false);
  }
}
