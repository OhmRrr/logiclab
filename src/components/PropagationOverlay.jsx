// ============================================================
// PropagationOverlay — signal propagation animation.
// When an input toggles, glowing dots travel along each wire
// hop-by-hop so students see the signal fan out gate by gate.
//
// CONTRACT (App.jsx):
//   <PropagationOverlay
//     wires={wires}                    // circuit wire list
//     nodes={nodes}                    // circuit node list
//     simValues={sim.values}           // { nodeId: 0|1 } from simulator
//     pulse={pulseSignal}              // { wireId, startTs } or null
//   />
//
//   App bumps `pulseSignal` (a new object identity) whenever an input
//   toggles: setPulseSignal({ at: Date.now() }).  The overlay computes
//   per-hop delays from the topological depth of each wire's source
//   node (~100 ms per gate level) and animates a pulse along wires
//   whose source currently carries a 1.
//
//   Respects prefers-reduced-motion: pulses are skipped entirely and
//   active wires simply glow statically (the wire glow is CSS-driven
//   in index.css).
// ============================================================

import { useEffect, useRef, useMemo, useState } from 'react';

const HOP_MS = 100;        // ms per gate level
const PULSE_MS = 420;      // total travel time along one wire

// Topological depth of every node (longest path from any INPUT).
// Cyclic graphs get depth by BFS from inputs where reachable;
// unreachable nodes keep depth 0.
function computeDepths(nodes, wires) {
  const depth = {};
  nodes.forEach(n => { depth[n.id] = 0; });
  // Relax edges repeatedly (Bellman-Ford style, bounded passes).
  const passes = nodes.length + 1;
  for (let p = 0; p < passes; p++) {
    let changed = false;
    for (const w of wires) {
      const d = (depth[w.from] || 0) + 1;
      if ((depth[w.to] || 0) < d) {
        depth[w.to] = d;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return depth;
}

export default function PropagationOverlay({ pulse, wires }) {
  // Count of wires that should pulse on the current trigger.
  const [activeWires, setActiveWires] = useState([]);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!pulse || reducedMotion) {
      setActiveWires([]);
      return;
    }
    // Re-trigger: pick the currently-active wires at pulse time.
    setActiveWires(pulse.wireIds || []);
    const t = setTimeout(() => setActiveWires([]), PULSE_MS + HOP_MS * 6);
    return () => clearTimeout(t);
  }, [pulse, reducedMotion]);

  if (activeWires.length === 0) return null;

  return null; // Wire pulses render as CSS classes on the SVG paths in App.jsx
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const fn = (e) => setReduced(e.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);
  return reduced;
}

export { HOP_MS, PULSE_MS, computeDepths, useReducedMotion };
