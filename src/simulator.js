// ============================================================
// LogicLab Simulation Engine
// - Kahn's algorithm topological sort for gate ordering
// - Fixpoint iteration so feedback circuits (SR latch) settle
// - Truth table generation + n-ary gate evaluation
// - Latches, flip-flops, and sequential state
// ============================================================

// n-ary gate definitions: { inputs: number, outputs: number, label: string }
// Input count is the arity of the gate (2 for binary, >2 for n-ary)
export const GATE_DEFS = {
  AND:    { inputs: 2, outputs: 1, label: 'AND' },
  OR:     { inputs: 2, outputs: 1, label: 'OR' },
  NOT:    { inputs: 1, outputs: 1, label: 'NOT' },
  NAND:   { inputs: 2, outputs: 1, label: 'NAND' },
  NOR:    { inputs: 2, outputs: 1, label: 'NOR' },
  XOR:    { inputs: 2, outputs: 1, label: 'XOR' },
  XNOR:   { inputs: 2, outputs: 1, label: 'XNOR' },
  BUFFER: { inputs: 1, outputs: 1, label: 'BUF' },
  INPUT:  { inputs: 0, outputs: 1, label: 'INPUT' },
  OUTPUT: { inputs: 0, outputs: 0, label: 'OUTPUT' },
};

// Extended n-ary gates: AND/OR with arbitrary input count
// (kept separate so UI can expose a slider or fixed arity)
export const NARY_GATE_DEFS = {
  AND:    { inputs: 2, outputs: 1, label: 'AND' },
  OR:     { inputs: 2, outputs: 1, label: 'OR' },
  NAND:   { inputs: 2, outputs: 1, label: 'NAND' },
  NOR:    { inputs: 2, outputs: 1, label: 'NOR' },
  XOR:    { inputs: 2, outputs: 1, label: 'XOR' },
  XNOR:   { inputs: 2, outputs: 1, label: 'XNOR' },
};

// ------------------------------------------------------------
// evalGate — evaluate a gate type with n input values.
// ------------------------------------------------------------
export function evalGate(type, vals) {
  // Ensure we have exactly the right number of values
  while (vals.length < GATE_DEFS[type].inputs) vals.push(0);
  const n = vals.length;

  switch (type) {
    case 'AND':
      return n > 0 ? vals.reduce((a, b) => a && b, 1) : 1;
    case 'OR':
      return n > 0 ? vals.reduce((a, b) => a || b, 0) : 0;
    case 'NOT':
      return vals[0] === 1 ? 0 : 1;
    case 'NAND':
      return n > 0 ? (vals.every(v => v === 1) ? 0 : 1) : 1;
    case 'NOR':
      return n > 0 ? (vals.some(v => v === 1) ? 0 : 1) : 1;
    case 'XOR':
      // n-ary XOR = parity of inputs (odd number of 1s → 1)
      return n > 0 ? vals.reduce((a, b) => a ^ b, 0) : 0;
    case 'XNOR':
      // n-ary XNOR = equality of all inputs (even number of 1s when all same → 1)
      return n > 0 ? (vals.every(v => v === vals[0]) ? 1 : 0) : 1;
    case 'BUFFER':
      return vals[0] === 1 ? 1 : 0;
    case 'OUTPUT':
      return vals[0] === 1 ? 1 : 0;  // LED: passes signal through
    case 'INPUT':
      return 0;  // should not happen in evalGate path
    default:
      return 0;
  }
}

// ------------------------------------------------------------
// topoSort — Kahn's algorithm. Returns null when the graph has a cycle.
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
// simulate — full circuit evaluation.
// Handles acyclic circuits via topo sort, and cyclic (feedback) circuits
// via fixpoint iteration. Returns { values, cyclic, unstable }.
// ------------------------------------------------------------
export function simulate(nodes, edgesOrWires, maxPasses = 100) {
  const edges = edgesOrWires || [];
  const byId = {};
  nodes.forEach(n => { byId[n.id] = n; });

  // Seed values: INPUT nodes use their state; others use prevValue if set, else 0.
  const values = {};
  nodes.forEach(n => {
    if (n.type === 'INPUT') {
      values[n.id] = n.state ? 1 : 0;
    } else if (n.prevValue !== undefined) {
      values[n.id] = n.prevValue;
    } else {
      values[n.id] = 0;
    }
  });

  // Topological order, or insertion order when cyclic.
  const topo = topoSort(nodes, edges);
  const order = topo !== null ? topo : nodes.map(n => n.id);
  const cyclic = topo === null;

  let stable = false;
  let pass = 0;
  let unstable = false;

  // Fixpoint iteration for feedback circuits (SR latch, JK latch, etc.)
  while (!stable && pass < maxPasses) {
    pass += 1;
    stable = true;

    for (let i = 0; i < order.length; i++) {
      const node = byId[order[i]];
      if (!node || node.type === 'INPUT') continue;
      const def = GATE_DEFS[node.type];
      if (!def) continue;

      // Read live input values from edges (upstream already re-evaluated this pass)
      const ins = [];
      for (let p = 0; p < def.inputs; p++) {
        let v = 0;
        for (let e = 0; e < edges.length; e++) {
          const edge = edges[e];
          if (edge.to === node.id && edge.toPort === p) {
            const src = values[edge.from];
            if (src === 1) { v = 1; break; }
            // wired-OR: if multiple drivers, 1 wins (already handled by break)
          }
        }
        ins.push(v);
      }
      const out = evalGate(node.type, ins);
      if (out !== values[node.id]) {
        values[node.id] = out;
        stable = false;
      }
    }

    // If after maxPasses we still haven't stabilized, report unstable
    if (pass >= maxPasses) {
      unstable = true;
      break;
    }

    if (stable) break;
  }

  // If we exited the loop without stable=true within maxPasses, mark unstable
  if (pass >= maxPasses && !stable) {
    unstable = true;
  }

  return { values, cyclic: cyclic && !stable, unstable };
}

// Persist settled values back onto nodes (for latch hold-state seeding).
// Pure on the caller's data: returns a fresh node list.
export function withPersistedValues(nodes, values) {
  return nodes.map(n => ({ ...n, prevValue: values[n.id] ? 1 : 0 }));
}

// ------------------------------------------------------------
// createState — create initial state object for a circuit.
// The returned state carries prevValue on each node so that sequential
// elements (latches, flip-flops) remember their state between ticks.
// ------------------------------------------------------------
export function createState(circuit) {
  // Run a first simulation to seed prevValues, then return a copy of the
  // circuit nodes with prevValue set from the settled values.
  // If the circuit is unstable we still return what we have; the caller
  // can check the unstable flag.
  const firstRun = simulate(circuit.nodes, circuit.edges, 100);
  return withPersistedValues(circuit.nodes, firstRun.values);
}

// ------------------------------------------------------------
// step — advance a circuit by one simulation tick.
// Applies input states, runs the evaluator to fixpoint, and returns
// { outputs, nextState, unstable } so the UI/driver can capture the
// new outputs and the state for the next tick.
// ------------------------------------------------------------
export function step(circuit, inputs, state) {
  // Apply input states for this tick
  const nodes = circuit.nodes.map(n => {
    if (n.type === 'INPUT') {
      return { ...n, state: inputs[n.label] !== undefined ? inputs[n.label] : n.state };
    }
    return { ...n };
  });

  // If we have a state object with prevValues, seed them
  const values = {};
  nodes.forEach(n => {
    if (n.type === 'INPUT') {
      values[n.id] = n.state ? 1 : 0;
    } else if (state && state[n.id] !== undefined) {
      values[n.id] = state[n.id];
    } else {
      values[n.id] = 0;
    }
  });

  // Run one fixpoint evaluation
  const result = simulate(nodes, circuit.edges, 100);
  const valuesOut = result.values;

  // Collect output values
  const outputs = {};
  circuit.nodes.filter(n => n.type === 'OUTPUT').forEach(o => {
    outputs[o.label] = valuesOut[o.id] ? 1 : 0;
  });

  // Build next state for the caller
  const nextState = withPersistedValues(nodes, valuesOut);

  return { outputs, nextState, unstable: result.unstable };
}

// ------------------------------------------------------------
// generateTruthTable — truth table for the whole circuit.
// Handles up to 4 inputs (16 rows); returns overflow flag beyond.
// Never mutates the caller's nodes — works on copies.
// ------------------------------------------------------------
export function generateTruthTable(nodes, edges) {
  const empty = { inputs: [], outputs: [], rows: [], expressions: [], overflow: false };
  const liveInputs = nodes.filter(n => n.type === 'INPUT');
  const liveOutputs = nodes.filter(n => n.type === 'OUTPUT');
  if (liveInputs.length === 0 || liveOutputs.length === 0) return empty;
  if (liveInputs.length > 4) {
    return { inputs: [], outputs: [], rows: [], expressions: [], overflow: true };
  }

  // Stable ordering (top-to-bottom, then left-to-right)
  const sorted = list => list.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const inputs = sorted(liveInputs).map(n => ({ ...n }));
  const outputs = sorted(liveOutputs).map(n => ({ ...n }));
  const others = nodes
    .filter(n => n.type !== 'INPUT' && n.type !== 'OUTPUT')
    .map(n => ({ ...n }));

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

  return { inputs, outputs, rows, expressions, overflow: false };
}

// ------------------------------------------------------------
// Quine-McCluskey prime implicants + greedy exact cover.
// Produces a minimal Sum-of-Products for up to 4 variables.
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
// n-ary truth table generator — generates truth tables for gates with
// arbitrary arity (used by tests and UI preset generators).
// ------------------------------------------------------------
export function generateNaryTruthTable(gateType, arity) {
  const def = GATE_DEFS[gateType];
  if (!def) return null;
  if (def.inputs !== arity) {
    // redef temporarily just to get the right arity
    def.inputs = arity;
  }

  const rows = [];
  const combos = 1 << arity;
  for (let m = 0; m < combos; m++) {
    const vals = [];
    for (let i = 0; i < arity; i++) {
      vals.push((m >> (arity - 1 - i)) & 1);
    }
    const out = evalGate(gateType, vals);
    rows.push({ inputs: vals.map(v => v === 1), output: out === 1 });
  }
  return { gateType, arity, rows };
}
