// ============================================================
// LogicLab — hover-tooltip copy for components and ports
// (pure data + tiny helpers; no rendering, no simulator changes)
// ============================================================
import { GATE_DEFS } from './simulator.js';

export const GATE_NAMES = {
  AND: 'AND gate',
  OR: 'OR gate',
  NOT: 'NOT gate',
  NAND: 'NAND gate',
  NOR: 'NOR gate',
  XOR: 'XOR gate',
  XNOR: 'XNOR gate',
  BUFFER: 'Buffer',
  AND3: '3-input AND gate',
  AND4: '4-input AND gate',
  OR3: '3-input OR gate',
  OR4: '4-input OR gate',
  NAND3: '3-input NAND gate',
  NOR3: '3-input NOR gate',
  XOR3: '3-input XOR gate',
  PARITY: 'Parity gate (4 inputs)',
  TRI: 'Tri-state buffer',
  OC: 'Open-collector inverter',
  SCHMITT: 'Schmitt trigger',
  TG: 'Transmission gate',
  HA: 'Half-adder cell',
  FA: 'Full-adder cell',
  INPUT: 'Input switch',
  OUTPUT: 'Output LED',
  PULSE: 'Pulse generator (clock)',
  CONST1: 'Constant 1 source',
  CONST0: 'Constant 0 source',
};

// One-line truth-table hint per component.
export const GATE_HINTS = {
  AND: 'Output 1 only when both inputs are 1',
  OR: 'Output 0 only when both inputs are 0',
  NOT: 'Output is the opposite of the input',
  NAND: 'Output 0 only when both inputs are 1',
  NOR: 'Output 1 only when both inputs are 0',
  XOR: 'Output 1 when the inputs differ',
  XNOR: 'Output 1 when the inputs match',
  BUFFER: 'Output follows the input',
  AND3: 'Output 1 only when all three inputs are 1',
  AND4: 'Output 1 only when all four inputs are 1',
  OR3: 'Output 0 only when all three inputs are 0',
  OR4: 'Output 0 only when all four inputs are 0',
  NAND3: 'Output 0 only when all three inputs are 1',
  NOR3: 'Output 1 only when all three inputs are 0',
  XOR3: 'Output 1 when an odd number of inputs are 1',
  PARITY: 'Output 1 when an odd number of inputs are 1',
  TRI: 'Passes A when EN = 1; Hi-Z (shown as 0) when EN = 0',
  OC: 'Inverts A when EN = 1; Hi-Z (shown as 0) when EN = 0',
  SCHMITT: 'Buffer with hysteresis — switches at two thresholds',
  TG: 'Pass gate: passes A when EN = 1, open when EN = 0',
  HA: 'Sum = A ⊕ B · Carry = A · B',
  FA: 'Sum = A ⊕ B ⊕ Cin · Carry = majority(A, B, Cin)',
  INPUT: 'Click to toggle between 0 and 1',
  OUTPUT: 'Lit when its input wire carries 1',
  PULSE: 'Square wave at the set frequency — wire it to a CLK / EN input',
  CONST1: 'Always drives logic 1',
  CONST0: 'Always drives logic 0',
};

const INPUT_NAMES = ['A', 'B', 'C', 'D'];

export function gateName(type) {
  return GATE_NAMES[type] || (GATE_DEFS[type] && GATE_DEFS[type].label) || type;
}

export function gateHint(type) {
  return GATE_HINTS[type] || '';
}

// Tooltip for a whole component: { title, hint } or null.
export function componentTooltip(node) {
  if (!node) return null;
  if (node.type === 'INPUT') return { title: 'Input switch (' + node.label + ')', hint: 'Click to toggle between 0 and 1' };
  if (node.type === 'OUTPUT') return { title: 'Output LED (' + node.label + ')', hint: 'Lit when its input wire carries 1' };
  if (node.type === 'PULSE') {
    const hz = node.hz || 1;
    const state = node.running === false ? 'paused at ' + (node.state ? '1' : '0') : 'running at ' + hz + ' Hz';
    return { title: 'Pulse generator (' + node.label + ')', hint: 'Clock source — ' + state };
  }
  if (node.type === 'CONST1') return { title: 'Constant 1 source', hint: 'Always drives logic 1' };
  if (node.type === 'CONST0') return { title: 'Constant 0 source', hint: 'Always drives logic 0' };
  const name = gateName(node.type);
  return { title: name, hint: gateHint(node.type) };
}

// Tooltip for a pin: short label such as "Input A", "Output", "Sum", "Carry".
export function portLabel(node, port, dir) {
  if (!node) return dir === 'out' ? 'Output' : 'Input';
  if (node.type === 'INPUT') return 'Output (switch)';
  if (node.type === 'OUTPUT') return 'Input (LED)';
  if (node.type === 'PULSE') return 'Output (square wave)';
  if (node.type === 'CONST1' || node.type === 'CONST0') return 'Output (constant)';
  const def = GATE_DEFS[node.type];
  if (!def) return dir === 'out' ? 'Output' : 'Input';
  if (dir === 'out') {
    if (def.outputs === 2) return port === 0 ? 'Sum' : 'Carry';
    return 'Output';
  }
  if (def.inputs === 1) return 'Input';
  return 'Input ' + (INPUT_NAMES[port] || String(port + 1));
}
