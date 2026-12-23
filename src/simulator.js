// ============================================================
// LogicLab Simulation Engine
// - Kahn's algorithm topological sort for gate ordering
// - Fixpoint iteration so feedback circuits (SR latch) settle
// - Truth table generation + Quine-McCluskey minimal SOP
// ============================================================

// ============================================================
// Gate catalogue.
// Covers the 阎石《数字电子技术基础》syllabus component set:
// basic gates, 3/4-input variants, tri-state / open-collector outputs,
// Schmitt trigger, transmission gate, parity gate and half/full-adder cells.
//
// Conventions / assumptions (standard university conventions):
// - Signals are 2-valued (0/1). High impedance (Hi-Z) of a disabled
//   tri-state or open-collector output is modelled as logic 0 here, because
//   the engine only carries 0/1. A wire driven by several open-collector
//   outputs therefore behaves as wired-AND only for the 0 state; presets do
//   not rely on wired-AND.
// - Transmission gate: conducts when EN = 1 (output = A), open when EN = 0
//   (output = 0). The complementary control input is derived internally.
// - Schmitt trigger: shown with its hysteresis symbol; logically a buffer.
// - EN pins are active-high unless the label says otherwise.
// ============================================================
export const GATE_DEFS = {
  AND:     { inputs: 2, outputs: 1, label: 'AND' },
  OR:      { inputs: 2, outputs: 1, label: 'OR' },
  NOT:     { inputs: 1, outputs: 1, label: 'NOT' },
  NAND:    { inputs: 2, outputs: 1, label: 'NAND' },
  NOR:     { inputs: 2, outputs: 1, label: 'NOR' },
  XOR:     { inputs: 2, outputs: 1, label: 'XOR' },
  XNOR:    { inputs: 2, outputs: 1, label: 'XNOR' },
  BUFFER:  { inputs: 1, outputs: 1, label: 'BUF' },
  AND3:    { inputs: 3, outputs: 1, label: 'AND3' },
  AND4:    { inputs: 4, outputs: 1, label: 'AND4' },
  OR3:     { inputs: 3, outputs: 1, label: 'OR3' },
  OR4:     { inputs: 4, outputs: 1, label: 'OR4' },
  NAND3:   { inputs: 3, outputs: 1, label: 'NAND3' },
  NOR3:    { inputs: 3, outputs: 1, label: 'NOR3' },
  XOR3:    { inputs: 3, outputs: 1, label: 'XOR3' },
  PARITY:  { inputs: 4, outputs: 1, label: 'PAR' },      // 4-input XOR / even-parity generator
  TRI:     { inputs: 2, outputs: 1, label: 'TRI' },       // tri-state buffer: A, EN
  OC:      { inputs: 2, outputs: 1, label: 'OC' },        // open-collector inverter: A, EN
  SCHMITT: { inputs: 1, outputs: 1, label: 'SCH' },       // Schmitt trigger (hysteresis buffer)
  TG:      { inputs: 2, outputs: 1, label: 'TG' },        // transmission gate: A, EN
  HA:      { inputs: 2, outputs: 2, label: 'HA' },        // half-adder cell: out0 = Sum, out1 = Carry
  FA:      { inputs: 3, outputs: 2, label: 'FA' },        // full-adder cell: out0 = Sum, out1 = Carry
  INPUT:   { inputs: 0, outputs: 1, label: 'INPUT' },
  OUTPUT:  { inputs: 1, outputs: 0, label: 'OUTPUT' },
  // Sources (no inputs, one output). Their level is driven by the node's
  // `state` field instead of by upstream wires:
  //   PULSE  — square-wave clock; the sandbox toggles `state` at `hz` Hz
  //            (period = 1/hz, 50% duty). `running: false` freezes the level.
  //   CONST1 / CONST0 — fixed logic 1 / logic 0 (state is ignored).
  PULSE:   { inputs: 0, outputs: 1, label: 'PULSE' },
  CONST1:  { inputs: 0, outputs: 1, label: '1' },
  CONST0:  { inputs: 0, outputs: 1, label: '0' },
};

export const TWO_INPUT_GATES = ['AND', 'OR', 'NAND', 'NOR', 'XOR', 'XNOR'];

// Types that drive their own value instead of computing it from inputs.
export function isSourceType(type) {
  return type === 'INPUT' || type === 'PULSE' || type === 'CONST1' || type === 'CONST0';
}

// Logic level a source drives: INPUT / PULSE follow their `state`,
// constants are fixed.
export function sourceLevel(n) {
  if (n.type === 'CONST1') return 1;
  if (n.type === 'CONST0') return 0;
  return n.state ? 1 : 0;
}

export function evalGate(type, vals) {
  const a = vals[0] || 0;
  const b = vals.length > 1 ? (vals[1] || 0) : 0;
  const c = vals.length > 2 ? (vals[2] || 0) : 0;
  const d = vals.length > 3 ? (vals[3] || 0) : 0;
  switch (type) {
    case 'AND':    return (a === 1 && b === 1) ? 1 : 0;
    case 'OR':     return (a === 1 || b === 1) ? 1 : 0;
    case 'NOT':    return a === 1 ? 0 : 1;
    case 'NAND':   return (a === 1 && b === 1) ? 0 : 1;
    case 'NOR':    return (a === 1 || b === 1) ? 0 : 1;
    case 'XOR':    return (a ^ b);
    case 'XNOR':   return (a === b) ? 1 : 0;
    case 'BUFFER': return a === 1 ? 1 : 0;
    case 'AND3':   return (a === 1 && b === 1 && c === 1) ? 1 : 0;
    case 'AND4':   return (a === 1 && b === 1 && c === 1 && d === 1) ? 1 : 0;
    case 'OR3':    return (a === 1 || b === 1 || c === 1) ? 1 : 0;
    case 'OR4':    return (a === 1 || b === 1 || c === 1 || d === 1) ? 1 : 0;
    case 'NAND3':  return (a === 1 && b === 1 && c === 1) ? 0 : 1;
    case 'NOR3':   return (a === 1 || b === 1 || c === 1) ? 0 : 1;
    case 'XOR3':   return (a ^ b ^ c);
    case 'PARITY': return (a ^ b ^ c ^ d);                 // even-parity output
    case 'TRI':    return b === 1 ? (a === 1 ? 1 : 0) : 0;  // disabled -> Hi-Z shown as 0
    case 'OC':     return b === 1 ? (a === 1 ? 0 : 1) : 0;  // open-collector inverter
    case 'SCHMITT': return a === 1 ? 1 : 0;
    case 'TG':     return b === 1 ? (a === 1 ? 1 : 0) : 0;  // pass gate
    case 'HA':     return (a ^ b);                          // out0 = Sum (out1 read via evalGateMulti)
    case 'FA':     return (a ^ b ^ c);                      // out0 = Sum
    case 'OUTPUT': return a === 1 ? 1 : 0;  // LED: passes signal through
    case 'INPUT':  return a === 1 ? 1 : 0;
    case 'PULSE':  return a === 1 ? 1 : 0;  // level comes from node.state (see simulate)
    case 'CONST1': return 1;
    case 'CONST0': return 0;
    default:       return 0;
  }
}

// Second output of multi-output cells (half/full-adder carry).
export function evalGatePort(type, vals, port) {
  if (port === 0) return evalGate(type, vals);
  const a = vals[0] || 0;
  const b = vals.length > 1 ? (vals[1] || 0) : 0;
  const c = vals.length > 2 ? (vals[2] || 0) : 0;
  if (type === 'HA') return (a === 1 && b === 1) ? 1 : 0;
  if (type === 'FA') {
    const ab = (a === 1 && b === 1) ? 1 : 0;
    const cinab = (c === 1 && ((a ^ b) === 1)) ? 1 : 0;
    return (ab === 1 || cinab === 1) ? 1 : 0;
  }
  return 0;
}

// ------------------------------------------------------------
// Kahn's algorithm — returns topologically ordered node ids.
// Returns null when the graph contains a cycle.
// ------------------------------------------------------------
export function topoSort(nodes, edges) {
  const indeg = {};
  const adj = {};
  nodes.forEach(n => { indeg[n.id] = 0; adj[n.id] = []; });
  edges.forEach(e => {
    if (indeg[e.to] === undefined || indeg[e.from] === undefined) return;
    adj[e.from].push(e.to);
    indeg[e.to] += 1;
  });
  const queue = [];
  nodes.forEach(n => { if (indeg[n.id] === 0) queue.push(n.id); });
  const order = [];
  while (queue.length > 0) {
    const id = queue.shift();
    order.push(id);
    const outs = adj[id];
    for (let i = 0; i < outs.length; i++) {
      indeg[outs[i]] -= 1;
      if (indeg[outs[i]] === 0) queue.push(outs[i]);
    }
  }
  return order.length === nodes.length ? order : null;
}

// ------------------------------------------------------------
// Full circuit evaluation.
// 1. Kahn's algorithm orders the gates (single clean pass when acyclic).
// 2. If feedback created a cycle, we iterate to a fixpoint (max 32
//    passes) so latches settle instead of crashing.
// Returns { values: {nodeId: 0|1}, cyclic: bool }
// ------------------------------------------------------------
export function simulate(nodes, edges) {
  const byId = {};
  nodes.forEach(n => { byId[n.id] = n; });

  const values = {};
  nodes.forEach(n => {
    // Sources (INPUT switch, PULSE clock, CONST1 / CONST0) are seeded from
    // their own level. For cyclic (feedback) circuits, gates are seeded with
    // their last known value so the fixpoint settles on the *held* latch
    // state rather than resetting to 0 on every re-simulation.
    if (isSourceType(n.type)) {
      values[n.id] = sourceLevel(n);
    } else if (n.prevValue !== undefined) {
      values[n.id] = n.prevValue;
    } else {
      values[n.id] = 0;
    }
  });

  // Topological order, or plain insertion order when cyclic.
  const topo = topoSort(nodes, edges);
  const order = topo !== null ? topo : nodes.map(n => n.id);
  const cyclic = topo === null;

  const MAX_PASSES = cyclic ? 32 : 2;
  let stable = false;
  let pass = 0;
  const insByNode = {}; // last evaluated input vector per node (for multi-output cells)
  while (!stable && pass < MAX_PASSES) {
    pass += 1;
    stable = true;

    for (let i = 0; i < order.length; i++) {
      const node = byId[order[i]];
      if (!node) continue;
      const def = GATE_DEFS[node.type];
      // Sources have no inputs: their values were seeded above and never
      // change during fixpoint iteration.
      if (!def || def.inputs === 0) continue;
      const ins = [];
      for (let p = 0; p < def.inputs; p++) {
        // Read LIVE values: in topo order, upstream gates were already
        // re-evaluated this pass, so each level sees fresh inputs.
        // (Multiple drivers into one port behave as wired-OR — 1 wins.)
        let v = 0;
        for (let e = 0; e < edges.length; e++) {
          const edge = edges[e];
          if (edge.to === node.id && edge.toPort === p) {
            const srcDef = GATE_DEFS[byId[edge.from] ? byId[edge.from].type : ''];
            let src = values[edge.from];
            // Multi-output cells (HA / FA): port 0 is the node value, port 1 is
            // the carry computed from the source cell's own inputs.
            if (srcDef && srcDef.outputs > 1 && edge.fromPort === 1) {
              src = evalGatePort(byId[edge.from].type, insByNode[edge.from] || [], 1);
            }
            if (src === 1) { v = 1; break; }
          }
        }
        ins.push(v);
      }
      insByNode[node.id] = ins;
      const out = evalGate(node.type, ins);
      if (out !== values[node.id]) {
        values[node.id] = out;
        stable = false;
      }
    }
  }

  return { values, cyclic: cyclic && !stable };
}

// Persist settled values back onto nodes (for latch hold-state seeding).
// Pure on the caller's data: returns a fresh node list.
export function withPersistedValues(nodes, values) {
  return nodes.map(n => ({ ...n, prevValue: values[n.id] ? 1 : 0 }));
}

// ------------------------------------------------------------
// Quine-McCluskey prime implicants + greedy exact cover.
// Produces a minimal Sum-of-Products (works for up to 8 variables; the
// bit-masked implicants and exact cover are variable-count agnostic).
// imp = { mask: don't-care bit positions, bits: fixed bit values }
// ------------------------------------------------------------
function qmPrimeImplicants(n, minterms) {
  let current = minterms.map(m => ({ mask: 0, bits: m }));
  const primes = [];
  const seen = new Set();
  while (current.length > 0) {
    const merged = new Array(current.length).fill(false);
    const next = [];
    const nextKeys = new Set();
    for (let i = 0; i < current.length; i++) {
      for (let j = i + 1; j < current.length; j++) {
        const a = current[i];
        const b = current[j];
        if (a.mask !== b.mask) continue;
        const diff = a.bits ^ b.bits;
        // Exactly one bit differs -> merge into a wider implicant
        if (diff !== 0 && (diff & (diff - 1)) === 0) {
          merged[i] = true;
          merged[j] = true;
          const newMask = a.mask | diff;
          const newBits = a.bits & ~diff;
          const key = newMask + ':' + newBits;
          if (!nextKeys.has(key)) {
            nextKeys.add(key);
            next.push({ mask: newMask, bits: newBits });
          }
        }
      }
    }
    for (let i = 0; i < current.length; i++) {
      if (!merged[i]) {
        const key = current[i].mask + ':' + current[i].bits;
        if (!seen.has(key)) {
          seen.add(key);
          primes.push(current[i]);
        }
      }
    }
    current = next;
  }
  return primes;
}

function implicantCovers(imp, m) {
  return (m & ~imp.mask) === (imp.bits & ~imp.mask);
}

// Structured minimal SOP: terms is an array of literals per product term.
// Each literal = { v: varName, neg: bool }
export function minimizeSOP(varNames, minterms, n) {
  if (minterms.length === 0) return { terms: [], constant: 0 };
  const full = 1 << n;
  if (minterms.length === full) return { terms: [], constant: 1 };

  const primes = qmPrimeImplicants(n, minterms);
  const uncovered = new Set(minterms);
  const chosen = [];
  while (uncovered.size > 0) {
    let best = null;
    let bestCover = [];
    for (let i = 0; i < primes.length; i++) {
      const cov = [];
      uncovered.forEach(m => { if (implicantCovers(primes[i], m)) cov.push(m); });
      if (cov.length > bestCover.length) {
        best = primes[i];
        bestCover = cov;
      }
    }
    if (best === null) break; // safety: should not happen
    chosen.push(best);
    for (let i = 0; i < bestCover.length; i++) uncovered.delete(bestCover[i]);
  }

  const terms = chosen.map(imp => {
    const lits = [];
    for (let i = 0; i < n; i++) {
      const bitPos = n - 1 - i;
      if (imp.mask & (1 << bitPos)) continue; // don't-care position
      const bit = (imp.bits >> bitPos) & 1;
      lits.push({ v: varNames[i], neg: bit === 0 });
    }
    return lits;
  });
  return { terms, constant: 0 };
}

// ------------------------------------------------------------
// Truth table for the whole circuit.
// Never mutates the caller's nodes — works on copies.
// Up to MAX_TRUTH_INPUTS (8) inputs are tabulated exhaustively: 8 inputs
// = 256 rows. With more than 8 inputs the table is truncated: the first 8
// inputs (top-to-bottom, then left-to-right) become the table variables and
// every remaining INPUT is held at its current `state`, so the outputs are
// still meaningful ("what the circuit does right now with those inputs
// fixed"). `truncated` / `totalInputs` tell the caller to show a notice.
// `overflow` is kept for backwards compatibility and is always false for a
// produced table.
// expressions: one minimal SOP per output, as structured terms.
// ------------------------------------------------------------
export const MAX_TRUTH_INPUTS = 8;

export function generateTruthTable(nodes, edges) {
  const empty = {
    inputs: [], outputs: [], rows: [], expressions: [],
    overflow: false, truncated: false, totalInputs: 0,
  };
  const liveInputs = nodes.filter(n => n.type === 'INPUT');
  const liveOutputs = nodes.filter(n => n.type === 'OUTPUT');
  if (liveInputs.length === 0 || liveOutputs.length === 0) return empty;

  // Stable ordering (top-to-bottom, then left-to-right)
  const sorted = list => list.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const allInputs = sorted(liveInputs);
  const totalInputs = allInputs.length;
  const truncated = totalInputs > MAX_TRUTH_INPUTS;
  const variableInputs = truncated ? allInputs.slice(0, MAX_TRUTH_INPUTS) : allInputs;
  const heldInputs = truncated ? allInputs.slice(MAX_TRUTH_INPUTS) : [];
  const inputs = variableInputs.map(n => ({ ...n }));
  const outputs = sorted(liveOutputs).map(n => ({ ...n }));
  // Non-input nodes keep their state; held inputs stay at their current
  // `state` (copies carry it), so simulate() evaluates them unchanged.
  const others = nodes
    .filter(n => n.type !== 'INPUT' && n.type !== 'OUTPUT')
    .map(n => ({ ...n }))
    .concat(heldInputs.map(n => ({ ...n })));

  const simNodes = inputs.concat(others, outputs);
  const n = inputs.length;
  const varNames = inputs.map(inp => inp.label);
  const combos = 1 << n;

  const rows = [];
  for (let m = 0; m < combos; m++) {
    for (let i = 0; i < n; i++) {
      inputs[i].state = (m >> (n - 1 - i)) & 1;
    }
    const { values } = simulate(simNodes, edges);
    const inVals = [];
    const outVals = [];
    for (let i = 0; i < n; i++) inVals.push(values[inputs[i].id] ? 1 : 0);
    for (let o = 0; o < outputs.length; o++) outVals.push(values[outputs[o].id] ? 1 : 0);
    rows.push({ in: inVals, out: outVals });
  }

  const expressions = outputs.map((out, oi) => {
    const onSet = [];
    for (let m = 0; m < rows.length; m++) {
      if (rows[m].out[oi] === 1) onSet.push(m);
    }
    return {
      label: out.label,
      nodeId: out.id,
      sop: minimizeSOP(varNames, onSet, n),
    };
  });

  return { inputs, outputs, rows, expressions, overflow: false, truncated, totalInputs };
}
