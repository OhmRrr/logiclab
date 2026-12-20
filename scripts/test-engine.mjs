// LogicLab engine test — run with: node scripts/test-engine.mjs
// Covers: all presets (truth-table / sequence verification), truth-table + SOP
// generation, and the "Explain this circuit" signatures.
import { simulate, generateTruthTable, evalGate, evalGatePort, GATE_DEFS } from '../src/simulator.js';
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

  // 5-input overflow guard
  const ins = ['A', 'B', 'C', 'D', 'E'].map((l, i) => ({ id: 'i' + i, type: 'INPUT', label: l, x: 0, y: i * 50, state: 0 }));
  const g = { id: 'g', type: 'AND', label: 'AND', x: 200, y: 0, state: 0 };
  const o = { id: 'o', type: 'OUTPUT', label: 'O', x: 400, y: 0, state: 0 };
  const tt5 = generateTruthTable(ins.concat([g, o]), ins.map(n => ({ id: 'w' + n.id, from: n.id, fromPort: 0, to: 'g', toPort: 0 })));
  console.log((tt5.overflow ? 'PASS' : 'FAIL') + ' 5-input circuit sets overflow guard');
  if (!tt5.overflow) failures += 1;

  // overflow case for the 4:1 MUX (6 inputs) and 4-bit RCA (9 inputs)
  const muxOverflow = generateTruthTable(buildMux4().nodes, buildMux4().wires).overflow;
  const rcaOverflow = generateTruthTable(buildRca4().nodes, buildRca4().wires).overflow;
  const okOv = muxOverflow && rcaOverflow;
  console.log((okOv ? 'PASS' : 'FAIL') + ' 4:1 MUX and 4-bit RCA report overflow (no table)');
  if (!okOv) failures += 1;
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

testSRLatch();
testGates();
testTruthTables();
testExplainer();

console.log(failures === 0 ? 'ALL TESTS PASSED' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
