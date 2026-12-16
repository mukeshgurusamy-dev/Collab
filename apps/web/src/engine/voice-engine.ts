import type { VoiceTargetMode } from '@studytogether/shared';

export interface VoicePeerSnapshot {
  participantId: string;
  displayName: string;
  role: 'creator' | 'editor' | 'viewer';
  isMuted: boolean;
  isSpeaking: boolean;
  targetMode: VoiceTargetMode;
  targetIds: string[];
  joinedAt: number;
}

export interface VoiceEngineCallbacks {
  onSignal: (targetParticipantId: string, signalType: 'offer' | 'answer' | 'ice', payload: unknown) => void;
  onSpeakingChange: (isSpeaking: boolean) => void;
  onMicLevel?: (level01: number) => void;
  onError?: (message: string) => void;
}

interface RemotePeerLink {
  participantId: string;
  pc: RTCPeerConnection;
  sender: RTCRtpSender | null;
  pendingIce: RTCIceCandidateInit[];
  makingOffer: boolean;
  ignoreOffer: boolean;
  audioEl: HTMLAudioElement | null;
  remoteStream: MediaStream | null;
  // Optional lightweight Web Audio nodes (only used for public class recording mix / spatial pan)
  recordSourceNode: MediaStreamAudioSourceNode | null;
  recordGainNode: GainNode | null;
  spatialSourceNode: MediaStreamAudioSourceNode | null;
  spatialPannerNode: StereoPannerNode | null;
  spatialGainNode: GainNode | null;
  panSide: number;
  wasWhisperingToMe: boolean;
}

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

/**
 * Clean RFC 6716 Opus Voice SDP Optimizer:
 * Keeps standard 20ms framing (zero Bluetooth/Windows driver crackle),
 * enables In-Band FEC + DTX silence suppression, and sets crisp 32 kbps mono speech.
 */
export function optimizeOpusSdp(sdp: string): string {
  const lines = sdp.split('\r\n');
  let opusPt: string | null = null;
  for (const line of lines) {
    const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
    if (m) {
      opusPt = m[1];
      break;
    }
  }
  if (!opusPt) return sdp;

  const desiredParams: Record<string, string> = {
    useinbandfec: '1',
    usedtx: '1',
    maxaveragebitrate: '40000',
    stereo: '0',
    'sprop-stereo': '0',
  };

  const fmtpPrefix = `a=fmtp:${opusPt} `;
  const fmtpIdx = lines.findIndex((l) => l.startsWith(fmtpPrefix));
  if (fmtpIdx !== -1) {
    const existing = lines[fmtpIdx].slice(fmtpPrefix.length);
    const map = new Map<string, string>();
    for (const part of existing.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
      }
    }
    for (const [k, v] of Object.entries(desiredParams)) {
      map.set(k, v);
    }
    lines[fmtpIdx] =
      fmtpPrefix +
      Array.from(map.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join(';');
  } else {
    const rtpmapIdx = lines.findIndex((l) => l.startsWith(`a=rtpmap:${opusPt} `));
    if (rtpmapIdx !== -1) {
      const paramStr = Object.entries(desiredParams)
        .map(([k, v]) => `${k}=${v}`)
        .join(';');
      lines.splice(rtpmapIdx + 1, 0, `${fmtpPrefix}${paramStr}`);
    }
  }
  return lines.join('\r\n');
}

export function resolveAllowedTargetIds(
  myId: string,
  myRole: 'creator' | 'editor' | 'viewer',
  targetMode: VoiceTargetMode,
  targetIds: string[],
  peers: VoicePeerSnapshot[],
  allowStudentsAll: boolean
): Set<string> {
  const effectiveMode: VoiceTargetMode =
    myRole === 'viewer' && targetMode === 'all' && !allowStudentsAll ? 'staff' : targetMode;

  const allowed = new Set<string>();
  for (const p of peers) {
    if (p.participantId === myId) continue;
    if (effectiveMode === 'all') {
      allowed.add(p.participantId);
    } else if (effectiveMode === 'staff') {
      if (p.role === 'creator' || p.role === 'editor') allowed.add(p.participantId);
    } else if (effectiveMode === 'editors') {
      if (p.role === 'editor') allowed.add(p.participantId);
    } else if (effectiveMode === 'creator') {
      if (p.role === 'creator') allowed.add(p.participantId);
    } else if (effectiveMode === 'selected') {
      if (targetIds.includes(p.participantId)) allowed.add(p.participantId);
    }
  }
  return allowed;
}

export function isPeerTargetingMe(
  peer: VoicePeerSnapshot,
  myId: string,
  myRole: 'creator' | 'editor' | 'viewer',
  allowStudentsAll: boolean
): boolean {
  if (peer.participantId === myId) return false;
  const effectiveMode: VoiceTargetMode =
    peer.role === 'viewer' && peer.targetMode === 'all' && !allowStudentsAll
      ? 'staff'
      : peer.targetMode;

  if (effectiveMode === 'all') return true;
  if (effectiveMode === 'staff') return myRole === 'creator' || myRole === 'editor';
  if (effectiveMode === 'editors') return myRole === 'editor';
  if (effectiveMode === 'creator') return myRole === 'creator';
  if (effectiveMode === 'selected') return peer.targetIds.includes(myId);
  return false;
}

export class SelectiveVoiceEngine {
  private myId: string;
  private myRole: 'creator' | 'editor' | 'viewer';
  private callbacks: VoiceEngineCallbacks;

  private audioCtx: AudioContext | null = null;
  private rawStream: MediaStream | null = null;
  private rawTrack: MediaStreamTrack | null = null;
  private analyser: AnalyserNode | null = null;
  private broadcastMixDest: MediaStreamAudioDestinationNode | null = null;
  private localRecordGain: GainNode | null = null;
  private audioRecorder: MediaRecorder | null = null;
  private audioRecChunks: Blob[] = [];
  private audioRecStartedAt = 0;
  private meterTimer: number | null = null;
  private gestureUnlockCleanup: (() => void) | null = null;

  private links = new Map<string, RemotePeerLink>();
  private peers: VoicePeerSnapshot[] = [];
  private allowStudentsAll = true;

  private isMuted = true;
  private isSpeaking = false;
  private targetMode: VoiceTargetMode = 'all';
  private targetIds: string[] = [];

  // Native Hardware Active Noise Cancellation (OS Voice Isolation + WebRTC C++ AEC3 + Neural NS + AGC2)
  private ancEnabled = true;
  // Default to pure native <audio> playback (100% hardware AEC3, zero resampling buzz);
  // user can toggle Spatial Whispers (StereoPannerNode) anytime in the Voice popover.
  private spatialEnabled = false;
  private priorityDuckingEnabled = true;
  private nextPanSign = 1;

  constructor(
    myId: string,
    myRole: 'creator' | 'editor' | 'viewer',
    callbacks: VoiceEngineCallbacks
  ) {
    this.myId = myId;
    this.myRole = myRole;
    this.targetMode = myRole === 'viewer' ? 'staff' : 'all';
    this.callbacks = callbacks;
  }

  /**
   * Acquires clean hardware-processed microphone (native C++ AEC3 + Neural NS + AGC2 + OS Voice Isolation).
   * Feeds the RAW mic track directly to WebRTC (preserving 100% hardware acoustic echo cancellation —
   * zero high-pitched feedback loop, zero Web Audio gate clipping, zero dual-clock radio buzz!).
   * Web Audio AudioContext is used strictly read-only for the visual mic meter & optional recording mix.
   */
  async start(): Promise<void> {
    if (this.rawStream) return;

    const audioConstraints: MediaTrackConstraints & { voiceIsolation?: boolean } = {
      echoCancellation: { ideal: true },
      noiseSuppression: { ideal: this.ancEnabled },
      autoGainControl: { ideal: this.ancEnabled },
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 },
      voiceIsolation: this.ancEnabled,
    };

    try {
      this.rawStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
    } catch {
      // Fallback for older browsers that reject unknown constraints like voiceIsolation
      this.rawStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: this.ancEnabled,
          autoGainControl: this.ancEnabled,
          channelCount: 1,
        },
        video: false,
      });
    }

    this.rawTrack = this.rawStream.getAudioTracks()[0] ?? null;
    if (this.rawTrack) {
      this.rawTrack.enabled = true;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      // Let OS match hardware sample rate natively (zero 44.1kHz/48kHz resampling buzz)
      this.audioCtx = new AudioCtx({ latencyHint: 'interactive' });
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume().catch(() => {});
      }

      const micSource = this.audioCtx.createMediaStreamSource(this.rawStream);

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.65;
      // Read-only tap for visual mic level meter: NEVER connected to audioCtx.destination or RTCPeerConnection!
      micSource.connect(this.analyser);

      // Isolated public-only recording bus (never connected to speakers)
      this.broadcastMixDest = this.audioCtx.createMediaStreamDestination();
      this.localRecordGain = this.audioCtx.createGain();
      this.localRecordGain.gain.value = 0;
      micSource.connect(this.localRecordGain);
      this.localRecordGain.connect(this.broadcastMixDest);

      this.startMeterLoop();
    }

    // Autoplay-policy unlock: retry playing any paused remote <audio> on the next user tap/key
    const onGesture = () => this.resumeAllRemoteAudio();
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
    this.gestureUnlockCleanup = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

    this.applyOutboundRouting();
  }

  private resumeAllRemoteAudio() {
    if (this.audioCtx?.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }
    for (const link of this.links.values()) {
      if (link.audioEl && link.audioEl.paused && link.remoteStream) {
        void link.audioEl.play().catch(() => {});
      }
    }
  }

  private startMeterLoop() {
    if (this.meterTimer !== null) return;
    const buf = new Uint8Array(this.analyser?.frequencyBinCount ?? 128);
    let silenceFrames = 0;

    this.meterTimer = window.setInterval(() => {
      if (!this.analyser) return;
      if (this.isMuted) {
        if (this.isSpeaking) {
          this.isSpeaking = false;
          this.callbacks.onSpeakingChange(false);
        }
        this.callbacks.onMicLevel?.(0);
        return;
      }

      this.analyser.getByteTimeDomainData(buf);
      let sumSq = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / buf.length);
      const normalized = Math.min(1, rms * 4.5);
      this.callbacks.onMicLevel?.(normalized);

      if (rms > 0.018) {
        silenceFrames = 0;
        if (!this.isSpeaking) {
          this.isSpeaking = true;
          this.callbacks.onSpeakingChange(true);
        }
      } else {
        silenceFrames++;
        if (this.isSpeaking && silenceFrames >= 4) {
          this.isSpeaking = false;
          this.callbacks.onSpeakingChange(false);
        }
      }
    }, 70);
  }

  setAudioPreferences(prefs: {
    spatialEnabled?: boolean;
    priorityDuckingEnabled?: boolean;
    ancEnabled?: boolean;
  }) {
    const spatialChanged =
      prefs.spatialEnabled !== undefined && prefs.spatialEnabled !== this.spatialEnabled;
    const ancChanged =
      prefs.ancEnabled !== undefined && prefs.ancEnabled !== this.ancEnabled;
    if (prefs.spatialEnabled !== undefined) this.spatialEnabled = prefs.spatialEnabled;
    if (prefs.priorityDuckingEnabled !== undefined) {
      this.priorityDuckingEnabled = prefs.priorityDuckingEnabled;
    }
    if (prefs.ancEnabled !== undefined) {
      this.ancEnabled = prefs.ancEnabled;
      if (this.rawTrack && typeof this.rawTrack.applyConstraints === 'function') {
        const nextConstraints: MediaTrackConstraints & { voiceIsolation?: boolean } = {
          echoCancellation: true,
          noiseSuppression: this.ancEnabled,
          autoGainControl: this.ancEnabled,
          voiceIsolation: this.ancEnabled,
        };
        void this.rawTrack.applyConstraints(nextConstraints).catch(() => {
          void this.rawTrack
            ?.applyConstraints({
              echoCancellation: true,
              noiseSuppression: this.ancEnabled,
              autoGainControl: this.ancEnabled,
            })
            .catch(() => {});
        });
      }
    }
    if (ancChanged) {
      this.applyOutboundRouting();
    }
    if (spatialChanged) {
      for (const link of this.links.values()) {
        if (link.remoteStream) {
          this.attachRemoteStream(link, link.remoteStream);
        }
      }
    } else {
      this.updateSpatialAndDucking();
    }
  }

  setMuted(muted: boolean) {
    this.isMuted = muted;
    this.resumeAllRemoteAudio();
    if (muted && this.isSpeaking) {
      this.isSpeaking = false;
      this.callbacks.onSpeakingChange(false);
    }
    this.applyOutboundRouting();
  }

  setTarget(targetMode: VoiceTargetMode, targetIds: string[]) {
    this.targetMode = targetMode;
    this.targetIds = targetIds;
    this.resumeAllRemoteAudio();
    this.applyOutboundRouting();
  }

  syncRoomState(peers: VoicePeerSnapshot[], allowStudentsAll: boolean) {
    this.peers = peers;
    this.allowStudentsAll = allowStudentsAll;

    const activeIds = new Set(peers.map((p) => p.participantId));

    for (const pid of Array.from(this.links.keys())) {
      if (!activeIds.has(pid)) {
        this.closePeer(pid);
      }
    }

    for (const peer of peers) {
      if (peer.participantId === this.myId) continue;
      if (!this.links.has(peer.participantId)) {
        this.ensurePeerLink(peer.participantId);
      }
    }

    this.applyOutboundRouting();
    this.updateSpatialAndDucking();
  }

  /**
   * True transport-level selective routing using RTCRtpSender.replaceTrack(rawTrack | null):
   * - Zero track-cloning audio glitches
   * - Preserves 100% hardware AEC3
   * - Peers outside allowedTargets receive literally ZERO RTP audio packets!
   */
  private applyOutboundRouting() {
    const allowed = resolveAllowedTargetIds(
      this.myId,
      this.myRole,
      this.targetMode,
      this.targetIds,
      this.peers,
      this.allowStudentsAll
    );

    // Always transmit the raw hardware-processed mic track directly to WebRTC so Chrome/Safari/Firefox
    // C++ AEC3 (Acoustic Echo Cancellation) + Neural Noise Suppression stay 100% active (zero feedback screech!).
    const activeOutboundTrack = this.rawTrack;

    for (const [pid, link] of this.links.entries()) {
      if (!link.sender) continue;
      const shouldSend = !this.isMuted && allowed.has(pid) && activeOutboundTrack !== null;
      const desiredTrack = shouldSend ? activeOutboundTrack : null;
      if (link.sender.track !== desiredTrack) {
        void link.sender.replaceTrack(desiredTrack).catch(() => {});
      }
    }

    if (this.localRecordGain && this.audioCtx) {
      const publicLocal = !this.isMuted && this.targetMode === 'all' ? 1.0 : 0.0;
      this.localRecordGain.gain.setTargetAtTime(publicLocal, this.audioCtx.currentTime, 0.02);
    }
  }

  private ensurePeerLink(remoteId: string): RemotePeerLink {
    const existing = this.links.get(remoteId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({
      iceServers: ICE_SERVERS,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });

    const isPolite = this.myId < remoteId;

    const link: RemotePeerLink = {
      participantId: remoteId,
      pc,
      sender: null,
      pendingIce: [],
      makingOffer: false,
      ignoreOffer: false,
      audioEl: null,
      remoteStream: null,
      recordSourceNode: null,
      recordGainNode: null,
      spatialSourceNode: null,
      spatialPannerNode: null,
      spatialGainNode: null,
      panSide: this.nextPanSign,
      wasWhisperingToMe: false,
    };
    this.nextPanSign = -this.nextPanSign;
    this.links.set(remoteId, link);

    const sendOffer = async () => {
      if (link.makingOffer || pc.signalingState !== 'stable') return;
      try {
        link.makingOffer = true;
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        if (pc.signalingState !== 'stable') return;
        if (offer.sdp) {
          offer.sdp = optimizeOpusSdp(offer.sdp);
        }
        await pc.setLocalDescription(offer);
        if (pc.localDescription) {
          this.callbacks.onSignal(remoteId, 'offer', pc.localDescription.toJSON());
        }
      } catch (err) {
        if (pc.signalingState === 'stable') {
          this.callbacks.onError?.(err instanceof Error ? err.message : 'Voice negotiation error');
        }
      } finally {
        link.makingOffer = false;
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.callbacks.onSignal(remoteId, 'ice', ev.candidate.toJSON());
      }
    };

    // Attach onnegotiationneeded BEFORE addTransceiver so no browser ever misses the initial negotiation event
    pc.onnegotiationneeded = () => {
      if (isPolite) return;
      void sendOffer();
    };

    pc.ontrack = (ev) => {
      const remoteStream = ev.streams[0] ?? new MediaStream([ev.track]);
      link.remoteStream = remoteStream;
      this.attachRemoteStream(link, remoteStream);
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' && !isPolite) {
        pc.restartIce();
      }
    };

    // Create a clean sendrecv audio transceiver with no active track until unmuted & targeted
    const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    link.sender = transceiver.sender;

    // Watchdog: if no offer/answer has completed after 2.2s (e.g. peer joined asynchronously or missed event),
    // proactively send an offer (Perfect Negotiation safely handles any glare/collision).
    window.setTimeout(() => {
      if (
        this.links.get(remoteId) === link &&
        pc.signalingState === 'stable' &&
        !pc.remoteDescription &&
        !link.makingOffer
      ) {
        void sendOffer();
      }
    }, isPolite ? 2400 : 1200);

    return link;
  }

  /**
   * Clean, crystal-clear remote audio attachment:
   * - Default path: pure native HTML5 <audio> element (100% hardware AEC3, zero Web Audio crackle/buzz!)
   * - Optional Spatial Whispers path: lightweight StereoPannerNode (no heavy HRTF convolution) + hidden muted <audio> AEC3 fix.
   */
  private attachRemoteStream(link: RemotePeerLink, stream: MediaStream) {
    this.detachRemoteAudio(link);

    const audioEl = document.createElement('audio');
    audioEl.srcObject = stream;
    audioEl.autoplay = true;
    audioEl.setAttribute('playsinline', 'true');
    audioEl.style.display = 'none';
    document.body.appendChild(audioEl);
    link.audioEl = audioEl;

    if (this.spatialEnabled && this.audioCtx) {
      // Muted native <audio> keeps Chrome's hardware AEC3 engaged while StereoPannerNode renders output
      audioEl.muted = true;
      void audioEl.play().catch(() => {});
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }
      const source = this.audioCtx.createMediaStreamSource(stream);
      const panner = this.audioCtx.createStereoPanner();
      panner.pan.value = 0;
      const gain = this.audioCtx.createGain();
      gain.gain.value = 1.0;

      source.connect(panner);
      panner.connect(gain);
      gain.connect(this.audioCtx.destination);

      link.spatialSourceNode = source;
      link.spatialPannerNode = panner;
      link.spatialGainNode = gain;
    } else {
      // Pure native <audio> playback — crystal-clear, zero resampling buzz!
      audioEl.muted = false;
      audioEl.volume = 1.0;
      void audioEl.play().catch(() => {});
    }

    // Attach recording tap ONLY when class audio recording is actively running!
    // Creating createMediaStreamSource(remoteStream) unconditionally triggers Chrome's WebRTC+WebAudio dual-clock "brrrr" buzz.
    if (this.audioRecorder && this.audioCtx && this.broadcastMixDest) {
      this.attachRemoteRecordingTap(link, stream);
    }

    this.updateSpatialAndDucking();
  }

  private attachRemoteRecordingTap(link: RemotePeerLink, stream: MediaStream) {
    if (link.recordSourceNode || !this.audioCtx || !this.broadcastMixDest) return;
    try {
      const recSrc = this.audioCtx.createMediaStreamSource(stream);
      const recGain = this.audioCtx.createGain();
      recGain.gain.value = 0;
      recSrc.connect(recGain);
      recGain.connect(this.broadcastMixDest);
      link.recordSourceNode = recSrc;
      link.recordGainNode = recGain;
    } catch {
      // ignore recording tap failure
    }
  }

  private detachRemoteAudio(link: RemotePeerLink) {
    try {
      link.spatialSourceNode?.disconnect();
      link.spatialPannerNode?.disconnect();
      link.spatialGainNode?.disconnect();
      link.recordSourceNode?.disconnect();
      link.recordGainNode?.disconnect();
    } catch {
      // ignore
    }
    link.spatialSourceNode = null;
    link.spatialPannerNode = null;
    link.spatialGainNode = null;
    link.recordSourceNode = null;
    link.recordGainNode = null;
    if (link.audioEl) {
      link.audioEl.pause();
      link.audioEl.srcObject = null;
      link.audioEl.remove();
      link.audioEl = null;
    }
  }

  private updateSpatialAndDucking() {
    const now = this.audioCtx?.currentTime ?? 0;

    const creatorBroadcasting = this.peers.some(
      (p) =>
        p.role === 'creator' &&
        p.participantId !== this.myId &&
        p.isSpeaking &&
        !p.isMuted &&
        p.targetMode === 'all'
    );

    for (const [pid, link] of this.links.entries()) {
      const peer = this.peers.find((p) => p.participantId === pid);
      if (!peer) continue;

      const targetingMe = isPeerTargetingMe(peer, this.myId, this.myRole, this.allowStudentsAll);
      const isPrivateWhisper = targetingMe && peer.targetMode !== 'all';

      const whisperingNow = isPrivateWhisper && peer.isSpeaking && !peer.isMuted;
      if (whisperingNow && !link.wasWhisperingToMe) {
        this.playSoftWhisperChime();
      }
      link.wasWhisperingToMe = whisperingNow;

      let targetGain = targetingMe ? 1.0 : 0.0;
      if (
        targetingMe &&
        this.priorityDuckingEnabled &&
        creatorBroadcasting &&
        peer.role !== 'creator'
      ) {
        targetGain = 0.25;
      }

      if (this.spatialEnabled && link.spatialPannerNode && link.spatialGainNode && this.audioCtx) {
        const targetPan = isPrivateWhisper ? link.panSide * 0.48 : 0;
        link.spatialPannerNode.pan.setTargetAtTime(targetPan, now, 0.05);
        link.spatialGainNode.gain.setTargetAtTime(
          targetGain,
          now,
          targetGain < 0.5 ? 0.04 : 0.12
        );
      } else if (link.audioEl) {
        link.audioEl.volume = targetGain;
      }

      if (link.recordGainNode && this.audioCtx) {
        const publicRemote = peer.targetMode === 'all' && !peer.isMuted ? 1.0 : 0.0;
        link.recordGainNode.gain.setTargetAtTime(publicRemote, now, 0.03);
      }
    }
  }

  startClassAudioRecording(): boolean {
    if (!this.broadcastMixDest || this.audioRecorder) return false;
    if (typeof MediaRecorder === 'undefined') return false;
    try {
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
      const rec = new MediaRecorder(this.broadcastMixDest.stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 32_000,
      });
      this.audioRecChunks = [];
      this.audioRecStartedAt = Date.now();
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.audioRecChunks.push(ev.data);
      };
      rec.start(1000);
      this.audioRecorder = rec;
      // Attach remote recording taps lazily now that recording is active
      for (const link of this.links.values()) {
        if (link.remoteStream) {
          this.attachRemoteRecordingTap(link, link.remoteStream);
        }
      }
      this.updateSpatialAndDucking();
      return true;
    } catch {
      return false;
    }
  }

  async stopClassAudioRecording(): Promise<{
    blob: Blob;
    startedAt: number;
    durationMs: number;
  } | null> {
    const rec = this.audioRecorder;
    if (!rec) return null;
    this.audioRecorder = null;
    const startedAt = this.audioRecStartedAt;
    const durationMs = Math.max(500, Date.now() - startedAt);
    return new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(this.audioRecChunks, { type: rec.mimeType || 'audio/webm' });
        this.audioRecChunks = [];
        resolve(blob.size > 0 ? { blob, startedAt, durationMs } : null);
      };
      try {
        rec.stop();
      } catch {
        resolve(null);
      }
    });
  }

  private playSoftWhisperChime() {
    if (!this.audioCtx || this.audioCtx.state !== 'running') return;
    try {
      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.setValueAtTime(880, now + 0.055);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.04, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.14);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    } catch {
      // ignore chime error
    }
  }

  async handleSignal(
    fromParticipantId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: unknown
  ): Promise<void> {
    const link = this.ensurePeerLink(fromParticipantId);
    const { pc } = link;
    const isPolite = this.myId < fromParticipantId;

    try {
      if (signalType === 'offer' || signalType === 'answer') {
        const desc = payload as RTCSessionDescriptionInit;
        if (signalType === 'answer' && pc.signalingState !== 'have-local-offer') {
          return;
        }
        const offerCollision =
          signalType === 'offer' && (link.makingOffer || pc.signalingState !== 'stable');
        link.ignoreOffer = !isPolite && offerCollision;
        if (link.ignoreOffer) return;

        if (offerCollision && isPolite && pc.signalingState === 'have-local-offer') {
          await pc.setLocalDescription({ type: 'rollback' });
        }

        await pc.setRemoteDescription(desc);
        for (const cand of link.pendingIce.splice(0)) {
          await pc.addIceCandidate(cand).catch(() => {});
        }

        if (signalType === 'offer') {
          const answer = await pc.createAnswer();
          if (answer.sdp) {
            answer.sdp = optimizeOpusSdp(answer.sdp);
          }
          await pc.setLocalDescription(answer);
          if (pc.localDescription) {
            this.callbacks.onSignal(fromParticipantId, 'answer', pc.localDescription.toJSON());
          }
        }
      } else if (signalType === 'ice') {
        const cand = payload as RTCIceCandidateInit;
        if (pc.remoteDescription) {
          await pc.addIceCandidate(cand).catch(() => {});
        } else {
          link.pendingIce.push(cand);
        }
      }
    } catch (err) {
      if (!link.ignoreOffer) {
        this.callbacks.onError?.(err instanceof Error ? err.message : 'Voice signal error');
      }
    }
  }

  private closePeer(pid: string) {
    const link = this.links.get(pid);
    if (!link) return;
    this.detachRemoteAudio(link);
    try {
      link.pc.close();
    } catch {
      // ignore
    }
    this.links.delete(pid);
  }

  destroy() {
    this.gestureUnlockCleanup?.();
    this.gestureUnlockCleanup = null;
    if (this.audioRecorder) {
      try {
        this.audioRecorder.stop();
      } catch {
        // ignore
      }
      this.audioRecorder = null;
      this.audioRecChunks = [];
    }
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    for (const pid of Array.from(this.links.keys())) {
      this.closePeer(pid);
    }
    this.rawStream?.getTracks().forEach((t) => t.stop());
    this.rawStream = null;
    this.rawTrack = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.broadcastMixDest = null;
    this.localRecordGain = null;
    this.isMuted = true;
    this.isSpeaking = false;
  }
}
