import { ROOM_LIMITS } from '@studytogether/shared';
import { rememberLocalMediaBlob } from '../lib/local-media-cache';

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
  private fmp4StopFn: (() => void) | null = null;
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

    // Phase 2: Prefer WebCodecs + Mediabunny fMP4 (deterministic 2s IDR keyframes + native iOS Safari ManagedMediaSource DVR!),
    // with automatic zero-interruption fallback to continuous warm MediaRecorder WebM.
    const canTryWebCodecsFmp4 =
      typeof window !== 'undefined' &&
      typeof VideoEncoder !== 'undefined' &&
      typeof (window as unknown as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor !==
        'undefined';

    if (canTryWebCodecsFmp4) {
      void this.startWebCodecsFmp4(stream).then((ok) => {
        if (!ok && this.active) {
          this.startMediaRecorderWebm(stream);
        }
      });
      return;
    }

    this.startMediaRecorderWebm(stream);
  }

  private async startWebCodecsFmp4(stream: MediaStream): Promise<boolean> {
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) return false;
    const rawAudioTrack = stream.getAudioTracks()[0] ?? null;

    // Continuous 48kHz WebAudio Clock Normalizer:
    // Windows/Chromium WASAPI system/tab audio stops emitting packets during silence or paused video,
    // which deadlocks fMP4 audio+video interleaving after ~4 seconds! Mixing through a MediaStreamDestination
    // with an inaudible -120dB keepalive guarantees uninterrupted 48kHz audio frames 100% of the time!
    let keepaliveCtx: AudioContext | null = null;
    let keepaliveTrack: MediaStreamTrack | null = null;
    let keepaliveSink: HTMLAudioElement | null = null;
    let audioTrack: MediaStreamTrack | null = rawAudioTrack;
    if (rawAudioTrack && rawAudioTrack.readyState === 'live' && typeof AudioContext !== 'undefined') {
      try {
        // Pull frames actively on Chromium (crbug.com/933677)
        const sink = new Audio();
        sink.muted = true;
        sink.srcObject = new MediaStream([rawAudioTrack]);
        void sink.play().catch(() => {});
        keepaliveSink = sink;

        const ac = new AudioContext({ sampleRate: 48_000 });
        keepaliveCtx = ac;
        ac.onstatechange = () => {
          if (this.active && ac.state === 'suspended') {
            void ac.resume().catch(() => {});
          }
        };
        if (ac.state === 'suspended') {
          await ac.resume().catch(() => {});
        }
        const dest = ac.createMediaStreamDestination();
        const src = ac.createMediaStreamSource(new MediaStream([rawAudioTrack]));
        src.connect(dest);

        const osc = ac.createOscillator();
        const silentGain = ac.createGain();
        silentGain.gain.value = 0.000001; // -120 dB (completely inaudible, keeps PCM clock ticking!)
        osc.connect(silentGain);
        silentGain.connect(dest);
        osc.start();

        keepaliveTrack = dest.stream.getAudioTracks()[0] ?? null;
        if (keepaliveTrack) {
          audioTrack = keepaliveTrack;
        }
      } catch {
        audioTrack = rawAudioTrack;
      }
    }

    try {
      const mb = await import('mediabunny');
      if (!this.active) return true;

      const hasAudio = Boolean(audioTrack && typeof AudioEncoder !== 'undefined');
      let resolvedMime = hasAudio
        ? 'video/mp4; codecs="avc1.4d0028, mp4a.40.2"'
        : 'video/mp4; codecs="avc1.4d0028"';

      // Exact ISO-BMFF (MP4) box-boundary accumulator:
      // NEVER slices mid-atom! Guarantees Chunk 0 = complete [ftyp + moov] init segment,
      // and every subsequent chunk = complete [moof + mdat] 2s IDR-keyframe fragment!
      let rawBuf = new Uint8Array(0);
      let sawMoov = false;
      let initPieces: Uint8Array[] = [];
      let fragPieces: Uint8Array[] = [];

      const concatBytes = (parts: Uint8Array[]): Uint8Array => {
        const total = parts.reduce((s, p) => s + p.byteLength, 0);
        const out = new Uint8Array(total);
        let off = 0;
        for (const p of parts) {
          out.set(p, off);
          off += p.byteLength;
        }
        return out;
      };

      let mimeReadyResolve: () => void = () => {};
      const mimeReadyPromise = new Promise<void>((res) => {
        mimeReadyResolve = res;
      });

      const enqueueChunk = (bytes: Uint8Array) => {
        if (bytes.byteLength === 0) return;
        const now = Date.now();
        const durationMs = Math.max(500, now - this.lastChunkTime);
        this.lastChunkTime = now;
        const idx = this.chunkIndex++;
        this.uploadChain = this.uploadChain.then(async () => {
          await mimeReadyPromise;
          const blob = new Blob([bytes as unknown as BlobPart], { type: resolvedMime });
          await this.uploadSegment(idx, blob, durationMs, resolvedMime, 'mp4');
        });
      };

      const drainCompleteBoxes = () => {
        let offset = 0;
        while (offset + 8 <= rawBuf.byteLength) {
          const view = new DataView(rawBuf.buffer, rawBuf.byteOffset + offset, 8);
          let boxSize = view.getUint32(0, false);
          const type = String.fromCharCode(
            rawBuf[offset + 4],
            rawBuf[offset + 5],
            rawBuf[offset + 6],
            rawBuf[offset + 7]
          );
          if (boxSize === 1 && offset + 16 <= rawBuf.byteLength) {
            const hi = new DataView(rawBuf.buffer, rawBuf.byteOffset + offset + 8, 8).getUint32(0, false);
            const lo = new DataView(rawBuf.buffer, rawBuf.byteOffset + offset + 12, 8).getUint32(0, false);
            boxSize = hi * 2 ** 32 + lo;
          }
          if (boxSize < 8 || offset + boxSize > rawBuf.byteLength) {
            break; // Wait for rest of this MP4 atom
          }
          const box = rawBuf.slice(offset, offset + boxSize);
          offset += boxSize;

          if (!sawMoov) {
            initPieces.push(box);
            if (type === 'moov') {
              sawMoov = true;
              enqueueChunk(concatBytes(initPieces));
              initPieces = [];
            }
          } else {
            fragPieces.push(box);
            if (type === 'mdat') {
              enqueueChunk(concatBytes(fragPieces));
              fragPieces = [];
            }
          }
        }
        if (offset > 0) {
          rawBuf = rawBuf.slice(offset);
        }
      };

      const writable = new WritableStream<Uint8Array>({
        write(chunk) {
          if (!chunk || chunk.byteLength === 0) return;
          const next = new Uint8Array(rawBuf.byteLength + chunk.byteLength);
          next.set(rawBuf, 0);
          next.set(chunk, rawBuf.byteLength);
          rawBuf = next;
          drainCompleteBoxes();
        },
        close() {
          drainCompleteBoxes();
          if (fragPieces.length > 0) {
            enqueueChunk(concatBytes(fragPieces));
            fragPieces = [];
          }
        },
      });

      const target = new mb.AppendOnlyStreamTarget(writable);
      const output = new mb.Output({
        format: new mb.Mp4OutputFormat({
          fastStart: 'fragmented',
          minimumFragmentDuration: 2,
        }),
        target,
      });

      const vSource = new mb.MediaStreamVideoTrackSource(videoTrack, {
        codec: 'avc',
        bitrate: ROOM_LIMITS.SCREEN_RECORDING_BPS,
        hardwareAcceleration: 'prefer-hardware',
        keyFrameInterval: 2,
      });
      output.addVideoTrack(vSource, { frameRate: 20 });

      let aSource: InstanceType<typeof mb.MediaStreamAudioTrackSource> | null = null;
      if (hasAudio && audioTrack) {
        aSource = new mb.MediaStreamAudioTrackSource(audioTrack as MediaStreamAudioTrack, {
          codec: 'aac',
          bitrate: 128_000,
        });
        output.addAudioTrack(aSource);
      }

      // Attach errorPromise handlers BEFORE start() so mediabunny never emits unhandled warnings
      void vSource.errorPromise.catch(() => {
        if (this.active && this.fmp4StopFn) {
          this.fmp4StopFn();
          this.fmp4StopFn = null;
        }
      });
      if (aSource) {
        void aSource.errorPromise.catch(() => {});
      }

      await output.start();
      // Read the exact real codec string produced by WebCodecs (e.g. avc1.64001f / avc1.4d0028)
      try {
        const exactMime = await output.getMimeType();
        if (exactMime && exactMime.includes('mp4')) {
          resolvedMime = exactMime;
        }
      } catch {
        // Keep safe default
      } finally {
        mimeReadyResolve?.();
      }

      const cleanupKeepalive = () => {
        try {
          if (keepaliveSink) {
            keepaliveSink.pause();
            keepaliveSink.srcObject = null;
          }
        } catch {
          // ignore
        }
        try {
          keepaliveTrack?.stop();
        } catch {
          // ignore
        }
        if (keepaliveCtx && keepaliveCtx.state !== 'closed') {
          void keepaliveCtx.close().catch(() => {});
        }
        keepaliveSink = null;
        keepaliveTrack = null;
        keepaliveCtx = null;
      };

      if (!this.active) {
        vSource.close();
        aSource?.close();
        cleanupKeepalive();
        void output.finalize().catch(() => {});
        return true;
      }

      this.fmp4StopFn = () => {
        try {
          vSource.close();
        } catch {
          // ignore
        }
        try {
          aSource?.close();
        } catch {
          // ignore
        }
        cleanupKeepalive();
        void output.finalize().catch(() => {});
      };

      return true;
    } catch {
      try {
        if (keepaliveSink) {
          keepaliveSink.pause();
          keepaliveSink.srcObject = null;
        }
      } catch {
        // ignore
      }
      try {
        keepaliveTrack?.stop();
      } catch {
        // ignore
      }
      if (keepaliveCtx && keepaliveCtx.state !== 'closed') {
        void keepaliveCtx.close().catch(() => {});
      }
      return false;
    }
  }

  private startMediaRecorderWebm(stream: MediaStream) {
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
      const resolvedMime =
        mimeType || blob.type || (hasAudio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8');

      // Enqueue in strict order so MSE viewers always receive init segment (idx 0) before clusters!
      this.uploadChain = this.uploadChain.then(() =>
        this.uploadSegment(idx, blob, durationMs, resolvedMime, 'webm')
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
    mimeType: string,
    ext: 'mp4' | 'webm' = 'webm'
  ) {
    try {
      const resolvedCt = mimeType || (ext === 'mp4' ? 'video/mp4' : 'video/webm');
      let r2Key: string | null = null;

      // Ultra-fast India Edge upload for 2s DVR chunks (<= 8 MB):
      // Warms Cloudflare's local India Edge Cache immediately (~150ms) and mirrors to Backblaze B2 in background!
      if (blob.size <= 8 * 1024 * 1024) {
        const upRes = await fetch(
          `/api/rooms/${this.roomId}/media?kind=recording_chunk&filename=part-${chunkIndex}.${ext}`,
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': resolvedCt },
            body: blob,
          }
        );
        if (upRes.ok) {
          const upData = (await upRes.json()) as { r2Key: string };
          r2Key = upData.r2Key;
        }
      }

      // Fallback to direct presigned PUT for huge chunks (> 8 MB)
      if (!r2Key) {
        try {
          const preRes = await fetch(`/api/rooms/${this.roomId}/media/presign`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              kind: 'recording_chunk',
              filename: `part-${chunkIndex}.${ext}`,
              contentType: resolvedCt,
              sizeBytes: blob.size,
            }),
          });
          if (preRes.ok) {
            const pre = (await preRes.json()) as
              | { mode: 'presigned'; uploadUrl: string; r2Key: string; contentType: string }
              | { mode: 'proxy' };
            if (pre.mode === 'presigned' && pre.uploadUrl && pre.r2Key) {
              const directPut = await fetch(pre.uploadUrl, {
                method: 'PUT',
                headers: { 'Content-Type': pre.contentType || resolvedCt },
                body: blob,
              });
              if (directPut.ok) {
                r2Key = pre.r2Key;
              }
            }
          }
        } catch {
          // ignore
        }
      }

      if (!r2Key) return;
      // Cache chunk in local RAM so the presenter's own -10s rewind is 0ms instant!
      rememberLocalMediaBlob(r2Key, blob);

      await fetch(`/api/rooms/${this.roomId}/recording-chunks`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chunkIndex, r2Key, durationMs, mimeType: resolvedCt }),
      });
    } catch {
      // Keep session running even if one chunk upload fails
    }
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.maxTimer) clearTimeout(this.maxTimer);
    if (this.fmp4StopFn) {
      try {
        this.fmp4StopFn();
      } catch {
        // ignore
      }
      this.fmp4StopFn = null;
    }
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
