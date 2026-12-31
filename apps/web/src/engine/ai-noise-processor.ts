import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';

/**
 * Phase 4: Opt-In Studio AI Noise Cancellation TrackProcessor for LiveKit (`LocalAudioTrack.setProcessor`).
 * - Runs 48 kHz RNNoise SIMD WebAssembly inside a dedicated `AudioWorkletProcessor` (off the UI thread).
 * - Lazy-loaded ONLY when the user opts in on Desktop/Laptop (0 KB initial bundle impact & preserves
 *   native Android/iOS hardware AEC3 when OFF).
 */
export class AiNoiseCancelProcessor
  implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>
{
  name = 'collab-ai-noise-cancel';
  processedTrack?: MediaStreamTrack;

  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: (AudioWorkletNode & { destroy?: () => void }) | null = null;
  private destNode: MediaStreamAudioDestinationNode | null = null;

  async init(opts: AudioProcessorOptions): Promise<void> {
    const ctx = opts.audioContext;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const [
      { loadRnnoise, RnnoiseWorkletNode },
      workletUrlMod,
      wasmUrlMod,
      simdWasmUrlMod,
    ] = await Promise.all([
      import('@sapphi-red/web-noise-suppressor'),
      import('@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url'),
      import('@sapphi-red/web-noise-suppressor/rnnoise.wasm?url'),
      import('@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url'),
    ]);

    const wasmBinary = await loadRnnoise({
      url: wasmUrlMod.default,
      simdUrl: simdWasmUrlMod.default,
    });

    await ctx.audioWorklet.addModule(workletUrlMod.default);

    const source = ctx.createMediaStreamSource(new MediaStream([opts.track]));
    const worklet = new RnnoiseWorkletNode(ctx, {
      maxChannels: 1,
      wasmBinary,
    });
    const dest = ctx.createMediaStreamDestination();

    source.connect(worklet);
    worklet.connect(dest);

    this.sourceNode = source;
    this.workletNode = worklet;
    this.destNode = dest;
    this.processedTrack = dest.stream.getAudioTracks()[0];
  }

  async restart(opts: AudioProcessorOptions): Promise<void> {
    await this.destroy();
    await this.init(opts);
  }

  async destroy(): Promise<void> {
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.workletNode?.disconnect();
      this.workletNode?.destroy?.();
    } catch {
      // ignore
    }
    try {
      this.destNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.processedTrack?.stop();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    this.workletNode = null;
    this.destNode = null;
    this.processedTrack = undefined;
  }
}
