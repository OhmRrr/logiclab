// ============================================================
// TimingPanel — waveform/timing diagram for clocked circuits.
// Renders the last N (default 16) clock cycles as SVG traces,
// one row per signal: CLK first, then inputs, then outputs/state.
//
// RING BUFFER CONTRACT (maintained by App.jsx):
//
//   App keeps a ring buffer of snapshots pushed once per simulation
//   tick (clock edge). Each snapshot has the shape produced by
//   engineAdapter.createSnapshot():
//
//     {
//       clock:   0|1,                // clock level this tick
//       inputs:  { [inputNodeId]: 0|1, ... },
//       outputs: { [outputNodeId]: 0|1, ... },
//       cycle:   number,             // monotonically increasing tick id
//     }
//
//   The buffer holds at most `maxCycles` entries (FIFO: new snapshots
//   pushed onto the end, oldest dropped from the front). The panel
//   renders them left→right oldest→newest.
//
//   Signal names displayed are derived from the circuit node labels via
//   the optional `signalNames` prop: { [nodeId]: label }.
//
//   A circuit is considered "clocked" when at least one INPUT node's
//   label matches /clk/i (see engineAdapter.findClockNodes) — the App
//   should only push snapshots for such circuits.
// ============================================================

import { PanelShell, EmptyHint } from './TruthTablePanel.jsx';

const ROW_H = 30;          // px per signal row
const LABEL_W = 64;        // px reserved for signal name column
const HALF_TICK = 14;      // px per half clock cycle
const TOP_PAD = 8;
const BOT_PAD = 8;

// Step-path builder for a square digital waveform.
// values: array of 0|1 sampled every HALF_TICK px.
function wavePath(values, x0, yBase) {
  if (values.length === 0) return '';
  const seg = [];
  let prev = values[0];
  let y = prev === 1 ? yBase - ROW_H * 0.62 : yBase;
  seg.push('M ' + x0 + ' ' + y);
  for (let i = 1; i < values.length; i++) {
    const x = x0 + i * HALF_TICK;
    if (values[i] !== prev) {
      // vertical edge — crisp, no rounding
      seg.push('L ' + x + ' ' + y);
      y = values[i] === 1 ? yBase - ROW_H * 0.62 : yBase;
      seg.push('L ' + x + ' ' + y);
      prev = values[i];
    } else {
      seg.push('L ' + x + ' ' + y);
    }
  }
  const xEnd = x0 + values.length * HALF_TICK;
  seg.push('L ' + xEnd + ' ' + y);
  return seg.join(' ');
}

export default function TimingPanel({ snapshots, signalNames, maxCycles = 16 }) {
  const hasData = Array.isArray(snapshots) && snapshots.length > 0;

  if (!hasData) {
    return (
      <PanelShell title="Timing" subtitle="Last 16 clock cycles">
        <EmptyHint text="Timing capture starts automatically for clocked circuits (an input labelled CLK)." />
      </PanelShell>
    );
  }

  // Newest last; trim to the last maxCycles entries.
  const snaps = snapshots.slice(-maxCycles);

  // ---- Collect ordered signal rows: CLK, inputs, outputs ----
  const rows = [];
  const seen = new Set();

  // CLK row first (drives everything)
  const firstIn = snaps[0].inputs || {};
  Object.keys(firstIn).forEach(id => {
    if (/clk/i.test((signalNames && signalNames[id]) || id) && !seen.has(id)) {
      seen.add(id);
      rows.push({ id, kind: 'clk' });
    }
  });

  // Inputs (non-clk)
  Object.keys(firstIn).forEach(id => {
    if (!seen.has(id)) {
      seen.add(id);
      rows.push({ id, kind: 'in' });
    }
  });

  // Outputs
  const firstOut = snaps[0].outputs || {};
  Object.keys(firstOut).forEach(id => {
    if (!seen.has(id)) {
      seen.add(id);
      rows.push({ id, kind: 'out' });
    }
  });

  const traceW = snaps.length * HALF_TICK;
  const svgW = LABEL_W + traceW + 8;
  const svgH = TOP_PAD + rows.length * ROW_H + BOT_PAD;

  return (
    <PanelShell
      title="Timing"
      subtitle={'Last ' + snaps.length + ' clock cycles'}
    >
      <div className="overflow-x-auto pb-1">
        <svg width={svgW} height={svgH} className="block" role="img"
          aria-label="Timing diagram of recent clock cycles">
          {/* Cycle gridlines every full cycle (2 half-ticks) */}
          {Array.from({ length: Math.floor(snaps.length / 2) + 1 }).map((_, g) => (
            <line key={'grid' + g}
              x1={LABEL_W + g * 2 * HALF_TICK}
              y1={TOP_PAD}
              x2={LABEL_W + g * 2 * HALF_TICK}
              y2={svgH - BOT_PAD}
              stroke="#1E293B"
              strokeWidth="1"
            />
          ))}

          {rows.map((row, ri) => {
            const yBase = TOP_PAD + ri * ROW_H + ROW_H - 6;
            const x0 = LABEL_W;

            // Sampled value list for this signal across snapshots
            const values = snaps.map(s => {
              if (row.kind === 'clk') return s.clock ? 1 : 0;
              if (row.kind === 'in') return (s.inputs && s.inputs[row.id]) ? 1 : 0;
              return (s.outputs && s.outputs[row.id]) ? 1 : 0;
            });

            const isClk = row.kind === 'clk';
            const label = (signalNames && signalNames[row.id]) || row.id;

            return (
              <g key={row.id}>
                {/* Row separator */}
                {ri > 0 && (
                  <line x1={0} y1={TOP_PAD + ri * ROW_H} x2={svgW} y2={TOP_PAD + ri * ROW_H}
                    stroke="#1E293B" strokeWidth="1" />
                )}
                {/* Signal label */}
                <text x={8} y={yBase - ROW_H * 0.28}
                  fill={isClk ? '#22D3EE' : row.kind === 'in' ? '#94A3B8' : '#6EE7B7'}
                  fontSize="10" fontWeight="600"
                  fontFamily="JetBrains Mono, monospace">
                  {label}
                </text>
                {/* Waveform trace */}
                <path
                  d={wavePath(values, x0, yBase)}
                  fill="none"
                  stroke={isClk ? '#22D3EE' : row.kind === 'in' ? '#64748B' : '#34D399'}
                  strokeWidth={isClk ? 1.6 : 1.4}
                  strokeLinejoin="miter"
                  strokeLinecap="square"
                  className={isClk ? 'timing-clk' : 'timing-signal'}
                />
              </g>
            );
          })}
        </svg>
      </div>

      <div className="mt-2 flex items-center gap-4 text-[10px] text-slate-500">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 bg-[#22D3EE]"></span> CLK
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 bg-[#64748B]"></span> Inputs
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 bg-[#34D399]"></span> Outputs
        </span>
      </div>
    </PanelShell>
  );
}
