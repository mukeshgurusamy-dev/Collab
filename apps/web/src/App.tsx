import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useDeferredSwUpdate } from './lib/pwa';
import { useVisualViewport } from './hooks/useVisualViewport';

const HomePage = lazy(() => import('./pages/HomePage'));
const DemoRoomPage = lazy(() => import('./pages/DemoRoomPage'));
const HubPage = lazy(() => import('./pages/HubPage'));
const JoinRoomPage = lazy(() => import('./pages/JoinRoomPage'));
const RoomPage = lazy(() => import('./pages/RoomPage'));
const ExportPage = lazy(() => import('./pages/ExportPage'));
const ReplayPage = lazy(() => import('./pages/ReplayPage'));

export default function App() {
  const { needRefresh, applyUpdate } = useDeferredSwUpdate();
  useVisualViewport();

  return (
    <BrowserRouter>
      {needRefresh && (
        <div className="fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-lg border border-[#E2DFD7] bg-[#18181B] px-4 py-2.5 text-xs text-white shadow-lg">
          <span>A new version of StudyTogether is ready.</span>
          <button
            onClick={applyUpdate}
            className="rounded bg-[#2563EB] px-2.5 py-1 font-semibold text-white"
          >
            Update
          </button>
        </div>
      )}
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-[#F8F7F4] text-sm text-[#52525B]">
            Loading StudyTogether...
          </div>
        }
      >
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/demo" element={<DemoRoomPage />} />
          <Route path="/hub" element={<HubPage />} />
          <Route path="/join/:roomId" element={<JoinRoomPage />} />
          <Route path="/room/:roomId" element={<RoomPage />} />
          <Route path="/export/:roomId" element={<ExportPage />} />
          <Route path="/replay/:roomId" element={<ReplayPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
