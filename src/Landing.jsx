// ============================================================
// LogicLab — landing / mode selector
// First thing the visitor sees: pick the 2D schematic sandbox or the
// new 3D (Three.js) workbench. The last choice is remembered and shown
// as a small badge, but the selector is always the entry point.
// ============================================================

function Badge({ children, accent }) {
  return (
    <span
      className={
        'rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest ' +
        (accent
          ? 'border-cyan-700/70 bg-cyan-950/50 text-cyan-300'
          : 'border-[#334155] bg-[#1E293B] text-slate-400')
      }
    >
      {children}
    </span>
  );
}

function Card2DIcon() {
  return (
    <svg viewBox="0 0 120 76" className="h-[72px] w-[114px]" aria-hidden="true">
      <rect x="1" y="1" width="118" height="74" rx="10" fill="#0B1120" stroke="#334155" />
      {/* XOR / AND / OR shapes wired together — flat schematic look */}
      <path d="M18 22 Q34 22 44 34 Q34 46 18 46 Q27 34 18 22 Z" fill="#1E293B" stroke="#22D3EE" strokeWidth="1.6" />
      <path d="M18 18 Q35 18 45 34 Q35 50 18 50" fill="none" stroke="#22D3EE" strokeWidth="1.2" opacity="0.7" />
      <path d="M62 24 h12 a12 12 0 0 1 0 24 h-12 Z" fill="#1E293B" stroke="#64748B" strokeWidth="1.6" />
      <circle cx="77" cy="36" r="3.2" fill="#0B1120" stroke="#64748B" strokeWidth="1.4" />
      <path d="M16 34 H44" stroke="#22D3EE" strokeWidth="1.6" />
      <path d="M48 36 H60 M82 36 H100" stroke="#22D3EE" strokeWidth="1.6" />
      <circle cx="102" cy="36" r="5" fill="#22D3EE" />
      <path d="M52 34 C 54 22, 62 16, 74 18" fill="none" stroke="#475569" strokeWidth="1.4" strokeDasharray="3 3" />
      <path d="M22 62 H98" stroke="#1E293B" strokeWidth="2" />
    </svg>
  );
}

function Card3DIcon() {
  return (
    <svg viewBox="0 0 120 76" className="h-[72px] w-[114px]" aria-hidden="true">
      <rect x="1" y="1" width="118" height="74" rx="10" fill="#0B1120" stroke="#334155" />
      {/* isometric DIP chip on a workbench */}
      <path d="M20 46 L60 62 L100 46 L60 30 Z" fill="none" stroke="#1E293B" strokeWidth="1.6" />
      <path d="M60 50 L60 62 M40 42 L40 54 M80 42 L80 54" stroke="#334155" strokeWidth="1.6" />
      <rect x="28" y="40" width="4" height="7" fill="#94A3B8" transform="rotate(-26.5 30 43)" />
      <rect x="38" y="36" width="4" height="7" fill="#94A3B8" transform="rotate(-26.5 40 39)" />
      <rect x="48" y="32" width="4" height="7" fill="#94A3B8" transform="rotate(-26.5 50 35)" />
      <rect x="58" y="28" width="4" height="7" fill="#94A3B8" transform="rotate(-26.5 60 31)" />
      <rect x="68" y="24" width="4" height="7" fill="#94A3B8" transform="rotate(-26.5 70 27)" />
      <path d="M44 44 L60 28 L76 44 L60 52 Z" fill="#1E293B" stroke="#22D3EE" strokeWidth="1.5" />
      <path d="M44 44 L44 36 L60 20 L76 36 L76 44" fill="none" stroke="#22D3EE" strokeWidth="1.5" />
      <path d="M60 28 L60 20" stroke="#22D3EE" strokeWidth="1.5" />
      <circle cx="94" cy="24" r="4.5" fill="#22D3EE" />
      <ellipse cx="94" cy="24" rx="9" ry="4" fill="none" stroke="#22D3EE" strokeOpacity="0.35" />
    </svg>
  );
}

function ModeCard({ title, subtitle, points, icon, badges, onClick, lastUsed }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        'll-mode-card group flex w-full flex-col items-start gap-4 rounded-2xl border p-6 text-left transition-all duration-200 ' +
        (lastUsed
          ? 'border-cyan-800/70 bg-[#0F1B2E] hover:border-cyan-400'
          : 'border-[#334155] bg-[#0F172A] hover:border-cyan-500')
      }
    >
      <div className="flex w-full items-start justify-between gap-3">
        {icon}
        <div className="flex flex-wrap justify-end gap-1.5">
          {badges}
        </div>
      </div>
      <div>
        <div className="text-xl font-extrabold tracking-tight text-white group-hover:text-cyan-200">
          {title}
        </div>
        <div className="mt-0.5 text-sm font-medium text-slate-400">{subtitle}</div>
      </div>
      <ul className="space-y-1.5 text-xs leading-relaxed text-slate-400">
        {points.map((p, i) => (
          <li key={i} className="flex gap-2">
            <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-cyan-500/80" />
            <span>{p}</span>
          </li>
        ))}
      </ul>
      <div className="mt-auto inline-flex items-center gap-2 pt-1 text-sm font-bold text-cyan-300">
        Open {title}
        <span className="transition-transform duration-200 group-hover:translate-x-1">→</span>
      </div>
    </button>
  );
}

export default function Landing({ lastMode, onPick }) {
  return (
    <div className="flex h-screen w-screen flex-col overflow-y-auto bg-[#0B1120] font-sans text-slate-200 thin-scroll">
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center px-5 py-10">
        {/* ---------- Brand ---------- */}
        <div className="mb-8 flex items-center gap-3">
          <svg width="40" height="40" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="#164E63" />
            <circle cx="11" cy="16" r="4" fill="none" stroke="#22D3EE" strokeWidth="2" />
            <path d="M15 16h8" stroke="#22D3EE" strokeWidth="2" />
            <path d="M20 12l4 4-4 4" stroke="#22D3EE" strokeWidth="2" fill="none" />
          </svg>
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-white">LogicLab</h1>
            <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-cyan-400/80">
              Digital Logic Sandbox
            </div>
          </div>
        </div>

        <p className="mb-6 max-w-xl text-sm leading-relaxed text-slate-400">
          Build and simulate logic circuits. Pick a workspace — the classic 2D schematic
          canvas, or the new 3D workbench with physical chips, toggle switches and LED bulbs.
          Both run the same simulator, presets and circuit explainer.
        </p>

        {/* ---------- Two entry cards ---------- */}
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <ModeCard
            title="2D Sandbox"
            subtitle="Classic schematic canvas"
            icon={<Card2DIcon />}
            lastUsed={lastMode === '2d'}
            badges={
              <>
                <Badge>Original</Badge>
                {lastMode === '2d' && <Badge accent>Last used</Badge>}
              </>
            }
            points={[
              'Full gate palette, 20 presets and truth table / SOP analysis.',
              'Drag gates, wire ports both ways, right-hold knife cutter.',
              'Wheel zoom-to-cursor, middle-button pan, “Explain this circuit”.',
            ]}
            onClick={() => onPick('2d')}
          />
          <ModeCard
            title="3D Sandbox"
            subtitle="Physical workbench (Three.js)"
            icon={<Card3DIcon />}
            lastUsed={lastMode === '3d'}
            badges={
              <>
                <Badge accent>New</Badge>
                {lastMode === '3d' && <Badge accent>Last used</Badge>}
              </>
            }
            points={[
              'Orbit, pan and zoom around a gridded workbench with DIP-style chips.',
              'Same gestures: drag chips, wire pins, right-hold knife, wheel zoom.',
              'Same presets, truth table and explainer — rendered in 3D.',
            ]}
            onClick={() => onPick('3d')}
          />
        </div>

        <div className="mt-6 text-center text-[11px] text-slate-500">
          You can switch between modes at any time from the “Switch mode” button in the toolbar.
        </div>
      </div>
    </div>
  );
}
