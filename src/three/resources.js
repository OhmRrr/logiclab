// ============================================================
// LogicLab 3D — shared GPU resources
// Everything here is created ONCE per page load and reused by every
// chip, pin, LED, switch and wire. Per-object geometry is only created
// for wires (each wire is its own TubeGeometry along a curve) and is
// disposed when the wire goes away.
// ============================================================
import * as THREE from 'three';
import { GATE_DEFS } from '../simulator.js';

// ---------- world layout ----------
// Preset / node coordinates are 2D pixels (same data as the 2D sandbox).
// The 3D workbench maps:  world X = x * PX,  world Z = y * PX.
export const PX = 0.02;

export const CHIP_W = 1.9;      // X
export const CHIP_H = 0.3;      // Y
export const CHIP_D = 1.45;     // Z
export const CHIP_Y = 0.17;     // chip centre height (bottom sits just above the bench)
export const CHIP_TOP_Y = CHIP_Y + CHIP_H / 2 + 0.012;

export const PIN_LEN = 0.28;
export const PIN_R = 0.04;
export const PIN_Y = 0.2;       // pins + wire attach height

export const SWITCH_PORT_DX = 0.8;   // INPUT switch: output pin sits to the right
export const LED_PORT_DX = 0.5;      // OUTPUT LED: input pin sits to the left (touches the socket)

export const BENCH = { cx: 15, cz: 10, w: 72, d: 52 };

// Port Z offsets along the chip edge
export function portZOffsets(count) {
  if (count <= 1) return [0];
  if (count === 2) return [-0.34, 0.34];
  if (count === 3) return [-0.44, 0, 0.44];
  return [-0.51, -0.17, 0.17, 0.51];
}

export function portWorldPos(node, port, dir) {
  const x = node.x * PX;
  const z = node.y * PX;
  if (node.type === 'INPUT') return { x: x + SWITCH_PORT_DX, y: PIN_Y, z };
  if (node.type === 'OUTPUT') return { x: x - LED_PORT_DX, y: PIN_Y, z };
  const def = GATE_DEFS[node.type] || { inputs: 1, outputs: 1 };
  if (dir === 'out') {
    const off = portZOffsets(def.outputs);
    return { x: x + CHIP_W / 2 + PIN_LEN, y: PIN_Y, z: z + (off[port] || 0) };
  }
  const off = portZOffsets(def.inputs);
  return { x: x - CHIP_W / 2 - PIN_LEN, y: PIN_Y, z: z + (off[port] || 0) };
}

// All ports of a circuit as a flat list (used for pins, hit-testing, wires).
export function portsOfNodes(nodes) {
  const out = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type === 'INPUT') {
      out.push({ nodeId: n.id, port: 0, dir: 'out' });
    } else if (n.type === 'OUTPUT') {
      out.push({ nodeId: n.id, port: 0, dir: 'in' });
    } else {
      const def = GATE_DEFS[n.type];
      if (!def) continue;
      for (let p = 0; p < def.inputs; p++) out.push({ nodeId: n.id, port: p, dir: 'in' });
      for (let p = 0; p < def.outputs; p++) out.push({ nodeId: n.id, port: p, dir: 'out' });
    }
  }
  return out;
}

// ============================================================
// Geometries (shared, never disposed)
// ============================================================
function makeChipGeometry() {
  // Rounded-rectangle extrusion with a small bevel → soft beveled DIP body.
  const w = CHIP_W;
  const d = CHIP_D;
  const r = 0.16;
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -d / 2);
  s.lineTo(w / 2 - r, -d / 2);
  s.quadraticCurveTo(w / 2, -d / 2, w / 2, -d / 2 + r);
  s.lineTo(w / 2, d / 2 - r);
  s.quadraticCurveTo(w / 2, d / 2, w / 2 - r, d / 2);
  s.lineTo(-w / 2 + r, d / 2);
  s.quadraticCurveTo(-w / 2, d / 2, -w / 2, d / 2 - r);
  s.lineTo(-w / 2, -d / 2 + r);
  s.quadraticCurveTo(-w / 2, -d / 2, -w / 2 + r, -d / 2);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: CHIP_H - 0.1,
    bevelEnabled: true,
    bevelSegments: 1,
    steps: 1,
    bevelSize: 0.045,
    bevelThickness: 0.05,
    curveSegments: 3,
  });
  g.rotateX(-Math.PI / 2);   // lie flat on the workbench, thickness along +Y
  g.center();
  g.computeVertexNormals();
  return g;
}

export const GEO = {
  chip: makeChipGeometry(),
  // pins stick out horizontally along X
  pin: new THREE.CylinderGeometry(PIN_R, PIN_R, PIN_LEN, 6, 1).rotateZ(Math.PI / 2),
  // label decal lying flat on the chip top
  chipLabel: new THREE.PlaneGeometry(CHIP_W - 0.26, CHIP_D - 0.24).rotateX(-Math.PI / 2),
  // label decal lying flat on the bench in front of a switch / LED
  ioLabel: new THREE.PlaneGeometry(1.5, 0.62).rotateX(-Math.PI / 2),
  // LED parts
  ledSocket: new THREE.CylinderGeometry(0.2, 0.25, 0.12, 10, 1),
  ledBulb: new THREE.SphereGeometry(0.16, 12, 10),
  ledGlow: new THREE.SphereGeometry(0.215, 12, 10),
  // toggle lever: origin at the pivot (bottom), so rotation.x tilts it
  lever: new THREE.CylinderGeometry(0.05, 0.075, 0.42, 6, 1).translate(0, 0.21, 0),
  // small solder bead marking each wire attach point
  pinTip: new THREE.SphereGeometry(0.065, 6, 5),
  // floor
  floor: new THREE.PlaneGeometry(BENCH.w, BENCH.d).rotateX(-Math.PI / 2),
  // unit cylinder along +Y (radius 1, length 1): scaled to draw the wire preview
  unitWire: new THREE.CylinderGeometry(1, 1, 1, 6, 1),
  // signal-pulse spark (pooled InstancedMesh in Sandbox3D)
  spark: new THREE.SphereGeometry(0.085, 8, 6),
};

// ============================================================
// Materials (shared, never disposed)
// ============================================================
export const MAT = {
  chip: new THREE.MeshStandardMaterial({ color: '#141D2C', roughness: 0.8, metalness: 0.1 }),
  chipSelected: new THREE.MeshStandardMaterial({
    color: '#1B2B40', roughness: 0.75, metalness: 0.1, emissive: '#0E7490', emissiveIntensity: 0.35,
  }),
  pin: new THREE.MeshStandardMaterial({ color: '#9AA8BA', roughness: 0.4, metalness: 0.7 }),
  pinTip: new THREE.MeshStandardMaterial({
    color: '#38BDF8', emissive: '#0E7490', emissiveIntensity: 0.45, roughness: 0.4, metalness: 0.3,
  }),
  base: new THREE.MeshStandardMaterial({ color: '#1B2637', roughness: 0.8, metalness: 0.1 }),
  // white so per-instance colour (Instances) tints it
  lever: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.45, metalness: 0.35 }),
  ledBulb: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.25, metalness: 0.05 }),
  ledSocket: new THREE.MeshStandardMaterial({ color: '#26344A', roughness: 0.6, metalness: 0.3 }),
  ledGlow: new THREE.MeshStandardMaterial({
    color: '#22D3EE', emissive: '#22D3EE', emissiveIntensity: 2.2, roughness: 0.4, metalness: 0.0,
    transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false,
  }),
  wire: new THREE.MeshStandardMaterial({ color: '#1E293B', roughness: 0.85, metalness: 0.05 }),
  wireOn: new THREE.MeshStandardMaterial({
    color: '#0E7490', roughness: 0.6, metalness: 0.05, emissive: '#22D3EE', emissiveIntensity: 1.0,
  }),
  // Temporarily swapped onto changed wires while a signal pulse runs. Their
  // emissiveIntensity is ramped globally by the pulse driver (useFrame).
  wirePulseOn: new THREE.MeshStandardMaterial({
    color: '#0E7490', roughness: 0.6, metalness: 0.05, emissive: '#67E8F9', emissiveIntensity: 1.0,
  }),
  wirePulseOff: new THREE.MeshStandardMaterial({
    color: '#334155', roughness: 0.7, metalness: 0.05, emissive: '#38BDF8', emissiveIntensity: 0.0,
  }),
  // spark travelling along a wire during a pulse (unlit, never tone-mapped)
  spark: new THREE.MeshBasicMaterial({ color: '#A5F3FC', toneMapped: false }),
  // 3D-only Signal Trace mode: every wire / chip on the forward path from the
  // selected node lights up amber, and slow "probe" sparks loop along it.
  wireTrace: new THREE.MeshStandardMaterial({
    color: '#78350F', roughness: 0.5, metalness: 0.05, emissive: '#F59E0B', emissiveIntensity: 1.35,
  }),
  chipTrace: new THREE.MeshStandardMaterial({
    color: '#1F2A3D', roughness: 0.75, metalness: 0.1, emissive: '#B45309', emissiveIntensity: 0.55,
  }),
  traceSpark: new THREE.MeshBasicMaterial({ color: '#FDE68A', toneMapped: false }),
  preview: new THREE.MeshStandardMaterial({
    color: '#22D3EE', emissive: '#22D3EE', emissiveIntensity: 0.9, roughness: 0.5, metalness: 0.0,
    transparent: true, opacity: 0.9,
  }),
  floor: new THREE.MeshStandardMaterial({ color: '#0C1424', roughness: 0.95, metalness: 0.0 }),
};

// Objects that must never intercept pointer raycasts (decals, previews, floor)
export const NO_RAYCAST = () => null;

// ============================================================
// Canvas-texture labels (cached per gate type / per IO label)
// ============================================================
const DISPLAY = {
  AND: 'AND', OR: 'OR', NOT: 'NOT', NAND: 'NAND', NOR: 'NOR', XOR: 'XOR', XNOR: 'XNOR',
  BUFFER: 'BUF', AND3: 'AND3', AND4: 'AND4', OR3: 'OR3', OR4: 'OR4', NAND3: 'NAND3',
  NOR3: 'NOR3', XOR3: 'XOR3', PARITY: 'XOR4', TRI: 'TRI-STATE', OC: 'OPEN-COLL',
  SCHMITT: 'SCHMITT', TG: 'T-GATE', HA: 'HALF ADD', FA: 'FULL ADD',
  PULSE: 'PULSE', CONST1: 'CONST 1', CONST0: 'CONST 0',
};

function fitFont(ctx, text, maxWidth, startPx, weight) {
  let size = startPx;
  for (;;) {
    ctx.font = weight + ' ' + size + 'px "JetBrains Mono", "Inter", ui-monospace, monospace';
    if (size <= 10 || ctx.measureText(text).width <= maxWidth) return size;
    size -= 2;
  }
}

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

const gateTexCache = new Map();
const ioLabelCache = new Map();

// Chip-top decal: big gate name + divider + pin caption.
export function gateLabelTexture(type) {
  let tex = gateTexCache.get(type);
  if (tex) return tex;
  const def = GATE_DEFS[type] || { inputs: 0, outputs: 0 };
  const name = DISPLAY[type] || def.label || type;
  const caption = (type === 'HA' || type === 'FA')
    ? 'SUM · CARRY'
    : type === 'PULSE' ? 'CLOCK SOURCE'
      : (type === 'CONST1' || type === 'CONST0') ? 'CONSTANT'
        : def.inputs + ' IN · ' + def.outputs + ' OUT';
  tex = canvasTexture(256, 192, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    // pin-1 marker
    ctx.fillStyle = 'rgba(34, 211, 238, 0.55)';
    ctx.beginPath();
    ctx.arc(26, 26, 6, 0, Math.PI * 2);
    ctx.fill();
    // main label
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#E2E8F0';
    fitFont(ctx, name, w - 44, 66, 800);
    ctx.fillText(name, w / 2, h * 0.42);
    // divider
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(46, h * 0.63);
    ctx.lineTo(w - 46, h * 0.63);
    ctx.stroke();
    // caption
    ctx.fillStyle = 'rgba(103, 232, 249, 0.85)';
    ctx.font = '700 21px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(caption, w / 2, h * 0.79);
  });
  gateTexCache.set(type, tex);
  return tex;
}

// Bench decal for switches / LEDs ("A", "CLK", "Q'", ...).
export function ioLabelTexture(kind, label) {
  const key = kind + ':' + label;
  let tex = ioLabelCache.get(key);
  if (tex) return tex;
  tex = canvasTexture(256, 106, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = kind === 'in' ? '#CBD5E1' : '#67E8F9';
    fitFont(ctx, label, w - 24, 68, 700);
    ctx.fillText(label, w / 2, h * 0.54);
  });
  ioLabelCache.set(key, tex);
  return tex;
}

// ============================================================
// Wires — a cubic Bézier that arches over the bench. The same curve feeds the
// tube geometry, the knife cutter's screen-space polyline and the signal
// pulses, so what you see is always what gets cut / lit.
// ============================================================
export const WIRE_ARCH_MAX = 0.6;     // world units: highest arch above the pins
export const WIRE_TUBE_SEGMENTS = 20; // tube length subdivisions
export const WIRE_RADIAL = 6;         // tube cross-section sides
// 3D-only stacked "lanes": each wire gets a lane (by its index in the circuit)
// and its arch is raised by lane * WIRE_LANE_STEP, so wires cross at visibly
// different heights above the bench instead of overlapping in one plane.
export const WIRE_LANE_COUNT = 4;
export const WIRE_LANE_STEP = 0.24;

export function wireLane(index) {
  const i = Number.isFinite(index) ? Math.abs(Math.floor(index)) : 0;
  return (i % WIRE_LANE_COUNT) * WIRE_LANE_STEP;
}

export function wireCurve(a, b, lane) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const dist = Math.hypot(dx, dz);
  // Peak height above the pin line. Lifting the control points by 4/3 of the
  // target puts the curve's apex (t = 0.5) at exactly that height. The 3D lane
  // height is added on top of the base arch.
  const arch = Math.min(WIRE_ARCH_MAX, dist * 0.15) + Math.max(0, lane || 0);
  const lift = arch * (4 / 3);
  const p0 = new THREE.Vector3(a.x, a.y, a.z);
  const c1 = new THREE.Vector3(a.x + dx / 3, a.y + lift, a.z + dz / 3);
  const c2 = new THREE.Vector3(b.x - dx / 3, b.y + lift, b.z - dz / 3);
  const p3 = new THREE.Vector3(b.x, b.y, b.z);
  return new THREE.CubicBezierCurve3(p0, c1, c2, p3);
}

export function buildWireGeometry(a, b, lane) {
  return new THREE.TubeGeometry(wireCurve(a, b, lane), WIRE_TUBE_SEGMENTS, 0.038, WIRE_RADIAL, false);
}
