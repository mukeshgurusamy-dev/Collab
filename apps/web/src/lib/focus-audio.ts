export type FocusNoiseKind = 'off' | 'brown' | 'pink' | 'rain';

class FocusAudioEngine {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private gain: GainNode | null = null;
  private currentKind: FocusNoiseKind = 'off';

  start(kind: FocusNoiseKind, volume = 0.25) {
    this.stop();
    this.currentKind = kind;
    if (kind === 'off') return;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.ctx || this.ctx.state === 'closed') {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }

      const sampleRate = this.ctx.sampleRate;
      const length = sampleRate * 3; // 3-second seamless noise buffer
      const buffer = this.ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);

      if (kind === 'brown') {
        let lastOut = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          data[i] = (lastOut + 0.02 * white) / 1.02;
          lastOut = data[i];
          data[i] *= 3.2;
        }
      } else if (kind === 'pink') {
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.09;
          b6 = white * 0.115926;
        }
      } else {
        // Rain texture: soft bandpass-filtered white noise with subtle droplet shimmer
        for (let i = 0; i < length; i++) {
          const shimmer = 0.75 + 0.25 * Math.sin((i / sampleRate) * Math.PI * 0.7);
          data[i] = (Math.random() * 2 - 1) * 0.35 * shimmer;
        }
      }

      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      const filter = this.ctx.createBiquadFilter();
      if (kind === 'rain') {
        filter.type = 'bandpass';
        filter.frequency.value = 1100;
        filter.Q.value = 0.6;
      } else if (kind === 'brown') {
        filter.type = 'lowpass';
        filter.frequency.value = 420;
      } else {
        filter.type = 'lowpass';
        filter.frequency.value = 1800;
      }

      const gain = this.ctx.createGain();
      gain.gain.value = volume;

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      src.start();

      this.source = src;
      this.filter = filter;
      this.gain = gain;
    } catch {
      // Ignore if AudioContext blocked
    }
  }

  getCurrentKind(): FocusNoiseKind {
    return this.currentKind;
  }

  stop() {
    this.currentKind = 'off';
    try {
      this.source?.stop();
      this.source?.disconnect();
      this.filter?.disconnect();
      this.gain?.disconnect();
    } catch {
      // ignore
    }
    this.source = null;
    this.filter = null;
    this.gain = null;
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  }
}

export const focusAudio = new FocusAudioEngine();
