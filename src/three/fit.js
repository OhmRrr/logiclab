// ============================================================
// LogicLab 3D — fit-to-view math (pure, no Three.js objects)
//
// Bounds cover every chip / switch / LED footprint plus the head-room the
// arched wires need. The camera keeps its current orbit direction and only
// changes distance + target so the framing stays familiar.
// ============================================================
import { PX, CHIP_W, PIN_LEN, PIN_Y, BENCH, WIRE_ARCH_MAX } from './resources.js';

export { WIRE_ARCH_MAX };
export const FIT_MARGIN = 1.14;   // ~14% breathing room around the circuit

// Axis-aligned bounds (world units) of all components, or a default patch
// of bench when the circuit is empty.
export function circuitBounds(nodes) {
  if (!nodes || nodes.length === 0) {
    return {
      minX: BENCH.cx - 9, maxX: BENCH.cx + 9,
      minZ: BENCH.cz - 6.5, maxZ: BENCH.cz + 6.5,
      topY: 1.0, empty: true,
    };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let hasGate = false;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const x = n.x * PX;
    const z = n.y * PX;
    let hx;
    let hz;
    if (n.type === 'INPUT') { hx = 0.95; hz = 0.85; }
    else if (n.type === 'OUTPUT') { hx = 0.72; hz = 0.85; }
    else { hx = CHIP_W / 2 + PIN_LEN; hz = 0.78; hasGate = true; }
    if (x - hx < minX) minX = x - hx;
    if (x + hx > maxX) maxX = x + hx;
    if (z - hz < minZ) minZ = z - hz;
    if (z + hz > maxZ) maxZ = z + hz;
  }
  return {
    minX, maxX, minZ, maxZ,
    topY: PIN_Y + (hasGate ? WIRE_ARCH_MAX : 0) + 0.2,
    empty: false,
  };
}

// Direction the camera should look FROM: keep the user's current orbit
// direction, but never let it drop so low that the bench turns edge-on.
export function safeViewDirection(dir) {
  let dx = dir[0];
  let dy = dir[1];
  let dz = dir[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  dx /= len; dy /= len; dz /= len;
  if (dy < 0.42) {
    dy = 0.42;
    const h = Math.hypot(dx, dz) || 1;
    const k = Math.sqrt(1 - dy * dy) / h;
    dx *= k; dz *= k;
  }
  return [dx, dy, dz];
}

// Returns { target: [x, y, z], position: [x, y, z], distance } that frames
// `nodes` for a camera with vertical fov `fovDeg` and viewport `aspect`.
export function computeFitCamera(nodes, aspect, fovDeg, dir, minDist, maxDist, margin = FIT_MARGIN) {
  const b = circuitBounds(nodes);
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const targetY = 0.3;
  const target = [cx, targetY, cz];

  // Bounding sphere of the circuit patch (XZ footprint + a little height).
  const halfW = (b.maxX - b.minX) / 2;
  const halfD = (b.maxZ - b.minZ) / 2;
  const radius = Math.max(Math.hypot(halfW, halfD), 1.6) + 0.4;
  const heightSpan = Math.max(b.topY - 0.05, 0.2);

  const vHalf = (Math.max(20, Math.min(fovDeg, 120)) * Math.PI) / 360;
  const a = Math.max(0.3, Math.min(aspect, 6));
  const hHalf = Math.atan(Math.tan(vHalf) * a);
  const halfAngle = Math.min(vHalf, hHalf);
  // Distance so the sphere fits vertically/horizontally, and so the tall
  // objects fit vertically when seen from the side.
  const bySphere = radius / Math.sin(halfAngle);
  const byHeight = (heightSpan / 2) / Math.tan(vHalf) + radius * 0.5;
  let distance = Math.max(bySphere, byHeight) * margin;
  distance = Math.max(minDist, Math.min(maxDist, distance));

  const d = safeViewDirection(dir);
  const position = [
    target[0] + d[0] * distance,
    target[1] + d[1] * distance,
    target[2] + d[2] * distance,
  ];
  return { target, position, distance, bounds: b };
}
