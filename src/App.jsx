// ============================================================
// LogicLab — mode router
//   landing  → mode selector (always the first screen)
//   '2d'     → the original schematic sandbox (src/Sandbox2D.jsx), loaded eagerly
//   '3d'     → the Three.js workbench (src/three/Sandbox3D.jsx), lazy-loaded
//              with React.lazy so the 2D app never pays for the Three bundle.
// ============================================================
import { Component, Suspense, lazy, useCallback, useEffect, useState } from 'react';
import Sandbox2D from './Sandbox2D.jsx';
import Landing from './Landing.jsx';

// Three.js + @react-three/fiber + @react-three/drei live ONLY in this chunk.
// After a redeploy the old chunk filenames disappear while a browser or CDN may
// still hand out the previous index.html. When the dynamic import fails, reload
// ONCE to pick up fresh HTML (a session flag prevents reload loops).
const CHUNK_RELOAD_KEY = 'logiclab.chunkReload';

function clearChunkReloadFlag() {
  try {
    window.sessionStorage.removeItem(CHUNK_RELOAD_KEY);
  } catch {
    // storage unavailable — nothing to clear
  }
}

const Sandbox3D = lazy(() =>
  import('./three/Sandbox3D.jsx').then((mod) => {
    clearChunkReloadFlag();
    return mod;
  }).catch((err) => {
    let alreadyTried = true;
    try {
      alreadyTried = window.sessionStorage.getItem(CHUNK_RELOAD_KEY) === '1';
      if (!alreadyTried) window.sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
    } catch {
      alreadyTried = false;
    }
    if (!alreadyTried) {
      window.location.reload();
      return new Promise(() => {}); // stay on the loading card while the page reloads
    }
    throw err;
  })
);

const MODE_KEY = 'logiclab.mode';

function readLastMode() {
  try {
    const v = window.localStorage.getItem(MODE_KEY);
    return v === '2d' || v === '3d' ? v : '';
  } catch {
    return '';
  }
}

function writeLastMode(mode) {
  try {
    window.localStorage.setItem(MODE_KEY, mode);
  } catch {
    // storage unavailable (private mode / blocked) — the selector still works
  }
}

// Catches a failed lazy chunk load (e.g. offline) so the app never white-screens.
class ModeErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false, detail: '' };
  }
  static getDerivedStateFromError(error) {
    const detail = error && (error.message || String(error));
    return { failed: true, detail: detail || 'Unknown error' };
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-[#0B1120] px-6 text-center font-sans text-slate-300">
          <div className="text-lg font-bold text-white">The 3D sandbox could not start.</div>
          <div className="max-w-md text-sm leading-relaxed text-slate-400">
            It needs WebGL and its bundle is fetched on demand. Make sure WebGL is enabled in this
            browser and that you are online, then try again — the 2D sandbox is unaffected.
          </div>
          {this.state.detail && (
            <code className="max-w-lg whitespace-pre-wrap break-words rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-left text-[11px] leading-relaxed text-amber-300/90">
              {this.state.detail}
            </code>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-md border border-[#334155] bg-[#1E293B] px-4 py-2 text-sm font-semibold text-slate-200 hover:border-cyan-600 hover:text-cyan-300"
            >
              Reload page
            </button>
            <button
              type="button"
              onClick={this.props.onBack}
              className="rounded-md border border-[#334155] bg-[#1E293B] px-4 py-2 text-sm font-semibold text-cyan-300 hover:border-cyan-600"
            >
              Back to mode selector
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function Loading3D({ onBack }) {
  return (
    <div className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-[#0B1120] font-sans text-slate-300">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#334155] border-t-cyan-400" />
      <div className="text-sm font-semibold text-slate-300">Loading the 3D workbench…</div>
      <div className="text-xs text-slate-500">Fetching the Three.js bundle on demand.</div>
      <button
        type="button"
        onClick={onBack}
        className="mt-2 rounded-md border border-[#334155] bg-[#1E293B] px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-cyan-600 hover:text-cyan-300"
      >
        Back to mode selector
      </button>
    </div>
  );
}

export default function App() {
  // Always land on the selector; the stored value is only shown as a badge.
  const [mode, setMode] = useState('landing');
  const [lastMode, setLastMode] = useState(readLastMode);

  const pickMode = useCallback((next) => {
    setMode(next);
    setLastMode(next);
    writeLastMode(next);
    try {
      window.history.pushState({ logiclabMode: next }, '');
    } catch {
      // history API unavailable — not important
    }
  }, []);

  const backToSelector = useCallback(() => setMode('landing'), []);

  // Browser Back returns to the selector instead of leaving the site.
  useEffect(() => {
    const onPop = () => setMode('landing');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  if (mode === '2d') {
    return <Sandbox2D onSwitchMode={backToSelector} />;
  }

  if (mode === '3d') {
    return (
      <ModeErrorBoundary onBack={backToSelector}>
        <Suspense fallback={<Loading3D onBack={backToSelector} />}>
          <Sandbox3D onSwitchMode={backToSelector} />
        </Suspense>
      </ModeErrorBoundary>
    );
  }

  return <Landing lastMode={lastMode} onPick={pickMode} />;
}
