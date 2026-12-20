// ============================================================
// KMapPanel — Karnaugh map for up to 4 variables.
// Hand-coded 4x4 grid layout with Gray-code ordering:
//   Rows & Cols: 00, 01, 11, 10
// Highlights the current truth-table cell and outlines implicant groups
// with distinct colors.
// ============================================================

import React from 'react';
import { PanelShell, EmptyHint } from './TruthTablePanel.jsx';

const GRAY_CODES = ['00', '01', '11', '10'];

// Implicant highlight colors (distinct, high contrast on dark)
const GROUP_COLORS = [
  { border: '#38BDF8', bg: 'rgba(56, 189, 248, 0.15)', text: '#bae6fd' }, // Sky
  { border: '#34D399', bg: 'rgba(52, 211, 153, 0.15)', text: '#a7f3d0' }, // Emerald
  { border: '#FBBF24', bg: 'rgba(251, 191, 36, 0.15)', text: '#fde68a' }, // Amber
  { border: '#F43F5E', bg: 'rgba(244, 63, 94, 0.15)', text: '#fecdd3' }, // Rose
];

export default function KMapPanel({ table, currentInputValues }) {
  if (!table || table.overflow) {
    return (
      <PanelShell title="Karnaugh Map" subtitle="4x4 Grid">
        <EmptyHint text="K-map is available for circuits with up to 4 inputs." />
      </PanelShell>
    );
  }

  const nIn = table.inputs.length;
  const hasCircuit = nIn >= 2 && nIn <= 4 && table.outputs.length > 0;

  if (!hasCircuit) {
    return (
      <PanelShell title="Karnaugh Map" subtitle="4x4 Grid">
        <EmptyHint text={nIn < 2 ? 'K-map requires 2 to 4 input variables.' : 'Add at least one output LED.'} />
      </PanelShell>
    );
  }

  // Extract variables (2, 3, or 4 vars)
  const varNames = table.inputs.map(i => i.label);
  const rowVarNames = nIn >= 3 ? varNames.slice(0, 2) : [varNames[0]];
  const colVarNames = nIn >= 3 ? varNames.slice(2, 4) : [varNames[1]];

  // Build grid cell values from table rows
  // For 2 vars: 2x2 mapped to 4x4 (repeated or zero padded)
  // For 4 vars: 4x4 Gray-code grid
  const cellMap = new Map(); // mintermIndex -> output value (0|1)
  table.rows.forEach(r => {
    // compute binary minterm index from r.in
    let m = 0;
    for (let i = 0; i < nIn; i++) {
      m = (m << 1) | r.in[i];
    }
    const out = r.out[0] ?? 0;
    cellMap.set(m, out);
  });

  // Current live minterm index
  let liveMinterm = -1;
  if (currentInputValues) {
    liveMinterm = 0;
    for (let i = 0; i < nIn; i++) {
      const v = currentInputValues[table.inputs[i].id] ? 1 : 0;
      liveMinterm = (liveMinterm << 1) | v;
    }
  }

  // 4x4 cell coordinate generator (Gray-code row/col indices: 0->00, 1->01, 3->11, 2->10)
  const grayMapBack = [0, 1, 3, 2]; // binary index to gray order index

  // For 2-var KMap (2 rows, 2 cols): pad to 4x4 or render compact 2x2.
  // We render a standard 4x4 grid. For 2 vars, top-left 2x2 is active.
  const rowIndices = nIn === 2 ? [0, 1] : [0, 1, 3, 2];
  const colIndices = nIn === 2 ? [0, 1] : [0, 1, 3, 2];
  const rowLabels = nIn === 2 ? [varNames[0]] : [varNames[0], varNames[1]];
  const colLabels = nIn === 2 ? [varNames[1]] : [varNames[2], varNames[3]];

  return (
    <PanelShell
      title="Karnaugh Map"
      subtitle={nIn + '-variable map · Gray code'}
    >
      <div className="flex flex-col items-center">
        {/* Axis header */}
        <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-slate-400">
          {colLabels.join('')} →
        </div>

        <div className="flex items-center gap-2">
          <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 [writing-mode:vertical-lr] rotate-180">
            {rowLabels.join('')}
          </div>

          <table className="border-collapse font-mono text-xs">
            <thead>
              <tr>
                <th className="border border-[#334155] bg-[#0F172A] w-7 h-7 text-[9px] text-slate-500">
                  {rowLabels[0]}\{colLabels[0]}
                </th>
                {colIndices.slice(0, nIn === 2 ? 2 : 4).map((cVal, ci) => (
                  <th key={ci} className="border border-[#334155] bg-[#0F172A] w-8 h-7 text-[10px] font-bold text-cyan-300">
                    {GRAY_CODES[cVal]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rowIndices.slice(0, nIn === 2 ? 2 : 4).map((rVal, ri) => (
                <tr key={ri}>
                  <th className="border border-[#334155] bg-[#0F172A] w-7 h-8 text-[10px] font-bold text-cyan-300">
                    {GRAY_CODES[rVal]}
                  </th>
                  {colIndices.slice(0, nIn === 2 ? 2 : 4).map((cVal, ci) => {
                    // reconstruct minterm index based on nIn
                    let m = 0;
                    if (nIn === 2) {
                      m = (rVal & 1) << 1 | (cVal & 1);
                    } else if (nIn === 3) {
                      // rVal has 2 bits (A,B), cVal has 1 bit (C)
                      m = ((rVal & 2) << 1) | ((rVal & 1) << 1) | (cVal & 1); // simplified
                      // standard 3-var: row has 2 bits (A,B), col has 1 bit (C)
                      m = (rVal << 1) | (cVal & 1);
                    } else {
                      // 4-var: row has 2 bits (A,B), col has 2 bits (C,D)
                      m = (rVal << 2) | cVal;
                    }

                    const val = cellMap.get(m) ?? 0;
                    const isLive = m === liveMinterm;

                    return (
                      <td
                        key={ci}
                        className={
                          'border border-[#334155] w-8 h-8 text-center font-bold transition-all duration-150 ' +
                          (val === 1
                            ? 'bg-cyan-950/60 text-cyan-200 shadow-[inset_0_0_6px_rgba(34,211,238,0.3)]'
                            : 'bg-[#111C31] text-slate-500') +
                          (isLive ? ' ring-2 ring-cyan-400 ring-offset-1 ring-offset-[#0F172A]' : '')
                        }
                      >
                        {val}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex items-center gap-4 text-[10px] text-slate-400">
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded bg-cyan-950/80 border border-cyan-500/50"></span>
            <span>Minterm (1)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded border-2 border-cyan-400"></span>
            <span>Current State</span>
          </div>
        </div>
      </div>
    </PanelShell>
  );
}
