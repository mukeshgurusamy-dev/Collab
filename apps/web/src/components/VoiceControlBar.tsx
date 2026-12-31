import { useEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  Headphones,
  Lock,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Shield,
  Square,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { VoiceTargetMode } from '@studytogether/shared';
import { isPeerTargetingMe, type VoicePeerSnapshot } from '../engine/voice-engine';
import { playSoundEffect } from '../lib/sound-fx';

interface VoiceControlBarProps {
  myId: string;
  myRole: 'creator' | 'editor' | 'viewer';
  isDark: boolean;
  joined: boolean;
  joining: boolean;
  isMuted: boolean;
  isSpeaking: boolean;
  micLevel: number;
  pttMode: boolean;
  targetMode: VoiceTargetMode;
  targetIds: string[];
  peers: VoicePeerSnapshot[];
  allowStudentsAll: boolean;
  spatialEnabled: boolean;
  priorityDuckingEnabled: boolean;
  aiAncEnabled?: boolean;
  onSetAiAnc?: (enabled: boolean) => void;
  error: string | null;
  autoplayBlocked?: boolean;
  micAvailable?: boolean;
  onUnlockAudio?: () => void;
  onRetryMic?: () => void;
  onJoin: () => void;
  onLeave: () => void;
  onToggleMute: () => void;
  onPttStart: () => void;
  onPttEnd: () => void;
  onSetPttMode: (ptt: boolean) => void;
  onSetTarget: (mode: VoiceTargetMode, targetIds: string[]) => void;
  onSetSpatial: (enabled: boolean) => void;
  onSetPriorityDucking: (enabled: boolean) => void;
  onMutePeer?: (participantId: string) => void;
  onToggleAllowStudentsAll?: (enabled: boolean) => void;
  isRecordingAudio?: boolean;
  onToggleRecordAudio?: () => void;
}

function getTargetChipLabel(
  mode: VoiceTargetMode,
  targetIds: string[],
  peers: VoicePeerSnapshot[]
): string {
  if (mode === 'all') return 'Everyone';
  if (mode === 'staff') return 'Creator & Editors';
  if (mode === 'editors') return 'Editors Only';
  if (mode === 'creator') return 'Creator Only';
  if (targetIds.length === 0) return 'Pick People';
  if (targetIds.length === 1) {
    const p = peers.find((x) => x.participantId === targetIds[0]);
    return p ? p.displayName : '1 Person';
  }
  return `${targetIds.length} People`;
}

export default function VoiceControlBar({
  myId,
  myRole,
  isDark,
  joined,
  joining,
  isMuted,
  isSpeaking,
  micLevel,
  pttMode,
  targetMode,
  targetIds,
  peers,
  allowStudentsAll,
  spatialEnabled,
  priorityDuckingEnabled,
  aiAncEnabled = false,
  onSetAiAnc,
  error,
  autoplayBlocked = false,
  micAvailable = true,
  onUnlockAudio,
  onRetryMic,
  onJoin,
  onLeave,
  onToggleMute,
  onPttStart,
  onPttEnd,
  onSetPttMode,
  onSetTarget,
  onSetSpatial,
  onSetPriorityDucking,
  onMutePeer,
  onToggleAllowStudentsAll,
  isRecordingAudio = false,
  onToggleRecordAudio,
}: VoiceControlBarProps) {
  const [open, setOpen] = useState(false);
  const [speakerTesting, setSpeakerTesting] = useState(false);
  const [micTestPhase, setMicTestPhase] = useState<'idle' | 'recording' | 'playing'>('idle');
  const wrapRef = useRef<HTMLDivElement>(null);
  const micTestCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      micTestCleanupRef.current?.();
      micTestCleanupRef.current = null;
    };
  }, []);

  const handleTestSpeaker = () => {
    if (speakerTesting) return;
    setSpeakerTesting(true);
    playSoundEffect('voice_call_ring');
    window.setTimeout(() => setSpeakerTesting(false), 1100);
  };

  const handleTestMicLoopback = async () => {
    if (micTestPhase !== 'idle') {
      micTestCleanupRef.current?.();
      micTestCleanupRef.current = null;
      setMicTestPhase('idle');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      let playbackEl: HTMLAudioElement | null = null;
      let playbackUrl: string | null = null;
      let stopped = false;

      const cleanup = () => {
        stopped = true;
        try {
          if (rec.state !== 'inactive') rec.stop();
        } catch {
          // ignore
        }
        stream.getTracks().forEach((t) => t.stop());
        if (playbackEl) {
          playbackEl.pause();
          playbackEl.src = '';
          playbackEl = null;
        }
        if (playbackUrl) {
          URL.revokeObjectURL(playbackUrl);
          playbackUrl = null;
        }
      };
      micTestCleanupRef.current = cleanup;

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (stopped || chunks.length === 0) {
          setMicTestPhase('idle');
          return;
        }
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        playbackUrl = URL.createObjectURL(blob);
        playbackEl = new Audio(playbackUrl);
        playbackEl.volume = 1.0;
        setMicTestPhase('playing');
        playbackEl.onended = () => {
          cleanup();
          micTestCleanupRef.current = null;
          setMicTestPhase('idle');
        };
        playbackEl.onerror = () => {
          cleanup();
          micTestCleanupRef.current = null;
          setMicTestPhase('idle');
        };
        void playbackEl.play().catch(() => {
          cleanup();
          micTestCleanupRef.current = null;
          setMicTestPhase('idle');
        });
      };

      setMicTestPhase('recording');
      rec.start();
      window.setTimeout(() => {
        if (!stopped && rec.state === 'recording') {
          rec.stop();
        }
      }, 3000);
    } catch {
      setMicTestPhase('idle');
    }
  };

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const otherPeers = peers.filter((p) => p.participantId !== myId);
  const activeIncomingSpeakers = otherPeers.filter(
    (p) => p.isSpeaking && !p.isMuted && isPeerTargetingMe(p, myId, myRole, allowStudentsAll)
  );
  const isPrivateMode = targetMode !== 'all';
  const targetLabel = getTargetChipLabel(targetMode, targetIds, otherPeers);

  const roleTargets: Array<{
    mode: VoiceTargetMode;
    label: string;
    disabled?: boolean;
    hint?: string;
  }> =
    myRole === 'creator'
      ? [
          { mode: 'all', label: 'Everyone' },
          { mode: 'editors', label: 'Editors Only' },
          { mode: 'selected', label: 'Select People' },
        ]
      : myRole === 'editor'
      ? [
          { mode: 'all', label: 'Everyone' },
          { mode: 'creator', label: 'Creator Only' },
          { mode: 'selected', label: 'Select People' },
        ]
      : [
          { mode: 'staff', label: 'Creator & Editors' },
          { mode: 'selected', label: 'Select People' },
          {
            mode: 'all',
            label: 'Everyone',
            disabled: !allowStudentsAll,
            hint: !allowStudentsAll ? 'Paused by creator' : undefined,
          },
        ];

  const toggleSelectedPeer = (pid: string) => {
    const next = targetIds.includes(pid)
      ? targetIds.filter((id) => id !== pid)
      : [...targetIds, pid];
    onSetTarget('selected', next);
  };

  return (
    <div ref={wrapRef} className="relative flex items-center gap-1.5">
      {!joined ? (
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onJoin}
            disabled={joining}
            title={error ?? 'Join studio-quality selective Voice Room'}
            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition disabled:opacity-50 ${
              error
                ? 'border-red-500/70 bg-red-50 text-red-700 hover:bg-red-100 dark:bg-red-950/40 dark:text-red-300'
                : peers.length > 0
                ? 'border-emerald-500/60 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300'
                : isDark
                ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                : 'border-[#E2DFD7] bg-white text-[#18181B] hover:bg-[#F1EFEA]'
            }`}
          >
            <Headphones className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span className="hidden sm:inline">{joining ? 'Joining...' : 'Voice'}</span>
            {peers.length > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold text-white">
                {peers.length}
              </span>
            )}
          </button>
          {error && (
            <span
              title={error}
              className="hidden md:inline-block max-w-[160px] truncate rounded-md bg-red-50 px-2 py-1 text-[11px] font-medium text-red-700 dark:bg-red-950/50 dark:text-red-300"
            >
              {error}
            </span>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-1.5">
          {autoplayBlocked && onUnlockAudio && (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-[#2563EB] px-2.5 text-[11px] font-semibold text-white shadow-xs hover:bg-[#1D4ED8] animate-pulse"
            >
              <Volume2 className="h-3.5 w-3.5" />
              Tap to Hear Call
            </button>
          )}
          {!micAvailable && onRetryMic && (
            <button
              type="button"
              onClick={onRetryMic}
              title={error ?? 'Microphone blocked by OS or browser — click to retry'}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-amber-500/70 bg-amber-50 px-2.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300"
            >
              <MicOff className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Listen-Only · Retry Mic</span>
            </button>
          )}
        <div
          className={`flex h-8 items-center overflow-hidden rounded-lg border text-xs shadow-xs ${
            !isMuted
              ? isPrivateMode
                ? 'border-amber-500/80 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-emerald-500/80 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
              : isDark
              ? 'border-zinc-700 bg-zinc-900 text-zinc-100'
              : 'border-[#E2DFD7] bg-white text-[#18181B]'
          }`}
        >
          {/* Push-to-Talk or Open Mic Button */}
          {pttMode ? (
            <button
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
                onPttStart();
              }}
              onPointerUp={(e) => {
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // ignore
                }
                onPttEnd();
              }}
              onPointerCancel={onPttEnd}
              title="Hold button or Hold SPACE to talk"
              className={`inline-flex h-full cursor-pointer select-none items-center gap-1.5 px-2.5 font-semibold transition ${
                !isMuted
                  ? isPrivateMode
                    ? 'bg-amber-500 text-white'
                    : 'bg-emerald-600 text-white'
                  : isDark
                  ? 'hover:bg-zinc-800'
                  : 'hover:bg-[#F1EFEA]'
              }`}
            >
              {isMuted ? (
                <MicOff className="h-3.5 w-3.5 opacity-70" />
              ) : (
                <Mic className={`h-3.5 w-3.5 ${isSpeaking ? 'animate-pulse' : ''}`} />
              )}
              <span className="hidden md:inline">
                {!isMuted ? 'Talking' : 'Hold Space'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleMute}
              title={isMuted ? 'Unmute microphone' : 'Mute microphone'}
              className={`inline-flex h-full cursor-pointer items-center gap-1.5 px-2.5 font-semibold transition ${
                !isMuted
                  ? isPrivateMode
                    ? 'bg-amber-500 text-white'
                    : 'bg-emerald-600 text-white'
                  : isDark
                  ? 'hover:bg-zinc-800'
                  : 'hover:bg-[#F1EFEA]'
              }`}
            >
              {isMuted ? (
                <MicOff className="h-3.5 w-3.5 text-red-500" />
              ) : (
                <Mic className={`h-3.5 w-3.5 ${isSpeaking ? 'animate-pulse' : ''}`} />
              )}
              <span className="hidden md:inline">{isMuted ? 'Muted' : 'Live'}</span>
            </button>
          )}

          {/* Target Selector Trigger */}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            title="Choose who hears you & audio settings"
            className={`inline-flex h-full cursor-pointer items-center gap-1 border-l px-2 font-medium transition ${
              isDark
                ? 'border-zinc-700/80 hover:bg-zinc-800'
                : 'border-[#E2DFD7] hover:bg-[#F1EFEA]'
            }`}
          >
            {isPrivateMode ? (
              <Lock className="h-3 w-3 text-amber-600 dark:text-amber-400" />
            ) : (
              <Radio className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
            )}
            <span className="hidden max-w-[92px] truncate sm:inline">{targetLabel}</span>
            <ChevronDown className="h-3 w-3 opacity-60" />
          </button>
        </div>
        </div>
      )}

      {/* Live Incoming Speaker Pill */}
      {joined && activeIncomingSpeakers.length > 0 && (
        <div
          className={`hidden lg:inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-semibold ${
            activeIncomingSpeakers[0].targetMode !== 'all'
              ? 'border-amber-400/70 bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
              : 'border-emerald-400/70 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
          }`}
        >
          <Volume2 className="h-3.5 w-3.5 animate-pulse" />
          <span className="max-w-[110px] truncate">
            {activeIncomingSpeakers[0].displayName}
          </span>
          <span className="rounded px-1 py-0.5 text-[9px] uppercase tracking-wide bg-black/10 dark:bg-white/10">
            {activeIncomingSpeakers[0].targetMode === 'all' ? 'All' : 'Private'}
          </span>
        </div>
      )}

      {/* Selective Voice Popover (Bottom Sheet on Mobile <640px, Anchored Popover on Tablet/Desktop) */}
      {joined && open && (
        <>
          <div
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 bg-black/35 md:hidden"
          />
          <div
            className={`fixed inset-x-3 bottom-3 z-50 max-h-[82dvh] overflow-y-auto rounded-2xl border p-3.5 text-xs shadow-2xl safe-pb-dock md:absolute md:inset-auto md:right-0 md:top-10 md:w-80 md:max-h-[78dvh] md:pb-3.5 ${
              isDark
                ? 'border-zinc-700 bg-[#1B1B20] text-zinc-100'
                : 'border-[#E2DFD7] bg-white text-[#18181B]'
            }`}
          >
          <div className="flex items-center justify-between border-b pb-2.5 border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 font-bold">
              <Headphones className="h-4 w-4 text-emerald-600" />
              Studio Voice Room
            </div>
            <span className="rounded-full bg-emerald-600/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
              Opus 48kHz · {peers.length} in call
            </span>
          </div>

          {error && (
            <p className="mt-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </p>
          )}

          {/* 1. Speak To (Selective Routing) */}
          <div className="mt-3">
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider opacity-60">
              Who Hears You (True Private Routing)
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {roleTargets.map((opt) => {
                const active = targetMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    disabled={opt.disabled}
                    title={opt.hint}
                    onClick={() => onSetTarget(opt.mode, targetIds)}
                    className={`cursor-pointer rounded-lg border px-2 py-1.5 text-center text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                      active
                        ? opt.mode === 'all'
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-amber-500 bg-amber-500 text-white'
                        : isDark
                        ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                        : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Multi-select checklist when "Select People" is active */}
            {targetMode === 'selected' && (
              <div
                className={`mt-2 max-h-32 space-y-1 overflow-y-auto rounded-xl border p-2 ${
                  isDark ? 'border-zinc-800 bg-zinc-900/70' : 'border-[#E2DFD7] bg-[#F8F7F4]'
                }`}
              >
                {otherPeers.length === 0 ? (
                  <p className="py-1 text-center text-[11px] opacity-60">
                    Waiting for others to join voice...
                  </p>
                ) : (
                  otherPeers.map((p) => {
                    const checked = targetIds.includes(p.participantId);
                    return (
                      <button
                        key={p.participantId}
                        type="button"
                        onClick={() => toggleSelectedPeer(p.participantId)}
                        className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1 text-left text-[11px] ${
                          checked
                            ? isDark
                              ? 'bg-amber-950/50 text-amber-200'
                              : 'bg-amber-50 text-amber-900'
                            : isDark
                            ? 'hover:bg-zinc-800'
                            : 'hover:bg-white'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 truncate font-medium">
                          {checked ? (
                            <CheckSquare className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                          ) : (
                            <Square className="h-3.5 w-3.5 shrink-0 opacity-50" />
                          )}
                          <span className="truncate">{p.displayName}</span>
                        </span>
                        <span className="ml-2 shrink-0 text-[10px] capitalize opacity-60">
                          {p.role === 'viewer' ? 'Student' : p.role}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* 2. Mic Mode + Live Level Meter */}
          <div className="mt-3">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider opacity-60">
                Mic Mode
              </span>
              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                <div
                  className={`h-full rounded-full transition-all duration-75 ${
                    isPrivateMode ? 'bg-amber-500' : 'bg-emerald-500'
                  }`}
                  style={{ width: `${Math.round(micLevel * 100)}%` }}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onSetPttMode(true)}
                className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[11px] font-semibold ${
                  pttMode
                    ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB] dark:bg-blue-950/50 dark:text-blue-300'
                    : isDark
                    ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                }`}
              >
                Push-to-Talk (Space)
              </button>
              <button
                type="button"
                onClick={() => onSetPttMode(false)}
                className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[11px] font-semibold ${
                  !pttMode
                    ? 'border-[#2563EB] bg-[#EFF6FF] text-[#2563EB] dark:bg-blue-950/50 dark:text-blue-300'
                    : isDark
                    ? 'border-zinc-700 bg-zinc-900 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] hover:bg-[#F1EFEA]'
                }`}
              >
                Open Mic
              </button>
            </div>
          </div>

          {/* 3. Studio Audio Enhancements */}
          <div className="mt-3 space-y-1.5 border-t pt-2.5 border-zinc-200 dark:border-zinc-800">
            <label className="flex cursor-pointer items-center justify-between text-[11px]">
              <span>Spatial Whispers (3D HRTF)</span>
              <input
                type="checkbox"
                checked={spatialEnabled}
                onChange={(e) => onSetSpatial(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#2563EB]"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between text-[11px]">
              <span>Teacher Priority Ducking (-12 dB)</span>
              <input
                type="checkbox"
                checked={priorityDuckingEnabled}
                onChange={(e) => onSetPriorityDucking(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#2563EB]"
              />
            </label>
            {onSetAiAnc && (
              <label
                title="Runs 48 kHz RNNoise WASM inside an AudioWorklet (best for noisy desktop/laptop rooms)"
                className="flex cursor-pointer items-center justify-between text-[11px]"
              >
                <span className="font-medium">AI Noise Cancel (48kHz)</span>
                <input
                  type="checkbox"
                  checked={aiAncEnabled}
                  onChange={(e) => onSetAiAnc(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#2563EB]"
                />
              </label>
            )}
            {myRole === 'creator' && onToggleAllowStudentsAll && (
              <label className="flex cursor-pointer items-center justify-between text-[11px]">
                <span className="inline-flex items-center gap-1 font-medium text-[#2563EB]">
                  <Shield className="h-3 w-3" />
                  Students can speak to Everyone
                </span>
                <input
                  type="checkbox"
                  checked={allowStudentsAll}
                  onChange={(e) => onToggleAllowStudentsAll(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#2563EB]"
                />
              </label>
            )}
            {myRole === 'creator' && onToggleRecordAudio && (
              <button
                type="button"
                onClick={onToggleRecordAudio}
                className={`mt-1 flex w-full cursor-pointer items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                  isRecordingAudio
                    ? 'border-red-500/60 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                    : isDark
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B] hover:bg-[#F1EFEA]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      isRecordingAudio ? 'bg-red-600 animate-pulse' : 'bg-zinc-400'
                    }`}
                  />
                  {isRecordingAudio ? 'Recording Audio for Replay' : 'Record Audio for Replay'}
                </span>
                <span>{isRecordingAudio ? 'Stop' : 'Start'}</span>
              </button>
            )}

            {/* Quick Local Audio Check (Speaker Chime + 3s Mic Loopback) */}
            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <button
                type="button"
                onClick={handleTestSpeaker}
                className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition ${
                  speakerTesting
                    ? 'border-blue-500/60 bg-blue-50 text-[#2563EB] dark:bg-blue-950/40 dark:text-blue-300'
                    : isDark
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B] hover:bg-[#F1EFEA]'
                }`}
              >
                <Volume2 className={`h-3 w-3 ${speakerTesting ? 'animate-pulse' : ''}`} />
                {speakerTesting ? 'Playing...' : 'Test Speaker'}
              </button>
              <button
                type="button"
                onClick={handleTestMicLoopback}
                className={`inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition ${
                  micTestPhase === 'recording'
                    ? 'border-red-500/60 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                    : micTestPhase === 'playing'
                    ? 'border-emerald-500/60 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : isDark
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B] hover:bg-[#F1EFEA]'
                }`}
              >
                <Mic className={`h-3 w-3 ${micTestPhase !== 'idle' ? 'animate-pulse' : ''}`} />
                {micTestPhase === 'recording'
                  ? 'Rec 3s...'
                  : micTestPhase === 'playing'
                  ? 'Hearing You...'
                  : 'Test Mic (3s)'}
              </button>
            </div>
          </div>

          {/* 4. In-Voice Roster */}
          <div className="mt-3 border-t pt-2.5 border-zinc-200 dark:border-zinc-800">
            <p className="mb-1.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider opacity-60">
              <Users className="h-3 w-3" /> In Voice ({peers.length})
            </p>
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {peers.map((p) => {
                const isMe = p.participantId === myId;
                const audibleToMe =
                  isMe || isPeerTargetingMe(p, myId, myRole, allowStudentsAll);
                return (
                  <div
                    key={p.participantId}
                    className={`flex items-center justify-between rounded-lg px-2 py-1 text-[11px] ${
                      p.isSpeaking && !p.isMuted && audibleToMe
                        ? 'bg-emerald-500/15'
                        : isDark
                        ? 'bg-zinc-900/60'
                        : 'bg-[#F8F7F4]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          p.isSpeaking && !p.isMuted && audibleToMe
                            ? 'bg-emerald-500 animate-pulse'
                            : p.isMuted
                            ? 'bg-zinc-400'
                            : 'bg-blue-400'
                        }`}
                      />
                      <span className="truncate font-medium">
                        {p.displayName} {isMe ? '(You)' : ''}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {!p.isMuted && audibleToMe && (
                        <span className="text-[10px] opacity-70">
                          {p.targetMode === 'all' ? 'All' : 'Private'}
                        </span>
                      )}
                      {myRole === 'creator' && !isMe && !p.isMuted && onMutePeer && (
                        <button
                          type="button"
                          onClick={() => onMutePeer(p.participantId)}
                          title={`Mute ${p.displayName}`}
                          className="cursor-pointer rounded p-0.5 text-red-500 hover:bg-red-500/10"
                        >
                          <VolumeX className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 5. Leave Voice */}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onLeave();
            }}
            className="mt-3 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-red-600/10 py-2 text-xs font-semibold text-red-600 hover:bg-red-600 hover:text-white transition"
          >
            <PhoneOff className="h-3.5 w-3.5" />
            Leave Voice
          </button>
        </div>
        </>
      )}
    </div>
  );
}
