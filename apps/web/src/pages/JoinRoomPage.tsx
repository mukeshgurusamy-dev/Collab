import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Clock, Lock, ShieldAlert } from 'lucide-react';
import { api } from '../lib/api';
import { BrandLogo } from '../components/BrandLogo';
import {
  getRecentRoom,
  getSavedDisplayName,
  saveRecentRoom,
} from '../lib/recent-rooms';

export default function JoinRoomPage() {
  const { roomId = '' } = useParams();
  const navigate = useNavigate();

  const [roomMeta, setRoomMeta] = useState<{
    title: string;
    creatorName: string;
    retentionExpiresAt: number;
  } | null>(null);
  const [displayName, setDisplayName] = useState(() => {
    const saved = getRecentRoom(roomId);
    return saved?.displayName || getSavedDisplayName();
  });
  const [passcode, setPasscode] = useState(() => getRecentRoom(roomId)?.passcode ?? '');
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // 1. Attempt seamless zero-password re-entry if user was already admitted/creator/left in this room
    fetch(`/api/rooms/${roomId}/rejoin`, { method: 'POST', credentials: 'include' })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: string };
        if (cancelled) return;
        if (data.ok && data.status === 'admitted') {
          navigate(`/room/${roomId}`, { replace: true });
        } else if (data.ok && data.status === 'waiting') {
          setWaiting(true);
        }
      })
      .catch(() => {});

    // 2. Fetch room title & host info
    api.api.rooms[':roomId']
      .$get({ param: { roomId } })
      .then(async (res: Response) => {
        if (cancelled) return;
        if (res.ok) {
          setRoomMeta(await res.json());
        } else {
          setError('Classroom not found.');
        }
      })
      .catch(() => {
        if (!cancelled) setError('Could not load classroom info. Please refresh.');
      });

    return () => {
      cancelled = true;
    };
  }, [roomId, navigate]);

  useEffect(() => {
    if (!waiting || !roomId) return;
    let cancelled = false;
    let resolved = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;

    const connectWaitingWs = () => {
      if (cancelled || resolved) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws/rooms/${roomId}`);
      ws = socket;

      socket.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'ROOM_STATE') {
            resolved = true;
            socket.close();
            navigate(`/room/${roomId}`);
          } else if (msg.type === 'ADMISSION_DECLINED') {
            resolved = true;
            socket.close();
            setWaiting(false);
            setError('The creator declined your entry request.');
          }
        } catch {
          // ignore malformed frames
        }
      };

      socket.onclose = () => {
        if (!resolved && !cancelled) {
          reconnectTimer = window.setTimeout(connectWaitingWs, 2000);
        }
      };
    };

    connectWaitingWs();

    const pollTimer = window.setInterval(async () => {
      if (cancelled || resolved) return;
      try {
        const res = await fetch(`/api/rooms/${roomId}/status`, { credentials: 'include' });
        if (!res.ok) return;
        const data = (await res.json()) as { status?: string };
        if (cancelled || resolved) return;
        if (data.status === 'admitted') {
          resolved = true;
          ws?.close();
          navigate(`/room/${roomId}`);
        } else if (data.status === 'declined' || data.status === 'removed') {
          resolved = true;
          ws?.close();
          setWaiting(false);
          setError('The creator declined your entry request.');
        }
      } catch {
        // ignore transient network errors during poll
      }
    }, 3000);

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(pollTimer);
      ws?.close();
    };
  }, [waiting, roomId, navigate]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const cleanName = displayName.trim();
      const cleanPass = passcode.trim();
      const res = await api.api.rooms[':roomId'].join.$post({
        param: { roomId },
        json: { displayName: cleanName, passcode: cleanPass },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError((data as any).error ?? 'Could not join');
        return;
      }
      saveRecentRoom({
        roomId,
        title: roomMeta?.title ?? `Room ${roomId}`,
        passcode: cleanPass,
        displayName: cleanName,
      });
      if ((data as any).status === 'admitted') {
        navigate(`/room/${roomId}`);
        return;
      }

      setWaiting(true);
    } catch {
      setError('Network error while joining classroom. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[#F8F7F4] p-4 safe-top safe-bottom safe-x tv-safe-frame">
      <div className="w-full max-w-md rounded-xl border border-[#E2DFD7] bg-white p-5 shadow-xs sm:p-6">
        {roomMeta ? (
          <>
            <div className="mb-3 flex items-center justify-between">
              <BrandLogo size="sm" tile />
              <span className="rounded-full bg-[#EFF6FF] px-2.5 py-0.5 text-[11px] font-medium text-[#2563EB]">
                Live Classroom
              </span>
            </div>
            <h1 className="font-display mt-1 text-2xl font-bold">{roomMeta.title}</h1>
            <p className="mt-1 text-sm text-[#52525B]">Hosted by {roomMeta.creatorName}</p>
          </>
        ) : (
          <h1 className="font-display text-xl font-bold">Joining classroom...</h1>
        )}

        {waiting ? (
          <div className="mt-6 rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-5 text-center">
            <Clock className="mx-auto h-7 w-7 text-[#2563EB]" />
            <h2 className="font-display mt-3 text-base font-semibold">
              Waiting for the creator to admit you
            </h2>
            <p className="mt-1 text-xs text-[#52525B]">
              Materials and live discussions open automatically once approved.
            </p>
          </div>
        ) : (
          <form onSubmit={handleJoin} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#52525B]">Your display name</label>
              <input
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Ajay"
                className="mt-1 w-full rounded-md border border-[#E2DFD7] px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#52525B]">
                6-character room password (case-sensitive)
              </label>
              <div className="relative mt-1">
                <Lock className="absolute left-3 top-2.5 h-4 w-4 text-[#52525B]" />
                <input
                  required
                  minLength={6}
                  maxLength={6}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="A9#kL2"
                  className="font-mono-code w-full rounded-md border border-[#E2DFD7] py-2 pl-9 pr-3 text-sm tracking-widest"
                />
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-md bg-[#F1EFEA] p-3 text-xs text-[#52525B]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#52525B]" />
              <span>
                Sessions may be recorded. You can ask questions, take private notes, and download
                session materials up to your departure (retained for 72 hours (3 days)).
              </span>
            </div>

            {error && <p className="text-xs font-medium text-[#B91C1C]">{error}</p>}

            <button
              type="submit"
              disabled={submitting}
              className="w-full cursor-pointer rounded-md bg-[#2563EB] py-2.5 text-sm font-semibold text-white hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? 'Requesting to join...' : 'Request to join'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
