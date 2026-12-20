import React, { useRef, useEffect, useCallback } from 'react';

/**
 * TimingPanel - Waveform/timing diagram for clocked circuits
 *
 * Last N clock cycles as SVG traces, one row per signal (CLK, inputs, outputs/state)
 * Cyan traces on dark, rising/falling edges crisp.
 *
 * Ring Buffer Contract (from App.jsx):
 *   The TimingPanel expects a ring buffer of snapshots prop, e.g.:
 *   snapshots: [
 *     { clock: 0, inputs: {in_1: 0, in_2: 1}, outputs: {led_1: 1}, cycle: 0 },
 *     { clock: 1, inputs: {in_1: 0, in_2: 1}, outputs: {led_1: 0}, cycle: 1 },
 *     ...
 *   ]
 *   maxCycles: 16 (default)
 *
 * Snapshot format from engineAdapter.createSnapshot():
 *   { clock: 0|1, inputs: {id: val}, outputs: {id: val}, cycle: number }
 */

const MAX_CYCLE_DISPLAY = 16;

/**
 * Format a binary value to display
 */
function formatSignalValue(val) {
  return val === 1 ? 'H' : 'L';
}

/**
 * TimingPanel component
 */
export default function TimingPanel({ snapshots, maxCycles = MAX_CYCLE_DISPLAY }) {
  if (!snapshots || snapshots.length === 0) {
    return (
      <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-4">
        <div className="text-sm font-semibold text-slate-300 mb-2">Timing Diagram</div>
        <div className="text-xs text-slate-500">
          Build a clocked circuit to see the timing diagram.
        </div>
      </div>
    );
  }

  // Take last maxCycles snapshots
  const displaySnapshots = snapshots.slice(-maxCycles);

  // Collect all signal IDs: CLK first, then inputs, then outputs
  // Extract unique signal IDs from all snapshots
  const allSignalIds = new Set();
  const signalOrder = []; // Ordered list preserving first-seen order

  // Always add CLK if present
  const hasClk = displaySnapshots.some(s => s.inputs && s.inputs['clk'] !== undefined);

  if (hasClk) {
    allSignalIds.add('clk');
    signalOrder.push('clk');
  }

  // Add inputs
  if (displaySnapshots[0] && displaySnapshots[0].inputs) {
    Object.keys(displaySnapshots[0].inputs).forEach(key => {
      if (!allSignalIds.has(key)) {
        allSignalIds.add(key);
        signalOrder.push(key);
      }
    });
  }

  // Add outputs
  if (displaySnapshots[0] && displaySnapshots[0].outputs) {
    Object.keys(displaySnapshots[0].outputs).forEach(key => {
      if (!allSignalIds.has(key)) {
        allSignalIds.add(key);
        signalOrder.push(key);
      }
    });
  }

  // Build trace data: for each signal, array of {clockIndex, value}
  const traces = [];

  signalOrder.forEach(signalId => {
    const trace = [];
    displaySnapshots.forEach((snap, idx) => {
      let val = 0;
      if (signalId === 'clk') {
        val = snap.clock;
      } else if (snap.inputs && snap.inputs[signalId] !== undefined) {
        val = snap.inputs[signalId];
      } else if (snap.outputs && snap.outputs[signalId] !== undefined) {
        val = snap.outputs[signalId];
      }
      trace.push({ cycleIdx: idx, value: val });
    });
    traces.push({ signalId, trace });
  });

  return (
    <div className="rounded-lg border border-[#334155] bg-[#0F172A] overflow-hidden">
      <div className="border-b border-[#334155] px-4 py-3 flex items-center justify-between">
        <div className="text-sm font-bold text-white">Timing Diagram</div>
        <div className="text-[10px] font-medium uppercase tracking-widest text-cyan-400/70">
          {Math.min(displaySnapshots.length, maxCycles)} Cycles
        </div>
      </div>

      <div className="p-4 overflow-x-auto">
        <svg className="w-full h-64" aria-label="Timing diagram waveform">
          <g className="timing-grid">
            {/* Grid background */}
            <rect
              width={MAX_CYCLE_DISPLAY * 8 + 40}
              height={signalOrder.length * 16 + 32}
              fill="none"
              stroke="#1E293B"
              strokeWidth={1}
            />

            {/* X-axis grid lines (cycle markers) */}
            {displaySnapshots.slice(0, maxCycles).map((_, idx) => (
              <line
                key={idx}
                x1={40 + idx * 8}
                y1={8}
                x2={40 + idx * 8}
                y2={8 + signalOrder.length * 16}
                stroke="#1E293B"
                strokeWidth={1}
                opacity={0.3}
              />
            ))}

            {/* Y-axis grid lines */}
            {signalOrder.map((signalId, sigIdx) => (
              <line
                key={sigIdx}
                x1={40}
                y1={24 + sigIdx * 16}
                x2={40 + maxCycles * 8 + 8}
                y2={24 + sigIdx * 16}
                stroke="#1E293B"
                strokeWidth={1}
                opacity={0.3}
              />
            ))}

            {/* Signal traces */}
            {traces.map((trace, sigIdx) => {
              const points = trace.trace.map((point, tIdx) => {
                const x = 40 + point.cycleIdx * 8 + 4; // offset for line width
                const y = 24 + sigIdx * 16 + 8; // center of cell
                return { x, y, value: point.value };
              });

              // Draw the trace line
              const pathData = points
                .map((p, i) => {
                  if (i === 0) return `M ${p.x} ${p.y}`;
                  // Check if value changed (edge)
                  const prevVal = points[i - 1].value;
                  const currVal = p.value;
                  const edgeClass = prevVal !== currVal ? ' edge' : '';
                  return `L ${p.x} ${p.y}`;
                })
                .join(' ');

              // Determine the base color based on signal type
              let baseClass;
              if (trace.signalId === 'clk') {
                baseClass = 'trace-clk';
              } else if (trace.signalId.startsWith('in_')) {
                baseClass = 'trace-input';
              } else {
                baseClass = 'trace-output';
              }

              return (
                <path
                  key={trace.signalId}
                  d={pathData}
                  stroke={trace.signalId === 'clk' ? '#22D3EE' : '#60A5FA'}
                  strokeWidth={trace.signalId === 'clk' ? 2 : 1.5}
                  fill="none"
                  className={`${baseClass}${trace.trace.length > 0 ? '' : ' hidden'} transition-opacity 150`}
                />
              );
            })}

            {/* Edge highlights - crisp rising/falling edges */}
            {traces.map((trace, sigIdx) => {
              const points = trace.trace;
              if (points.length < 2) return null;

              // Find edges (value changes)
              const edges = [];
              for (let i = 1; i < points.length; i++) {
                const prevVal = points[i - 1].value;
                const currVal = points[i].value;
                if (prevVal !== currVal) {
                  edges.push({
                    cycleIdx: points[i].cycleIdx,
                    x: 40 + points[i].cycleIdx * 8 + 4,
                    y: 24 + sigIdx * 16 + 8,
                    isRising: currVal === 1,
                  });
                }
              }

              if (edges.length === 0) return null;

              // Draw edge ticks
              const edgeColor = trace.signalId === 'clk' ? '#22D3EE' : '#3B82F6';

              return edges.map((edge, edgeIdx) => (
                <g key={`edge-${trace.signalId}-${edgeIdx}`}>
                  <line
                    x1={edge.x - 3}
                    y1={edge.y - 4}
                    x2={edge.x + 3}
                    y2={edge.y + 4}
                    stroke={edgeColor}
                    strokeWidth={2}
                    opacity={0.8}
                  />
                  <line
                    x1={edge.x - 3}
                    y1={edge.y + 4}
                    x2={edge.x + 3}
                    y2={edge.y - 4}
                    stroke={edgeColor}
                    strokeWidth={2}
                    opacity={0.8}
                  />
                </g>
              ));
            })}
          </g>
        </svg>

        {/* Y-axis labels (signal names) */}
        <div className="absolute left-4 top-1/2 -translate-y-1/2 text-[10px] font-medium text-slate-400">
          {signalOrder.map((signalId, idx) => {
            // Determine label
            let label;
            if (signalId === 'clk') {
              label = 'CLK';
            } else if (signalId.startsWith('in_')) {
              label = signalId.replace('in_', '').toUpperCase();
            } else {
              label = signalId.replace('out_', '').toUpperCase();
            }
            return <span key={idx} className="block mb-2">{label}</span>;
          })}
        </div>

        {/* X-axis labels (cycle numbers) */}
        <div className="absolute bottom-0 left-1/2 -translate-x-1/2 text-[9px] font-medium text-slate-400 w-full">
          {displaySnapshots.slice(0, maxCycles).map((_, idx) => (
            <span key={idx} className="block text-right mr-1">
              {idx + 1}
            </span>
          ))}
        </div>

        {/* Reduced motion note */}
        <div className="absolute right-2 bottom-2 text-[9px] text-slate-500">
          {displaySnapshots.length <= 1 ? '' : 'Click inputs to toggle'}
        </div>
      </div>
    </div>
  );
}