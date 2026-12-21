// ============================================================
// LogicLab 3D — per-wire signal levels
// Pure helper: reads the simulator's settled values and returns a map
// { wireId: 0 | 1 }. Multi-output cells (HA / FA) expose their carry on
// port 1, which is evaluated from the cell's own input wires.
// ============================================================
import { GATE_DEFS, evalGatePort } from '../simulator.js';

export function computeWireSignals(nodes, wires, values) {
  const byId = {};
  for (let i = 0; i < nodes.length; i++) byId[nodes[i].id] = nodes[i];

  const memo = {};
  function wireValue(w) {
    if (memo[w.id] !== undefined) return memo[w.id];
    memo[w.id] = 0; // cycle guard
    const src = byId[w.from];
    if (!src) return 0;
    const def = GATE_DEFS[src.type];
    let v;
    if (def && def.outputs > 1 && w.fromPort === 1) {
      const ins = [];
      for (let p = 0; p < def.inputs; p++) {
        let acc = 0;
        for (let e = 0; e < wires.length; e++) {
          const w2 = wires[e];
          if (w2.to === src.id && w2.toPort === p && wireValue(w2) === 1) { acc = 1; break; }
        }
        ins.push(acc);
      }
      v = evalGatePort(src.type, ins, 1);
    } else {
      v = values[src.id] ? 1 : 0;
    }
    memo[w.id] = v;
    return v;
  }

  const out = {};
  for (let i = 0; i < wires.length; i++) out[wires[i].id] = wireValue(wires[i]);
  return out;
}
