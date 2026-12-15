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
  outboundTrack: MediaStreamTrack | null;
  pendingIce: RTCIceCandidateInit[];
  makingOffer: boolean;
  ignoreOffer: boolean;
  hiddenAudio: HTMLAudioElement | null;
  sourceNode: MediaStreamAudioSourceNode | null;
  pannerNode: PannerNode | null;
  gainNode: GainNode | null;
  recordGainNode: GainNode | null;
  panSide: number; // -1 or +1 for spatial whisper separation
  wasWhisperingToMe: boolean;
}

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

/**
 * RFC 6716 Opus Speech-Optimized SDP Munging:
 * - Full-band 48kHz speech clarity (36 kbps mono)
 * - In-band FEC (packet-loss recovery without retransmission jitter)
 * - DTX (silence suppression -> ~65% less bandwidth when idle)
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
    minptime: '10',
    useinbandfec: '1',
    usedtx: '1',
    maxplaybackrate: '48000',
    'sprop-maxcapturerate': '48000',
    maxaveragebitrate: '36000',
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
  private processedStream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private broadcastMixDest: MediaStreamAudioDestinationNode | null = null;
  private localRecordGain: GainNode | null = null;
  private audioRecorder: MediaRecorder | null = null;
  private audioRecChunks: Blob[] = [];
  private audioRecStartedAt = 0;
  private meterTimer: number | null = null;

  private links = new Map<string, RemotePeerLink>();
  private peers: VoicePeerSnapshot[] = [];
  private allowStudentsAll = true;

  private isMuted = true;
  private isSpeaking = false;
  private targetMode: VoiceTargetMode = 'all';
  private targetIds: string[] = [];

  private spatialEnabled = true;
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
   * Acquires 48kHz hardware-AEC3 mic stream and builds the studio vocal pre-processing chain
   * (85Hz high-pass rumble filter + broadcast vocal compressor + RMS speaking detector).
   */
  async start(): Promise<void> {
    if (this.rawStream) return;

    this.rawStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate: 48000,
        channelCount: 1,
      },
      video: false,
    });

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      this.audioCtx = new AudioCtx({ sampleRate: 48000, latencyHint: 'interactive' });
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume().catch(() => {});
      }

      // Studio Vocal Chain: Mic -> 85Hz High-Pass -> Vocal Presence Compressor -> Destination
      const micSource = this.audioCtx.createMediaStreamSource(this.rawStream);
      const highPass = this.audioCtx.createBiquadFilter();
      highPass.type = 'highpass';
      highPass.frequency.value = 85;
      highPass.Q.value = 0.707;

      const compressor = this.audioCtx.createDynamicsCompressor();
      compressor.threshold.value = -24;
      compressor.knee.value = 18;
      compressor.ratio.value = 3.5;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.12;

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.65;

      const dest = this.audioCtx.createMediaStreamDestination();
      this.broadcastMixDest = this.audioCtx.createMediaStreamDestination();
      this.localRecordGain = this.audioCtx.createGain();
      this.localRecordGain.gain.value = 0;

      micSource.connect(highPass);
      highPass.connect(compressor);
      compressor.connect(this.analyser);
      compressor.connect(dest);
      compressor.connect(this.localRecordGain);
      this.localRecordGain.connect(this.broadcastMixDest);

      this.processedStream = dest.stream;
      this.startMeterLoop();
    } else {
      this.processedStream = this.rawStream;
    }

    this.applyOutboundRouting();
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
        // Hold speaking state for ~280ms after voice drops so rapid pauses don't flicker
        if (this.isSpeaking && silenceFrames >= 4) {
          this.isSpeaking = false;
          this.callbacks.onSpeakingChange(false);
        }
      }
    }, 70);
  }

  setAudioPreferences(prefs: { spatialEnabled?: boolean; priorityDuckingEnabled?: boolean }) {
    if (prefs.spatialEnabled !== undefined) this.spatialEnabled = prefs.spatialEnabled;
    if (prefs.priorityDuckingEnabled !== undefined) {
      this.priorityDuckingEnabled = prefs.priorityDuckingEnabled;
    }
    this.updateSpatialAndDucking();
  }

  setMuted(muted: boolean) {
    this.isMuted = muted;
    if (!muted && this.audioCtx?.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }
    if (muted && this.isSpeaking) {
      this.isSpeaking = false;
      this.callbacks.onSpeakingChange(false);
    }
    this.applyOutboundRouting();
  }

  setTarget(targetMode: VoiceTargetMode, targetIds: string[]) {
    this.targetMode = targetMode;
    this.targetIds = targetIds;
    this.applyOutboundRouting();
  }

  /**
   * Synchronizes peer connections with the authoritative RoomDO voice room roster.
   */
  syncRoomState(peers: VoicePeerSnapshot[], allowStudentsAll: boolean) {
    this.peers = peers;
    this.allowStudentsAll = allowStudentsAll;

    const activeIds = new Set(peers.map((p) => p.participantId));

    // Tear down peers that left voice
    for (const pid of Array.from(this.links.keys())) {
      if (!activeIds.has(pid)) {
        this.closePeer(pid);
      }
    }

    // Create peer connections for newly joined peers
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
   * True transport-level selective routing:
   * Only enables the cloned outbound MediaStreamTrack on peer connections in `allowedTargets`.
   * Peers outside `allowedTargets` receive ZERO speech packets (with Opus DTX).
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

    for (const [pid, link] of this.links.entries()) {
      if (link.outboundTrack) {
        link.outboundTrack.enabled = !this.isMuted && allowed.has(pid);
      }
    }
    // Public-only recording gate: ONLY mix local mic into class recording when speaking to Everyone!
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
    const baseTrack = this.processedStream?.getAudioTracks()[0] ?? null;
    const outboundTrack = baseTrack ? baseTrack.clone() : null;
    if (outboundTrack) {
      outboundTrack.enabled = false;
      pc.addTrack(outboundTrack, this.processedStream!);
    }

    const link: RemotePeerLink = {
      participantId: remoteId,
      pc,
      outboundTrack,
      pendingIce: [],
      makingOffer: false,
      ignoreOffer: false,
      hiddenAudio: null,
      sourceNode: null,
      pannerNode: null,
      gainNode: null,
      recordGainNode: null,
      panSide: this.nextPanSign,
      wasWhisperingToMe: false,
    };
    this.nextPanSign = -this.nextPanSign;
    this.links.set(remoteId, link);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.callbacks.onSignal(remoteId, 'ice', ev.candidate.toJSON());
      }
    };

    pc.onnegotiationneeded = async () => {
      // Deterministic single-initiator rule: only the impolite peer (myId > remoteId) initiates offers,
      // eliminating 100% of simultaneous-join glare ("Called in wrong state: have-remote-offer").
      if (isPolite) return;
      if (link.makingOffer || pc.signalingState !== 'stable') return;
      try {
        link.makingOffer = true;
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        // Re-check signalingState after async createOffer() before setting local description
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

    pc.ontrack = (ev) => {
      const remoteStream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.attachRemoteStream(link, remoteStream);
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' && !isPolite) {
        pc.restartIce();
      }
    };

    return link;
  }

  /**
   * Attaches an incoming remote WebRTC audio stream using:
   * 1) Hidden muted <audio> element (Chromium #933677 hardware AEC3 preservation fix!)
   * 2) Web Audio API HRTF PannerNode + smooth GainNode for spatial whispers & priority ducking
   */
  private attachRemoteStream(link: RemotePeerLink, stream: MediaStream) {
    // Clean up any previous remote audio graph for this peer
    this.detachRemoteAudio(link);

    // 1. Hidden muted <audio> keeps Chrome's hardware AEC3 engaged
    const hiddenAudio = document.createElement('audio');
    hiddenAudio.srcObject = stream;
    hiddenAudio.muted = true;
    hiddenAudio.setAttribute('playsinline', 'true');
    hiddenAudio.style.display = 'none';
    document.body.appendChild(hiddenAudio);
    void hiddenAudio.play().catch(() => {});
    link.hiddenAudio = hiddenAudio;

    // 2. Web Audio Spatial + Priority Ducking Mixer
    if (this.audioCtx) {
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }
      const source = this.audioCtx.createMediaStreamSource(stream);
      const panner = this.audioCtx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1;
      panner.maxDistance = 10;
      panner.rolloffFactor = 0.5;
      panner.positionX.value = 0;
      panner.positionY.value = 0;
      panner.positionZ.value = -1;

      const gain = this.audioCtx.createGain();
      gain.gain.value = 1.0;

      source.connect(panner);
      panner.connect(gain);
      gain.connect(this.audioCtx.destination);

      let recGain: GainNode | null = null;
      if (this.broadcastMixDest) {
        recGain = this.audioCtx.createGain();
        recGain.gain.value = 0;
        source.connect(recGain);
        recGain.connect(this.broadcastMixDest);
      }

      link.sourceNode = source;
      link.pannerNode = panner;
      link.gainNode = gain;
      link.recordGainNode = recGain;
      this.updateSpatialAndDucking();
    } else {
      // Fallback if Web Audio API is unavailable: unmute native <audio>
      hiddenAudio.muted = false;
    }
  }

  private detachRemoteAudio(link: RemotePeerLink) {
    try {
      link.sourceNode?.disconnect();
      link.pannerNode?.disconnect();
      link.gainNode?.disconnect();
      link.recordGainNode?.disconnect();
    } catch {
      // ignore
    }
    link.sourceNode = null;
    link.pannerNode = null;
    link.gainNode = null;
    link.recordGainNode = null;
    if (link.hiddenAudio) {
      link.hiddenAudio.pause();
      link.hiddenAudio.srcObject = null;
      link.hiddenAudio.remove();
      link.hiddenAudio = null;
    }
  }

  /**
   * Applies HRTF spatial separation (Broadcast = center, Private Whisper = ±0.55 side)
   * and smooth -12 dB Teacher Priority Ducking when the Creator speaks to Everyone.
   */
  private updateSpatialAndDucking() {
    if (!this.audioCtx) return;
    const now = this.audioCtx.currentTime;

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

      // Gentle 2-note soft chime when someone starts a private whisper to you
      const whisperingNow = isPrivateWhisper && peer.isSpeaking && !peer.isMuted;
      if (whisperingNow && !link.wasWhisperingToMe) {
        this.playSoftWhisperChime();
      }
      link.wasWhisperingToMe = whisperingNow;

      if (link.pannerNode) {
        const targetX = this.spatialEnabled && isPrivateWhisper ? link.panSide * 0.55 : 0;
        const targetZ = this.spatialEnabled && isPrivateWhisper ? -0.82 : -1.0;
        link.pannerNode.positionX.setTargetAtTime(targetX, now, 0.05);
        link.pannerNode.positionZ.setTargetAtTime(targetZ, now, 0.05);
      }

      if (link.gainNode) {
        let targetGain = targetingMe ? 1.0 : 0.0;
        if (
          targetingMe &&
          this.priorityDuckingEnabled &&
          creatorBroadcasting &&
          peer.role !== 'creator'
        ) {
          // Smooth -12 dB duck so the Creator's room announcement is always crystal clear
          targetGain = 0.25;
        }
        link.gainNode.gain.setTargetAtTime(targetGain, now, targetGain < 0.5 ? 0.04 : 0.12);
      }

      // Public-only recording gate: private whispers NEVER enter the class audio recording!
      if (link.recordGainNode) {
        const publicRemote = peer.targetMode === 'all' && !peer.isMuted ? 1.0 : 0.0;
        link.recordGainNode.gain.setTargetAtTime(publicRemote, now, 0.03);
      }
    }
  }

  /**
   * Starts recording ONLY public room-broadcast ("Everyone") audio at 32 kbps Opus (~14 MB/hr).
   * Private whispers are strictly excluded at the Web Audio routing level.
   */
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
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.setValueAtTime(880, now + 0.055); // A5
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.045, now + 0.015);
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
        // Flush any ICE candidates received before remoteDescription was set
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
      link.outboundTrack?.stop();
      link.pc.close();
    } catch {
      // ignore
    }
    this.links.delete(pid);
  }

  destroy() {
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
    this.processedStream?.getTracks().forEach((t) => t.stop());
    this.rawStream = null;
    this.processedStream = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.isMuted = true;
    this.isSpeaking = false;
  }
}
