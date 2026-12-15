import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { installAppViewportSizing } from './utils/appViewport';

// The standalone check should work without connecting to a chat room.
const MessagePage = lazy(() => import('./pages/MessagePage').then(module => ({ default: module.MessagePage })));
const SoundCheck = lazy(() => import('./components/SoundCheck'));

export default function App() {
  useEffect(() => {
    return installAppViewportSizing();
  }, []);

  return (
    <div className="app-shell">
      <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Suspense fallback={null}>
          <Routes>
            <Route path="/" element={<MessagePage />} />
            <Route path="/sound-check" element={
              <main className="safe-top safe-bottom h-full overflow-y-auto">
                <div className="mx-auto max-w-md px-4 py-6"><SoundCheck /></div>
              </main>
            } />
          </Routes>
        </Suspense>
      </Router>
    </div>
  );
}
