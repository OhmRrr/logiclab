// ============================================================
// LogicLab — circuit JSON export / import (shared by the 2D and 3D sandboxes)
//
// One shape for both views:
//   {
//     "app": "logiclab", "version": 1, "exportedAt": "<ISO date>",
//     "nodes": [{ "id", "type", "label", "x", "y", "state"?, "prevValue"? }],
//     "wires": [{ "id", "from", "fromPort", "to", "toPort" }]
//   }
// x / y are the 2D schematic pixels used by both sandboxes (3D maps them
// with PX). Import validates everything against the simulator's GATE_DEFS
// and rejects malformed files with a specific, human-readable message.
// ============================================================
import { GATE_DEFS } from './simulator.js';

export const CIRCUIT_FILE_VERSION = 1;
export const CIRCUIT_FILENAME = 'logiclab-circuit.json';
export const PULSE_MIN_HZ = 0.5;
export const PULSE_MAX_HZ = 10;
export const PULSE_DEFAULT_HZ = 1;

// Clamp any pulse frequency to the supported 0.5 .. 10 Hz range.
export function normalizeHz(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return PULSE_DEFAULT_HZ;
  if (n < PULSE_MIN_HZ) return PULSE_MIN_HZ;
  if (n > PULSE_MAX_HZ) return PULSE_MAX_HZ;
  return n;
}
const MAX_NODES = 400;
const MAX_WIRES = 800;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}
function short(v) {
  const s = typeof v === 'string' ? v : String(v);
  return s.length > 24 ? s.slice(0, 24) + '…' : s;
}

export function exportCircuitObject(nodes, wires) {
  const outNodes = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const o = { id: n.id, type: n.type, label: n.label, x: n.x, y: n.y };
    if (n.type === 'INPUT' || n.type === 'PULSE') o.state = n.state ? 1 : 0;
    if (n.type === 'PULSE') {
      o.hz = normalizeHz(n.hz);
      o.running = n.running !== false;
    }
    if (n.prevValue === 0 || n.prevValue === 1) o.prevValue = n.prevValue;
    outNodes.push(o);
  }
  const outWires = [];
  for (let i = 0; i < wires.length; i++) {
    const w = wires[i];
    outWires.push({ id: w.id, from: w.from, fromPort: w.fromPort, to: w.to, toPort: w.toPort });
  }
  return {
    app: 'logiclab',
    version: CIRCUIT_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    nodes: outNodes,
    wires: outWires,
  };
}

export function circuitToJSON(nodes, wires) {
  return JSON.stringify(exportCircuitObject(nodes, wires), null, 2);
}

// Validate an already-parsed object. Returns { ok: true, nodes, wires }
// with fresh, sanitised copies, or { ok: false, error }.
export function validateCircuit(data) {
  if (!isObj(data)) {
    return { ok: false, error: 'The file is not a LogicLab circuit (expected a JSON object at the top level).' };
  }
  if (data.app !== undefined && data.app !== 'logiclab') {
    return { ok: false, error: 'This file was not exported by LogicLab ("app" is "' + short(data.app) + '").' };
  }
  if (data.version !== undefined) {
    if (typeof data.version !== 'number' || !Number.isInteger(data.version) || data.version < 1) {
      return { ok: false, error: 'Unsupported circuit file version: ' + short(data.version) + '.' };
    }
    if (data.version > CIRCUIT_FILE_VERSION) {
      return { ok: false, error: 'This file was saved by a newer LogicLab (version ' + data.version + '); this version reads up to ' + CIRCUIT_FILE_VERSION + '.' };
    }
  }
  if (!Array.isArray(data.nodes) || !Array.isArray(data.wires)) {
    return { ok: false, error: 'The file is missing the "nodes" and "wires" arrays.' };
  }
  if (data.nodes.length > MAX_NODES) {
    return { ok: false, error: 'Too many components (' + data.nodes.length + '; the limit is ' + MAX_NODES + ').' };
  }
  if (data.wires.length > MAX_WIRES) {
    return { ok: false, error: 'Too many wires (' + data.wires.length + '; the limit is ' + MAX_WIRES + ').' };
  }

  const nodes = [];
  const byId = {};
  for (let i = 0; i < data.nodes.length; i++) {
    const raw = data.nodes[i];
    const at = 'nodes[' + i + ']';
    if (!isObj(raw)) return { ok: false, error: at + ': expected an object.' };
    if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 64) {
      return { ok: false, error: at + '.id: expected a non-empty string (max 64 characters).' };
    }
    if (byId[raw.id]) return { ok: false, error: at + '.id: duplicate component id "' + short(raw.id) + '".' };
    if (typeof raw.type !== 'string' || !GATE_DEFS[raw.type]) {
      return { ok: false, error: at + '.type: unknown component "' + short(raw.type) + '".' };
    }
    if (!isFiniteNum(raw.x) || !isFiniteNum(raw.y)) {
      return { ok: false, error: at + ': "x" and "y" must be numbers.' };
    }
    if (Math.abs(raw.x) > 100000 || Math.abs(raw.y) > 100000) {
      return { ok: false, error: at + ': position is out of range (±100000).' };
    }
    if (raw.label !== undefined && typeof raw.label !== 'string') {
      return { ok: false, error: at + '.label: expected a string.' };
    }
    if (raw.state !== undefined && raw.state !== 0 && raw.state !== 1) {
      return { ok: false, error: at + '.state: expected 0 or 1.' };
    }
    if (raw.prevValue !== undefined && raw.prevValue !== 0 && raw.prevValue !== 1) {
      return { ok: false, error: at + '.prevValue: expected 0 or 1.' };
    }
    if (raw.hz !== undefined && !isFiniteNum(raw.hz)) {
      return { ok: false, error: at + '.hz: expected a number (0.5 to 10 Hz).' };
    }
    if (raw.running !== undefined && typeof raw.running !== 'boolean') {
      return { ok: false, error: at + '.running: expected true or false.' };
    }
    const fallback = raw.type === 'INPUT' ? 'IN'
      : raw.type === 'OUTPUT' ? 'OUT'
        : raw.type === 'CONST1' ? '1'
          : raw.type === 'CONST0' ? '0'
            : raw.type;
    const label = typeof raw.label === 'string' && raw.label.trim().length > 0
      ? raw.label.trim().slice(0, 24)
      : fallback;
    const node = { id: raw.id, type: raw.type, label, x: raw.x, y: raw.y, state: raw.state === 1 ? 1 : 0 };
    if (raw.type === 'PULSE') {
      node.hz = normalizeHz(raw.hz === undefined ? PULSE_DEFAULT_HZ : raw.hz);
      node.running = raw.running !== false;
    }
    if (raw.prevValue === 0 || raw.prevValue === 1) node.prevValue = raw.prevValue;
    byId[raw.id] = node;
    nodes.push(node);
  }

  const wires = [];
  const seenWire = {};
  for (let i = 0; i < data.wires.length; i++) {
    const raw = data.wires[i];
    const at = 'wires[' + i + ']';
    if (!isObj(raw)) return { ok: false, error: at + ': expected an object.' };
    if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 64) {
      return { ok: false, error: at + '.id: expected a non-empty string (max 64 characters).' };
    }
    if (seenWire[raw.id]) return { ok: false, error: at + '.id: duplicate wire id "' + short(raw.id) + '".' };
    const fromNode = typeof raw.from === 'string' ? byId[raw.from] : null;
    const toNode = typeof raw.to === 'string' ? byId[raw.to] : null;
    if (!fromNode) return { ok: false, error: at + '.from: component "' + short(raw.from) + '" does not exist.' };
    if (!toNode) return { ok: false, error: at + '.to: component "' + short(raw.to) + '" does not exist.' };
    if (raw.from === raw.to) return { ok: false, error: at + ': a wire cannot connect a component to itself.' };
    const fromDef = GATE_DEFS[fromNode.type];
    const toDef = GATE_DEFS[toNode.type];
    if (!Number.isInteger(raw.fromPort) || raw.fromPort < 0 || raw.fromPort >= fromDef.outputs) {
      return { ok: false, error: at + '.fromPort: "' + short(fromNode.label) + '" (' + fromNode.type + ') has ' + fromDef.outputs + ' output(s), so the port must be 0' + (fromDef.outputs > 1 ? '–' + (fromDef.outputs - 1) : '') + '.' };
    }
    if (!Number.isInteger(raw.toPort) || raw.toPort < 0 || raw.toPort >= toDef.inputs) {
      return { ok: false, error: at + '.toPort: "' + short(toNode.label) + '" (' + toNode.type + ') has ' + toDef.inputs + ' input(s), so the port must be 0' + (toDef.inputs > 1 ? '–' + (toDef.inputs - 1) : '') + '.' };
    }
    seenWire[raw.id] = true;
    wires.push({ id: raw.id, from: raw.from, fromPort: raw.fromPort, to: raw.to, toPort: raw.toPort });
  }

  return { ok: true, nodes, wires };
}

export function parseCircuitText(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The file is not valid JSON.' };
  }
  return validateCircuit(data);
}

// Read + validate a File / Blob from an <input type="file">.
export function readCircuitFile(file) {
  return new Promise((resolve) => {
    if (!file) { resolve({ ok: false, error: 'No file selected.' }); return; }
    if (file.size > MAX_FILE_BYTES) {
      resolve({ ok: false, error: 'The file is too large to be a LogicLab circuit (max 2 MB).' });
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => resolve({ ok: false, error: 'The file could not be read.' });
    reader.onload = () => resolve(parseCircuitText(String(reader.result || '')));
    reader.readAsText(file);
  });
}

// Trigger a browser download of the circuit as logiclab-circuit.json.
export function downloadCircuit(nodes, wires, filename = CIRCUIT_FILENAME) {
  const blob = new Blob([circuitToJSON(nodes, wires)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
