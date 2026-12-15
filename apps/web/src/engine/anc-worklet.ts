/**
 * Collab Studio Active Noise Cancellation (ANC) AudioWorklet Processor.
 *
 * Allocation-free real-time audio-thread DSP (zero GC stutters):
 * 1. DC-offset high-pass blocker (eliminates electrical mic DC bias clicks)
 * 2. Adaptive ambient noise-floor estimator (fast downward tracking, slow upward tracking, frozen on speech)
 * 3. Smooth soft-knee SNR noise gate / expander:
 *    - 4ms fast vocal attack (zero clipped syllables)
 *    - 180ms natural hold + smooth exponential release
 *    - -40 dB attenuation floor during fan/AC hum & silence
 */
const ANC_WORKLET_SOURCE = `
class CollabANCProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.noiseFloor = 0.004;
    this.gain = 0.01;
    this.holdSamples = 0;
    this.prevX = 0;
    this.prevY = 0;
    this.enabled = true;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.enabled === 'boolean') {
        this.enabled = e.data.enabled;
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output || output.length === 0) {
      return true;
    }

    const inCh = input[0];
    const outCh = output[0];
    if (!inCh || !outCh) return true;

    const len = inCh.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outCh[i] = inCh[i];
      }
      return true;
    }

    // 1. DC-offset removal + block RMS energy
    let sumSq = 0;
    let prevX = this.prevX;
    let prevY = this.prevY;
    for (let i = 0; i < len; i++) {
      const x = inCh[i];
      const y = x - prevX + 0.995 * prevY;
      prevX = x;
      prevY = y;
      outCh[i] = y;
      sumSq += y * y;
    }
    this.prevX = prevX;
    this.prevY = prevY;

    const rms = Math.sqrt(sumSq / len);

    // 2. Adaptive ambient noise floor (tracks steady fan/AC hum without chasing speech)
    if (rms < this.noiseFloor) {
      this.noiseFloor = this.noiseFloor * 0.95 + rms * 0.05;
    } else if (rms < this.noiseFloor * 2.2) {
      this.noiseFloor = this.noiseFloor * 0.997 + rms * 0.003;
    }
    const floor = Math.max(0.0012, Math.min(0.035, this.noiseFloor));
    const snr = rms / floor;

    // 3. Soft-knee VAD gate with natural hold (180ms @ native sampleRate)
    const holdLimit = Math.round(sampleRate * 0.18);
    let targetGain = 0.01; // -40 dB during background hum/silence
    if (snr >= 2.5 && rms > 0.0045) {
      targetGain = 1.0;
      this.holdSamples = holdLimit;
    } else if (this.holdSamples > 0) {
      this.holdSamples -= len;
      targetGain = 1.0;
    } else if (snr > 1.55 && rms > 0.003) {
      // Soft knee transition zone between noise floor and speech
      const t = (snr - 1.55) / (2.5 - 1.55);
      targetGain = 0.01 + t * t * 0.99;
    }

    // Per-sample smooth gain ramp (4ms attack, 90ms release — zero clicks)
    const attackCoeff = 1 - Math.exp(-1 / Math.max(1, sampleRate * 0.004));
    const releaseCoeff = 1 - Math.exp(-1 / Math.max(1, sampleRate * 0.09));
    let g = this.gain;
    for (let i = 0; i < len; i++) {
      const coeff = targetGain > g ? attackCoeff : releaseCoeff;
      g += (targetGain - g) * coeff;
      outCh[i] *= g;
    }
    this.gain = g;

    // Mirror mono cleaned channel to any extra output channels
    for (let c = 1; c < output.length; c++) {
      output[c].set(outCh);
    }
    return true;
  }
}

registerProcessor('collab-anc-processor', CollabANCProcessor);
`;

const registeredContexts = new WeakSet<AudioContext>();

export async function createAncWorkletNode(
  audioCtx: AudioContext
): Promise<AudioWorkletNode | null> {
  if (!audioCtx.audioWorklet) return null;
  try {
    if (!registeredContexts.has(audioCtx)) {
      const blob = new Blob([ANC_WORKLET_SOURCE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        await audioCtx.audioWorklet.addModule(url);
        registeredContexts.add(audioCtx);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    return new AudioWorkletNode(audioCtx, 'collab-anc-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
  } catch {
    return null;
  }
}
