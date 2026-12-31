/**
 * Collab Cinematic Studio Sound Engine (10 Distinct Real-Time Web Audio Synthesized FX)
 * Zero network latency, zero MP3 bloat, warm harmonic overtones & automatic browser audio unlock.
 */
export type SoundEffectKind =
  | 'voice_call_ring' // 1. Incoming Voice Call / Someone opened Voice Room (cinematic harp ringtone)
  | 'mention_direct'  // 2. @Mention or direct reply to you (crisp rising glass triad)
  | 'comment_new'     // 3. New comment / question (warm marimba two-tone pop)
  | 'waiting_knock'   // 4. Student waiting in lobby / request (soft double knock + welcoming bell)
  | 'poll_launch'     // 5. New poll launched (upbeat bright 4-note spark arpeggio)
  | 'file_added'      // 6. New file uploaded (ethereal ascending crystalline shimmer)
  | 'file_removed'    // 7. File removed (gentle descending glass drop)
  | 'turn_change'     // 8. Edit access granted / Turn taken (empowering 5th-to-octave swell)
  | 'need_more_time'  // 9. Student clicked "Need More Time" (calm singing-bowl pulse)
  | 'timer_complete'; // 10. Focus timer complete (grand cinematic major-7th chord bloom)

let sharedCtx: AudioContext | null = null;
let idleSuspendTimer: number | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx) {
    sharedCtx = new AudioCtx();
  }
  return sharedCtx;
}

function scheduleIdleSuspend() {
  if (idleSuspendTimer !== null) {
    window.clearTimeout(idleSuspendTimer);
  }
  // Auto-suspend when idle so Android/Windows stay in hardware WebRTC Voice AEC3 mode during calls!
  idleSuspendTimer = window.setTimeout(() => {
    idleSuspendTimer = null;
    if (sharedCtx && sharedCtx.state === 'running') {
      void sharedCtx.suspend().catch(() => {});
    }
  }, 2600);
}

interface ToneOptions {
  freq: number;
  start: number;
  duration: number;
  gain: number;
  type?: OscillatorType;
  overtoneRatio?: number;
  overtoneLevel?: number;
  attack?: number;
  slideToFreq?: number;
}

function playTone(ctx: AudioContext, dest: AudioNode, opts: ToneOptions) {
  const {
    freq,
    start,
    duration,
    gain: peak,
    type = 'sine',
    overtoneRatio = 2,
    overtoneLevel = 0.16,
    attack = 0.012,
    slideToFreq,
  } = opts;

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  env.connect(dest);

  const osc1 = ctx.createOscillator();
  osc1.type = type;
  osc1.frequency.setValueAtTime(freq, start);
  if (slideToFreq) {
    osc1.frequency.exponentialRampToValueAtTime(slideToFreq, start + duration * 0.7);
  }
  osc1.connect(env);
  osc1.start(start);
  osc1.stop(start + duration + 0.03);

  if (overtoneLevel > 0) {
    const osc2 = ctx.createOscillator();
    const g2 = ctx.createGain();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq * overtoneRatio, start);
    if (slideToFreq) {
      osc2.frequency.exponentialRampToValueAtTime(slideToFreq * overtoneRatio, start + duration * 0.7);
    }
    g2.gain.setValueAtTime(overtoneLevel, start);
    osc2.connect(g2);
    g2.connect(env);
    osc2.start(start);
    osc2.stop(start + duration + 0.03);
  }
}

/** Creates a warm studio shimmer bus (master low-pass + subtle slapback echo) with automatic node cleanup */
function createShimmerBus(ctx: AudioContext, echoMix = 0.22, echoTime = 0.14): AudioNode {
  const input = ctx.createGain();
  const warmth = ctx.createBiquadFilter();
  warmth.type = 'lowpass';
  warmth.frequency.value = 5400;

  input.connect(warmth);
  warmth.connect(ctx.destination);

  let delay: DelayNode | null = null;
  let wet: GainNode | null = null;
  if (echoMix > 0) {
    delay = ctx.createDelay(0.6);
    delay.delayTime.value = echoTime;
    wet = ctx.createGain();
    wet.gain.value = echoMix;
    warmth.connect(delay);
    delay.connect(wet);
    wet.connect(ctx.destination);
  }

  // Prevent audio graph node accumulation over long classes
  window.setTimeout(() => {
    try {
      input.disconnect();
      warmth.disconnect();
      delay?.disconnect();
      wet?.disconnect();
    } catch {
      // ignore
    }
  }, 2400);

  return input;
}

function playSoftKnock(ctx: AudioContext, dest: AudioNode, start: number, gain: number) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(210, start);
  osc.frequency.exponentialRampToValueAtTime(75, start + 0.065);
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(gain, start + 0.006);
  env.gain.exponentialRampToValueAtTime(0.0001, start + 0.08);
  osc.connect(env);
  env.connect(dest);
  osc.start(start);
  osc.stop(start + 0.09);
}

export function playSoundEffect(kind: SoundEffectKind): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const trigger = () => {
      scheduleIdleSuspend();
      const t = ctx.currentTime + 0.015;
      const bus = createShimmerBus(ctx, kind === 'voice_call_ring' || kind === 'timer_complete' ? 0.28 : 0.18);

      switch (kind) {
        case 'voice_call_ring': {
          // 1. Cinematic dual-phrase harp ringtone (F#4 -> A4 -> C#5 -> E5 -> A5, echoed twice)
          const notes = [369.99, 440.0, 554.37, 659.25, 880.0];
          notes.forEach((f, i) => {
            playTone(ctx, bus, { freq: f, start: t + i * 0.085, duration: 0.42, gain: 0.22, overtoneLevel: 0.2 });
          });
          // Second softer answering phrase
          notes.slice(1).forEach((f, i) => {
            playTone(ctx, bus, { freq: f, start: t + 0.62 + i * 0.085, duration: 0.46, gain: 0.17, overtoneLevel: 0.18 });
          });
          break;
        }

        case 'mention_direct': {
          // 2. Crisp Apple/glass 3-note rising triad (E5 -> G#5 -> B5)
          playTone(ctx, bus, { freq: 659.25, start: t, duration: 0.24, gain: 0.24, overtoneLevel: 0.22 });
          playTone(ctx, bus, { freq: 830.61, start: t + 0.075, duration: 0.26, gain: 0.24, overtoneLevel: 0.22 });
          playTone(ctx, bus, { freq: 987.77, start: t + 0.15, duration: 0.38, gain: 0.26, overtoneLevel: 0.24 });
          break;
        }

        case 'comment_new': {
          // 3. Warm woody marimba pop-bell (C5 -> G5)
          playTone(ctx, bus, { freq: 523.25, start: t, duration: 0.2, gain: 0.22, type: 'triangle', overtoneRatio: 3, overtoneLevel: 0.08 });
          playTone(ctx, bus, { freq: 783.99, start: t + 0.08, duration: 0.28, gain: 0.22, type: 'sine', overtoneLevel: 0.14 });
          break;
        }

        case 'waiting_knock': {
          // 4. Friendly double studio door knock + warm welcoming chime (D5 -> A5)
          playSoftKnock(ctx, bus, t, 0.28);
          playSoftKnock(ctx, bus, t + 0.11, 0.24);
          playTone(ctx, bus, { freq: 587.33, start: t + 0.22, duration: 0.26, gain: 0.22, overtoneLevel: 0.18 });
          playTone(ctx, bus, { freq: 880.0, start: t + 0.31, duration: 0.36, gain: 0.22, overtoneLevel: 0.2 });
          break;
        }

        case 'poll_launch': {
          // 5. Upbeat studio spark arpeggio (G4 -> B4 -> D5 -> G5)
          const notes = [392.0, 493.88, 587.33, 783.99];
          notes.forEach((f, i) => {
            playTone(ctx, bus, { freq: f, start: t + i * 0.065, duration: 0.26 + i * 0.04, gain: 0.21, overtoneLevel: 0.22 });
          });
          break;
        }

        case 'file_added': {
          // 6. Ethereal ascending crystalline shimmer (D5 -> F#5 -> A5 -> D6)
          const notes = [587.33, 739.99, 880.0, 1174.66];
          notes.forEach((f, i) => {
            playTone(ctx, bus, { freq: f, start: t + i * 0.055, duration: 0.32, gain: 0.18, overtoneLevel: 0.2 });
          });
          break;
        }

        case 'file_removed': {
          // 7. Gentle descending water-glass drop (A4 -> F4 -> D4)
          playTone(ctx, bus, { freq: 440.0, start: t, duration: 0.2, gain: 0.19, overtoneLevel: 0.1 });
          playTone(ctx, bus, { freq: 349.23, start: t + 0.08, duration: 0.22, gain: 0.17, overtoneLevel: 0.08 });
          playTone(ctx, bus, { freq: 293.66, start: t + 0.16, duration: 0.3, gain: 0.16, overtoneLevel: 0.06 });
          break;
        }

        case 'turn_change': {
          // 8. Empowering studio power-up bloom (C5 + G5 -> C6)
          playTone(ctx, bus, { freq: 523.25, start: t, duration: 0.3, gain: 0.2, attack: 0.02 });
          playTone(ctx, bus, { freq: 783.99, start: t + 0.04, duration: 0.32, gain: 0.2, attack: 0.02 });
          playTone(ctx, bus, { freq: 1046.5, start: t + 0.12, duration: 0.44, gain: 0.24, attack: 0.02, overtoneLevel: 0.22 });
          break;
        }

        case 'need_more_time': {
          // 9. Calm meditative singing-bowl fifth (G4 + D5 slow warm bloom)
          playTone(ctx, bus, { freq: 392.0, start: t, duration: 0.65, gain: 0.2, attack: 0.06, overtoneRatio: 2.0, overtoneLevel: 0.12 });
          playTone(ctx, bus, { freq: 587.33, start: t + 0.05, duration: 0.6, gain: 0.16, attack: 0.07, overtoneRatio: 2.0, overtoneLevel: 0.1 });
          break;
        }

        case 'timer_complete': {
          // 10. Grand cinematic major-7th completion chord (C5 -> E5 -> G5 -> B5 -> C6)
          const chord = [523.25, 659.25, 783.99, 987.77, 1046.5];
          chord.forEach((f, i) => {
            playTone(ctx, bus, {
              freq: f,
              start: t + i * 0.07,
              duration: 0.72,
              gain: 0.19,
              attack: 0.025,
              overtoneLevel: 0.18,
            });
          });
          break;
        }
      }
    };

    if (ctx.state === 'suspended') {
      void ctx.resume().then(trigger).catch(() => {});
    } else {
      trigger();
    }
  } catch {
    // Ignore autoplay-blocked audio
  }
}
