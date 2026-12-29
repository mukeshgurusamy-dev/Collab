import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Copy, Check, LogIn, Plus, UserPlus } from 'lucide-react';
import { api } from '../lib/api';
import { BrandLogo } from '../components/BrandLogo';
import { getRecentRooms, saveRecentRoom, type RecentRoomEntry } from '../lib/recent-rooms';

interface CreatorInfo {
  id: string;
  email: string;
  displayName: string;
}

export default function HubPage() {
  const navigate = useNavigate();
  const [creator, setCreator] = useState<CreatorInfo | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [roomTitle, setRoomTitle] = useState('Computer Networks — Group Study');
  const [defaultCanEdit, setDefaultCanEdit] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [createdRoom, setCreatedRoom] = useState<{
    roomId: string;
    title: string;
    passcode: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<'link' | 'pass' | null>(null);

  const [joinRoomId, setJoinRoomId] = useState('');
  const [recentRooms, setRecentRooms] = useState<RecentRoomEntry[]>(() => getRecentRooms());

  useEffect(() => {
    api.api.auth.me
      .$get()
      .then(async (res: Response) => {
        if (res.ok) {
          const data = await res.json();
          setCreator(data.creator);
        }
      })
      .catch(() => {});
  }, []);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authSubmitting) return;
    setAuthError(null);
    setAuthSubmitting(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12_000);
    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        authMode === 'register'
          ? { email: email.trim(), displayName: displayName.trim(), password }
          : { email: email.trim(), password };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAuthError(
          (data as any).error ??
            (authMode === 'register'
              ? `Registration failed (${res.status})`
              : `Login failed (${res.status})`)
        );
        return;
      }
      setCreator((data as any).creator);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setAuthError('Server timed out. Please try again in a moment.');
      } else {
        setAuthError('Network error. Please check your connection and try again.');
      }
    } finally {
      window.clearTimeout(timer);
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
    setCreator(null);
    setCreatedRoom(null);
    setCreateError(null);
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingRoom) return;
    setCreateError(null);
    setCreatingRoom(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          title: roomTitle.trim(),
          defaultCanEdit,
          startSurface: 'whiteboard',
        }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setCreatedRoom({ roomId: data.roomId, title: data.title, passcode: data.passcode });
        saveRecentRoom({
          roomId: data.roomId,
          title: data.title,
          passcode: data.passcode,
          displayName: creator?.displayName,
          role: 'creator',
        });
        setRecentRooms(getRecentRooms());
      } else {
        if (res.status === 401) setCreator(null);
        setCreateError((data as any).error ?? 'Could not create room. Please sign in again.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setCreateError('Server timed out while creating room. Please try again.');
      } else {
        setCreateError('Network error while creating room. Is the server running?');
      }
    } finally {
      window.clearTimeout(timer);
      setCreatingRoom(false);
    }
  };

  const copyText = async (text: string, field: 'link' | 'pass') => {
    await navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1800);
  };

  return (
    <div className="min-h-[100dvh] bg-[#F8F7F4] text-[#18181B] safe-bottom tv-safe-frame">
      <header className="border-b border-[#E2DFD7] bg-white safe-top safe-x">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <Link to="/" className="inline-flex items-center">
            <BrandLogo size="sm" tile />
          </Link>
          {creator && (
            <div className="flex items-center gap-3 text-sm text-[#52525B]">
              <span>
                Signed in as <strong className="text-[#18181B]">{creator.displayName}</strong>
              </span>
              <button
                type="button"
                onClick={handleLogout}
                className="cursor-pointer rounded-md border border-[#E2DFD7] px-2.5 py-1 text-xs font-medium text-[#52525B] hover:bg-[#F1EFEA]"
              >
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl 3xl:max-w-6xl gap-6 px-3 py-6 sm:px-6 sm:py-10 lg:grid-cols-2">
        {/* Left: Create Classroom (Creator Auth) */}
        <section className="rounded-xl border border-[#E2DFD7] bg-white p-6">
          <h1 className="font-display text-xl font-bold">Create a classroom</h1>
          <p className="mt-1 text-sm text-[#52525B]">
            Creator sign-in keeps your room ownership safe across refreshes.
          </p>

          {!creator ? (
            <form onSubmit={handleAuthSubmit} className="mt-5 space-y-3.5">
              <div className="flex gap-2 rounded-lg bg-[#F1EFEA] p-1 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setAuthMode('login')}
                  className={`flex-1 rounded-md py-1.5 ${authMode === 'login' ? 'bg-white shadow-xs' : ''}`}
                >
                  <LogIn className="mr-1 inline h-3.5 w-3.5" /> Sign in
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode('register')}
                  className={`flex-1 rounded-md py-1.5 ${authMode === 'register' ? 'bg-white shadow-xs' : ''}`}
                >
                  <UserPlus className="mr-1 inline h-3.5 w-3.5" /> Create creator account
                </button>
              </div>

              {authMode === 'register' && (
                <div>
                  <label className="block text-xs font-medium text-[#52525B]">Your name</label>
                  <input
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Mukesh"
                    className="mt-1 w-full rounded-md border border-[#E2DFD7] px-3 py-2 text-sm"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#52525B]">Email</label>
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="mt-1 w-full rounded-md border border-[#E2DFD7] px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#52525B]">Password (min 8 chars)</label>
                <input
                  required
                  minLength={8}
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[#E2DFD7] px-3 py-2 text-sm"
                />
              </div>

              {authError && <p className="text-xs text-[#B91C1C]">{authError}</p>}

              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full cursor-pointer rounded-md bg-[#18181B] py-2.5 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-60"
              >
                {authSubmitting
                  ? 'Please wait...'
                  : authMode === 'login'
                  ? 'Sign in to create'
                  : 'Create account'}
              </button>
            </form>
          ) : createdRoom ? (
            <div className="mt-5 space-y-4 rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] p-4">
              <div>
                <p className="text-xs font-medium text-[#15803D]">Classroom ready</p>
                <h2 className="font-display text-lg font-bold">{createdRoom.title}</h2>
              </div>

              <div className="space-y-2 text-sm">
                <div className="flex items-center justify-between rounded-md border border-[#E2DFD7] bg-white px-3 py-2">
                  <span className="truncate font-mono-code text-xs">
                    {`${window.location.origin}/join/${createdRoom.roomId}`}
                  </span>
                  <button
                    onClick={() =>
                      copyText(`${window.location.origin}/join/${createdRoom.roomId}`, 'link')
                    }
                    className="ml-2 inline-flex items-center gap-1 rounded bg-[#F1EFEA] px-2.5 py-1 text-xs font-medium"
                  >
                    {copiedField === 'link' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy link
                  </button>
                </div>

                <div className="flex items-center justify-between rounded-md border border-[#E2DFD7] bg-white px-3 py-2">
                  <span className="font-mono-code text-base font-bold tracking-widest">
                    {createdRoom.passcode}
                  </span>
                  <button
                    onClick={() => copyText(createdRoom.passcode, 'pass')}
                    className="ml-2 inline-flex items-center gap-1 rounded bg-[#F1EFEA] px-2.5 py-1 text-xs font-medium"
                  >
                    {copiedField === 'pass' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy password
                  </button>
                </div>
              </div>

              <button
                onClick={() => navigate(`/room/${createdRoom.roomId}`)}
                className="w-full rounded-md bg-[#2563EB] py-2.5 text-sm font-semibold text-white hover:bg-[#1D4ED8]"
              >
                Enter classroom
              </button>
            </div>
          ) : (
            <form onSubmit={handleCreateRoom} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#52525B]">Classroom title</label>
                <input
                  required
                  value={roomTitle}
                  onChange={(e) => setRoomTitle(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[#E2DFD7] px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#52525B] mb-1.5">
                  Initial editing permission
                </label>
                <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setDefaultCanEdit(false)}
                    className={`rounded-md border p-3 text-left ${
                      !defaultCanEdit
                        ? 'border-[#2563EB] bg-[#EFF6FF] text-[#18181B]'
                        : 'border-[#E2DFD7] bg-white text-[#52525B]'
                    }`}
                  >
                    <strong className="block">Only I can edit</strong>
                    Students ask, reply &amp; take private notes.
                  </button>
                  <button
                    type="button"
                    onClick={() => setDefaultCanEdit(true)}
                    className={`rounded-md border p-3 text-left ${
                      defaultCanEdit
                        ? 'border-[#2563EB] bg-[#EFF6FF] text-[#18181B]'
                        : 'border-[#E2DFD7] bg-white text-[#52525B]'
                    }`}
                  >
                    <strong className="block">Everyone can edit</strong>
                    All admitted peers can draw &amp; upload.
                  </button>
                </div>
              </div>

              {createError && (
                <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {createError}
                </p>
              )}

              <button
                type="submit"
                disabled={creatingRoom}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-[#2563EB] py-2.5 text-sm font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-60"
              >
                <Plus className="h-4 w-4" />{' '}
                {creatingRoom ? 'Creating classroom...' : 'Create room & generate 6-char password'}
              </button>
            </form>
          )}
        </section>

        {/* Right: Join as Student (No Signup) */}
        <section className="rounded-xl border border-[#E2DFD7] bg-white p-6 h-fit">
          <h2 className="font-display text-xl font-bold">Join a classroom</h2>
          <p className="mt-1 text-sm text-[#52525B]">
            No account required. Paste the room ID or open an invite link directly.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const raw = joinRoomId.trim();
              if (!raw) return;
              const match = raw.match(/\/(?:join|room|export|replay)\/([A-Za-z0-9_-]+)/);
              const extracted = match
                ? match[1]
                : raw.replace(/^\/+|\/+$/g, '').split(/[/?#]/)[0];
              if (extracted) {
                navigate(`/join/${extracted}`);
              }
            }}
            className="mt-5 space-y-3"
          >
            <div>
              <label className="block text-xs font-medium text-[#52525B]">Room link or ID</label>
              <input
                required
                value={joinRoomId}
                onChange={(e) => setJoinRoomId(e.target.value)}
                placeholder="e.g. a1b2c3d4e5 or full invite URL"
                className="mt-1 w-full rounded-md border border-[#E2DFD7] px-3 py-2 text-sm"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-md border border-[#E2DFD7] bg-[#F8F7F4] py-2.5 text-sm font-semibold hover:bg-[#F1EFEA]"
            >
              Continue to password &amp; waiting room
            </button>
          </form>

          {recentRooms.length > 0 && (
            <div className="mt-6 border-t border-[#E2DFD7] pt-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#71717A]">
                Recent Classrooms (One-Click Rejoin)
              </p>
              <div className="mt-2.5 space-y-2">
                {recentRooms.slice(0, 5).map((rm) => (
                  <div
                    key={rm.roomId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#E2DFD7] bg-[#F8F7F4] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[#18181B]">{rm.title}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-[#71717A]">
                        {rm.roomId}
                        {rm.passcode ? ` · Pass: ${rm.passcode}` : ''}
                        {rm.role ? ` · ${rm.role === 'viewer' ? 'Student' : rm.role}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const r = await fetch(`/api/rooms/${rm.roomId}/rejoin`, {
                            method: 'POST',
                            credentials: 'include',
                          });
                          if (r.ok) {
                            const d = (await r.json()) as { status?: string };
                            if (d.status === 'admitted') {
                              navigate(`/room/${rm.roomId}`);
                              return;
                            }
                          }
                        } catch {
                          // fall through to /join/:id with autofill
                        }
                        navigate(`/join/${rm.roomId}`);
                      }}
                      className="shrink-0 cursor-pointer rounded-md bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
                    >
                      Rejoin
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
