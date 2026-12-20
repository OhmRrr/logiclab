// ============================================================
// LogicLab — "Explain this circuit"
// Pure JS. Produces a plain-language summary by pattern-matching the
// circuit's structure (feedback loops, gate mix) and its truth table
// against known circuit signatures. Falls back to a generic description.
// ============================================================
import { GATE_DEFS, topoSort } from './simulator.js';

function fmtSOP(sop) {
  if (!sop) return '—';
  if (sop.constant === 1) return '1';
  if (sop.terms.length === 0) return '0';
  return sop.terms.map(term => {
    if (term.length === 0) return '1';
    return term.map(lit => (lit.neg ? '¬' : '') + lit.v).join('·');
  }).join(' + ');
}

function col(table, oi) {
  const out = [];
  for (let i = 0; i < table.rows.length; i++) out.push(table.rows[i].out[oi]);
  return out;
}
function inCol(table, ii) {
  const out = [];
  for (let i = 0; i < table.rows.length; i++) out.push(table.rows[i].in[ii]);
  return out;
}
// ---------- combinational signatures ----------
function matchAdderSubtractor(table) {
  const n = table.inputs.length;
  const o = table.outputs.length;
  if (o !== 2 || (n !== 2 && n !== 3)) return null;
  const A = inCol(table, 0), B = inCol(table, 1);
  const S = col(table, 0), C = col(table, 1);
  let xorOk = true;
  const rows = table.rows.length;
  for (let m = 0; m < rows; m++) {
    const a = A[m], b = B[m];
    const cin = n === 3 ? inCol(table, 2)[m] : 0;
    if (S[m] !== (a ^ b ^ cin)) { xorOk = false; break; }
  }
  if (!xorOk) return null;
  let carry = true, borrow = true;
  const C3 = n === 3 ? inCol(table, 2) : null;
  for (let m = 0; m < rows; m++) {
    const a = A[m], b = B[m], c = C3 ? C3[m] : 0;
    // Full-adder carry: AB + Cin(A ⊕ B) = majority(A, B, Cin)
    const maj = (a && b) || (c && (a ^ b)) ? 1 : 0;
    // Full-subtractor borrow: A'B + A'Cin + B·Cin = majority(A', B, Cin)
    const bor = (b && c) || (!a && (b || c)) ? 1 : 0;
    if (C[m] !== maj) carry = false;
    if (C[m] !== bor) borrow = false;
  }
  if (carry) {
    return {
      title: n === 3 ? 'Full Adder' : 'Half Adder',
      lines: [
        n === 3
          ? 'Sum = A ⊕ B ⊕ Cin.  Carry = AB + Cin(A ⊕ B).  It adds three 1-bit inputs and outputs a 2-bit result.'
          : 'Sum = A ⊕ B.  Carry = AB.  It adds two 1-bit inputs and outputs a 2-bit result.',
        'Built from XOR/AND/OR gates: two half-adders plus an OR for the carry.',
      ],
    };
  }
  if (borrow) {
    return {
      title: n === 3 ? 'Full Subtractor' : 'Half Subtractor',
      lines: [
        n === 3
          ? 'Difference = A ⊕ B ⊕ Bin.  Borrow = A′B + A′Bin + B·Bin.  It subtracts B (+ borrow-in) from A.'
          : 'Difference = A ⊕ B.  Borrow = A′B.  It subtracts B from A.',
        'Same XOR core as the adder, but the borrow uses the inverted A term.',
      ],
    };
  }
  return null;
}

function matchMux(table) {
  const n = table.inputs.length;
  const labels = table.inputs.map(i => i.label);
  if (table.outputs.length === 1 && n === 3) {
    // 2:1 MUX: exactly one variable is the select; the other two are data.
    const sel = labels.indexOf('S');
    if (sel < 0) return null;
    const out = col(table, 0);
    const dataCols = [0, 1, 2].filter(i => i !== sel);
    const a = inCol(table, dataCols[0]);
    const b = inCol(table, dataCols[1]);
    const s = inCol(table, sel);
    let ok = true;
    for (let m = 0; m < out.length; m++) if (out[m] !== (s[m] ? b[m] : a[m])) { ok = false; break; }
    if (ok) {
      return {
        title: '2:1 Multiplexer (MUX)',
        lines: ['Out = S′·A + S·B.  Select line S picks which of the two data inputs reaches the output.', 'Built as two AND gates (one gated by S, one by S′) feeding an OR gate.'],
      };
    }
  }
  if (table.outputs.length === 1 && n === 6) {
    // 4:1 MUX: D0..D3 with S1,S0
    const s1 = labels.indexOf('S1'), s0 = labels.indexOf('S0');
    const d0 = labels.indexOf('D0'), d1 = labels.indexOf('D1'), d2 = labels.indexOf('D2'), d3 = labels.indexOf('D3');
    if (s1 < 0 || s0 < 0 || d0 < 0 || d1 < 0 || d2 < 0 || d3 < 0) return null;
    const out = col(table, 0);
    const S1 = inCol(table, s1), S0 = inCol(table, s0);
    const D = [inCol(table, d0), inCol(table, d1), inCol(table, d2), inCol(table, d3)];
    let ok = true;
    for (let m = 0; m < out.length; m++) {
      const idx = S1[m] * 2 + S0[m];
      if (out[m] !== D[idx][m]) { ok = false; break; }
    }
    if (ok) {
      return {
        title: '4:1 Multiplexer (MUX)',
        lines: ['Out = S1′S0′D0 + S1′S0D1 + S1S0′D2 + S1S0D3.  Two select bits route one of four data inputs to the output.', 'Four 3-input AND gates (one per select pattern) feed a 4-input OR.'],
      };
    }
  }
  return null;
}

function matchDecoderDemux(table) {
  const n = table.inputs.length;
  const out = table.outputs.length;
  const labels = table.inputs.map(i => i.label);
  const rows = table.rows;
  const addrIdx = [];
  for (let i = 0; i < n; i++) {
    if (/^A\d+$/.test(labels[i])) addrIdx.push(i);
  }
  // Address bits are taken MSB first (A2, A1, A0)
  addrIdx.sort((x, y) => labels[y].localeCompare(labels[x]));

  // ---- Decoder: out === 2^addrBits, one-hot output equal to the address value
  if (addrIdx.length >= 2 && out === (1 << addrIdx.length)) {
    let ok = true;
    for (let m = 0; m < rows.length && ok; m++) {
      let val = 0;
      for (let k = 0; k < addrIdx.length; k++) val = (val << 1) | rows[m].in[addrIdx[k]];
      for (let o = 0; o < out; o++) {
        if (rows[m].out[o] !== (o === val ? 1 : 0)) { ok = false; break; }
      }
    }
    if (ok) {
      const name = addrIdx.length === 2 ? '2-to-4' : addrIdx.length === 3 ? '3-to-8' : (1 << addrIdx.length) + '-output';
      return {
        title: name + ' Decoder',
        lines: [
          'Exactly one output goes high: the one whose index equals the binary value of the address inputs ' + addrIdx.map(i => labels[i]).join(' ') + '.',
          addrIdx.length === 2
            ? 'Each output is a 2-input AND (minterm) of the true/complemented address lines.'
            : 'Each output is a ' + addrIdx.length + '-input AND (minterm) of the true/complemented address lines.',
        ],
      };
    }
  }

  // ---- Demux: one data input, k address bits, 2^k outputs; Yn = Din when addr = n
  const dataIdx = labels.indexOf('Din') >= 0 ? labels.indexOf('Din') : labels.indexOf('D');
  if (dataIdx >= 0 && addrIdx.length >= 1 && out === (1 << addrIdx.length)) {
    let ok = true;
    for (let m = 0; m < rows.length && ok; m++) {
      let val = 0;
      for (let k = 0; k < addrIdx.length; k++) val = (val << 1) | rows[m].in[addrIdx[k]];
      const din = rows[m].in[dataIdx];
      for (let o = 0; o < out; o++) {
        if (rows[m].out[o] !== (din === 1 && o === val ? 1 : 0)) { ok = false; break; }
      }
    }
    if (ok) {
      return {
        title: '1-to-' + out + ' Demultiplexer (DEMUX)',
        lines: [
          'Data input ' + labels[dataIdx] + ' is routed to the output selected by address ' + addrIdx.map(i => labels[i]).join(' ') + '; the other outputs stay 0.',
          'Same gate structure as a decoder with an enable: the data line is ANDed into every minterm.',
        ],
      };
    }
  }
  return null;
}

function matchOneHotEncoder(table) {
  const n = table.inputs.length;
  const outN = table.outputs.length;
  const inLabels = table.inputs.map(i => i.label);
  const outLabels = table.outputs.map(o => o.label);
  if (n === 4 && outN === 2 && outLabels[0] === 'Y1' && outLabels[1] === 'Y0') {
    const idxOf = {};
    for (let i = 0; i < 4; i++) idxOf['D' + i] = i;
    if (inLabels.some(l => idxOf[l] === undefined)) return null;
    let ok = true, sawOneHot = false;
    for (let m = 0; m < table.rows.length && ok; m++) {
      const highs = [];
      for (let i = 0; i < n; i++) if (table.rows[m].in[i] === 1) highs.push(idxOf[inLabels[i]]);
      if (highs.length === 1) {
        sawOneHot = true;
        const idx = highs[0];
        if (table.rows[m].out[0] !== ((idx >> 1) & 1) || table.rows[m].out[1] !== (idx & 1)) ok = false;
      }
    }
    if (ok && sawOneHot) {
      return {
        title: '4-to-2 Binary Encoder',
        lines: ['Y1 = D2 + D3, Y0 = D1 + D3.  It converts a one-hot 4-line input into its 2-bit index.', 'Priority is not handled here — if several inputs are high the OR terms simply merge (use a priority encoder for that).'],
      };
    }
  }
  return null;
}

function matchPriorityEncoder(table) {
  const inLabels = table.inputs.map(i => i.label);
  const outLabels = table.outputs.map(o => o.label);
  const iA1 = outLabels.indexOf('A1'), iA0 = outLabels.indexOf('A0'), iV = outLabels.indexOf('V');
  if (table.inputs.length !== 4 || table.outputs.length !== 3 || iA1 < 0 || iA0 < 0 || iV < 0) return null;
  const iIdx = [0, 1, 2, 3].map(k => inLabels.indexOf('I' + k));
  if (iIdx.some(i => i < 0)) return null;
  let ok = true;
  for (let m = 0; m < table.rows.length && ok; m++) {
    let top = -1;
    for (let k = 3; k >= 0; k--) if (table.rows[m].in[iIdx[k]] === 1) { top = k; break; }
    const wantV = top >= 0 ? 1 : 0;
    const wantA1 = top >= 0 ? ((top >> 1) & 1) : 0;
    const wantA0 = top >= 0 ? (top & 1) : 0;
    if (table.rows[m].out[iV] !== wantV || table.rows[m].out[iA1] !== wantA1 || table.rows[m].out[iA0] !== wantA0) ok = false;
  }
  if (ok) {
    return {
      title: '4-to-2 Priority Encoder',
      lines: ['I3 has the highest priority, then I2, I1, I0.  A1A0 output the index of the highest-priority active input; V=1 says at least one input is high (A1A0 = 00 when idle).', 'A1 = I3 + I2,  A0 = I3 + I2′·I1,  V = I3 + I2 + I1 + I0.'],
    };
  }
  return null;
}

function matchComparator(table) {
  const inLabels = table.inputs.map(i => i.label);
  const outLabels = table.outputs.map(o => o.label);
  const iA1 = inLabels.indexOf('A1'), iA0 = inLabels.indexOf('A0');
  const iB1 = inLabels.indexOf('B1'), iB0 = inLabels.indexOf('B0');
  const oGT = outLabels.indexOf('GT'), oEQ = outLabels.indexOf('EQ'), oLT = outLabels.indexOf('LT');
  if (table.inputs.length !== 4 || table.outputs.length !== 3) return null;
  if (iA1 < 0 || iA0 < 0 || iB1 < 0 || iB0 < 0 || oGT < 0 || oEQ < 0 || oLT < 0) return null;
  let ok = true;
  for (let m = 0; m < table.rows.length && ok; m++) {
    const A = table.rows[m].in[iA1] * 2 + table.rows[m].in[iA0];
    const B = table.rows[m].in[iB1] * 2 + table.rows[m].in[iB0];
    if (table.rows[m].out[oGT] !== (A > B ? 1 : 0) ||
        table.rows[m].out[oEQ] !== (A === B ? 1 : 0) ||
        table.rows[m].out[oLT] !== (A < B ? 1 : 0)) ok = false;
  }
  if (ok) {
    return {
      title: '2-bit Magnitude Comparator',
      lines: ['Compares A1A0 with B1B0.  EQ=1 when A=B, GT=1 when A>B, LT=1 when A<B.', 'EQ = (A1 XNOR B1)(A0 XNOR B0); GT and LT look at the highest differing bit first, then the low bit.'],
    };
  }
  return null;
}

function matchParity(table) {
  const n = table.inputs.length;
  // 2-input XOR/XNOR are handled by matchSimpleGate, so parity starts at 3 bits.
  if (table.outputs.length !== 1 || n < 3) return null;
  const out = col(table, 0);
  let even = true, odd = true;
  for (let m = 0; m < table.rows.length; m++) {
    let ones = 0;
    for (let i = 0; i < n; i++) ones += table.rows[m].in[i];
    if (out[m] !== (ones % 2)) even = false;
    if (out[m] !== ((ones % 2) ? 0 : 1)) odd = false;
  }
  if (even) {
    return {
      title: n + '-bit Even Parity Generator',
      lines: ['P = ' + table.inputs.map(i => i.label).join(' ⊕ ') + '.  P=1 when the data word has an odd number of 1s, making the total number of 1s even.', 'Implemented with a cascade of XOR gates (multi-input XOR).'],
    };
  }
  if (odd) {
    return {
      title: n + '-bit Odd Parity Generator',
      lines: ['P = ' + table.inputs.map(i => i.label).join(' ⊕ ') + ' complemented.  P=1 when the data word has an even number of 1s.', 'Implemented with XOR gates followed by an inversion.'],
    };
  }
  return null;
}

function matchSimpleGate(table) {
  const n = table.inputs.length;
  if (table.outputs.length !== 1) return null;
  if (n === 1) {
    const out = col(table, 0);
    if (out[0] === 0 && out[1] === 1) return { title: 'Buffer', lines: ['Output = Input.  Used for isolation/drive.'], };
    if (out[0] === 1 && out[1] === 0) return { title: 'NOT Gate (Inverter)', lines: ['Output = Input′.  It inverts the logic level.'], };
  }
  if (n === 2) {
    const A = inCol(table, 0), B = inCol(table, 1), out = col(table, 0);
    const tests = [
      ['AND', (a, b) => (a === 1 && b === 1) ? 1 : 0, 'Out = A·B.  High only when both inputs are 1.'],
      ['OR', (a, b) => (a === 1 || b === 1) ? 1 : 0, 'Out = A + B.  High when at least one input is 1.'],
      ['NAND', (a, b) => (a === 1 && b === 1) ? 0 : 1, 'Out = (A·B)′.  AND followed by an inversion bubble.'],
      ['NOR', (a, b) => (a === 1 || b === 1) ? 0 : 1, 'Out = (A + B)′.  OR followed by an inversion bubble.'],
      ['XOR', (a, b) => a ^ b, 'Out = A ⊕ B.  High when the inputs differ.'],
      ['XNOR', (a, b) => (a === b) ? 1 : 0, 'Out = (A ⊕ B)′.  High when the inputs are equal — an equality detector.'],
    ];
    for (let t = 0; t < tests.length; t++) {
      let ok = true;
      for (let m = 0; m < 4; m++) if (out[m] !== tests[t][1](A[m], B[m])) { ok = false; break; }
      if (ok) return { title: tests[t][0] + ' Gate', lines: [tests[t][2]] };
    }
  }
  if (n === 3) {
    const A = inCol(table, 0), B = inCol(table, 1), C = inCol(table, 2), out = col(table, 0);
    const tests = [
      ['3-input AND', (a, b, c) => (a && b && c) ? 1 : 0, 'Out = A·B·C.  High only when all three inputs are 1.'],
      ['3-input OR', (a, b, c) => (a || b || c) ? 1 : 0, 'Out = A + B + C.  High when at least one input is 1.'],
      ['3-input NAND', (a, b, c) => (a && b && c) ? 0 : 1, 'Out = (A·B·C)′.  3-input AND followed by an inversion bubble.'],
      ['3-input NOR', (a, b, c) => (a || b || c) ? 0 : 1, 'Out = (A + B + C)′.  3-input OR followed by an inversion bubble.'],
      ['3-input XOR', (a, b, c) => a ^ b ^ c, 'Out = A ⊕ B ⊕ C.  High when an odd number of inputs are 1.'],
    ];
    for (let t = 0; t < tests.length; t++) {
      let ok = true;
      for (let m = 0; m < 8; m++) if (out[m] !== tests[t][1](A[m], B[m], C[m])) { ok = false; break; }
      if (ok) return { title: tests[t][0] + ' Gate', lines: [tests[t][2]] };
    }
  }
  if (n === 4 && table.outputs.length === 1) {
    const out = col(table, 0);
    let even = true;
    for (let m = 0; m < 16; m++) {
      const ones = table.rows[m].in[0] + table.rows[m].in[1] + table.rows[m].in[2] + table.rows[m].in[3];
      if (out[m] !== (ones % 2)) { even = false; break; }
    }
    if (even) {
      return {
        title: '4-input XOR (Parity) Gate',
        lines: ['Out = A ⊕ B ⊕ C ⊕ D.  High when an odd number of the four inputs are 1.'],
      };
    }
  }
  return null;
}

// Structural check for the 4:1 MUX (6 inputs, so it has no truth table).
function matchMux4Structure(nodes) {
  const labels = nodes.map(n => n.label);
  const need = ['D0', 'D1', 'D2', 'D3', 'S1', 'S0'];
  for (let i = 0; i < need.length; i++) if (labels.indexOf(need[i]) < 0) return null;
  let and3 = 0, or4 = 0;
  nodes.forEach(n => {
    if (n.type === 'AND3') and3 += 1;
    if (n.type === 'OR4') or4 += 1;
  });
  if (and3 !== 4 || or4 < 1) return null;
  return {
    title: '4:1 Multiplexer (MUX)',
    lines: ['Out = S1′S0′D0 + S1′S0D1 + S1S0′D2 + S1S0D3.  Two select bits route one of four data inputs to the output.', 'Four 3-input AND gates (one per select pattern) feed a 4-input OR.'],
  };
}

// Structural check so large circuits (more than 4 inputs, no truth table)
// can still be recognised: four FA cells with A0..A3 / B0..B3 / S0..S3.
function matchRca(nodes) {
  const labels = nodes.map(n => n.label);
  const need = ['A0', 'A1', 'A2', 'A3', 'B0', 'B1', 'B2', 'B3', 'S0', 'S1', 'S2', 'S3', 'Cout'];
  for (let i = 0; i < need.length; i++) if (labels.indexOf(need[i]) < 0) return null;
  let fa = 0;
  nodes.forEach(n => { if (n.type === 'FA') fa += 1; });
  if (fa !== 4) return null;
  return {
    title: '4-bit Ripple Carry Adder',
    lines: ['Each full-adder cell adds one bit pair plus the carry from the previous cell; the carry ripples from LSB (bit 0) to MSB (bit 3).', 'Cin enters cell 0; each cell’s Carry output feeds the next cell’s Cin, and the last carry is Cout.  {Cout, S3..S0} is the 5-bit sum A + B + Cin.'],
  };
}

// ---------- sequential signatures (feedback present) ----------
function matchSequential(nodes, cyclic) {
  if (!cyclic) return null;
  const types = {};
  nodes.forEach(n => { if (n.type !== 'INPUT' && n.type !== 'OUTPUT') types[n.type] = (types[n.type] || 0) + 1; });
  const labels = [];
  nodes.forEach(n => { if (n.type === 'INPUT') labels.push(n.label); });
  const has = l => labels.indexOf(l) >= 0;
  const outLabels = [];
  nodes.forEach(n => { if (n.type === 'OUTPUT') outLabels.push(n.label); });

  if (!has('CLK') && !has('EN')) {
    if (types.NOR && has('S') && has('R')) {
      return {
        title: 'SR Latch (NOR)',
        lines: ['Cross-coupled NOR gates: Q = NOR(R, Q′), Q′ = NOR(S, Q).  S=1 sets, R=1 resets, S=R=0 holds its state (1 bit of memory).', 'S=R=1 forces both outputs low — this is the forbidden state for a NOR latch.'],
      };
    }
  }
  if (has('S') && has('R') && has('EN')) {
    return {
      title: 'Gated SR Latch',
      lines: ['Two steering NAND gates (enabled by EN) drive a cross-coupled NAND latch.  EN=1: Q follows S/R.  EN=0: the latch holds its last value.', 'S=R=1 with EN=1 makes both Q and Q′ go high — forbidden.'],
    };
  }
  if (has('J') && has('K') && has('CLK')) {
    return {
      title: 'Master-Slave JK Flip-Flop',
      lines: ['Two latches in series: the master samples while CLK=0, the slave transfers on the rising edge of CLK.  Outputs Q and Q′ feed back into the input gating.', 'J=1,K=0 sets; J=0,K=1 resets; J=K=0 holds; J=K=1 toggles Q on each rising clock edge.'],
    };
  }
  if (has('T') && has('CLK') && types.NAND3) {
    return {
      title: 'T Flip-Flop (Master-Slave)',
      lines: ['Master-slave JK structure with J = K = T.  T=1 toggles Q on every rising edge of CLK; T=0 holds.', 'Hold and toggle are decided from Q and Q′ fed back from the slave outputs.'],
    };
  }
  if (has('D') && has('CLK')) {
    return {
      title: 'Master-Slave D Flip-Flop',
      lines: ['Positive-edge-triggered: the master latch follows D while CLK=0, and the slave copies it to Q on the rising edge of CLK.', 'Q changes only at the clock edge, so D may change at any other time without affecting the output.'],
    };
  }
  if (has('D') && has('EN')) {
    return {
      title: 'Gated D Latch',
      lines: ['Level-sensitive: while EN=1, Q follows D (transparent).  When EN goes to 0 the latch holds the last D value.', 'Built from two NAND steering gates fed by D and D′, driving a NAND latch.'],
    };
  }
  return {
    title: 'Sequential (feedback) circuit',
    lines: ['This circuit contains a feedback loop, so its outputs depend on the previous state as well as the present inputs.  The engine settles loops by iterating to a stable state, seeded from the last settled values.'],
  };
}

export function explainCircuit(nodes, wires, table) {
  const topo = topoSort(nodes, wires);
  const cyclic = topo === null;
  const seq = matchSequential(nodes, cyclic);
  if (seq) return seq;

  if (table && table.overflow) {
    // More than 4 inputs: no truth table, so only structural signatures apply.
    const rca = matchRca(nodes);
    if (rca) return rca;
    const mux4 = matchMux4Structure(nodes);
    if (mux4) return mux4;
    return { title: 'Circuit', lines: ['Too many inputs for a truth-table summary (more than 4 inputs are not tabulated).  The structure has ' + nodes.length + ' components and ' + wires.length + ' wires.'] };
  }
  if (table && table.rows.length > 0) {
    const rca = matchRca(nodes);
    if (rca) return rca;
    const matchers = [matchComparator, matchPriorityEncoder, matchOneHotEncoder, matchDecoderDemux, matchMux, matchAdderSubtractor, matchParity, matchSimpleGate];
    for (let i = 0; i < matchers.length; i++) {
      const hit = matchers[i](table);
      if (hit) return hit;
    }
  }

  // ---------- generic fallback ----------
  const comps = {};
  nodes.forEach(n => {
    if (n.type === 'INPUT' || n.type === 'OUTPUT') return;
    const label = GATE_DEFS[n.type] ? GATE_DEFS[n.type].label : n.type;
    comps[label] = (comps[label] || 0) + 1;
  });
  const parts = [];
  for (const k in comps) parts.push(comps[k] + '× ' + k);
  const lines = [];
  if (table && table.inputs.length > 0 && table.outputs.length > 0) {
    lines.push(table.inputs.length + ' input(s) → ' + table.outputs.length + ' output(s), ' + table.rows.length + ' truth-table rows.');
    for (let o = 0; o < table.expressions.length; o++) {
      const e = table.expressions[o];
      lines.push(e.label + ' = ' + fmtSOP(e.sop));
    }
  } else if (nodes.length === 0) {
    lines.push('The canvas is empty — place components from the sidebar or load a preset.');
  } else {
    lines.push('Add at least one INPUT and one OUTPUT to get a truth-table summary.');
  }
  if (parts.length > 0) lines.push('Components: ' + parts.join(', ') + '.');
  return { title: 'Combinational circuit', lines };
}
