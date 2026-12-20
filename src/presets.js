// ============================================================
// LogicLab Preset Circuits — hardcoded (no .map() generation)
// Coordinates are snapped to the 20px grid.
// ============================================================

let _nextId = 1000;
function mkId(prefix) {
  _nextId += 1;
  return `${prefix}${_nextId}`;
}

function mkInput(label, x, y, state = 0) {
  return { id: mkId('in_'), type: 'INPUT', label, x, y, state };
}
function mkGate(type, label, x, y) {
  return { id: mkId('g_'), type, label, x, y, state: 0 };
}
function mkOutput(label, x, y) {
  return { id: mkId('led_'), type: 'OUTPUT', label, x, y, state: 0 };
}
function mkWire(fromNode, fromPort, toNode, toPort) {
  return { id: mkId('w_'), from: fromNode, fromPort, to: toNode, toPort };
}

// ------------------------------------------------------------
// Half Adder: Sum = A XOR B, Carry = A AND B
// ------------------------------------------------------------
export function buildHalfAdder() {
  const A = mkInput('A', 120, 180);
  const B = mkInput('B', 120, 300);
  const X1 = mkGate('XOR', 'XOR', 420, 180);
  const G1 = mkGate('AND', 'AND', 420, 340);
  const S = mkOutput('Sum', 720, 180);
  const C = mkOutput('Carry', 720, 340);
  return {
    nodes: [A, B, X1, G1, S, C],
    wires: [
      mkWire(A.id, 0, X1.id, 0),
      mkWire(B.id, 0, X1.id, 1),
      mkWire(A.id, 0, G1.id, 0),
      mkWire(B.id, 0, G1.id, 1),
      mkWire(X1.id, 0, S.id, 0),
      mkWire(G1.id, 0, C.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// Full Adder: S = A^B^Cin ; Cout = AB + Cin(A^B)
// ------------------------------------------------------------
export function buildFullAdder() {
  const A = mkInput('A', 80, 140);
  const B = mkInput('B', 80, 300);
  const Cin = mkInput('Cin', 80, 480);
  const X1 = mkGate('XOR', 'XOR', 340, 200);
  const X2 = mkGate('XOR', 'XOR', 600, 140);
  const A1 = mkGate('AND', 'AND', 340, 360);
  const A2 = mkGate('AND', 'AND', 340, 520);
  const O1 = mkGate('OR', 'OR', 620, 440);
  const S = mkOutput('Sum', 860, 140);
  const Cout = mkOutput('Cout', 860, 440);
  return {
    nodes: [A, B, Cin, X1, X2, A1, A2, O1, S, Cout],
    wires: [
      mkWire(A.id, 0, X1.id, 0),
      mkWire(B.id, 0, X1.id, 1),
      mkWire(X1.id, 0, X2.id, 0),
      mkWire(Cin.id, 0, X2.id, 1),
      mkWire(A.id, 0, A1.id, 0),
      mkWire(B.id, 0, A1.id, 1),
      mkWire(X1.id, 0, A2.id, 0),
      mkWire(Cin.id, 0, A2.id, 1),
      mkWire(X2.id, 0, S.id, 0),
      mkWire(A1.id, 0, O1.id, 0),
      mkWire(A2.id, 0, O1.id, 1),
      mkWire(O1.id, 0, Cout.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// SR Latch — textbook active-high NOR cross-coupled latch:
//   Q  = NOR(R, Q')
//   Q' = NOR(S, Q)
// S=1 sets Q=1, R=1 resets Q=0, S=R=0 holds previous state.
// ------------------------------------------------------------
export function buildSRLatch() {
  const S = mkInput('S', 120, 200);
  const R = mkInput('R', 120, 440);
  const N1 = mkGate('NOR', 'NOR', 420, 220);  // drives Q
  const N2 = mkGate('NOR', 'NOR', 420, 440);  // drives Q'
  const Q = mkOutput('Q', 740, 220);
  const Qn = mkOutput("Q'", 740, 440);
  return {
    nodes: [S, R, N1, N2, Q, Qn],
    wires: [
      mkWire(R.id, 0, N1.id, 0),
      // cross-coupled feedback
      mkWire(N2.id, 0, N1.id, 1),
      mkWire(N1.id, 0, N2.id, 0),
      mkWire(S.id, 0, N2.id, 1),
      mkWire(N1.id, 0, Q.id, 0),
      mkWire(N2.id, 0, Qn.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 2:1 MUX: Out = S'·A + S·B
// ------------------------------------------------------------
export function buildMux2() {
  const A = mkInput('A', 80, 140);
  const B = mkInput('B', 80, 460);
  const S = mkInput('S', 80, 620);
  const N1 = mkGate('NOT', 'NOT', 300, 620);
  const A1 = mkGate('AND', 'AND', 560, 140);
  const A2 = mkGate('AND', 'AND', 560, 400);
  const O1 = mkGate('OR', 'OR', 820, 260);
  const Out = mkOutput('Out', 1060, 260);
  return {
    nodes: [A, B, S, N1, A1, A2, O1, Out],
    wires: [
      mkWire(A.id, 0, A1.id, 0),
      mkWire(S.id, 0, N1.id, 0),
      mkWire(N1.id, 0, A1.id, 1),
      mkWire(B.id, 0, A2.id, 0),
      mkWire(S.id, 0, A2.id, 1),
      mkWire(A1.id, 0, O1.id, 0),
      mkWire(A2.id, 0, O1.id, 1),
      mkWire(O1.id, 0, Out.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 2-to-4 Decoder: inputs E,A -> outputs Y0..Y3 (active when E=1)
// Y0 = E·A'  Y1 = E·A  (2 inputs A, E for simplicity: 2 decodes)
// Full 2-4: inputs A1 A0, outputs Y0..Y3
// ------------------------------------------------------------
export function buildDecoder24() {
  const A1 = mkInput('A1', 80, 120);
  const A0 = mkInput('A0', 80, 260);
  const N1 = mkGate('NOT', 'NOT', 300, 200);  // A1'
  const N2 = mkGate('NOT', 'NOT', 300, 360);  // A0'
  const G0 = mkGate('AND', 'AND', 640, 120);  // A1'·A0'
  const G1 = mkGate('AND', 'AND', 640, 260);  // A1'·A0
  const G2 = mkGate('AND', 'AND', 640, 400);  // A1·A0'
  const G3 = mkGate('AND', 'AND', 640, 540);  // A1·A0
  const Y0 = mkOutput('Y0', 900, 120);
  const Y1 = mkOutput('Y1', 900, 260);
  const Y2 = mkOutput('Y2', 900, 400);
  const Y3 = mkOutput('Y3', 900, 540);
  return {
    nodes: [A1, A0, N1, N2, G0, G1, G2, G3, Y0, Y1, Y2, Y3],
    wires: [
      mkWire(A1.id, 0, N1.id, 0),
      mkWire(A0.id, 0, N2.id, 0),
      // Y0 = !A1 · !A0
      mkWire(N1.id, 0, G0.id, 0),
      mkWire(N2.id, 0, G0.id, 1),
      // Y1 = !A1 · A0
      mkWire(N1.id, 0, G1.id, 0),
      mkWire(A0.id, 0, G1.id, 1),
      // Y2 = A1 · !A0
      mkWire(A1.id, 0, G2.id, 0),
      mkWire(N2.id, 0, G2.id, 1),
      // Y3 = A1 · A0
      mkWire(A1.id, 0, G3.id, 0),
      mkWire(A0.id, 0, G3.id, 1),
      mkWire(G0.id, 0, Y0.id, 0),
      mkWire(G1.id, 0, Y1.id, 0),
      mkWire(G2.id, 0, Y2.id, 0),
      mkWire(G3.id, 0, Y3.id, 0),
    ],
  };
}

export const PRESETS = [
  { key: 'half-adder', label: 'Half Adder', build: buildHalfAdder },
  { key: 'full-adder', label: 'Full Adder', build: buildFullAdder },
  { key: 'sr-latch', label: 'SR Latch', build: buildSRLatch },
  { key: 'mux', label: '2:1 MUX', build: buildMux2 },
  { key: 'decoder', label: '2-4 Decoder', build: buildDecoder24 },
];
