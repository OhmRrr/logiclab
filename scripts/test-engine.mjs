// LogicLab engine test — run with: node scripts/test-engine.mjs
import { simulate, generateTruthTable } from '../src/simulator.js';
import { buildHalfAdder, buildFullAdder, buildSRLatch, buildMux2, buildDecoder24 } from '../src/presets.js';

let failures = 0;

function testPreset(name, buildFn, cases) {
  const c = buildFn();
  let allOk = true;
  for (const [inputs, expected] of cases) {
    c.nodes.forEach(n => { if (n.type === 'INPUT') n.state = inputs[n.label] || 0; });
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
  console.log((allOk ? 'PASS' : 'FAIL') + '  ' + name);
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
}

testPreset('Half Adder', buildHalfAdder, [
  [{ A: 0, B: 0 }, { Sum: 0, Carry: 0 }], [{ A: 0, B: 1 }, { Sum: 1, Carry: 0 }],
  [{ A: 1, B: 0 }, { Sum: 1, Carry: 0 }], [{ A: 1, B: 1 }, { Sum: 0, Carry: 1 }],
]);
testPreset('Full Adder', buildFullAdder, [
  [{ A: 0, B: 0, Cin: 0 }, { Sum: 0, Cout: 0 }], [{ A: 0, B: 0, Cin: 1 }, { Sum: 1, Cout: 0 }],
  [{ A: 0, B: 1, Cin: 0 }, { Sum: 1, Cout: 0 }], [{ A: 0, B: 1, Cin: 1 }, { Sum: 0, Cout: 1 }],
  [{ A: 1, B: 0, Cin: 0 }, { Sum: 1, Cout: 0 }], [{ A: 1, B: 0, Cin: 1 }, { Sum: 0, Cout: 1 }],
  [{ A: 1, B: 1, Cin: 0 }, { Sum: 0, Cout: 1 }], [{ A: 1, B: 1, Cin: 1 }, { Sum: 1, Cout: 1 }],
]);
testPreset('2:1 MUX', buildMux2, [
  [{ A: 0, B: 0, S: 0 }, { Out: 0 }], [{ A: 0, B: 1, S: 0 }, { Out: 0 }], [{ A: 1, B: 0, S: 0 }, { Out: 1 }], [{ A: 1, B: 1, S: 0 }, { Out: 1 }],
  [{ A: 0, B: 0, S: 1 }, { Out: 0 }], [{ A: 0, B: 1, S: 1 }, { Out: 1 }], [{ A: 1, B: 0, S: 1 }, { Out: 0 }], [{ A: 1, B: 1, S: 1 }, { Out: 1 }],
]);
testPreset('2-4 Decoder', buildDecoder24, [
  [{ A1: 0, A0: 0 }, { Y0: 1, Y1: 0, Y2: 0, Y3: 0 }], [{ A1: 0, A0: 1 }, { Y0: 0, Y1: 1, Y2: 0, Y3: 0 }],
  [{ A1: 1, A0: 0 }, { Y0: 0, Y1: 0, Y2: 1, Y3: 0 }], [{ A1: 1, A0: 1 }, { Y0: 0, Y1: 0, Y2: 0, Y3: 1 }],
]);
testSRLatch();
testTruthTables();
console.log(failures === 0 ? 'ALL TESTS PASSED' : failures + ' FAILURES');
