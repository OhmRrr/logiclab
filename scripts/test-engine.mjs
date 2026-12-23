// LogicLab engine test — run with: node scripts/test-engine.mjs
// Covers: all presets (truth-table / sequence verification), truth-table + SOP
// generation, and the "Explain this circuit" signatures.
import {
  simulate, generateTruthTable, evalGate, evalGatePort, GATE_DEFS,
  withPersistedValues, isSourceType,
} from '../src/simulator.js';
import { addCircuit, addedMessage } from '../src/circuitOps.js';
import { exportCircuitObject, validateCircuit } from '../src/circuitIO.js';
import {
  buildHalfAdder, buildFullAdder, buildSRLatch, buildMux2, buildDecoder24,
  buildHalfSubtractor, buildFullSubtractor, buildMux4, buildDecoder38, buildDemux14,
  buildEncoder42, buildPriorityEncoder42, buildComparator2, buildParityGen4, buildRca4,
  buildGatedSRLatch, buildDLatch, buildDFlipFlop, buildJKFlipFlop, buildTFlipFlop,
} from '../src/presets.js';
import { explainCircuit } from '../src/circuitExplainer.js';

let failures = 0;

function setInputs(c, inputs) {
  c.nodes.forEach(n => { if (n.type === 'INPUT') n.state = inputs[n.label] || 0; });
}

function testPreset(name, buildFn, cases) {
  const c = buildFn();
  let allOk = true;
  for (const [inputs, expected] of cases) {
    setInputs(c, inputs);
    const { values } = simulate(c.nodes, c.wires);
    c.nodes.filter(n => n.type === 'OUTPUT').forEach(o => {
      const got = values[o.id] ? 1 : 0;
      const exp = expected[o.label] || 0;
      if (got !== exp) {
        allOk = false;
        failures++;
        console.log('  FAIL ' + name + ' ' + o.label + ' in=' + JSON.stringify(inputs) + ' got=' + got + ' exp=' + exp);
      }
    });
  }
  console.log((allOk ? 'PASS' : 'FAIL') + '  ' + name + ' (' + cases.length + ' vectors)');
  if (!allOk) failures += 1;
}

// ---- SR latch full state cycle (with prevValue persistence, like App) ----
function testSRLatch() {
  const latch = buildSRLatch();
  const qId = latch.nodes.find(n => n.label === 'Q').id;
  const qnId = latch.nodes.find(n => n.label === "Q'").id;
  const setInputs = (S, R) => latch.nodes.forEach(n => {
    if (n.type === 'INPUT') n.state = n.label === 'S' ? S : R;
  });
  const run = (label, expectQ) => {
    const { values, cyclic } = simulate(latch.nodes, latch.wires);
    const q = values[qId] ? 1 : 0;
    const qn = values[qnId] ? 1 : 0;
    const ok = q === expectQ && !cyclic && qn === (1 - q);
    console.log((ok ? 'PASS' : 'FAIL') + ' ' + label + ' -> Q=' + q + " Q'=" + qn + ' (expect Q=' + expectQ + ')');
    if (!ok) failures += 1;
    // persist like App does across renders
    latch.nodes = latch.nodes.map(n => ({ ...n, prevValue: values[n.id] ? 1 : 0 }));
  };
  setInputs(1, 0); run('Set   S=1,R=0', 1);
  setInputs(0, 0); run('Hold  S=0,R=0', 1);
  setInputs(0, 1); run('Reset S=0,R=1', 0);
  setInputs(0, 0); run('Hold  S=0,R=0', 0);
  setInputs(1, 0); run('Set   S=1,R=0', 1);
}

// ---- Sequential preset runner: steps are {in, expect, label, skip} ----
// Expect keys are output labels; `expectQ` style shorthand not used.
function testSequential(name, buildFn, steps) {
  let c = buildFn();
  let allOk = true;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    setInputs(c, step.in);
    const { values, cyclic } = simulate(c.nodes, c.wires);
    if (cyclic) { allOk = false; failures++; console.log('  FAIL ' + name + ' step ' + i + ' (' + step.label + ') did not settle'); }
    if (!step.skip) {
      for (const label in step.expect) {
        const out = c.nodes.find(n => n.type === 'OUTPUT' && n.label === label);
        const got = values[out.id] ? 1 : 0;
        if (got !== step.expect[label]) {
          allOk = false; failures++;
          console.log('  FAIL ' + name + ' step ' + i + ' (' + step.label + ') ' + label + ' got=' + got + ' exp=' + step.expect[label]);
        }
      }
      // Q' must always be the complement of Q when both exist
      const qOut = c.nodes.find(n => n.type === 'OUTPUT' && n.label === 'Q');
      const qnOut = c.nodes.find(n => n.type === 'OUTPUT' && n.label === "Q'");
      if (qOut && qnOut) {
        const q = values[qOut.id] ? 1 : 0, qn = values[qnOut.id] ? 1 : 0;
        if (q + qn !== 1) { allOk = false; failures++; console.log('  FAIL ' + name + ' step ' + i + ' Q/Q\' not complementary: ' + q + '/' + qn); }
      }
    }
    // persist settled values, exactly like App's withPersistedValues
    c.nodes = c.nodes.map(n => ({ ...n, prevValue: values[n.id] ? 1 : 0 }));
    if (!c.nodes.some(n => n.prevValue === 1)) { /* keep */ }
    c.nodes.forEach(n => { if (n.type === 'OUTPUT') n.prevValue = values[n.id] ? 1 : 0; });
  }
  console.log((allOk ? 'PASS' : 'FAIL') + '  ' + name + ' (' + steps.length + ' steps)');
  if (!allOk) failures += 1;
}

// ---- T flip-flop: first pulse establishes the state, then check toggles ----
function testTFlipFlop() {
  let c = buildTFlipFlop();
  const qId = c.nodes.find(n => n.label === 'Q').id;
  const qnId = c.nodes.find(n => n.label === "Q'").id;
  const step = (T, CLK) => {
    setInputs(c, { T, CLK });
    const { values, cyclic } = simulate(c.nodes, c.wires);
    c.nodes = c.nodes.map(n => ({ ...n, prevValue: values[n.id] ? 1 : 0 }));
    return { q: values[qId] ? 1 : 0, qn: values[qnId] ? 1 : 0, cyclic };
  };
  let ok = true;
  const check = (label, cond, detail) => {
    if (!cond) { ok = false; failures++; console.log('  FAIL T Flip-Flop ' + label + ' ' + detail); }
  };
  step(0, 0);
  const r0 = step(1, 1);            // rising edge with T=1: toggles from power-on state
  const q0 = r0.q;
  check('pulse 1 settles', !r0.cyclic && r0.qn === 1 - q0, 'Q=' + r0.q + " Q'=" + r0.qn);
  let r = step(1, 0); check('T=1,CLK=0 holds before edge', r.q === q0 && !r.cyclic, 'Q=' + r.q);
  r = step(1, 1); check('toggle 1', r.q === 1 - q0 && r.qn === q0, 'Q=' + r.q + ' exp=' + (1 - q0));
  r = step(0, 0); r = step(0, 1); check('T=0 holds', r.q === 1 - q0, 'Q=' + r.q);
  r = step(1, 0); r = step(1, 1); check('toggle 2', r.q === q0, 'Q=' + r.q + ' exp=' + q0);
  r = step(0, 0); r = step(0, 1); check('T=0 holds again', r.q === q0, 'Q=' + r.q);
  r = step(1, 0); r = step(1, 1); check('toggle 3', r.q === 1 - q0, 'Q=' + r.q + ' exp=' + (1 - q0));
  console.log((ok ? 'PASS' : 'FAIL') + '  T Flip-Flop (toggle/hold sequence)');
  if (!ok) failures += 1;
}

// ---- Truth table + SOP checks ----
function testTruthTables() {
  const fa = buildFullAdder();
  const tt = generateTruthTable(fa.nodes, fa.wires);
  const fmt = t => t.terms.map(term => term.map(l => (l.neg ? 'not ' : '') + l.v).join('*')).join(' + ');
  console.log('Full Adder rows: ' + tt.rows.length + ' (expect 8), overflow=' + tt.overflow);
  if (tt.rows.length !== 8) failures += 1;
  console.log('  Sum  = ' + fmt(tt.expressions.find(e => e.label === 'Sum').sop));
  console.log('  Cout = ' + fmt(tt.expressions.find(e => e.label === 'Cout').sop));

  const ha = buildHalfAdder();
  const t2 = generateTruthTable(ha.nodes, ha.wires);
  const s = t2.expressions.find(e => e.label === 'Sum').sop;
  const okSum = s.terms.length === 2 && s.constant === 0;
  console.log((okSum ? 'PASS' : 'FAIL') + ' Half Adder Sum SOP has 2 product terms');
  if (!okSum) failures += 1;

  // ---- 5-, 6- and 8-input circuits (truth table no longer capped at 4) ----
  // Chain of 2-input AND gates over N input switches: output = AND of all N.
  const buildAndN = (n) => {
    const nodes = [];
    const wires = [];
    for (let i = 0; i < n; i++) {
      nodes.push({ id: 'i' + i, type: 'INPUT', label: 'I' + i, x: 0, y: i * 50, state: 0 });
    }
    let prevId = 'i0';
    for (let i = 1; i < n; i++) {
      const gid = 'g' + i;
      nodes.push({ id: gid, type: 'AND', label: 'AND', x: 200 + i * 160, y: 0, state: 0 });
      wires.push({ id: 'w' + i + 'a', from: prevId, fromPort: 0, to: gid, toPort: 0 });
      wires.push({ id: 'w' + i + 'b', from: 'i' + i, fromPort: 0, to: gid, toPort: 1 });
      prevId = gid;
    }
    nodes.push({ id: 'out', type: 'OUTPUT', label: 'Y', x: 200 + n * 160, y: 0, state: 0 });
    wires.push({ id: 'wout', from: prevId, fromPort: 0, to: 'out', toPort: 0 });
    return { nodes, wires };
  };
  // Chain of XOR gates over N inputs: output = parity of all N bits.
  const buildXorN = (n) => {
    const nodes = [];
    const wires = [];
    for (let i = 0; i < n; i++) {
      nodes.push({ id: 'i' + i, type: 'INPUT', label: 'I' + i, x: 0, y: i * 50, state: 0 });
    }
    let prevId = 'i0';
    for (let i = 1; i < n; i++) {
      const gid = 'g' + i;
      nodes.push({ id: gid, type: 'XOR', label: 'XOR', x: 200 + i * 160, y: 0, state: 0 });
      wires.push({ id: 'w' + i + 'a', from: prevId, fromPort: 0, to: gid, toPort: 0 });
      wires.push({ id: 'w' + i + 'b', from: 'i' + i, fromPort: 0, to: gid, toPort: 1 });
      prevId = gid;
    }
    nodes.push({ id: 'out', type: 'OUTPUT', label: 'Y', x: 200 + n * 160, y: 0, state: 0 });
    wires.push({ id: 'wout', from: prevId, fromPort: 0, to: 'out', toPort: 0 });
    return { nodes, wires };
  };

  // 5-input AND: 32 rows, output 1 only for the all-ones row.
  const c5 = buildAndN(5);
  const tt5 = generateTruthTable(c5.nodes, c5.wires);
  let ones5 = 0;
  for (const r of tt5.rows) ones5 += r.out[0];
  const ok5 = tt5.rows.length === 32 && tt5.inputs.length === 5 && tt5.outputs.length === 1 &&
    !tt5.overflow && !tt5.truncated && tt5.totalInputs === 5 && ones5 === 1 &&
    tt5.rows[0].out[0] === 0 && tt5.rows[31].out[0] === 1 &&
    tt5.expressions[0].sop.terms.length === 1 && tt5.expressions[0].sop.terms[0].length === 5;
  console.log((ok5 ? 'PASS' : 'FAIL') + ' 5-input circuit: 32 rows, AND is 1 only at 11111');
  if (!ok5) failures += 1;

  // 6-input AND (64 rows) and the 4:1 MUX preset (6 inputs -> full table now).
  const c6 = buildAndN(6);
  const tt6 = generateTruthTable(c6.nodes, c6.wires);
  let ones6 = 0;
  for (const r of tt6.rows) ones6 += r.out[0];
  const mux6 = generateTruthTable(buildMux4().nodes, buildMux4().wires);
  const ok6 = tt6.rows.length === 64 && tt6.inputs.length === 6 && ones6 === 1 &&
    tt6.rows[63].out[0] === 1 && !tt6.truncated && tt6.totalInputs === 6 &&
    mux6.rows.length === 64 && mux6.inputs.length === 6 && mux6.outputs.length === 1 &&
    !mux6.overflow && !mux6.truncated && mux6.totalInputs === 6;
  console.log((ok6 ? 'PASS' : 'FAIL') + ' 6-input circuit: 64 rows (AND6 + 4:1 MUX table)');
  if (!ok6) failures += 1;

  // 8-input AND: 256 rows, single minterm -> one 8-literal product term.
  const t0 = Date.now();
  const c8 = buildAndN(8);
  const tt8 = generateTruthTable(c8.nodes, c8.wires);
  const ms8 = Date.now() - t0;
  let ones8 = 0;
  for (const r of tt8.rows) ones8 += r.out[0];
  const sop8 = tt8.expressions[0].sop;
  const ok8 = tt8.rows.length === 256 && tt8.inputs.length === 8 && ones8 === 1 &&
    tt8.rows[0].out[0] === 0 && tt8.rows[255].out[0] === 1 &&
    tt8.rows.every((r, m) => r.in.join('') === m.toString(2).padStart(8, '0')) &&
    sop8.terms.length === 1 && sop8.terms[0].length === 8 &&
    sop8.terms[0].every(l => l.neg === false) && !tt8.truncated && tt8.totalInputs === 8;
  console.log((ok8 ? 'PASS' : 'FAIL') + ' 8-input circuit: 256 rows, AND8 = 1 only at 11111111 (' + ms8 + ' ms)');
  if (!ok8) failures += 1;

  // 8-input parity: every one of the 256 combinations, 128-term minimal SOP.
  const t1 = Date.now();
  const cx8 = buildXorN(8);
  const ttx8 = generateTruthTable(cx8.nodes, cx8.wires);
  const msx8 = Date.now() - t1;
  let parityOk = ttx8.rows.length === 256;
  for (let m = 0; m < ttx8.rows.length && parityOk; m++) {
    const row = ttx8.rows[m];
    let ones = 0;
    for (let i = 0; i < 8; i++) ones += row.in[i];
    if (row.out[0] !== (ones % 2)) parityOk = false;
  }
  const okX8 = parityOk && ttx8.expressions[0].sop.terms.length === 128;
  console.log((okX8 ? 'PASS' : 'FAIL') + ' 8-input parity circuit: all 256 rows correct, 128-term SOP (' + msx8 + ' ms)');
  if (!okX8) failures += 1;

  // > 8 inputs: first 8 become table variables, the rest are held at their
  // current state; truncated/totalInputs drive the "Showing first 8 inputs" notice.
  const c10 = buildAndN(10);
  c10.nodes.find(n => n.id === 'i8').state = 1;
  c10.nodes.find(n => n.id === 'i9').state = 1;
  const tt10 = generateTruthTable(c10.nodes, c10.wires);
  let ones10 = 0;
  for (const r of tt10.rows) ones10 += r.out[0];
  const ok10a = tt10.rows.length === 256 && tt10.inputs.length === 8 && tt10.truncated === true &&
    tt10.totalInputs === 10 && tt10.overflow === false && ones10 === 1 && tt10.rows[255].out[0] === 1 &&
    tt10.inputs.map(i => i.label).join(',') === 'I0,I1,I2,I3,I4,I5,I6,I7';
  c10.nodes.find(n => n.id === 'i9').state = 0; // held input at 0 -> AND is always 0
  const tt10b = generateTruthTable(c10.nodes, c10.wires);
  let ones10b = 0;
  for (const r of tt10b.rows) ones10b += r.out[0];
  const ok10b = tt10b.rows.length === 256 && tt10b.truncated === true && ones10b === 0;
  console.log((ok10a && ok10b ? 'PASS' : 'FAIL') + ' >8 inputs: 10-input AND truncated to first 8, held inputs at current state');
  if (!ok10a || !ok10b) failures += 1;

  // 4-bit RCA has 9 inputs -> truncated 256-row table instead of "overflow".
  const rcaT = generateTruthTable(buildRca4().nodes, buildRca4().wires);
  const okRca = rcaT.rows.length === 256 && rcaT.inputs.length === 8 && rcaT.truncated === true &&
    rcaT.totalInputs === 9 && rcaT.overflow === false && rcaT.outputs.length > 0;
  console.log((okRca ? 'PASS' : 'FAIL') + ' 4-bit RCA (9 inputs): truncated table, totalInputs=9, 256 rows');
  if (!okRca) failures += 1;
}

// ---- Gate-level checks for the new component types ----
function testGates() {
  let ok = true;
  const check = (label, got, exp) => {
    if (got !== exp) { ok = false; failures++; console.log('  FAIL gate ' + label + ' got=' + got + ' exp=' + exp); }
  };
  check('AND3 110', evalGate('AND3', [1, 1, 0]), 0);
  check('AND3 111', evalGate('AND3', [1, 1, 1]), 1);
  check('AND4 1111', evalGate('AND4', [1, 1, 1, 1]), 1);
  check('OR3 001', evalGate('OR3', [0, 0, 1]), 1);
  check('OR4 0000', evalGate('OR4', [0, 0, 0, 0]), 0);
  check('NAND3 111', evalGate('NAND3', [1, 1, 1]), 0);
  check('NAND3 110', evalGate('NAND3', [1, 1, 0]), 1);
  check('NOR3 000', evalGate('NOR3', [0, 0, 0]), 1);
  check('NOR3 010', evalGate('NOR3', [0, 1, 0]), 0);
  check('XOR3 011', evalGate('XOR3', [0, 1, 1]), 0);
  check('XOR3 111', evalGate('XOR3', [1, 1, 1]), 1);
  check('PARITY 1110', evalGate('PARITY', [1, 1, 1, 0]), 1);
  check('PARITY 1111', evalGate('PARITY', [1, 1, 1, 1]), 0);
  check('TRI EN=1 A=1', evalGate('TRI', [1, 1]), 1);
  check('TRI EN=0 A=1 (Hi-Z shown as 0)', evalGate('TRI', [1, 0]), 0);
  check('OC EN=1 A=0', evalGate('OC', [0, 1]), 1);
  check('OC EN=1 A=1', evalGate('OC', [1, 1]), 0);
  check('OC EN=0', evalGate('OC', [0, 0]), 0);
  check('SCHMITT 1', evalGate('SCHMITT', [1]), 1);
  check('TG EN=1 A=1', evalGate('TG', [1, 1]), 1);
  check('TG EN=0 A=1', evalGate('TG', [1, 0]), 0);
  check('HA Sum 11', evalGatePort('HA', [1, 1], 0), 0);
  check('HA Carry 11', evalGatePort('HA', [1, 1], 1), 1);
  check('FA Sum 110', evalGatePort('FA', [1, 1, 0], 0), 0);
  check('FA Carry 110', evalGatePort('FA', [1, 1, 0], 1), 1);
  check('FA Carry 101', evalGatePort('FA', [1, 0, 1], 1), 1);
  check('FA Carry 111', evalGatePort('FA', [1, 1, 1], 1), 1);
  // Every palette gate type must be defined in GATE_DEFS
  const types = ['AND3', 'AND4', 'OR3', 'OR4', 'NAND3', 'NOR3', 'XOR3', 'PARITY', 'TRI', 'OC', 'SCHMITT', 'TG', 'HA', 'FA'];
  for (const t of types) if (!GATE_DEFS[t]) { ok = false; failures++; console.log('  FAIL GATE_DEFS missing ' + t); }
  console.log((ok ? 'PASS' : 'FAIL') + '  Gate catalogue (multi-input, special outputs, HA/FA cells)');
  if (!ok) failures += 1;
}

// ---- "Explain this circuit" signature checks ----
function checkExplain(label, c, expectedTitle) {
  const table = generateTruthTable(c.nodes, c.wires);
  const ex = explainCircuit(c.nodes, c.wires, table);
  const ok = ex && ex.title === expectedTitle && Array.isArray(ex.lines) && ex.lines.length > 0;
  console.log((ok ? 'PASS' : 'FAIL') + '  Explain "' + label + '" -> ' + (ex ? ex.title : '(none)') + (ok ? '' : ' (expected "' + expectedTitle + '")'));
  if (!ok) failures += 1;
}

function testExplainer() {
  checkExplain('Half Adder', buildHalfAdder(), 'Half Adder');
  checkExplain('Full Adder', buildFullAdder(), 'Full Adder');
  checkExplain('Half Subtractor', buildHalfSubtractor(), 'Half Subtractor');
  checkExplain('Full Subtractor', buildFullSubtractor(), 'Full Subtractor');
  checkExplain('2:1 MUX', buildMux2(), '2:1 Multiplexer (MUX)');
  checkExplain('4:1 MUX', buildMux4(), '4:1 Multiplexer (MUX)');
  checkExplain('2-4 Decoder', buildDecoder24(), '2-to-4 Decoder');
  checkExplain('3-8 Decoder', buildDecoder38(), '3-to-8 Decoder');
  checkExplain('1-4 Demux', buildDemux14(), '1-to-4 Demultiplexer (DEMUX)');
  checkExplain('4-2 Encoder', buildEncoder42(), '4-to-2 Binary Encoder');
  checkExplain('Priority Encoder', buildPriorityEncoder42(), '4-to-2 Priority Encoder');
  checkExplain('2-bit Comparator', buildComparator2(), '2-bit Magnitude Comparator');
  checkExplain('4-bit Parity Gen', buildParityGen4(), '4-bit Even Parity Generator');
  checkExplain('4-bit Ripple Adder', buildRca4(), '4-bit Ripple Carry Adder');
  checkExplain('SR Latch', buildSRLatch(), 'SR Latch (NOR)');
  checkExplain('Gated SR Latch', buildGatedSRLatch(), 'Gated SR Latch');
  checkExplain('D Latch', buildDLatch(), 'Gated D Latch');
  checkExplain('D Flip-Flop', buildDFlipFlop(), 'Master-Slave D Flip-Flop');
  checkExplain('JK Flip-Flop', buildJKFlipFlop(), 'Master-Slave JK Flip-Flop');
  checkExplain('T Flip-Flop', buildTFlipFlop(), 'T Flip-Flop (Master-Slave)');

  // simple gates via the generic table matchers
  const mk = (id, type, label, x, y) => ({ id, type, label, x, y, state: 0 });
  const wiresFrom = (ids, to, toPorts) => ids.map((id, i) => ({ id: 'w' + id, from: id, fromPort: 0, to, toPort: toPorts ? toPorts[i] : i }));
  const notC = { nodes: [mk('a', 'INPUT', 'A', 0, 50), mk('g', 'NOT', 'NOT', 200, 50), mk('y', 'OUTPUT', 'Y', 400, 50)],
    wires: [{ id: 'w1', from: 'a', fromPort: 0, to: 'g', toPort: 0 }, { id: 'w2', from: 'g', fromPort: 0, to: 'y', toPort: 0 }] };
  checkExplain('NOT gate', notC, 'NOT Gate (Inverter)');
  const andC = { nodes: [mk('a', 'INPUT', 'A', 0, 0), mk('b', 'INPUT', 'B', 0, 100), mk('g', 'AND', 'AND', 200, 50), mk('y', 'OUTPUT', 'Y', 400, 50)],
    wires: [{ id: 'w1', from: 'a', fromPort: 0, to: 'g', toPort: 0 }, { id: 'w2', from: 'b', fromPort: 0, to: 'g', toPort: 1 }, { id: 'w3', from: 'g', fromPort: 0, to: 'y', toPort: 0 }] };
  checkExplain('AND gate', andC, 'AND Gate');
  const and3C = { nodes: [mk('a', 'INPUT', 'A', 0, 0), mk('b', 'INPUT', 'B', 0, 100), mk('c', 'INPUT', 'C', 0, 200), mk('g', 'AND3', 'AND3', 200, 100), mk('y', 'OUTPUT', 'Y', 400, 100)],
    wires: [...wiresFrom(['a', 'b', 'c'], 'g'), { id: 'wo', from: 'g', fromPort: 0, to: 'y', toPort: 0 }] };
  checkExplain('AND3 gate', and3C, '3-input AND Gate');
  const xnorC = { nodes: [mk('a', 'INPUT', 'A', 0, 0), mk('b', 'INPUT', 'B', 0, 100), mk('g', 'XNOR', 'XNOR', 200, 50), mk('y', 'OUTPUT', 'Y', 400, 50)],
    wires: [{ id: 'w1', from: 'a', fromPort: 0, to: 'g', toPort: 0 }, { id: 'w2', from: 'b', fromPort: 0, to: 'g', toPort: 1 }, { id: 'w3', from: 'g', fromPort: 0, to: 'y', toPort: 0 }] };
  checkExplain('XNOR gate', xnorC, 'XNOR Gate');

  // generic fallback: 3 inputs, 2 outputs (A xor B, A and B) is not an adder or subtractor
  const genC = {
    nodes: [mk('a', 'INPUT', 'A', 0, 0), mk('b', 'INPUT', 'B', 0, 100), mk('c', 'INPUT', 'C', 0, 200),
      mk('x', 'XOR', 'XOR', 200, 50), mk('n', 'AND', 'AND', 200, 200),
      mk('y', 'OUTPUT', 'Y', 400, 50), mk('z', 'OUTPUT', 'Z', 400, 200)],
    wires: [{ id: 'w1', from: 'a', fromPort: 0, to: 'x', toPort: 0 }, { id: 'w2', from: 'b', fromPort: 0, to: 'x', toPort: 1 },
      { id: 'w3', from: 'a', fromPort: 0, to: 'n', toPort: 0 }, { id: 'w4', from: 'b', fromPort: 0, to: 'n', toPort: 1 },
      { id: 'w5', from: 'x', fromPort: 0, to: 'y', toPort: 0 }, { id: 'w6', from: 'n', fromPort: 0, to: 'z', toPort: 0 }],
  };
  checkExplain('generic combinational circuit', genC, 'Combinational circuit');

  // empty canvas fallback
  const empty = explainCircuit([], [], generateTruthTable([], []));
  const emptyOk = empty && empty.title === 'Combinational circuit' && empty.lines.some(l => /empty/i.test(l));
  console.log((emptyOk ? 'PASS' : 'FAIL') + '  Explain empty canvas -> generic fallback');
  if (!emptyOk) failures += 1;
}

// ============================================================
// Preset verification
// ============================================================

testPreset('Half Adder', buildHalfAdder, [
  [{ A: 0, B: 0 }, { Sum: 0, Carry: 0 }], [{ A: 0, B: 1 }, { Sum: 1, Carry: 0 }],
  [{ A: 1, B: 0 }, { Sum: 1, Carry: 0 }], [{ A: 1, B: 1 }, { Sum: 0, Carry: 1 }],
]);
testPreset('Full Adder (exhaustive)', buildFullAdder, (() => {
  const cases = [];
  for (let m = 0; m < 8; m++) {
    const A = (m >> 2) & 1, B = (m >> 1) & 1, Cin = m & 1;
    cases.push([{ A, B, Cin }, { Sum: A ^ B ^ Cin, Cout: (A && B) || (Cin && (A ^ B)) ? 1 : 0 }]);
  }
  return cases;
})());
testPreset('Half Subtractor (exhaustive)', buildHalfSubtractor, [
  [{ A: 0, B: 0 }, { D: 0, Bout: 0 }], [{ A: 0, B: 1 }, { D: 1, Bout: 1 }],
  [{ A: 1, B: 0 }, { D: 1, Bout: 0 }], [{ A: 1, B: 1 }, { D: 0, Bout: 0 }],
]);
testPreset('Full Subtractor (exhaustive)', buildFullSubtractor, (() => {
  const cases = [];
  for (let m = 0; m < 8; m++) {
    const A = (m >> 2) & 1, B = (m >> 1) & 1, Bin = m & 1;
    cases.push([{ A, B, Bin }, { D: A ^ B ^ Bin, Bout: (B && Bin) || (!A && (B || Bin)) ? 1 : 0 }]);
  }
  return cases;
})());
testPreset('2:1 MUX (exhaustive)', buildMux2, (() => {
  const cases = [];
  for (let m = 0; m < 8; m++) {
    const A = (m >> 2) & 1, B = (m >> 1) & 1, S = m & 1;
    cases.push([{ A, B, S }, { Out: S ? B : A }]);
  }
  return cases;
})());
testPreset('4:1 MUX (64 vectors: 4 selects x 16 data patterns)', buildMux4, (() => {
  const cases = [];
  for (let s = 0; s < 4; s++) {
    const S1 = (s >> 1) & 1, S0 = s & 1;
    for (let d = 0; d < 16; d++) {
      const D = [(d >> 3) & 1, (d >> 2) & 1, (d >> 1) & 1, d & 1];
      cases.push([{ D0: D[0], D1: D[1], D2: D[2], D3: D[3], S1, S0 }, { Out: D[s] }]);
    }
  }
  return cases;
})());
testPreset('2-4 Decoder (exhaustive)', buildDecoder24, [
  [{ A1: 0, A0: 0 }, { Y0: 1, Y1: 0, Y2: 0, Y3: 0 }], [{ A1: 0, A0: 1 }, { Y0: 0, Y1: 1, Y2: 0, Y3: 0 }],
  [{ A1: 1, A0: 0 }, { Y0: 0, Y1: 0, Y2: 1, Y3: 0 }], [{ A1: 1, A0: 1 }, { Y0: 0, Y1: 0, Y2: 0, Y3: 1 }],
]);
testPreset('3-8 Decoder (exhaustive)', buildDecoder38, (() => {
  const cases = [];
  for (let m = 0; m < 8; m++) {
    const exp = {};
    for (let o = 0; o < 8; o++) exp['Y' + o] = o === m ? 1 : 0;
    cases.push([{ A2: (m >> 2) & 1, A1: (m >> 1) & 1, A0: m & 1 }, exp]);
  }
  return cases;
})());
testPreset('1-4 Demux (exhaustive)', buildDemux14, (() => {
  const cases = [];
  for (let a = 0; a < 4; a++) {
    for (let din = 0; din < 2; din++) {
      const exp = {};
      for (let o = 0; o < 4; o++) exp['Y' + o] = (o === a && din === 1) ? 1 : 0;
      cases.push([{ Din: din, A1: (a >> 1) & 1, A0: a & 1 }, exp]);
    }
  }
  return cases;
})());
testPreset('4-2 Encoder (one-hot vectors)', buildEncoder42, [
  [{ D0: 0, D1: 0, D2: 0, D3: 0 }, { Y1: 0, Y0: 0 }],
  [{ D0: 1, D1: 0, D2: 0, D3: 0 }, { Y1: 0, Y0: 0 }],
  [{ D0: 0, D1: 1, D2: 0, D3: 0 }, { Y1: 0, Y0: 1 }],
  [{ D0: 0, D1: 0, D2: 1, D3: 0 }, { Y1: 1, Y0: 0 }],
  [{ D0: 0, D1: 0, D2: 0, D3: 1 }, { Y1: 1, Y0: 1 }],
]);
testPreset('4-2 Priority Encoder (exhaustive)', buildPriorityEncoder42, (() => {
  const cases = [];
  for (let m = 0; m < 16; m++) {
    const I = [(m >> 0) & 1, (m >> 1) & 1, (m >> 2) & 1, (m >> 3) & 1];
    let top = -1;
    for (let k = 3; k >= 0; k--) if (I[k]) { top = k; break; }
    cases.push([{ I0: I[0], I1: I[1], I2: I[2], I3: I[3] },
      { A1: top >= 0 ? (top >> 1) & 1 : 0, A0: top >= 0 ? top & 1 : 0, V: top >= 0 ? 1 : 0 }]);
  }
  return cases;
})());
testPreset('2-bit Comparator (exhaustive)', buildComparator2, (() => {
  const cases = [];
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 4; b++) {
      cases.push([{ A1: (a >> 1) & 1, A0: a & 1, B1: (b >> 1) & 1, B0: b & 1 },
        { GT: a > b ? 1 : 0, EQ: a === b ? 1 : 0, LT: a < b ? 1 : 0 }]);
    }
  }
  return cases;
})());
testPreset('4-bit Even Parity Generator (exhaustive)', buildParityGen4, (() => {
  const cases = [];
  for (let m = 0; m < 16; m++) {
    const A = (m >> 3) & 1, B = (m >> 2) & 1, C = (m >> 1) & 1, D = m & 1;
    cases.push([{ A, B, C, D }, { P: (A + B + C + D) % 2 }]);
  }
  return cases;
})());
testPreset('4-bit Ripple Carry Adder (20 vectors)', buildRca4, (() => {
  const vecs = [
    [0, 0, 0], [0, 0, 1], [1, 1, 0], [1, 1, 1], [3, 5, 0], [3, 5, 1], [8, 7, 0], [8, 7, 1],
    [9, 9, 0], [9, 9, 1], [15, 0, 0], [0, 15, 0], [15, 15, 0], [15, 15, 1], [15, 1, 0], [12, 4, 1],
    [7, 8, 0], [6, 6, 1], [10, 5, 0], [14, 2, 1],
  ];
  return vecs.map(([a, b, cin]) => {
    const sum = a + b + cin;
    const inp = { Cin: cin };
    for (let i = 0; i < 4; i++) { inp['A' + i] = (a >> i) & 1; inp['B' + i] = (b >> i) & 1; }
    const exp = { Cout: (sum >> 4) & 1 };
    for (let i = 0; i < 4; i++) exp['S' + i] = (sum >> i) & 1;
    return [inp, exp];
  });
})());

// ---- Sequential presets ----
testSequential('Gated SR Latch', buildGatedSRLatch, [
  { in: { S: 1, R: 0, EN: 1 }, label: 'EN=1 set', expect: { Q: 1 } },
  { in: { S: 0, R: 0, EN: 1 }, label: 'EN=1 hold', expect: { Q: 1 } },
  { in: { S: 0, R: 1, EN: 1 }, label: 'EN=1 reset', expect: { Q: 0 } },
  { in: { S: 0, R: 0, EN: 1 }, label: 'EN=1 hold', expect: { Q: 0 } },
  { in: { S: 1, R: 0, EN: 0 }, label: 'EN=0 ignores S=1 (hold)', expect: { Q: 0 } },
  { in: { S: 0, R: 0, EN: 1 }, label: 'EN=1 hold', expect: { Q: 0 } },
  { in: { S: 1, R: 0, EN: 1 }, label: 'EN=1 set', expect: { Q: 1 } },
  { in: { S: 0, R: 1, EN: 0 }, label: 'EN=0 ignores R=1 (hold)', expect: { Q: 1 } },
  { in: { S: 0, R: 0, EN: 1 }, label: 'EN=1 hold', expect: { Q: 1 } },
]);
testSequential('Gated D Latch', buildDLatch, [
  { in: { D: 1, EN: 1 }, label: 'EN=1 transparent D=1', expect: { Q: 1 } },
  { in: { D: 0, EN: 1 }, label: 'EN=1 transparent D=0', expect: { Q: 0 } },
  { in: { D: 1, EN: 1 }, label: 'EN=1 transparent D=1', expect: { Q: 1 } },
  { in: { D: 0, EN: 0 }, label: 'EN=0 holds 1', expect: { Q: 1 } },
  { in: { D: 1, EN: 0 }, label: 'EN=0 holds 1', expect: { Q: 1 } },
  { in: { D: 1, EN: 1 }, label: 'EN=1 D=1', expect: { Q: 1 } },
  { in: { D: 0, EN: 1 }, label: 'EN=1 D=0', expect: { Q: 0 } },
  { in: { D: 1, EN: 0 }, label: 'EN=0 holds 0', expect: { Q: 0 } },
]);
// Power-on state of the slave latch is arbitrary (as in real hardware), so the
// first rising edge with D=0 establishes Q=0 before the sequence is checked.
testSequential('D Flip-Flop (master-slave, rising edge)', buildDFlipFlop, [
  { in: { D: 0, CLK: 0 }, label: 'power-on state not checked', expect: {}, skip: true },
  { in: { D: 0, CLK: 1 }, label: 'rising edge captures 0', expect: { Q: 0 } },
  { in: { D: 1, CLK: 0 }, label: 'CLK=0 D=1 (master samples, slave holds)', expect: { Q: 0 } },
  { in: { D: 1, CLK: 1 }, label: 'rising edge captures 1', expect: { Q: 1 } },
  { in: { D: 0, CLK: 1 }, label: 'D changes while CLK=1: Q unchanged', expect: { Q: 1 } },
  { in: { D: 0, CLK: 0 }, label: 'falling edge: Q unchanged', expect: { Q: 1 } },
  { in: { D: 0, CLK: 1 }, label: 'rising edge captures 0', expect: { Q: 0 } },
  { in: { D: 1, CLK: 1 }, label: 'D changes while CLK=1: Q unchanged', expect: { Q: 0 } },
  { in: { D: 1, CLK: 0 }, label: 'CLK=0 D=1 (master samples)', expect: { Q: 0 } },
  { in: { D: 0, CLK: 0 }, label: 'CLK=0 D=0 overwrites master', expect: { Q: 0 } },
  { in: { D: 0, CLK: 1 }, label: 'rising edge captures 0', expect: { Q: 0 } },
  { in: { D: 1, CLK: 0 }, label: 'CLK=0 D=1', expect: { Q: 0 } },
  { in: { D: 1, CLK: 1 }, label: 'rising edge captures 1', expect: { Q: 1 } },
]);
testSequential('JK Flip-Flop (master-slave, rising edge)', buildJKFlipFlop, [
  { in: { J: 0, K: 1, CLK: 0 }, label: 'reset arm (power-on state not checked)', expect: {}, skip: true },
  { in: { J: 0, K: 1, CLK: 1 }, label: 'K=1 resets', expect: { Q: 0 } },
  { in: { J: 0, K: 0, CLK: 0 }, label: 'J=K=0 hold', expect: { Q: 0 } },
  { in: { J: 0, K: 0, CLK: 1 }, label: 'J=K=0 hold across edge', expect: { Q: 0 } },
  { in: { J: 1, K: 0, CLK: 0 }, label: 'J=1 armed, Q must not change before edge', expect: { Q: 0 } },
  { in: { J: 1, K: 0, CLK: 1 }, label: 'J=1 sets on rising edge', expect: { Q: 1 } },
  { in: { J: 0, K: 0, CLK: 0 }, label: 'J=K=0 hold', expect: { Q: 1 } },
  { in: { J: 0, K: 0, CLK: 1 }, label: 'J=K=0 hold across edge', expect: { Q: 1 } },
  { in: { J: 1, K: 1, CLK: 0 }, label: 'J=K=1 armed, Q stays 1 before edge', expect: { Q: 1 } },
  { in: { J: 1, K: 1, CLK: 1 }, label: 'J=K=1 toggles 1->0', expect: { Q: 0 } },
  { in: { J: 1, K: 1, CLK: 0 }, label: 'J=K=1 armed', expect: { Q: 0 } },
  { in: { J: 1, K: 1, CLK: 1 }, label: 'J=K=1 toggles 0->1', expect: { Q: 1 } },
  { in: { J: 1, K: 1, CLK: 0 }, label: 'J=K=1 armed', expect: { Q: 1 } },
  { in: { J: 1, K: 1, CLK: 1 }, label: 'J=K=1 toggles 1->0', expect: { Q: 0 } },
  { in: { J: 1, K: 0, CLK: 0 }, label: 'J=1 K=0 armed', expect: { Q: 0 } },
  { in: { J: 1, K: 0, CLK: 1 }, label: 'J=1 sets 0->1', expect: { Q: 1 } },
  { in: { J: 0, K: 1, CLK: 0 }, label: 'K=1 armed, Q stays 1 before edge', expect: { Q: 1 } },
  { in: { J: 0, K: 1, CLK: 1 }, label: 'K=1 resets 1->0', expect: { Q: 0 } },
]);
testTFlipFlop();

// ============================================================
// PULSE generator + constant sources
// ============================================================
function testPulse() {
  let ok = true;
  const check = (label, cond, detail) => {
    if (!cond) { ok = false; failures++; console.log('  FAIL Pulse ' + label + ' ' + (detail || '')); }
  };

  // Catalogue entries
  check('GATE_DEFS.PULSE', GATE_DEFS.PULSE && GATE_DEFS.PULSE.inputs === 0 && GATE_DEFS.PULSE.outputs === 1, '');
  check('GATE_DEFS.CONST1', GATE_DEFS.CONST1 && GATE_DEFS.CONST1.inputs === 0 && GATE_DEFS.CONST1.outputs === 1, '');
  check('GATE_DEFS.CONST0', GATE_DEFS.CONST0 && GATE_DEFS.CONST0.inputs === 0 && GATE_DEFS.CONST0.outputs === 1, '');
  check('isSourceType', isSourceType('PULSE') && isSourceType('CONST1') && isSourceType('CONST0') && !isSourceType('AND'), '');
  check('evalGate CONST1', evalGate('CONST1', []) === 1, '');
  check('evalGate CONST0', evalGate('CONST0', []) === 0, '');

  // 1. PULSE -> NOT -> LED: toggling the generator's state flips the output
  const pulse = { id: 'pulse_1', type: 'PULSE', label: 'PULSE', x: 0, y: 0, state: 0, hz: 1, running: true };
  const notGate = { id: 'g_1', type: 'NOT', label: 'NOT', x: 200, y: 0, state: 0 };
  const led = { id: 'led_1', type: 'OUTPUT', label: 'Y', x: 400, y: 0, state: 0 };
  let nodes = [pulse, notGate, led];
  const wires = [
    { id: 'w_1', from: 'pulse_1', fromPort: 0, to: 'g_1', toPort: 0 },
    { id: 'w_2', from: 'g_1', fromPort: 0, to: 'led_1', toPort: 0 },
  ];
  let v = simulate(nodes, wires).values;
  check('low half-cycle drives NOT -> 1', v.pulse_1 === 0 && v.g_1 === 1 && v.led_1 === 1, 'Y=' + v.led_1);
  nodes = nodes.map(n => (n.id === 'pulse_1' ? { ...n, state: 1 } : n)); // rising edge
  v = simulate(nodes, wires).values;
  check('high half-cycle drives NOT -> 0', v.pulse_1 === 1 && v.g_1 === 0 && v.led_1 === 0, 'Y=' + v.led_1);
  // prevValue persistence must never override the PULSE driver level
  nodes = withPersistedValues(nodes, v).map(n => (n.id === 'pulse_1' ? { ...n, state: 0 } : n));
  v = simulate(nodes, wires).values;
  check('driver state beats prevValue', v.pulse_1 === 0 && v.led_1 === 1, 'Y=' + v.led_1);

  // 2. Constant sources: CONST1 AND (NOT CONST0) -> 1, CONST0 -> AND -> 0
  const c1 = { id: 'c1', type: 'CONST1', label: '1', x: 0, y: 0, state: 0 };
  const c0 = { id: 'c0', type: 'CONST0', label: '0', x: 0, y: 100, state: 0 };
  const n0 = { id: 'n0', type: 'NOT', label: 'NOT', x: 200, y: 100, state: 0 };
  const a1 = { id: 'a1', type: 'AND', label: 'AND', x: 400, y: 50, state: 0 };
  const a2 = { id: 'a2', type: 'AND', label: 'AND', x: 400, y: 200, state: 0 };
  const y1 = { id: 'y1', type: 'OUTPUT', label: 'Y1', x: 600, y: 50, state: 0 };
  const y2 = { id: 'y2', type: 'OUTPUT', label: 'Y2', x: 600, y: 200, state: 0 };
  const constNodes = [c1, c0, n0, a1, a2, y1, y2];
  const constWires = [
    { id: 'cw1', from: 'c0', fromPort: 0, to: 'n0', toPort: 0 },
    { id: 'cw2', from: 'c1', fromPort: 0, to: 'a1', toPort: 0 },
    { id: 'cw3', from: 'n0', fromPort: 0, to: 'a1', toPort: 1 },
    { id: 'cw4', from: 'c1', fromPort: 0, to: 'a2', toPort: 0 },
    { id: 'cw5', from: 'c0', fromPort: 0, to: 'a2', toPort: 1 },
    { id: 'cw6', from: 'a1', fromPort: 0, to: 'y1', toPort: 0 },
    { id: 'cw7', from: 'a2', fromPort: 0, to: 'y2', toPort: 0 },
  ];
  v = simulate(constNodes, constWires).values;
  check('CONST1 AND NOT(CONST0) = 1', v.y1 === 1, 'Y1=' + v.y1);
  check('CONST1 AND CONST0 = 0', v.y2 === 0, 'Y2=' + v.y2);

  // 3. PULSE wired into a D flip-flop's CLK pin (replaces the CLK switch)
  const ff = buildDFlipFlop();
  const clk = ff.nodes.find(n => n.type === 'INPUT' && n.label === 'CLK');
  const dIn = ff.nodes.find(n => n.type === 'INPUT' && n.label === 'D');
  const qOut = ff.nodes.find(n => n.type === 'OUTPUT' && n.label === 'Q');
  const clock = { id: 'pulse_clk', type: 'PULSE', label: 'CLK', x: clk.x, y: clk.y, state: 0, hz: 2, running: true };
  let ffNodes = ff.nodes.filter(n => n.id !== clk.id).concat([clock]);
  const ffWires = ff.wires.map(w => (w.from === clk.id ? { ...w, from: clock.id } : w));
  const drive = (d, level) => {
    ffNodes = ffNodes.map(n => {
      if (n.id === dIn.id) return { ...n, state: d ? 1 : 0 };
      if (n.id === clock.id) return { ...n, state: level ? 1 : 0 };
      return n;
    });
    const res = simulate(ffNodes, ffWires);
    ffNodes = withPersistedValues(ffNodes, res.values);
    const qId = qOut.id;
    return { q: ffNodes.find(n => n.id === qId).prevValue, cyclic: res.cyclic };
  };
  let r = drive(0, 0); check('pulse low before edge (settles)', !r.cyclic, 'cyclic=' + r.cyclic);
  r = drive(0, 1); check('pulse rising edge captures D=0', r.q === 0 && !r.cyclic, 'Q=' + r.q);
  r = drive(1, 0); check('pulse falling edge holds 0', r.q === 0, 'Q=' + r.q);
  r = drive(1, 1); check('pulse rising edge captures D=1', r.q === 1 && !r.cyclic, 'Q=' + r.q);
  r = drive(0, 1); check('D changes while pulse high: Q unchanged', r.q === 1, 'Q=' + r.q);
  r = drive(0, 0); check('pulse falling edge holds 1', r.q === 1, 'Q=' + r.q);
  r = drive(0, 1); check('pulse rising edge captures D=0', r.q === 0 && !r.cyclic, 'Q=' + r.q);
  r = drive(1, 0); r = drive(1, 1); check('pulse rising edge captures D=1 again', r.q === 1, 'Q=' + r.q);

  // 4. PULSE is a source, not a truth-table variable
  const ttNodes = [
    { id: 'inA', type: 'INPUT', label: 'A', x: 0, y: 0, state: 0 },
    { id: 'pulse_tt', type: 'PULSE', label: 'PULSE', x: 0, y: 100, state: 1, hz: 1, running: true },
    { id: 'and_tt', type: 'AND', label: 'AND', x: 200, y: 50, state: 0 },
    { id: 'out_tt', type: 'OUTPUT', label: 'Y', x: 400, y: 50, state: 0 },
  ];
  const ttWires = [
    { id: 'tw1', from: 'inA', fromPort: 0, to: 'and_tt', toPort: 0 },
    { id: 'tw2', from: 'pulse_tt', fromPort: 0, to: 'and_tt', toPort: 1 },
    { id: 'tw3', from: 'and_tt', fromPort: 0, to: 'out_tt', toPort: 0 },
  ];
  const tt = generateTruthTable(ttNodes, ttWires);
  check('PULSE is not a truth-table input', tt.inputs.length === 1 && tt.inputs[0].label === 'A' && tt.rows.length === 2, 'inputs=' + tt.inputs.length);
  check('truth table sees PULSE high', tt.rows.length === 2 && tt.rows[0].out[0] === 0 && tt.rows[1].out[0] === 1, JSON.stringify(tt.rows));

  // 5. Export / import keeps hz + running for PULSE (and validates them)
  const saved = validateCircuit(JSON.parse(JSON.stringify(exportCircuitObject(
    [pulse, notGate, led], wires
  ))));
  const savedPulse = saved.ok ? saved.nodes.find(n => n.id === 'pulse_1') : null;
  check('export/import PULSE', saved.ok && savedPulse && savedPulse.type === 'PULSE' && savedPulse.hz === 1 && savedPulse.running === true, saved.ok ? JSON.stringify(savedPulse) : saved.error);
  const badHz = validateCircuit({ app: 'logiclab', version: 1, nodes: [{ id: 'p', type: 'PULSE', x: 0, y: 0, hz: 'fast' }], wires: [] });
  check('import rejects non-numeric hz', badHz.ok === false, JSON.stringify(badHz));

  console.log((ok ? 'PASS' : 'FAIL') + '  Pulse generator + constant sources (D flip-flop driven by PULSE)');
  if (!ok) failures += 1;
}

// ============================================================
// Additive presets: presets are appended, never replace the canvas
// ============================================================
function testAdditivePresets() {
  let ok = true;
  const check = (label, cond, detail) => {
    if (!cond) { ok = false; failures++; console.log('  FAIL Additive ' + label + ' ' + (detail || '')); }
  };
  const sameCircuit = (a, b) => a.nodes.length === b.nodes.length && a.wires.length === b.wires.length &&
    a.nodes.every((n, i) => n.id === b.nodes[i].id) && a.wires.every((w, i) => w.id === b.wires[i].id);

  // 1. Empty canvas gets the preset unshifted
  const ha = buildHalfAdder();
  const fa = buildFullAdder();
  const r1 = addCircuit([], [], ha);
  check('first preset: counts', r1.addedNodes === ha.nodes.length && r1.addedWires === ha.wires.length && r1.nodes.length === ha.nodes.length && r1.wires.length === ha.wires.length, r1.addedNodes + '/' + r1.addedWires);
  check('first preset: no offset', r1.offsets.dx === 0 && r1.offsets.dy === 0, JSON.stringify(r1.offsets));
  check('first preset: identical to built', sameCircuit(r1, ha), '');
  check('toast text', addedMessage('Half Adder', r1) === 'Added Half Adder (' + ha.nodes.length + ' nodes, ' + ha.wires.length + ' wires).', addedMessage('Half Adder', r1));

  // 2. Second preset is APPENDED to the first (nothing removed)
  const r2 = addCircuit(r1.nodes, r1.wires, fa);
  check('second preset: total counts', r2.nodes.length === ha.nodes.length + fa.nodes.length && r2.wires.length === ha.wires.length + fa.wires.length, r2.nodes.length + '/' + r2.wires.length);
  check('existing half adder untouched', ha.nodes.every((n, i) => r2.nodes[i].id === n.id && r2.nodes[i].x === n.x && r2.nodes[i].y === n.y && r2.nodes[i].type === n.type), '');
  check('existing wires untouched', ha.wires.every((w, i) => r2.wires[i].id === w.id && r2.wires[i].from === w.from && r2.wires[i].to === w.to), '');
  const ids = new Set(r2.nodes.map(n => n.id));
  const wireIds = new Set(r2.wires.map(w => w.id));
  check('node ids unique', ids.size === r2.nodes.length, ids.size + ' vs ' + r2.nodes.length);
  check('wire ids unique', wireIds.size === r2.wires.length, wireIds.size + ' vs ' + r2.wires.length);
  const byId = {};
  r2.nodes.forEach(n => { byId[n.id] = n; });
  let wiresValid = true;
  for (const w of r2.wires) {
    const fn = byId[w.from], tn = byId[w.to];
    if (!fn || !tn) { wiresValid = false; break; }
    if (w.fromPort >= GATE_DEFS[fn.type].outputs || w.toPort >= GATE_DEFS[tn.type].inputs) { wiresValid = false; break; }
  }
  check('every wire resolves to valid ports', wiresValid, '');
  // placement: appended block sits to the right and lower
  const oldMaxX = Math.max.apply(null, r1.nodes.map(n => n.x));
  const addedX = r2.nodeIds.map(id => byId[id].x);
  const addedY = r2.nodeIds.map(id => byId[id].y);
  const faMinX = Math.min.apply(null, fa.nodes.map(n => n.x));
  const faMinY = Math.min.apply(null, fa.nodes.map(n => n.y));
  check('appended block sits right of existing content', Math.min.apply(null, addedX) === Math.ceil((oldMaxX + 80) / 20) * 20 && Math.min.apply(null, addedX) - faMinX === r2.offsets.dx, 'minX=' + Math.min.apply(null, addedX));
  check('appended block drops 2 grid cells', Math.min.apply(null, addedY) - faMinY === r2.offsets.dy && r2.offsets.dy % 20 === 0 && r2.offsets.dy >= 40, 'dy=' + r2.offsets.dy);

  // 3. Both circuits simulate correctly side by side
  const block1 = ha.nodes.map(n => n.id);
  const block2 = r2.nodeIds;
  const pick = (block, type, label) => r2.nodes.find(n => block.indexOf(n.id) !== -1 && n.type === type && n.label === label);
  const simWith = (sets) => {
    const next = r2.nodes.map(n => (Object.prototype.hasOwnProperty.call(sets, n.id) ? { ...n, state: sets[n.id] } : n));
    return simulate(next, r2.wires).values;
  };
  const haA = pick(block1, 'INPUT', 'A').id, haB = pick(block1, 'INPUT', 'B').id;
  const haSum = pick(block1, 'OUTPUT', 'Sum').id, haCarry = pick(block1, 'OUTPUT', 'Carry').id;
  const faA = pick(block2, 'INPUT', 'A').id, faB = pick(block2, 'INPUT', 'B').id, faCin = pick(block2, 'INPUT', 'Cin').id;
  const faSum = pick(block2, 'OUTPUT', 'Sum').id, faCout = pick(block2, 'OUTPUT', 'Cout').id;
  let vecs = 0;
  let bothOk = true;
  for (let m = 0; m < 32; m++) {
    const a1 = m & 1, b1 = (m >> 1) & 1, a2 = (m >> 2) & 1, b2 = (m >> 3) & 1, c2 = (m >> 4) & 1;
    const vals = simWith({ [haA]: a1, [haB]: b1, [faA]: a2, [faB]: b2, [faCin]: c2 });
    const s1 = a1 ^ b1, c1 = a1 & b1;
    const s2 = a2 ^ b2 ^ c2, co2 = (a2 & b2) | (c2 & (a2 ^ b2));
    if (vals[haSum] !== s1 || vals[haCarry] !== c1 || vals[faSum] !== s2 || vals[faCout] !== co2) {
      bothOk = false;
      console.log('  FAIL Additive simulate m=' + m + ' got HA ' + vals[haSum] + '/' + vals[haCarry] + ' FA ' + vals[faSum] + '/' + vals[faCout]);
      break;
    }
    vecs += 1;
  }
  check('both circuits simulate correctly together (' + vecs + ' vectors)', bothOk && vecs === 32, '');

  // 4. Adding the SAME built preset object again regenerates colliding ids
  const r3 = addCircuit(r2.nodes, r2.wires, ha);
  const ids3 = new Set(r3.nodes.map(n => n.id));
  check('collision: node ids unique after re-adding', ids3.size === r3.nodes.length && r3.nodes.length === r2.nodes.length + ha.nodes.length, ids3.size + ' vs ' + r3.nodes.length);
  check('collision: wire ids unique after re-adding', new Set(r3.wires.map(w => w.id)).size === r3.wires.length, '');
  check('collision: old ids remapped', r3.nodeIds.every((id, i) => id !== ha.nodes[i].id && id.indexOf(ha.nodes[i].id) === 0), r3.nodeIds.join(','));
  const byId3 = {};
  r3.nodes.forEach(n => { byId3[n.id] = n; });
  const newSet3 = new Set(r3.nodeIds);
  const oldSet3 = new Set(r2.nodes.map(n => n.id));
  const newWires3 = r3.wires.slice(r2.wires.length);
  check('collision: new wires point only to new copies', newWires3.length === ha.wires.length && newWires3.every(w => newSet3.has(w.from) && newSet3.has(w.to) && !oldSet3.has(w.from) && !oldSet3.has(w.to)), '');
  check('collision: new copy simulates on its own', (() => {
    const block3 = r3.nodeIds;
    const find3 = (type, label) => r3.nodes.find(n => block3.indexOf(n.id) !== -1 && n.type === type && n.label === label);
    const iA = find3('INPUT', 'A').id, iB = find3('INPUT', 'B').id, oS = find3('OUTPUT', 'Sum').id, oC = find3('OUTPUT', 'Carry').id;
    const sets = { [iA]: 1, [iB]: 1 };
    const next = r3.nodes.map(n => (Object.prototype.hasOwnProperty.call(sets, n.id) ? { ...n, state: sets[n.id] } : n));
    const vals = simulate(next, r3.wires).values;
    return vals[oS] === 0 && vals[oC] === 1 && byId3[iA].id !== pick(block1, 'INPUT', 'A').id;
  })(), '');

  // 5. Clear Canvas empties everything; the next preset starts fresh at offset 0
  const cleared = { nodes: [], wires: [] };
  const afterClear = simulate(cleared.nodes, cleared.wires);
  check('clear empties the circuit', cleared.nodes.length === 0 && cleared.wires.length === 0 && Object.keys(afterClear.values).length === 0, '');
  const r4 = addCircuit(cleared.nodes, cleared.wires, ha);
  check('preset after clear starts fresh', r4.offsets.dx === 0 && r4.offsets.dy === 0 && r4.nodes.length === ha.nodes.length, '');

  console.log((ok ? 'PASS' : 'FAIL') + '  Additive presets (append, id remap, two circuits simulate, clear)');
  if (!ok) failures += 1;
}

testSRLatch();
testGates();
testTruthTables();
testExplainer();
testPulse();
testAdditivePresets();

console.log(failures === 0 ? 'ALL TESTS PASSED' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
