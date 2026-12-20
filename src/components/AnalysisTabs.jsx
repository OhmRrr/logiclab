// ============================================================
// AnalysisTabs — tabbed side panel hosting the visualization
// components: Truth Table, K-Map, Expression, Timing.
//
// Hand-coded tab bar (no .map() over tab definitions — the four
// tabs are written out explicitly) with keyboard support
// (arrow keys move focus/selection, per WAI-ARIA tabs pattern).
// ============================================================

import { useState, useRef, useCallback } from 'react';
import TruthTablePanel from './TruthTablePanel.jsx';
import ExpressionPanel from './ExpressionPanel.jsx';
import KMapPanel from './KMapPanel.jsx';
import TimingPanel from './TimingPanel.jsx';

export default function AnalysisTabs({ table, currentInputValues, snapshots, signalNames }) {
  const [active, setActive] = useState('truth');
  const tabRefs = useRef({});

  const onKeyDown = useCallback((e) => {
    const order = ['truth', 'kmap', 'expr', 'timing'];
    const idx = order.indexOf(active);
    let next = null;
    if (e.key === 'ArrowRight') next = order[(idx + 1) % order.length];
    else if (e.key === 'ArrowLeft') next = order[(idx + order.length - 1) % order.length];
    else if (e.key === 'Home') next = 'truth';
    else if (e.key === 'End') next = 'timing';
    if (next) {
      e.preventDefault();
      setActive(next);
      if (tabRefs.current[next]) tabRefs.current[next].focus();
    }
  }, [active]);

  const nIn = table && table.inputs ? table.inputs.length : 0;
  const hasTiming = Array.isArray(snapshots) && snapshots.length > 0;

  return (
    <aside
      className="panel-enter thin-scroll flex w-80 shrink-0 flex-col overflow-y-auto border-l border-[#334155] bg-[#0F172A]"
      aria-label="Circuit analysis"
    >
      {/* Tab bar — hand-coded, no .map() */}
      <div
        role="tablist"
        aria-label="Analysis views"
        className="flex shrink-0 border-b border-[#334155] bg-[#0B1120]"
        onKeyDown={onKeyDown}
      >
        <TabButton
          id="truth" label="Table" active={active === 'truth'}
          onClick={() => setActive('truth')}
          refFn={el => { tabRefs.current.truth = el; }}
        />
        <TabButton
          id="kmap" label="K-Map" active={active === 'kmap'}
          onClick={() => setActive('kmap')}
          refFn={el => { tabRefs.current.kmap = el; }}
          badge={nIn >= 2 && nIn <= 4 ? nIn : null}
        />
        <TabButton
          id="expr" label="SOP" active={active === 'expr'}
          onClick={() => setActive('expr')}
          refFn={el => { tabRefs.current.expr = el; }}
        />
        <TabButton
          id="timing" label="Timing" active={active === 'timing'}
          onClick={() => setActive('timing')}
          refFn={el => { tabRefs.current.timing = el; }}
          dot={hasTiming}
        />
      </div>

      {/* Panels */}
      <div className="min-h-0 flex-1 space-y-3 p-3">
        {active === 'truth' && (
          <div role="tabpanel" aria-label="Truth table">
            <TruthTablePanel table={table} currentInputValues={currentInputValues} />
          </div>
        )}
        {active === 'kmap' && (
          <div role="tabpanel" aria-label="Karnaugh map">
            <KMapPanel table={table} currentInputValues={currentInputValues} />
          </div>
        )}
        {active === 'expr' && (
          <div role="tabpanel" aria-label="Boolean expressions">
            <ExpressionPanel table={table} />
          </div>
        )}
        {active === 'timing' && (
          <div role="tabpanel" aria-label="Timing diagram">
            <TimingPanel snapshots={snapshots} signalNames={signalNames} />
          </div>
        )}
      </div>
    </aside>
  );
}

function TabButton({ id, label, active, onClick, refFn, badge, dot }) {
  return (
    <button
      ref={refFn}
      role="tab"
      id={'tab-' + id}
      aria-selected={active}
      aria-controls={'panel-' + id}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      className={
        'relative flex-1 border-b-2 px-2 py-2.5 font-sans text-[11px] font-semibold transition-colors duration-150 ' +
        (active
          ? 'border-[#22D3EE] bg-[#0F172A] text-cyan-300'
          : 'border-transparent bg-transparent text-slate-500 hover:bg-[#0F172A]/60 hover:text-slate-300')
      }
    >
      {label}
      {badge != null && (
        <span className="ml-1 rounded-sm bg-cyan-950/70 px-1 py-px font-mono text-[9px] font-bold text-cyan-400/90">
          {badge}
        </span>
      )}
      {dot && (
        <span className="absolute right-1.5 top-1.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_4px_rgba(52,211,153,0.9)]" />
      )}
    </button>
  );
}
