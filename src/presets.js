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

// ------------------------------------------------------------
// Half Subtractor: D = A XOR B ; Bout = A'·B
// ------------------------------------------------------------
export function buildHalfSubtractor() {
  const A = mkInput('A', 80, 120);
  const B = mkInput('B', 80, 280);
  const N1 = mkGate('NOT', 'NOT', 300, 160);
  const X1 = mkGate('XOR', 'XOR', 520, 100);
  const G1 = mkGate('AND', 'AND', 520, 280);
  const D = mkOutput('D', 780, 100);
  const Bo = mkOutput('Bout', 780, 280);
  return {
    nodes: [A, B, N1, X1, G1, D, Bo],
    wires: [
      mkWire(A.id, 0, N1.id, 0),
      mkWire(A.id, 0, X1.id, 0),
      mkWire(B.id, 0, X1.id, 1),
      mkWire(N1.id, 0, G1.id, 0),
      mkWire(B.id, 0, G1.id, 1),
      mkWire(X1.id, 0, D.id, 0),
      mkWire(G1.id, 0, Bo.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// Full Subtractor: D = A XOR B XOR Bin ; Bout = A'B + A'Bin + B·Bin
// ------------------------------------------------------------
export function buildFullSubtractor() {
  const A = mkInput('A', 60, 120);
  const B = mkInput('B', 60, 300);
  const Bin = mkInput('Bin', 60, 480);
  const X1 = mkGate('XOR', 'XOR', 300, 160);
  const X2 = mkGate('XOR', 'XOR', 540, 100);
  const N1 = mkGate('NOT', 'NOT', 300, 360);
  const T1 = mkGate('AND', 'AND', 540, 280);   // A'B
  const T2 = mkGate('AND', 'AND', 540, 400);   // A'Bin
  const T3 = mkGate('AND', 'AND', 540, 520);   // B·Bin
  const O1 = mkGate('OR3', 'OR3', 780, 400);
  const D = mkOutput('D', 1020, 100);
  const Bo = mkOutput('Bout', 1020, 400);
  return {
    nodes: [A, B, Bin, X1, X2, N1, T1, T2, T3, O1, D, Bo],
    wires: [
      mkWire(A.id, 0, X1.id, 0),
      mkWire(B.id, 0, X1.id, 1),
      mkWire(X1.id, 0, X2.id, 0),
      mkWire(Bin.id, 0, X2.id, 1),
      mkWire(X2.id, 0, D.id, 0),
      mkWire(A.id, 0, N1.id, 0),
      mkWire(N1.id, 0, T1.id, 0),
      mkWire(B.id, 0, T1.id, 1),
      mkWire(N1.id, 0, T2.id, 0),
      mkWire(Bin.id, 0, T2.id, 1),
      mkWire(B.id, 0, T3.id, 0),
      mkWire(Bin.id, 0, T3.id, 1),
      mkWire(T1.id, 0, O1.id, 0),
      mkWire(T2.id, 0, O1.id, 1),
      mkWire(T3.id, 0, O1.id, 2),
      mkWire(O1.id, 0, Bo.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 4:1 MUX: Out = S1'S0'D0 + S1'S0D1 + S1S0'D2 + S1S0D3
// Select = S1 S0 ; D0..D3 data inputs
// ------------------------------------------------------------
export function buildMux4() {
  const D0 = mkInput('D0', 60, 100);
  const D1 = mkInput('D1', 60, 240);
  const D2 = mkInput('D2', 60, 380);
  const D3 = mkInput('D3', 60, 520);
  const S1 = mkInput('S1', 60, 680);
  const S0 = mkInput('S0', 60, 800);
  const N1 = mkGate('NOT', 'NOT', 280, 680);
  const N0 = mkGate('NOT', 'NOT', 280, 820);
  const A0 = mkGate('AND3', 'AND3', 560, 100);
  const A1 = mkGate('AND3', 'AND3', 560, 240);
  const A2 = mkGate('AND3', 'AND3', 560, 380);
  const A3 = mkGate('AND3', 'AND3', 560, 520);
  const O1 = mkGate('OR4', 'OR4', 860, 300);
  const Out = mkOutput('Out', 1100, 300);
  return {
    nodes: [D0, D1, D2, D3, S1, S0, N1, N0, A0, A1, A2, A3, O1, Out],
    wires: [
      mkWire(S1.id, 0, N1.id, 0),
      mkWire(S0.id, 0, N0.id, 0),
      mkWire(D0.id, 0, A0.id, 0), mkWire(N1.id, 0, A0.id, 1), mkWire(N0.id, 0, A0.id, 2),
      mkWire(D1.id, 0, A1.id, 0), mkWire(N1.id, 0, A1.id, 1), mkWire(S0.id, 0, A1.id, 2),
      mkWire(D2.id, 0, A2.id, 0), mkWire(S1.id, 0, A2.id, 1), mkWire(N0.id, 0, A2.id, 2),
      mkWire(D3.id, 0, A3.id, 0), mkWire(S1.id, 0, A3.id, 1), mkWire(S0.id, 0, A3.id, 2),
      mkWire(A0.id, 0, O1.id, 0),
      mkWire(A1.id, 0, O1.id, 1),
      mkWire(A2.id, 0, O1.id, 2),
      mkWire(A3.id, 0, O1.id, 3),
      mkWire(O1.id, 0, Out.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 3-to-8 Decoder: A2 A1 A0 -> one-hot Y0..Y7 (active high)
// ------------------------------------------------------------
export function buildDecoder38() {
  const A2 = mkInput('A2', 60, 100);
  const A1 = mkInput('A1', 60, 240);
  const A0 = mkInput('A0', 60, 380);
  const N2 = mkGate('NOT', 'NOT', 260, 100);
  const N1 = mkGate('NOT', 'NOT', 260, 240);
  const N0 = mkGate('NOT', 'NOT', 260, 380);
  const G0 = mkGate('AND3', 'AND3', 560, 60);
  const G1 = mkGate('AND3', 'AND3', 560, 160);
  const G2 = mkGate('AND3', 'AND3', 560, 260);
  const G3 = mkGate('AND3', 'AND3', 560, 360);
  const G4 = mkGate('AND3', 'AND3', 560, 460);
  const G5 = mkGate('AND3', 'AND3', 560, 560);
  const G6 = mkGate('AND3', 'AND3', 560, 660);
  const G7 = mkGate('AND3', 'AND3', 560, 760);
  const Y0 = mkOutput('Y0', 860, 60);
  const Y1 = mkOutput('Y1', 860, 160);
  const Y2 = mkOutput('Y2', 860, 260);
  const Y3 = mkOutput('Y3', 860, 360);
  const Y4 = mkOutput('Y4', 860, 460);
  const Y5 = mkOutput('Y5', 860, 560);
  const Y6 = mkOutput('Y6', 860, 660);
  const Y7 = mkOutput('Y7', 860, 760);
  return {
    nodes: [A2, A1, A0, N2, N1, N0, G0, G1, G2, G3, G4, G5, G6, G7, Y0, Y1, Y2, Y3, Y4, Y5, Y6, Y7],
    wires: [
      mkWire(A2.id, 0, N2.id, 0), mkWire(A1.id, 0, N1.id, 0), mkWire(A0.id, 0, N0.id, 0),
      mkWire(N2.id, 0, G0.id, 0), mkWire(N1.id, 0, G0.id, 1), mkWire(N0.id, 0, G0.id, 2),
      mkWire(N2.id, 0, G1.id, 0), mkWire(N1.id, 0, G1.id, 1), mkWire(A0.id, 0, G1.id, 2),
      mkWire(N2.id, 0, G2.id, 0), mkWire(A1.id, 0, G2.id, 1), mkWire(N0.id, 0, G2.id, 2),
      mkWire(N2.id, 0, G3.id, 0), mkWire(A1.id, 0, G3.id, 1), mkWire(A0.id, 0, G3.id, 2),
      mkWire(A2.id, 0, G4.id, 0), mkWire(N1.id, 0, G4.id, 1), mkWire(N0.id, 0, G4.id, 2),
      mkWire(A2.id, 0, G5.id, 0), mkWire(N1.id, 0, G5.id, 1), mkWire(A0.id, 0, G5.id, 2),
      mkWire(A2.id, 0, G6.id, 0), mkWire(A1.id, 0, G6.id, 1), mkWire(N0.id, 0, G6.id, 2),
      mkWire(A2.id, 0, G7.id, 0), mkWire(A1.id, 0, G7.id, 1), mkWire(A0.id, 0, G7.id, 2),
      mkWire(G0.id, 0, Y0.id, 0), mkWire(G1.id, 0, Y1.id, 0), mkWire(G2.id, 0, Y2.id, 0),
      mkWire(G3.id, 0, Y3.id, 0), mkWire(G4.id, 0, Y4.id, 0), mkWire(G5.id, 0, Y5.id, 0),
      mkWire(G6.id, 0, Y6.id, 0), mkWire(G7.id, 0, Y7.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 1-to-4 Demux: Yn = Din when (A1,A0) = n, else 0
// ------------------------------------------------------------
export function buildDemux14() {
  const Din = mkInput('Din', 60, 100);
  const A1 = mkInput('A1', 60, 300);
  const A0 = mkInput('A0', 60, 420);
  const N1 = mkGate('NOT', 'NOT', 260, 300);
  const N0 = mkGate('NOT', 'NOT', 260, 420);
  const G0 = mkGate('AND3', 'AND3', 560, 100);
  const G1 = mkGate('AND3', 'AND3', 560, 220);
  const G2 = mkGate('AND3', 'AND3', 560, 340);
  const G3 = mkGate('AND3', 'AND3', 560, 460);
  const Y0 = mkOutput('Y0', 860, 100);
  const Y1 = mkOutput('Y1', 860, 220);
  const Y2 = mkOutput('Y2', 860, 340);
  const Y3 = mkOutput('Y3', 860, 460);
  return {
    nodes: [Din, A1, A0, N1, N0, G0, G1, G2, G3, Y0, Y1, Y2, Y3],
    wires: [
      mkWire(A1.id, 0, N1.id, 0), mkWire(A0.id, 0, N0.id, 0),
      mkWire(Din.id, 0, G0.id, 0), mkWire(N1.id, 0, G0.id, 1), mkWire(N0.id, 0, G0.id, 2),
      mkWire(Din.id, 0, G1.id, 0), mkWire(N1.id, 0, G1.id, 1), mkWire(A0.id, 0, G1.id, 2),
      mkWire(Din.id, 0, G2.id, 0), mkWire(A1.id, 0, G2.id, 1), mkWire(N0.id, 0, G2.id, 2),
      mkWire(Din.id, 0, G3.id, 0), mkWire(A1.id, 0, G3.id, 1), mkWire(A0.id, 0, G3.id, 2),
      mkWire(G0.id, 0, Y0.id, 0), mkWire(G1.id, 0, Y1.id, 0),
      mkWire(G2.id, 0, Y2.id, 0), mkWire(G3.id, 0, Y3.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 4-to-2 Encoder (one-hot inputs D0..D3 assumed): Y1 = D2+D3, Y0 = D1+D3
// ------------------------------------------------------------
export function buildEncoder42() {
  const D0 = mkInput('D0', 60, 100);
  const D1 = mkInput('D1', 60, 240);
  const D2 = mkInput('D2', 60, 380);
  const D3 = mkInput('D3', 60, 520);
  const O1 = mkGate('OR', 'OR', 420, 320);
  const O0 = mkGate('OR', 'OR', 420, 480);
  const Y1 = mkOutput('Y1', 700, 320);
  const Y0 = mkOutput('Y0', 700, 480);
  return {
    nodes: [D0, D1, D2, D3, O1, O0, Y1, Y0],
    wires: [
      mkWire(D2.id, 0, O1.id, 0), mkWire(D3.id, 0, O1.id, 1),
      mkWire(D1.id, 0, O0.id, 0), mkWire(D3.id, 0, O0.id, 1),
      mkWire(O1.id, 0, Y1.id, 0), mkWire(O0.id, 0, Y0.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 4-to-2 Priority Encoder, I3 highest priority, plus valid flag V
//   A1 = I3 + I2 ; A0 = I3 + I2'·I1 ; V = I3 + I2 + I1 + I0
// ------------------------------------------------------------
export function buildPriorityEncoder42() {
  const I0 = mkInput('I0', 60, 100);
  const I1 = mkInput('I1', 60, 240);
  const I2 = mkInput('I2', 60, 380);
  const I3 = mkInput('I3', 60, 520);
  const N2 = mkGate('NOT', 'NOT', 260, 420);
  const G1 = mkGate('AND', 'AND', 480, 300);
  const O1 = mkGate('OR', 'OR', 720, 440);
  const O0 = mkGate('OR', 'OR', 720, 300);
  const OV = mkGate('OR4', 'OR4', 720, 120);
  const A1 = mkOutput('A1', 980, 440);
  const A0 = mkOutput('A0', 980, 300);
  const V = mkOutput('V', 980, 120);
  return {
    nodes: [I0, I1, I2, I3, N2, G1, O1, O0, OV, A1, A0, V],
    wires: [
      mkWire(I2.id, 0, N2.id, 0),
      mkWire(N2.id, 0, G1.id, 0), mkWire(I1.id, 0, G1.id, 1),
      mkWire(I3.id, 0, O1.id, 0), mkWire(I2.id, 0, O1.id, 1),
      mkWire(I3.id, 0, O0.id, 0), mkWire(G1.id, 0, O0.id, 1),
      mkWire(I3.id, 0, OV.id, 0), mkWire(I2.id, 0, OV.id, 1),
      mkWire(I1.id, 0, OV.id, 2), mkWire(I0.id, 0, OV.id, 3),
      mkWire(O1.id, 0, A1.id, 0),
      mkWire(O0.id, 0, A0.id, 0),
      mkWire(OV.id, 0, V.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 2-bit Magnitude Comparator: inputs A1 A0, B1 B0 -> GT, EQ, LT
//   EQ = (A1 XNOR B1)(A0 XNOR B0)
//   GT = A1·B1' + (A1 XNOR B1)·A0·B0'
//   LT = A1'·B1 + (A1 XNOR B1)·A0'·B0
// ------------------------------------------------------------
export function buildComparator2() {
  const A1 = mkInput('A1', 60, 80);
  const A0 = mkInput('A0', 60, 200);
  const B1 = mkInput('B1', 60, 340);
  const B0 = mkInput('B0', 60, 460);
  const X1 = mkGate('XNOR', 'XNOR', 300, 140);   // A1 == B1
  const X0 = mkGate('XNOR', 'XNOR', 300, 300);   // A0 == B0
  const NA1 = mkGate('NOT', 'NOT', 300, 500);
  const NB1 = mkGate('NOT', 'NOT', 300, 620);
  const NB0 = mkGate('NOT', 'NOT', 300, 740);
  const EQ = mkGate('AND', 'AND', 560, 220);
  const G1 = mkGate('AND', 'AND', 560, 60);      // A1·B1'
  const G2 = mkGate('AND', 'AND', 560, 400);     // (A1 XNOR B1)·A0
  const G3 = mkGate('AND', 'AND', 800, 400);     // ...·B0'
  const GT = mkGate('OR', 'OR', 1040, 120);
  const L1 = mkGate('AND', 'AND', 560, 560);     // A1'·B1
  const NA0 = mkGate('NOT', 'NOT', 300, 860);    // A0'
  const L2 = mkGate('AND', 'AND', 560, 680);     // (A1 XNOR B1)·A0'
  const L3 = mkGate('AND', 'AND', 800, 680);     // ...·B0
  const LT = mkGate('OR', 'OR', 1040, 620);
  const oEQ = mkOutput('EQ', 1300, 220);
  const oGT = mkOutput('GT', 1300, 120);
  const oLT = mkOutput('LT', 1300, 620);
  return {
    nodes: [A1, A0, B1, B0, X1, X0, NA1, NB1, NB0, NA0, EQ, G1, G2, G3, GT, L1, L2, L3, LT, oEQ, oGT, oLT],
    wires: [
      mkWire(A1.id, 0, X1.id, 0), mkWire(B1.id, 0, X1.id, 1),
      mkWire(A0.id, 0, X0.id, 0), mkWire(B0.id, 0, X0.id, 1),
      mkWire(X1.id, 0, EQ.id, 0), mkWire(X0.id, 0, EQ.id, 1),
      mkWire(A1.id, 0, NA1.id, 0), mkWire(B1.id, 0, NB1.id, 0), mkWire(B0.id, 0, NB0.id, 0),
      mkWire(A0.id, 0, NA0.id, 0),
      mkWire(A1.id, 0, G1.id, 0), mkWire(NB1.id, 0, G1.id, 1),
      mkWire(X1.id, 0, G2.id, 0), mkWire(A0.id, 0, G2.id, 1),
      mkWire(G2.id, 0, G3.id, 0), mkWire(NB0.id, 0, G3.id, 1),
      mkWire(G1.id, 0, GT.id, 0), mkWire(G3.id, 0, GT.id, 1),
      mkWire(NA1.id, 0, L1.id, 0), mkWire(B1.id, 0, L1.id, 1),
      mkWire(X1.id, 0, L2.id, 0), mkWire(NA0.id, 0, L2.id, 1),
      mkWire(L2.id, 0, L3.id, 0), mkWire(B0.id, 0, L3.id, 1),
      mkWire(L1.id, 0, LT.id, 0), mkWire(L3.id, 0, LT.id, 1),
      mkWire(EQ.id, 0, oEQ.id, 0), mkWire(GT.id, 0, oGT.id, 0), mkWire(LT.id, 0, oLT.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 4-bit Even Parity Generator: P = A XOR B XOR C XOR D
// (the PARITY gate is the textbook multi-input XOR symbol)
// ------------------------------------------------------------
export function buildParityGen4() {
  const A = mkInput('A', 60, 100);
  const B = mkInput('B', 60, 220);
  const C = mkInput('C', 60, 340);
  const D = mkInput('D', 60, 460);
  const P1 = mkGate('PARITY', 'PAR', 520, 240);
  const P = mkOutput('P', 800, 240);
  return {
    nodes: [A, B, C, D, P1, P],
    wires: [
      mkWire(A.id, 0, P1.id, 0), mkWire(B.id, 0, P1.id, 1),
      mkWire(C.id, 0, P1.id, 2), mkWire(D.id, 0, P1.id, 3),
      mkWire(P1.id, 0, P.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// 4-bit Ripple Carry Adder built from four FA cells.
// Inputs A0..A3, B0..B3 (LSB first) and Cin -> S0..S3, Cout.
// FA cell: input 0 = A, input 1 = B, input 2 = Cin ; output 0 = Sum, output 1 = Carry
// ------------------------------------------------------------
export function buildRca4() {
  const A0 = mkInput('A0', 40, 80);
  const B0 = mkInput('B0', 40, 180);
  const A1 = mkInput('A1', 40, 300);
  const B1 = mkInput('B1', 40, 400);
  const A2 = mkInput('A2', 40, 520);
  const B2 = mkInput('B2', 40, 620);
  const A3 = mkInput('A3', 40, 740);
  const B3 = mkInput('B3', 40, 840);
  const Cin = mkInput('Cin', 40, 1000);
  const F0 = mkGate('FA', 'FA', 360, 100);
  const F1 = mkGate('FA', 'FA', 360, 320);
  const F2 = mkGate('FA', 'FA', 360, 540);
  const F3 = mkGate('FA', 'FA', 360, 760);
  const S0 = mkOutput('S0', 700, 80);
  const S1 = mkOutput('S1', 700, 300);
  const S2 = mkOutput('S2', 700, 520);
  const S3 = mkOutput('S3', 700, 740);
  const Cout = mkOutput('Cout', 700, 960);
  return {
    nodes: [A0, B0, A1, B1, A2, B2, A3, B3, Cin, F0, F1, F2, F3, S0, S1, S2, S3, Cout],
    wires: [
      mkWire(A0.id, 0, F0.id, 0), mkWire(B0.id, 0, F0.id, 1), mkWire(Cin.id, 0, F0.id, 2),
      mkWire(A1.id, 0, F1.id, 0), mkWire(B1.id, 0, F1.id, 1), mkWire(F0.id, 1, F1.id, 2),
      mkWire(A2.id, 0, F2.id, 0), mkWire(B2.id, 0, F2.id, 1), mkWire(F1.id, 1, F2.id, 2),
      mkWire(A3.id, 0, F3.id, 0), mkWire(B3.id, 0, F3.id, 1), mkWire(F2.id, 1, F3.id, 2),
      mkWire(F0.id, 0, S0.id, 0),
      mkWire(F1.id, 0, S1.id, 0),
      mkWire(F2.id, 0, S2.id, 0),
      mkWire(F3.id, 0, S3.id, 0),
      mkWire(F3.id, 1, Cout.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// Gated SR Latch (NAND implementation, S/R/EN active high)
//   S' = NAND(S, EN) ; R' = NAND(R, EN) ; Q = NAND(S', Q') ; Q' = NAND(R', Q)
// EN=1 follows S/R; EN=0 holds. S=R=1 while EN=1 is the forbidden state.
// ------------------------------------------------------------
export function buildGatedSRLatch() {
  const S = mkInput('S', 80, 140);
  const R = mkInput('R', 80, 360);
  const EN = mkInput('EN', 80, 580);
  const GS = mkGate('NAND', 'NAND', 340, 180);  // S'
  const GR = mkGate('NAND', 'NAND', 340, 400);  // R'
  const N1 = mkGate('NAND', 'NAND', 620, 220);  // Q
  const N2 = mkGate('NAND', 'NAND', 620, 440);  // Q'
  const Q = mkOutput('Q', 920, 220);
  const Qn = mkOutput("Q'", 920, 440);
  return {
    nodes: [S, R, EN, GS, GR, N1, N2, Q, Qn],
    wires: [
      mkWire(S.id, 0, GS.id, 0), mkWire(EN.id, 0, GS.id, 1),
      mkWire(R.id, 0, GR.id, 0), mkWire(EN.id, 0, GR.id, 1),
      mkWire(GS.id, 0, N1.id, 0), mkWire(N2.id, 0, N1.id, 1),
      mkWire(GR.id, 0, N2.id, 0), mkWire(N1.id, 0, N2.id, 1),
      mkWire(N1.id, 0, Q.id, 0), mkWire(N2.id, 0, Qn.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// Gated D Latch (level-sensitive): Q follows D while EN=1, holds when EN=0
//   D' = NOT D ; S' = NAND(D, EN) ; R' = NAND(D', EN) ; NAND latch
// ------------------------------------------------------------
export function buildDLatch() {
  const D = mkInput('D', 80, 140);
  const EN = mkInput('EN', 80, 460);
  const ND = mkGate('NOT', 'NOT', 300, 240);
  const GS = mkGate('NAND', 'NAND', 520, 160);
  const GR = mkGate('NAND', 'NAND', 520, 360);
  const N1 = mkGate('NAND', 'NAND', 780, 180);
  const N2 = mkGate('NAND', 'NAND', 780, 400);
  const Q = mkOutput('Q', 1060, 180);
  const Qn = mkOutput("Q'", 1060, 400);
  return {
    nodes: [D, EN, ND, GS, GR, N1, N2, Q, Qn],
    wires: [
      mkWire(D.id, 0, ND.id, 0),
      mkWire(D.id, 0, GS.id, 0), mkWire(EN.id, 0, GS.id, 1),
      mkWire(ND.id, 0, GR.id, 0), mkWire(EN.id, 0, GR.id, 1),
      mkWire(GS.id, 0, N1.id, 0), mkWire(N2.id, 0, N1.id, 1),
      mkWire(GR.id, 0, N2.id, 0), mkWire(N1.id, 0, N2.id, 1),
      mkWire(N1.id, 0, Q.id, 0), mkWire(N2.id, 0, Qn.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// Positive-edge-triggered Master-Slave D Flip-Flop
//   Master latch: transparent while CLK=0 (gated by NCLK) ; Slave latch: transparent while
//   CLK=1. Q changes only on the rising edge of CLK.
// ------------------------------------------------------------
export function buildDFlipFlop() {
  const D = mkInput('D', 60, 100);
  const CLK = mkInput('CLK', 60, 560);
  const NCLK = mkGate('NOT', 'NOT', 260, 600);
  const ND = mkGate('NOT', 'NOT', 260, 180);
  const SM = mkGate('NAND', 'NAND', 480, 100);   // master S'
  const RM = mkGate('NAND', 'NAND', 480, 260);   // master R'
  const QM = mkGate('NAND', 'NAND', 720, 120);   // master Q
  const QMN = mkGate('NAND', 'NAND', 720, 300);  // master Q'
  const SS = mkGate('NAND', 'NAND', 960, 120);   // slave S'
  const RS = mkGate('NAND', 'NAND', 960, 320);   // slave R'
  const Q = mkGate('NAND', 'NAND', 1200, 140);
  const QN = mkGate('NAND', 'NAND', 1200, 360);
  const oQ = mkOutput('Q', 1460, 140);
  const oQN = mkOutput("Q'", 1460, 360);
  return {
    nodes: [D, CLK, NCLK, ND, SM, RM, QM, QMN, SS, RS, Q, QN, oQ, oQN],
    wires: [
      mkWire(CLK.id, 0, NCLK.id, 0),
      mkWire(D.id, 0, ND.id, 0),
      mkWire(D.id, 0, SM.id, 0), mkWire(NCLK.id, 0, SM.id, 1),
      mkWire(ND.id, 0, RM.id, 0), mkWire(NCLK.id, 0, RM.id, 1),
      mkWire(SM.id, 0, QM.id, 0), mkWire(QMN.id, 0, QM.id, 1),
      mkWire(RM.id, 0, QMN.id, 0), mkWire(QM.id, 0, QMN.id, 1),
      mkWire(QM.id, 0, SS.id, 0), mkWire(CLK.id, 0, SS.id, 1),
      mkWire(QMN.id, 0, RS.id, 0), mkWire(CLK.id, 0, RS.id, 1),
      mkWire(SS.id, 0, Q.id, 0), mkWire(QN.id, 0, Q.id, 1),
      mkWire(RS.id, 0, QN.id, 0), mkWire(Q.id, 0, QN.id, 1),
      mkWire(Q.id, 0, oQ.id, 0), mkWire(QN.id, 0, oQN.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// Master-Slave JK Flip-Flop (positive edge triggered)
//   Master is enabled while CLK=0 (NCLK), slave while CLK=1.
//   S_m' = NAND(J, NCLK, Q') ; R_m' = NAND(K, NCLK, Q)  -> J=K=1 toggles on the rising edge
// ------------------------------------------------------------
export function buildJKFlipFlop() {
  const J = mkInput('J', 60, 80);
  const K = mkInput('K', 60, 260);
  const CLK = mkInput('CLK', 60, 620);
  const NCLK = mkGate('NOT', 'NOT', 260, 660);
  const SM = mkGate('NAND3', 'NAND3', 500, 80);
  const RM = mkGate('NAND3', 'NAND3', 500, 280);
  const QM = mkGate('NAND', 'NAND', 740, 100);
  const QMN = mkGate('NAND', 'NAND', 740, 300);
  const SS = mkGate('NAND', 'NAND', 980, 100);
  const RS = mkGate('NAND', 'NAND', 980, 320);
  const Q = mkGate('NAND', 'NAND', 1220, 120);
  const QN = mkGate('NAND', 'NAND', 1220, 340);
  const oQ = mkOutput('Q', 1480, 120);
  const oQN = mkOutput("Q'", 1480, 340);
  return {
    nodes: [J, K, CLK, NCLK, SM, RM, QM, QMN, SS, RS, Q, QN, oQ, oQN],
    wires: [
      mkWire(CLK.id, 0, NCLK.id, 0),
      // feedback from the slave outputs into the master gating
      mkWire(J.id, 0, SM.id, 0), mkWire(NCLK.id, 0, SM.id, 1), mkWire(QN.id, 0, SM.id, 2),
      mkWire(K.id, 0, RM.id, 0), mkWire(NCLK.id, 0, RM.id, 1), mkWire(Q.id, 0, RM.id, 2),
      mkWire(SM.id, 0, QM.id, 0), mkWire(QMN.id, 0, QM.id, 1),
      mkWire(RM.id, 0, QMN.id, 0), mkWire(QM.id, 0, QMN.id, 1),
      mkWire(QM.id, 0, SS.id, 0), mkWire(CLK.id, 0, SS.id, 1),
      mkWire(QMN.id, 0, RS.id, 0), mkWire(CLK.id, 0, RS.id, 1),
      mkWire(SS.id, 0, Q.id, 0), mkWire(QN.id, 0, Q.id, 1),
      mkWire(RS.id, 0, QN.id, 0), mkWire(Q.id, 0, QN.id, 1),
      mkWire(Q.id, 0, oQ.id, 0), mkWire(QN.id, 0, oQN.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// T Flip-Flop (positive edge): JK master-slave with J = K = T
// ------------------------------------------------------------
export function buildTFlipFlop() {
  const T = mkInput('T', 60, 140);
  const CLK = mkInput('CLK', 60, 620);
  const NCLK = mkGate('NOT', 'NOT', 260, 660);
  const SM = mkGate('NAND3', 'NAND3', 500, 80);
  const RM = mkGate('NAND3', 'NAND3', 500, 280);
  const QM = mkGate('NAND', 'NAND', 740, 100);
  const QMN = mkGate('NAND', 'NAND', 740, 300);
  const SS = mkGate('NAND', 'NAND', 980, 100);
  const RS = mkGate('NAND', 'NAND', 980, 320);
  const Q = mkGate('NAND', 'NAND', 1220, 120);
  const QN = mkGate('NAND', 'NAND', 1220, 340);
  const oQ = mkOutput('Q', 1480, 120);
  const oQN = mkOutput("Q'", 1480, 340);
  return {
    nodes: [T, CLK, NCLK, SM, RM, QM, QMN, SS, RS, Q, QN, oQ, oQN],
    wires: [
      mkWire(CLK.id, 0, NCLK.id, 0),
      mkWire(T.id, 0, SM.id, 0), mkWire(NCLK.id, 0, SM.id, 1), mkWire(QN.id, 0, SM.id, 2),
      mkWire(T.id, 0, RM.id, 0), mkWire(NCLK.id, 0, RM.id, 1), mkWire(Q.id, 0, RM.id, 2),
      mkWire(SM.id, 0, QM.id, 0), mkWire(QMN.id, 0, QM.id, 1),
      mkWire(RM.id, 0, QMN.id, 0), mkWire(QM.id, 0, QMN.id, 1),
      mkWire(QM.id, 0, SS.id, 0), mkWire(CLK.id, 0, SS.id, 1),
      mkWire(QMN.id, 0, RS.id, 0), mkWire(CLK.id, 0, RS.id, 1),
      mkWire(SS.id, 0, Q.id, 0), mkWire(QN.id, 0, Q.id, 1),
      mkWire(RS.id, 0, QN.id, 0), mkWire(Q.id, 0, QN.id, 1),
      mkWire(Q.id, 0, oQ.id, 0), mkWire(QN.id, 0, oQN.id, 0),
    ],
  };
}

// ------------------------------------------------------------
// Flip-flop / latch presets still on the syllabus wish-list (not built yet):
//   2-bit/4-bit asynchronous counters, 4-bit synchronous counter, up/down
//   counter, SISO/SIPO/PISO/PIPO shift registers, ring & Johnson counters,
//   2-bit/4-bit ALU, carry-lookahead adder, BCD-to-7-segment decoder,
//   1-bit/4-bit comparator, 8:1 MUX, 4:16 decoder, 555 astable.
// They need clocked state elements that this 2-valued, single-pass engine
// only approximates through fixpoint settling; see README notes.
// ------------------------------------------------------------
export const PRESETS = [
  { key: 'half-adder', label: 'Half Adder', build: buildHalfAdder },
  { key: 'full-adder', label: 'Full Adder', build: buildFullAdder },
  { key: 'half-subtractor', label: 'Half Subtractor', build: buildHalfSubtractor },
  { key: 'full-subtractor', label: 'Full Subtractor', build: buildFullSubtractor },
  { key: 'rca4', label: '4-bit Ripple Adder', build: buildRca4 },
  { key: 'mux', label: '2:1 MUX', build: buildMux2 },
  { key: 'mux4', label: '4:1 MUX', build: buildMux4 },
  { key: 'decoder', label: '2-4 Decoder', build: buildDecoder24 },
  { key: 'decoder38', label: '3-8 Decoder', build: buildDecoder38 },
  { key: 'demux14', label: '1-4 Demux', build: buildDemux14 },
  { key: 'encoder42', label: '4-2 Encoder', build: buildEncoder42 },
  { key: 'priority-encoder', label: 'Priority Encoder', build: buildPriorityEncoder42 },
  { key: 'comparator2', label: '2-bit Comparator', build: buildComparator2 },
  { key: 'parity4', label: '4-bit Parity Gen', build: buildParityGen4 },
  { key: 'sr-latch', label: 'SR Latch (NOR)', build: buildSRLatch },
  { key: 'gated-sr-latch', label: 'Gated SR Latch', build: buildGatedSRLatch },
  { key: 'd-latch', label: 'D Latch', build: buildDLatch },
  { key: 'd-flip-flop', label: 'D Flip-Flop (M-S)', build: buildDFlipFlop },
  { key: 'jk-flip-flop', label: 'JK Flip-Flop (M-S)', build: buildJKFlipFlop },
  { key: 't-flip-flop', label: 'T Flip-Flop', build: buildTFlipFlop },
];
