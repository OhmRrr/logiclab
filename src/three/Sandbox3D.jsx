// ============================================================
// LogicLab 3D — Three.js workbench (React Three Fiber + Drei)
//
// Same data model as the 2D sandbox (nodes with x/y in 2D pixels +
// wires output->input) and the same simulator / presets / explainer.
// Layout: world X = x * PX, world Z = y * PX, chips lie on the bench (Y up).
//
// Rendering rules followed here:
//   - frameloop="demand" + invalidate() after every change, dpr [1, 2]
//   - no setState inside useFrame (refs / direct object mutation instead)
//   - shared geometries, materials and canvas-texture labels (resources.js)
//   - InstancedMesh for repeated parts (pins, tips, switch bases, levers,
//     LED sockets, bulbs, glows) -> a handful of draw calls for the whole bench
//   - a single shadow-casting directional light (512 map, tight frustum that
//     follows the circuit); every other light/mesh stays off the shadow pass
//   - per-wire TubeGeometry is created once and disposed when the wire goes
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { AdaptiveDpr, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';

import {
  GATE_DEFS, simulate, generateTruthTable, withPersistedValues,
} from '../simulator.js';
import { PRESETS } from '../presets.js';
import { explainCircuit } from '../circuitExplainer.js';
import {
  PX, CHIP_W, CHIP_Y, CHIP_TOP_Y, PIN_LEN, PIN_Y, SWITCH_PORT_DX, LED_PORT_DX, BENCH,
  GEO, MAT, NO_RAYCAST, portZOffsets, portWorldPos, portsOfNodes,
  gateLabelTexture, ioLabelTexture, wireCurve, buildWireGeometry,
} from './resources.js';
import { computeWireSignals } from './signals.js';

// ---------- camera / lighting constants ----------
const CAM_START = [15, 32, 47];
const CAM_TARGET = [15, 0, 10];
const LIGHT_OFFSET = [-13, 30, 19];
const SHADOW_FRUSTUM = { half: 21, halfV: 16 };

const MOUSE_BUTTONS = {
  LEFT: THREE.MOUSE.ROTATE,
  MIDDLE: THREE.MOUSE.PAN,
  RIGHT: null, // right-hold is the wire knife, never a pan
};

// ---------- interaction thresholds ----------
const PORT_PICK_PX = 18;   // screen px: click this close to a pin tip -> start a wire
const PORT_DROP_PX = 26;   // screen px: drop this close to an opposite pin -> connect
const CLICK_SLOP_PX = 4;   // a press that moves less than this is a click (toggle)
const WIRE_CUT_PX = 8;     // screen px: how close the knife stroke must pass a wire
const CUT_MIN_PX = 3;      // knife stroke shorter than this cuts nothing
const WIRE_POLY_SEGMENTS = 14;

// ---------- bench placement of the small parts ----------
const SWITCH_BASE_Y = 0.14;
const SWITCH_LEVER_Y = 0.2;
const SWITCH_SCALE = [0.62, 0.72, 0.56];
const LED_SOCKET_Y = 0.08;
const LED_BULB_Y = 0.28;
const LEVER_ON = '#22D3EE';
const LEVER_OFF = '#64748B';
const LED_ON = '#67E8F9';
const LED_OFF = '#3B4A61';

const BOUNDS = {
  minX: (BENCH.cx - BENCH.w / 2 + 1.1) / PX,
  maxX: (BENCH.cx + BENCH.w / 2 - 1.1) / PX,
  minZ: (BENCH.cz - BENCH.d / 2 + 1.1) / PX,
  maxZ: (BENCH.cz + BENCH.d / 2 - 1.1) / PX,
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// WebGL is required for the 3D canvas. Checked once before mounting <Canvas>
// so an environment without WebGL gets a plain explanation instead of a
// renderer crash inside the error boundary.
let webglSupport = null;
function hasWebGL() {
  if (webglSupport !== null) return webglSupport;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    webglSupport = !!gl;
  } catch {
    webglSupport = false;
  }
  return webglSupport;
}

function NoWebGL({ onSwitchMode }) {
  return (
    <div className="flex h-screen w-screen flex-col items-center justify-center gap-3 bg-[#0B1120] px-6 text-center font-sans text-slate-300">
      <div className="text-lg font-bold text-white">This browser cannot start WebGL</div>
      <div className="max-w-md text-sm leading-relaxed text-slate-400">
        The 3D sandbox renders with Three.js, which needs WebGL. It looks like WebGL is disabled or
        unavailable here (some remote desktops, locked-down browsers and preview sandboxes block it).
        The 2D sandbox works without WebGL and has the same simulator, presets and explainer.
      </div>
      <button
        type="button"
        onClick={onSwitchMode}
        className="mt-2 rounded-md border border-[#334155] bg-[#1E293B] px-4 py-2 text-sm font-semibold text-cyan-300 hover:border-cyan-600"
      >
        Back to mode selector
      </button>
    </div>
  );
}

// ---------- initial circuit: the Half Adder preset (built once) ----------
const INITIAL = (() => {
  const built = PRESETS[0].build();
  return { nodes: built.nodes, wires: built.wires };
})();

// ============================================================
// Circuit state (nodes + wires) lives in one pure reducer.
// After every logic-changing edit the settled gate / LED values are written
// back onto the node copies as prevValue, so the next simulation seeds
// latches with their held state — exactly the rule the 2D sandbox applies
// (persist only when the circuit has no feedback loop, i.e. !cyclic).
// ============================================================
function settle(nodes, wires) {
  if (nodes.length === 0) return nodes;
  const res = simulate(nodes, wires);
  if (res.cyclic) return nodes;
  return withPersistedValues(nodes, res.values);
}

function circuitReducer(state, action) {
  const nodes = state.nodes;
  const wires = state.wires;
  switch (action.type) {
    case 'move': {
      let changed = false;
      const next = [];
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.id === action.id && (n.x !== action.x || n.y !== action.y)) {
          next.push({ ...n, x: action.x, y: action.y });
          changed = true;
        } else {
          next.push(n);
        }
      }
      // Moving a chip never changes logic values, so prevValue stays valid.
      return changed ? { nodes: next, wires } : state;
    }
    case 'toggle-input': {
      let toggled = false;
      const next = [];
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.type === 'INPUT' && n.id === action.id) {
          next.push({ ...n, state: n.state ? 0 : 1 });
          toggled = true;
        } else {
          next.push(n);
        }
      }
      if (!toggled) return state;
      return { nodes: settle(next, wires), wires };
    }
    case 'add-node': {
      const next = nodes.concat([action.node]);
      return { nodes: settle(next, wires), wires };
    }
    case 'delete-node': {
      const nextNodes = nodes.filter((n) => n.id !== action.id);
      const nextWires = wires.filter((w) => w.from !== action.id && w.to !== action.id);
      return { nodes: settle(nextNodes, nextWires), wires: nextWires };
    }
    case 'add-wire': {
      const nextWires = wires.concat([action.wire]);
      return { nodes: settle(nodes, nextWires), wires: nextWires };
    }
    case 'cut-wires': {
      const ids = action.ids;
      const nextWires = wires.filter((w) => ids.indexOf(w.id) === -1);
      if (nextWires.length === wires.length) return state;
      return { nodes: settle(nodes, nextWires), wires: nextWires };
    }
    case 'load':
      return { nodes: settle(action.nodes, action.wires), wires: action.wires };
    case 'clear':
      return { nodes: [], wires: [] };
    default:
      return state;
  }
}

// ---------- shared decal materials (one per gate type / IO label) ----------
const decalCache = new Map();
function decalMaterial(key, texture) {
  let m = decalCache.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial({
      map: texture, transparent: true, depthWrite: false, toneMapped: false,
    });
    decalCache.set(key, m);
  }
  return m;
}
function gateDecal(type) { return decalMaterial('g:' + type, gateLabelTexture(type)); }
function ioDecal(kind, label) { return decalMaterial('io:' + kind + ':' + label, ioLabelTexture(kind, label)); }

// ============================================================
// Screen-space segment distance (same math as the 2D knife)
// ============================================================
function orient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}
function pointSegDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  let t = len2 === 0 ? 0 : ((px - ax) * vx + (py - ay) * vy) / len2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}
function segSegDist(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return 0;
  }
  return Math.min(
    pointSegDist(ax, ay, cx, cy, dx, dy),
    pointSegDist(bx, by, cx, cy, dx, dy),
    pointSegDist(cx, cy, ax, ay, bx, by),
    pointSegDist(dx, dy, ax, ay, bx, by)
  );
}

// ============================================================
// Scene plumbing
// ============================================================

// Hands the live camera / controls / raycaster to the DOM pointer engine.
function Bridge({ apiRef, onShift }) {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const raycaster = useThree((s) => s.raycaster);
  const invalidate = useThree((s) => s.invalidate);
  const controls = useThree((s) => s.controls);
  useEffect(() => {
    apiRef.current = { camera, gl, raycaster, invalidate, controls };
    invalidate();
  }, [apiRef, camera, gl, raycaster, invalidate, controls]);

  // Shift is tracked for the "Shift+Middle = pan" hint (OrbitControls pans on
  // middle-drag on its own, Shift or not).
  useEffect(() => {
    const down = (e) => { if (e.key === 'Shift') onShift(true); };
    const up = (e) => { if (e.key === 'Shift') onShift(false); };
    const blur = () => onShift(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [onShift]);
  return null;
}

// Drives OrbitControls damping under frameloop="demand": update() returns
// true while the camera is still easing, which requests the next frame.
function ControlsLoop() {
  const controls = useThree((s) => s.controls);
  const invalidate = useThree((s) => s.invalidate);
  useFrame(() => {
    if (!controls || !controls.enabled) return;
    if (controls.update()) invalidate();
  });
  return null;
}

// The single shadow-casting key light. Its position, target and frustum
// follow the circuit (cx, cz = world centre) so the 512 shadow map stays tight.
function KeyLight({ cx, cz }) {
  const lightRef = useRef(null);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const light = lightRef.current;
    if (!light) return undefined;
    scene.add(light.target); // directional-light targets must be in the scene graph
    return () => { scene.remove(light.target); };
  }, [scene]);
  useLayoutEffect(() => {
    const light = lightRef.current;
    if (!light) return;
    light.position.set(cx + LIGHT_OFFSET[0], LIGHT_OFFSET[1], cz + LIGHT_OFFSET[2]);
    light.target.position.set(cx, 0, cz);
    light.target.updateMatrixWorld();
    const cam = light.shadow.camera;
    cam.left = -SHADOW_FRUSTUM.half;
    cam.right = SHADOW_FRUSTUM.half;
    cam.top = SHADOW_FRUSTUM.halfV;
    cam.bottom = -SHADOW_FRUSTUM.halfV;
    cam.near = 2;
    cam.far = 75;
    cam.updateProjectionMatrix();
  }, [cx, cz]);
  return (
    <directionalLight
      ref={lightRef}
      castShadow
      color="#E6F1FF"
      intensity={2.4}
      shadow-mapSize-width={512}
      shadow-mapSize-height={512}
      shadow-bias={-0.0008}
      shadow-normalBias={0.035}
    />
  );
}

// Reusable InstancedMesh wrapper: all repeated parts (pins, tips, switch
// bases, levers, LED sockets, bulbs, glows) are one draw call per part type.
// Matrices are written straight to the GPU buffer — no React state per frame.
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

function PartInstances({
  geometry, material, items, colored, pickKind, ids, castShadow, registerPick, unregisterPick,
}) {
  const ref = useRef(null);
  const invalidate = useThree((s) => s.invalidate);
  const count = items.length;
  const idsKey = ids ? ids.join('|') : '';

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh || count === 0) return;
    for (let i = 0; i < count; i++) {
      const it = items[i];
      _dummy.position.set(it.p[0], it.p[1], it.p[2]);
      if (it.r) _dummy.rotation.set(it.r[0], it.r[1], it.r[2]); else _dummy.rotation.set(0, 0, 0);
      if (it.s) _dummy.scale.set(it.s[0], it.s[1], it.s[2]); else _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      mesh.setMatrixAt(i, _dummy.matrix);
      if (colored) {
        _color.set(it.c || '#ffffff');
        mesh.setColorAt(i, _color);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (colored && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    invalidate();
  }, [items, count, colored, invalidate]);

  useEffect(() => {
    const mesh = ref.current;
    if (!mesh || !pickKind || count === 0) return undefined;
    mesh.userData.pick = { kind: pickKind, ids };
    registerPick(mesh);
    return () => unregisterPick(mesh);
  }, [pickKind, idsKey, count, ids, registerPick, unregisterPick]);

  if (count === 0) return null;
  // Pickable instance groups keep the default raycast; the rest are skipped.
  const noPick = pickKind ? {} : { raycast: NO_RAYCAST };
  return (
    <instancedMesh
      key={count}
      ref={ref}
      args={[geometry, material, count]}
      castShadow={!!castShadow}
      frustumCulled={false}
      {...noPick}
    />
  );
}

// A single raycastable mesh that reports itself to the pointer engine.
function PickMesh({ pick, registerPick, unregisterPick, geometry, material, position, castShadow }) {
  const ref = useRef(null);
  const key = pick.ids.join('|');
  useEffect(() => {
    const mesh = ref.current;
    if (!mesh) return undefined;
    mesh.userData.pick = pick;
    registerPick(mesh);
    return () => unregisterPick(mesh);
    // pick.ids is captured by `key`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, pick.kind, registerPick, unregisterPick]);
  return (
    <mesh
      ref={ref}
      geometry={geometry}
      material={material}
      position={position}
      castShadow={!!castShadow}
      receiveShadow
    />
  );
}

// Wire-drag preview: a unit cylinder that the pointer engine stretches between
// the pin and the cursor. It starts hidden; `visible` is NOT a React prop so
// re-renders never reset it while a drag is in progress.
function WirePreview({ previewRef }) {
  useEffect(() => {
    if (previewRef.current) previewRef.current.visible = false;
  }, [previewRef]);
  return (
    <mesh
      ref={previewRef}
      geometry={GEO.unitWire}
      material={MAT.preview}
      raycast={NO_RAYCAST}
      frustumCulled={false}
    />
  );
}

// One wire = one TubeGeometry along the shared wire curve. The geometry is
// rebuilt only when one of its endpoints moves, and disposed on removal.
function WireMesh({ ax, ay, az, bx, by, bz, on }) {
  const geo = useMemo(
    () => buildWireGeometry({ x: ax, y: ay, z: az }, { x: bx, y: by, z: bz }),
    [ax, ay, az, bx, by, bz]
  );
  useEffect(() => () => geo.dispose(), [geo]);
  return <mesh geometry={geo} material={on ? MAT.wireOn : MAT.wire} raycast={NO_RAYCAST} frustumCulled={false} />;
}

// ============================================================
// Sidebar buttons (same look as the 2D sandbox)
// ============================================================
function PaletteButton({ label, onClick, accent, compact, wide }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className={
        'll-pal-btn' +
        (accent ? ' ll-pal-btn-accent' : '') +
        (compact ? ' ll-pal-btn-compact' : '') +
        (wide ? ' ll-span-2' : '')
      }
    >
      {label}
    </button>
  );
}

function PresetButton({ label, onClick }) {
  return (
    <button type="button" onClick={onClick} title={label} className="ll-preset-btn">
      {label}
    </button>
  );
}

// ============================================================
// Analysis panel — same truth table + SOP / explanation as 2D
// ============================================================
function TableHead({ span, label, divider }) {
  if (span <= 0) return null;
  return (
    <th
      colSpan={span}
      className={
        'border border-[#334155] bg-[#0F172A] px-2 py-1 text-[9px] font-bold uppercase tracking-widest ' +
        (divider ? 'text-emerald-400/80' : 'text-cyan-400/80')
      }
    >
      {label}
    </th>
  );
}

function formatSOP(sop) {
  if (!sop) return '—';
  if (sop.constant === 1) return '1';
  if (sop.terms.length === 0) return '0';
  return sop.terms
    .map((term) => {
      if (term.length === 0) return '1';
      return term.map((lit) => (lit.neg ? '¬' + lit.v : lit.v)).join('·');
    })
    .join(' + ');
}

function AnalysisPanel({ table, explanation }) {
  if (table.overflow) {
    return (
      <aside className="panel-enter w-72 shrink-0 overflow-y-auto border-l border-[#334155] bg-[#0F172A] p-4 thin-scroll">
        <div className="text-xs font-semibold text-amber-400">
          Too many inputs — truth table supports up to 4 (16 rows).
        </div>
        {explanation && (
          <div className="mt-3 rounded-md border border-cyan-900/60 bg-cyan-950/20 p-3">
            <div className="mb-1 text-xs font-bold text-cyan-300">{explanation.title}</div>
            {explanation.lines.map((line, i) => (
              <p key={i} className="mb-1.5 text-[11px] leading-relaxed text-slate-300">{line}</p>
            ))}
          </div>
        )}
      </aside>
    );
  }

  const nIn = table.inputs.length;
  const nOut = table.outputs.length;
  const hasCircuit = nIn > 0 && nOut > 0;

  return (
    <aside className="panel-enter thin-scroll w-72 shrink-0 overflow-y-auto border-l border-[#334155] bg-[#0F172A]">
      <div className="border-b border-[#334155] px-4 py-3">
        <div className="text-sm font-bold text-white">Truth Table</div>
        <div className="text-[10px] font-medium uppercase tracking-widest text-cyan-400/70">
          Auto-generated · Minimal SOP
        </div>
      </div>

      {explanation && (
        <div className="border-b border-[#334155] bg-cyan-950/10 p-3">
          <div className="mb-1 text-xs font-bold text-cyan-300">{explanation.title}</div>
          {explanation.lines.map((line, i) => (
            <p key={i} className="mb-1.5 text-[11px] leading-relaxed text-slate-300">{line}</p>
          ))}
        </div>
      )}

      {!hasCircuit && (
        <div className="p-4 text-xs text-slate-500">
          Add at least one INPUT switch and one OUTPUT LED to generate the truth table.
        </div>
      )}

      {hasCircuit && (
        <div className="p-3">
          <table className="w-full border-collapse font-mono text-xs">
            <thead>
              <tr>
                <TableHead span={nIn} label="INPUTS" />
                <TableHead span={nOut} label="OUTPUTS" divider />
              </tr>
              <tr>
                <th className="border border-[#334155] bg-[#1E293B] px-1 py-1 text-[10px] font-semibold text-slate-400">
                  #
                </th>
                {table.inputs.map((inp) => (
                  <th key={inp.id} className="border border-[#334155] bg-[#1E293B] px-2 py-1 text-[11px] font-bold text-cyan-300">
                    {inp.label}
                  </th>
                ))}
                {table.outputs.map((out) => (
                  <th key={out.id} className="border border-[#334155] bg-[#1E293B] px-2 py-1 text-[11px] font-bold text-emerald-300">
                    {out.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, idx) => (
                <tr key={idx} className={idx % 2 === 0 ? 'bg-[#0B1120]' : 'bg-[#111C31]'}>
                  <td className="border border-[#334155] px-1 py-1 text-center text-[10px] text-slate-600">
                    {idx}
                  </td>
                  {row.in.map((v, i) => (
                    <td key={'i' + i} className="border border-[#334155] px-2 py-1 text-center font-semibold text-slate-300">
                      {v}
                    </td>
                  ))}
                  {row.out.map((v, i) => (
                    <td key={'o' + i} className="border border-[#334155] px-2 py-1 text-center font-bold text-cyan-300">
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>

          <div className="mt-4">
            <div className="mb-2 px-1 text-[10px] font-bold uppercase tracking-widest text-slate-500">
              Minimal SOP Expression
            </div>
            {table.expressions.map((expr) => (
              <div key={expr.nodeId} className="mb-2 rounded-md border border-[#334155] bg-[#111C31] p-2.5">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                  {expr.label}
                </div>
                <div className="break-all font-mono text-xs leading-relaxed text-cyan-300">
                  {formatSOP(expr.sop)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}

// ============================================================
// Main component
// ============================================================
export default function Sandbox3D({ onSwitchMode }) {
  const [circuit, dispatch] = useReducer(circuitReducer, INITIAL);
  const nodes = circuit.nodes;
  const wires = circuit.wires;
  const [selectedId, setSelectedId] = useState(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false); // drawer toggle, only below 900px
  const [explainOpen, setExplainOpen] = useState(false);
  const [shiftPan, setShiftPan] = useState(false);
  const [cut, setCut] = useState(null); // { sx, sy, cx, cy, moved, hits }

  const wrapRef = useRef(null);
  const apiRef = useRef(null);
  const previewRef = useRef(null);
  const pickablesRef = useRef([]);
  const idCounter = useRef(1);
  const engineRef = useRef(null); // { down } — filled by the pointer-engine effect

  // ---------- Simulation (same engine as 2D; settled values are persisted by
  // the reducer whenever the circuit logic changes) ----------
  const sim = useMemo(
    () => (nodes.length ? simulate(nodes, wires) : { values: {}, cyclic: false }),
    [nodes, wires]
  );

  const wireOn = useMemo(
    () => computeWireSignals(nodes, wires, sim.values),
    [nodes, wires, sim]
  );

  // ---------- Truth table (memoized on structure, not on positions/state) ----------
  const structureKey = useMemo(() => {
    let nodePart = '';
    let wirePart = '';
    for (let i = 0; i < nodes.length; i++) nodePart += nodes[i].id + ':' + nodes[i].type + '|';
    for (let i = 0; i < wires.length; i++) wirePart += wires[i].from + '>' + wires[i].to + ':' + wires[i].toPort + '|';
    return nodePart + '#' + wirePart;
  }, [nodes, wires]);

  const truthTable = useMemo(() => generateTruthTable(nodes, wires), [structureKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const explanation = useMemo(() => {
    if (!explainOpen) return null;
    return explainCircuit(nodes, wires, truthTable);
  }, [explainOpen, nodes, wires, truthTable]);

  // ---------- Always-fresh mirrors for the DOM pointer engine ----------
  const nodesRef = useRef(nodes);
  const wiresRef = useRef(wires);
  const selectedRef = useRef(selectedId);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  useEffect(() => { wiresRef.current = wires; }, [wires]);
  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);

  const registerPick = useCallback((mesh) => {
    pickablesRef.current.push(mesh);
  }, []);
  const unregisterPick = useCallback((mesh) => {
    const list = pickablesRef.current;
    const i = list.indexOf(mesh);
    if (i !== -1) list.splice(i, 1);
  }, []);

  // ---------- Actions ----------
  const addComponent = useCallback((type) => {
    const k = idCounter.current;
    const wx = BENCH.cx + (((k % 5) + 5) % 5 - 2) * 3.4;
    const wz = BENCH.cz + ((Math.floor(k / 5) % 4) - 1.5) * 2.8;
    const x = wx / PX;
    const y = wz / PX;
    let node;
    if (type === 'INPUT') node = { id: 'in_' + k, type, label: 'IN' + k, x, y, state: 0 };
    else if (type === 'OUTPUT') node = { id: 'led_' + k, type, label: 'OUT' + k, x, y, state: 0 };
    else node = { id: 'g_' + k, type, label: type, x, y, state: 0 };
    idCounter.current += 1;
    dispatch({ type: 'add-node', node });
    setSelectedId(node.id);
  }, []);

  const loadPreset = useCallback((key) => {
    const preset = PRESETS.find((p) => p.key === key);
    if (!preset) return;
    const built = preset.build();
    dispatch({ type: 'load', nodes: built.nodes, wires: built.wires });
    setSelectedId(null);
    idCounter.current += 500; // avoid id collisions across loads
  }, []);

  const clearCanvas = useCallback(() => {
    dispatch({ type: 'clear' });
    setSelectedId(null);
  }, []);

  const resetView = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    api.camera.position.set(CAM_START[0], CAM_START[1], CAM_START[2]);
    if (api.controls) {
      api.controls.target.set(CAM_TARGET[0], CAM_TARGET[1], CAM_TARGET[2]);
      api.controls.update();
    }
    api.invalidate();
  }, []);

  const toggleExplain = useCallback(() => {
    setExplainOpen((o) => !o);
    setPanelOpen(true); // the explanation lives at the top of the analysis panel
  }, []);

  // ---------- Keyboard: Delete removes the selected component ----------
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const id = selectedRef.current;
      if (!id) return;
      e.preventDefault();
      dispatch({ type: 'delete-node', id });
      setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ============================================================
  // Pointer engine (DOM level, capture phase)
  // Capture-phase pointerdown on the wrapper runs BEFORE OrbitControls'
  // listener on the canvas, so calling stopPropagation() here keeps a
  // gesture away from the camera controls:
  //   right button            → knife (controls off)
  //   left near a pin tip     → wire drag (controls off)
  //   left on chip/switch/LED → select + drag / click-toggle (controls off)
  //   left on empty space     → OrbitControls orbits (default)
  //   middle button           → OrbitControls pans (Shift or not)
  // ============================================================
  useEffect(() => {
    const V = new THREE.Vector3();
    const ndc = new THREE.Vector2();
    const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -PIN_Y);
    const hitPoint = new THREE.Vector3();
    const UP = new THREE.Vector3(0, 1, 0);
    const seg = new THREE.Vector3();
    let gesture = null;

    const wrapRect = () => (wrapRef.current ? wrapRef.current.getBoundingClientRect() : null);
    const setControls = (enabled) => {
      const api = apiRef.current;
      if (api && api.controls) api.controls.enabled = enabled;
    };

    function project(x, y, z, rect, api) {
      V.set(x, y, z).project(api.camera);
      return {
        x: rect.left + (V.x * 0.5 + 0.5) * rect.width,
        y: rect.top + (-V.y * 0.5 + 0.5) * rect.height,
        ok: V.z < 1,
      };
    }

    function nearestPort(clientX, clientY, maxPx, filter) {
      const api = apiRef.current;
      if (!api) return null;
      const rect = api.gl.domElement.getBoundingClientRect();
      const ns = nodesRef.current;
      const byId = {};
      for (let i = 0; i < ns.length; i++) byId[ns[i].id] = ns[i];
      const list = portsOfNodes(ns);
      let best = null;
      let bestD = maxPx;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (filter && !filter(p)) continue;
        const w = portWorldPos(byId[p.nodeId], p.port, p.dir);
        const s = project(w.x, w.y, w.z, rect, api);
        if (!s.ok) continue;
        const d = Math.hypot(s.x - clientX, s.y - clientY);
        if (d < bestD) {
          bestD = d;
          best = { nodeId: p.nodeId, port: p.port, dir: p.dir, world: w };
        }
      }
      return best;
    }

    function setRay(clientX, clientY) {
      const api = apiRef.current;
      const rect = api.gl.domElement.getBoundingClientRect();
      ndc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );
      api.raycaster.setFromCamera(ndc, api.camera);
      return api;
    }

    function pickAt(clientX, clientY) {
      if (!apiRef.current) return null;
      const api = setRay(clientX, clientY);
      const hits = api.raycaster.intersectObjects(pickablesRef.current, false);
      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        const pk = h.object.userData.pick;
        if (!pk) continue;
        const id = pk.ids[h.instanceId === undefined ? 0 : h.instanceId];
        if (id) return { kind: pk.kind, id, px: h.point.x, pz: h.point.z };
      }
      return null;
    }

    function planeHit(clientX, clientY) {
      if (!apiRef.current) return null;
      setRay(clientX, clientY);
      return apiRef.current.raycaster.ray.intersectPlane(dragPlane, hitPoint) ? hitPoint : null;
    }

    function updatePreview(ax, ay, az, bx, by, bz, visible) {
      const mesh = previewRef.current;
      if (!mesh) return;
      mesh.visible = visible;
      if (!visible) return;
      seg.set(bx - ax, by - ay, bz - az);
      const len = Math.max(seg.length(), 0.001);
      mesh.position.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
      mesh.quaternion.setFromUnitVectors(UP, seg.multiplyScalar(1 / len));
      mesh.scale.set(0.045, len, 0.045);
    }

    // Project every wire's 3D curve to a screen-space polyline once at cut start.
    function projectWireLines(api) {
      const lines = [];
      const ns = nodesRef.current;
      const byId = {};
      for (let i = 0; i < ns.length; i++) byId[ns[i].id] = ns[i];
      const rect = api.gl.domElement.getBoundingClientRect();
      const ws = wiresRef.current;
      for (let i = 0; i < ws.length; i++) {
        const w = ws[i];
        const fn = byId[w.from];
        const tn = byId[w.to];
        if (!fn || !tn) continue;
        const a = portWorldPos(fn, w.fromPort, 'out');
        const b = portWorldPos(tn, w.toPort, 'in');
        const pts3 = wireCurve(a, b).getPoints(WIRE_POLY_SEGMENTS);
        const pts = [];
        for (let k = 0; k < pts3.length; k++) {
          const s = project(pts3[k].x, pts3[k].y, pts3[k].z, rect, api);
          pts.push(s.x, s.y);
        }
        lines.push({ id: w.id, pts });
      }
      return lines;
    }

    function cutHits(lines, x1, y1, x2, y2) {
      const ids = [];
      for (let i = 0; i < lines.length; i++) {
        const pts = lines[i].pts;
        let best = Infinity;
        for (let k = 0; k + 3 < pts.length; k += 2) {
          const d = segSegDist(x1, y1, x2, y2, pts[k], pts[k + 1], pts[k + 2], pts[k + 3]);
          if (d < best) best = d;
          if (best <= WIRE_CUT_PX) break;
        }
        if (best <= WIRE_CUT_PX) ids.push(lines[i].id);
      }
      return ids;
    }

    // rAF-throttled gate move: pointermove only stores the pending position;
    // the React update happens at most once per animation frame.
    function queueDrag(g, clientX, clientY) {
      const p = planeHit(clientX, clientY);
      if (!p) return;
      g.pending = {
        x: clamp((p.x - g.grabDX) / PX, BOUNDS.minX, BOUNDS.maxX),
        y: clamp((p.z - g.grabDZ) / PX, BOUNDS.minZ, BOUNDS.maxZ),
      };
      if (g.raf) return;
      g.raf = requestAnimationFrame(() => {
        g.raf = 0;
        if (gesture !== g || !g.pending) return;
        const pd = g.pending;
        dispatch({ type: 'move', id: g.id, x: pd.x, y: pd.y });
      });
    }

    function flushDrag(g) {
      if (!g.pending) return;
      if (g.raf) { cancelAnimationFrame(g.raf); g.raf = 0; }
      const pd = g.pending;
      dispatch({ type: 'move', id: g.id, x: pd.x, y: pd.y });
    }

    function down(e) {
      const api = apiRef.current;
      const rect = wrapRect();
      if (!api || !rect || gesture) return;
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      // ---- right button: knife ----
      if (e.button === 2) {
        e.preventDefault();
        e.stopPropagation();
        setControls(false);
        gesture = {
          kind: 'cut', pointerId: e.pointerId, sx, sy,
          startX: e.clientX, startY: e.clientY,
          lines: projectWireLines(api),
        };
        setCut({ sx, sy, cx: sx, cy: sy, moved: false, hits: [] });
        return;
      }
      if (e.button !== 0) return; // middle button etc. → OrbitControls

      // ---- left near a pin tip: wire drag ----
      const port = nearestPort(e.clientX, e.clientY, PORT_PICK_PX, null);
      if (port) {
        e.preventDefault();
        e.stopPropagation();
        setControls(false);
        gesture = { kind: 'wire', pointerId: e.pointerId, from: port };
        updatePreview(port.world.x, port.world.y, port.world.z, port.world.x, port.world.y, port.world.z, true);
        api.invalidate();
        return;
      }

      // ---- left on a chip / switch / LED ----
      const hit = pickAt(e.clientX, e.clientY);
      if (!hit) {
        setSelectedId(null); // empty space → OrbitControls orbits as usual
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setSelectedId(hit.id);
      const node = nodesRef.current.find((n) => n.id === hit.id);
      if (!node) return;
      setControls(false);
      gesture = {
        kind: 'drag', pointerId: e.pointerId, id: hit.id,
        startX: e.clientX, startY: e.clientY,
        grabDX: hit.px - node.x * PX,
        grabDZ: hit.pz - node.y * PX,
        dragging: hit.kind === 'gate', // switches/LEDs only start dragging after slop
        pending: null, raf: 0,
      };
      api.invalidate();
    }

    function move(e) {
      const g = gesture;
      if (!g || e.pointerId !== g.pointerId) return;
      const api = apiRef.current;
      if (!api) return;

      if (g.kind === 'drag') {
        if (!g.dragging) {
          if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < CLICK_SLOP_PX) return;
          g.dragging = true;
        }
        queueDrag(g, e.clientX, e.clientY);
        return;
      }

      if (g.kind === 'wire') {
        const p = planeHit(e.clientX, e.clientY);
        if (!p) return;
        const a = g.from.world;
        updatePreview(a.x, a.y, a.z, p.x, p.y, p.z, true);
        api.invalidate();
        return;
      }

      if (g.kind === 'cut') {
        const rect = wrapRect();
        if (!rect) return;
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const moved = Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > CUT_MIN_PX;
        const hits = moved ? cutHits(g.lines, g.sx, g.sy, cx, cy) : [];
        setCut({ sx: g.sx, sy: g.sy, cx, cy, moved, hits });
      }
    }

    function up(e) {
      const g = gesture;
      if (!g || e.pointerId !== g.pointerId) return;
      gesture = null;
      const api = apiRef.current;

      if (g.kind === 'drag') {
        if (g.dragging) {
          flushDrag(g);
        } else if (g.raf) {
          cancelAnimationFrame(g.raf);
        } else {
          // No drag: a click. Toggle switches; LEDs keep their selection.
          const node = nodesRef.current.find((n) => n.id === g.id);
          if (node && node.type === 'INPUT') dispatch({ type: 'toggle-input', id: g.id });
        }
        setControls(true);
        if (api) api.invalidate();
        return;
      }

      if (g.kind === 'wire') {
        updatePreview(0, 0, 0, 0, 0, 0, false);
        const from = g.from;
        const hit = nearestPort(e.clientX, e.clientY, PORT_DROP_PX, (p) => p.dir !== from.dir && p.nodeId !== from.nodeId);
        if (hit) {
          const outSide = from.dir === 'out'
            ? { nodeId: from.nodeId, port: from.port }
            : { nodeId: hit.nodeId, port: hit.port };
          const inSide = from.dir === 'out'
            ? { nodeId: hit.nodeId, port: hit.port }
            : { nodeId: from.nodeId, port: from.port };
          const dup = wiresRef.current.some((w) => (
            (w.from === outSide.nodeId && w.fromPort === outSide.port && w.to === inSide.nodeId && w.toPort === inSide.port) ||
            (w.from === outSide.nodeId && w.to === inSide.nodeId && w.toPort === inSide.port)
          ));
          if (!dup) {
            const id = 'w_' + idCounter.current;
            idCounter.current += 1;
            dispatch({
              type: 'add-wire',
              wire: { id, from: outSide.nodeId, fromPort: outSide.port, to: inSide.nodeId, toPort: inSide.port },
            });
          }
        }
        setControls(true);
        if (api) api.invalidate();
        return;
      }

      if (g.kind === 'cut') {
        const rect = wrapRect();
        const cx = e.clientX - (rect ? rect.left : 0);
        const cy = e.clientY - (rect ? rect.top : 0);
        const moved = Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > CUT_MIN_PX;
        const hits = moved ? cutHits(g.lines, g.sx, g.sy, cx, cy) : [];
        if (hits.length > 0) {
          dispatch({ type: 'cut-wires', ids: hits });
        }
        setCut(null);
        setControls(true);
        if (api) api.invalidate();
      }
    }

    function cancel(e) {
      const g = gesture;
      if (!g) return;
      // blur events carry no pointerId — only pointercancel is matched by id
      if (e && typeof e.pointerId === 'number' && e.pointerId !== g.pointerId) return;
      gesture = null;
      if (g.kind === 'drag') {
        if (g.raf) cancelAnimationFrame(g.raf);
        if (g.dragging) flushDrag(g);
      }
      if (g.kind === 'wire') updatePreview(0, 0, 0, 0, 0, 0, false);
      if (g.kind === 'cut') setCut(null);
      setControls(true);
      if (apiRef.current) apiRef.current.invalidate();
    }

    engineRef.current = { down };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel); // released outside the window → never leave a gesture stuck
    return () => {
      engineRef.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
    };
  }, []);

  const onDownCapture = useCallback((e) => {
    if (engineRef.current) engineRef.current.down(e);
  }, []);

  // With frameloop="demand" nothing renders on its own; this guarantees a
  // frame is scheduled for wheel zoom as soon as the wheel event arrives
  // (OrbitControls handles the same event right after, before that frame runs).
  const onWheelCapture = useCallback(() => {
    const api = apiRef.current;
    if (api) api.invalidate();
  }, []);

  // ============================================================
  // Derived scene data (one loop per change, plain arrays for InstancedMesh)
  // ============================================================
  const scene = useMemo(() => {
    const gates = [];
    const pinItems = [];
    const tipItems = [];
    const switchBases = [];
    const levers = [];
    const ledSockets = [];
    const ledBulbs = [];
    const ledGlows = [];
    const ioLabels = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const x = n.x * PX;
      const z = n.y * PX;
      if (n.type === 'INPUT') {
        const on = n.state ? 1 : 0;
        switchBases.push({ p: [x, SWITCH_BASE_Y, z], s: SWITCH_SCALE });
        levers.push({ p: [x, SWITCH_LEVER_Y, z], r: [on ? 0.62 : -0.62, 0, 0], c: on ? LEVER_ON : LEVER_OFF });
        pinItems.push({ p: [x + SWITCH_PORT_DX - PIN_LEN / 2, PIN_Y, z] });
        tipItems.push({ p: [x + SWITCH_PORT_DX, PIN_Y, z] });
        ioLabels.push({ key: n.id, kind: 'in', label: n.label, x, z });
      } else if (n.type === 'OUTPUT') {
        const on = sim.values[n.id] ? 1 : 0;
        ledSockets.push({ p: [x, LED_SOCKET_Y, z] });
        ledBulbs.push({ p: [x, LED_BULB_Y, z], c: on ? LED_ON : LED_OFF });
        if (on) ledGlows.push({ p: [x, LED_BULB_Y, z] });
        pinItems.push({ p: [x - LED_PORT_DX + PIN_LEN / 2, PIN_Y, z] });
        tipItems.push({ p: [x - LED_PORT_DX, PIN_Y, z] });
        ioLabels.push({ key: n.id, kind: 'out', label: n.label, x, z });
      } else {
        const def = GATE_DEFS[n.type];
        if (!def) continue;
        gates.push(n);
        const zin = portZOffsets(def.inputs);
        for (let p = 0; p < def.inputs; p++) {
          pinItems.push({ p: [x - CHIP_W / 2 - PIN_LEN / 2 + 0.02, PIN_Y, z + zin[p]] });
          tipItems.push({ p: [x - CHIP_W / 2 - PIN_LEN, PIN_Y, z + zin[p]] });
        }
        const zout = portZOffsets(def.outputs);
        for (let p = 0; p < def.outputs; p++) {
          pinItems.push({ p: [x + CHIP_W / 2 + PIN_LEN / 2 - 0.02, PIN_Y, z + zout[p]] });
          tipItems.push({ p: [x + CHIP_W / 2 + PIN_LEN, PIN_Y, z + zout[p]] });
        }
      }
    }
    return { gates, pinItems, tipItems, switchBases, levers, ledSockets, ledBulbs, ledGlows, ioLabels };
  }, [nodes, sim]);

  // Gate/LED ids for the instanced pick targets (switches toggle, LEDs select).
  const switchIds = useMemo(() => {
    const ids = [];
    for (let i = 0; i < nodes.length; i++) if (nodes[i].type === 'INPUT') ids.push(nodes[i].id);
    return ids;
  }, [nodes]);

  const ledIds = useMemo(() => {
    const ids = [];
    for (let i = 0; i < nodes.length; i++) if (nodes[i].type === 'OUTPUT') ids.push(nodes[i].id);
    return ids;
  }, [nodes]);

  // Shift the shadow focus to the circuit centre (quantised so the shadow
  // map does not shimmer while a chip is being dragged).
  const focus = useMemo(() => {
    if (nodes.length === 0) return [BENCH.cx, BENCH.cz];
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const x = nodes[i].x * PX;
      const z = nodes[i].y * PX;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = clamp((minX + maxX) / 2, BENCH.cx - 16, BENCH.cx + 16);
    const cz = clamp((minZ + maxZ) / 2, BENCH.cz - 11, BENCH.cz + 11);
    return [Math.round(cx * 2) / 2, Math.round(cz * 2) / 2];
  }, [nodes]);

  // Wires with their current world endpoints (stored output -> input).
  const wireList = useMemo(() => {
    const byId = {};
    for (let i = 0; i < nodes.length; i++) byId[nodes[i].id] = nodes[i];
    const out = [];
    for (let i = 0; i < wires.length; i++) {
      const w = wires[i];
      const fn = byId[w.from];
      const tn = byId[w.to];
      if (!fn || !tn) continue;
      const a = portWorldPos(fn, w.fromPort, 'out');
      const b = portWorldPos(tn, w.toPort, 'in');
      out.push({ id: w.id, a, b, on: wireOn[w.id] === 1 });
    }
    return out;
  }, [nodes, wires, wireOn]);

  const target = CAM_TARGET;

  // ============================================================
  // Render
  // ============================================================
  if (!hasWebGL()) return <NoWebGL onSwitchMode={onSwitchMode} />;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0B1120] font-sans text-slate-200">
      {/* ================= Sidebar (palette + presets) ================= */}
      <aside className={'ll-sidebar' + (sidebarOpen ? ' ll-sidebar-open' : '')}>
        <div className="ll-sidebar-brand">
          <div className="flex items-center gap-2">
            <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
              <rect width="32" height="32" rx="8" fill="#164E63" />
              <circle cx="11" cy="16" r="4" fill="none" stroke="#22D3EE" strokeWidth="2" />
              <path d="M15 16h8" stroke="#22D3EE" strokeWidth="2" />
              <path d="M20 12l4 4-4 4" stroke="#22D3EE" strokeWidth="2" fill="none" />
            </svg>
            <div>
              <div className="text-sm font-extrabold tracking-tight text-white">LogicLab 3D</div>
              <div className="text-[10px] font-medium uppercase tracking-widest text-cyan-400/70">
                Workbench Sandbox
              </div>
            </div>
          </div>
        </div>

        <section className="ll-section ll-section-gates" aria-label="Gates">
          <div className="ll-section-head">Gates</div>
          <div className="ll-section-body">
            <div className="ll-gate-grid">
              <PaletteButton label="AND"  onClick={() => addComponent('AND')} />
              <PaletteButton label="OR"   onClick={() => addComponent('OR')} />
              <PaletteButton label="NOT"  onClick={() => addComponent('NOT')} />
              <PaletteButton label="NAND" onClick={() => addComponent('NAND')} />
              <PaletteButton label="NOR"  onClick={() => addComponent('NOR')} />
              <PaletteButton label="XOR"  onClick={() => addComponent('XOR')} />
              <PaletteButton label="XNOR" onClick={() => addComponent('XNOR')} />
              <PaletteButton label="BUFFER" onClick={() => addComponent('BUFFER')} />
              <PaletteButton label="AND3" onClick={() => addComponent('AND3')} />
              <PaletteButton label="AND4" onClick={() => addComponent('AND4')} />
              <PaletteButton label="OR3"  onClick={() => addComponent('OR3')} />
              <PaletteButton label="OR4"  onClick={() => addComponent('OR4')} />
              <PaletteButton label="NAND3" onClick={() => addComponent('NAND3')} />
              <PaletteButton label="NOR3" onClick={() => addComponent('NOR3')} />
              <PaletteButton label="XOR3" onClick={() => addComponent('XOR3')} />
              <PaletteButton label="PARITY (4-in)" onClick={() => addComponent('PARITY')} />
            </div>

            <div className="ll-subhead">Special outputs &amp; cells</div>
            <div className="ll-gate-grid">
              <PaletteButton label="TRANSMISSION GATE" onClick={() => addComponent('TG')} compact wide />
              <PaletteButton label="TRI-STATE BUF" onClick={() => addComponent('TRI')} compact />
              <PaletteButton label="OPEN-COLLECTOR" onClick={() => addComponent('OC')} compact />
              <PaletteButton label="SCHMITT TRIGGER" onClick={() => addComponent('SCHMITT')} compact />
              <PaletteButton label="HALF-ADDER CELL" onClick={() => addComponent('HA')} compact />
              <PaletteButton label="FULL-ADDER CELL" onClick={() => addComponent('FA')} compact />
            </div>

            <div className="ll-subhead">I/O</div>
            <div className="ll-gate-grid">
              <PaletteButton label="INPUT SWITCH" onClick={() => addComponent('INPUT')} accent />
              <PaletteButton label="OUTPUT LED" onClick={() => addComponent('OUTPUT')} accent />
            </div>
          </div>
        </section>

        <section className="ll-section ll-section-presets" aria-label="Presets">
          <div className="ll-section-head">Presets</div>
          <div className="ll-section-body ll-preset-list">
            <PresetButton label="Half Adder" onClick={() => loadPreset('half-adder')} />
            <PresetButton label="Full Adder" onClick={() => loadPreset('full-adder')} />
            <PresetButton label="Half Subtractor" onClick={() => loadPreset('half-subtractor')} />
            <PresetButton label="Full Subtractor" onClick={() => loadPreset('full-subtractor')} />
            <PresetButton label="4-bit Ripple Adder" onClick={() => loadPreset('rca4')} />
            <PresetButton label="2:1 MUX" onClick={() => loadPreset('mux')} />
            <PresetButton label="4:1 MUX" onClick={() => loadPreset('mux4')} />
            <PresetButton label="2-4 Decoder" onClick={() => loadPreset('decoder')} />
            <PresetButton label="3-8 Decoder" onClick={() => loadPreset('decoder38')} />
            <PresetButton label="1-4 Demux" onClick={() => loadPreset('demux14')} />
            <PresetButton label="4-2 Encoder" onClick={() => loadPreset('encoder42')} />
            <PresetButton label="Priority Encoder" onClick={() => loadPreset('priority-encoder')} />
            <PresetButton label="2-bit Comparator" onClick={() => loadPreset('comparator2')} />
            <PresetButton label="4-bit Parity Gen" onClick={() => loadPreset('parity4')} />
            <PresetButton label="SR Latch (NOR)" onClick={() => loadPreset('sr-latch')} />
            <PresetButton label="Gated SR Latch" onClick={() => loadPreset('gated-sr-latch')} />
            <PresetButton label="D Latch" onClick={() => loadPreset('d-latch')} />
            <PresetButton label="D Flip-Flop (M-S)" onClick={() => loadPreset('d-flip-flop')} />
            <PresetButton label="JK Flip-Flop (M-S)" onClick={() => loadPreset('jk-flip-flop')} />
            <PresetButton label="T Flip-Flop" onClick={() => loadPreset('t-flip-flop')} />
          </div>
        </section>

        <div className="ll-sidebar-footer">
          <button onClick={clearCanvas} className="ll-clear-btn">Clear Canvas</button>
        </div>
      </aside>

      {sidebarOpen && (
        <div className="ll-sidebar-backdrop" onClick={() => setSidebarOpen(false)} />
      )}

      {/* ================= Main column ================= */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-3 border-b border-[#334155] bg-[#0F172A] px-4">
          <button
            type="button"
            className="ll-menu-btn"
            aria-label="Toggle components sidebar"
            onClick={() => setSidebarOpen((o) => !o)}
          >
            ☰
          </button>
          <span className="text-xs font-semibold text-slate-400">
            {nodes.length} components · {wires.length} wires
          </span>
          <span className="hidden rounded border border-cyan-900/60 bg-cyan-950/30 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-cyan-300 md:inline">
            3D
          </span>
          {sim.cyclic && (
            <span className="rounded bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-400">
              ⚠ Feedback loop — fixpoint settling
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={onSwitchMode}
              title="Back to mode selector (2D / 3D)"
              className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 text-xs font-semibold text-slate-400 transition-colors hover:border-cyan-600 hover:text-cyan-300"
            >
              Switch mode
            </button>
            <button
              type="button"
              onClick={resetView}
              title="Reset the camera to the default view"
              className="hidden rounded-md border border-[#334155] bg-[#1E293B] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-cyan-600 hover:text-cyan-300 sm:block"
            >
              Reset view
            </button>
            <button
              type="button"
              onClick={toggleExplain}
              className={
                'rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ' +
                (explainOpen
                  ? 'border-cyan-600 bg-cyan-950/40 text-cyan-300'
                  : 'border-[#334155] bg-[#1E293B] text-slate-300 hover:border-cyan-600 hover:text-cyan-300')
              }
            >
              {explainOpen ? 'Hide Explanation' : 'Explain this circuit'}
            </button>
            <button
              type="button"
              onClick={() => setPanelOpen((o) => !o)}
              className="rounded-md border border-[#334155] bg-[#1E293B] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-cyan-600 hover:text-cyan-300"
            >
              {panelOpen ? 'Hide Analysis' : 'Show Analysis'}
            </button>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1">
          {/* ---------- 3D viewport ---------- */}
          <div
            ref={wrapRef}
            className={'canvas-wrap relative min-w-0 flex-1' + (cut ? ' cutting' : '')}
            style={{ background: '#0B1120' }}
            onPointerDownCapture={onDownCapture}
            onWheelCapture={onWheelCapture}
            onContextMenu={(e) => e.preventDefault()}
          >
            <Canvas
              dpr={[1, 2]}
              frameloop="demand"
              shadows="percentage"
              camera={{ position: CAM_START, fov: 40, near: 0.1, far: 220 }}
              gl={{ antialias: true, alpha: false, powerPreference: 'high-performance' }}
              onCreated={({ gl }) => {
                gl.shadowMap.type = THREE.PCFShadowMap; // percentage-closer filtering
              }}
            >
              <color attach="background" args={['#0B1120']} />
              <fog attach="fog" args={['#0B1120', 56, 120]} />

              <Bridge apiRef={apiRef} onShift={setShiftPan} />
              <OrbitControls
                makeDefault
                enableDamping
                dampingFactor={0.05}
                enableZoom
                zoomToCursor
                enablePan
                enableRotate
                minDistance={5}
                maxDistance={60}
                target={target}
                mouseButtons={MOUSE_BUTTONS}
              />
              <ControlsLoop />

              {/* One shadow-casting key light + low ambient fill */}
              <KeyLight cx={focus[0]} cz={focus[1]} />
              <ambientLight intensity={0.55} color="#9DB2D0" />

              {/* Workbench floor + grid */}
              <mesh
                geometry={GEO.floor}
                material={MAT.floor}
                position={[BENCH.cx, -0.002, BENCH.cz]}
                receiveShadow
                raycast={NO_RAYCAST}
              />
              <gridHelper
                args={[BENCH.w, 72, '#1E3A57', '#16243A']}
                position={[BENCH.cx, 0.006, BENCH.cz]}
                material-opacity={0.55}
                material-transparent
                material-depthWrite={false}
                raycast={NO_RAYCAST}
              />

              {/* Wires */}
              {wireList.map((w) => (
                <WireMesh
                  key={w.id}
                  ax={w.a.x} ay={w.a.y} az={w.a.z}
                  bx={w.b.x} by={w.b.y} bz={w.b.z}
                  on={w.on}
                />
              ))}

              {/* Instanced parts: pins, pin tips */}
              <PartInstances
                geometry={GEO.pin}
                material={MAT.pin}
                items={scene.pinItems}
                castShadow
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />
              <PartInstances
                geometry={GEO.pinTip}
                material={MAT.pinTip}
                items={scene.tipItems}
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />

              {/* Instanced parts: INPUT switches (toggle bases + levers) */}
              <PartInstances
                geometry={GEO.chip}
                material={MAT.base}
                items={scene.switchBases}
                pickKind="switch"
                ids={switchIds}
                castShadow
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />
              <PartInstances
                geometry={GEO.lever}
                material={MAT.lever}
                items={scene.levers}
                colored
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />

              {/* Instanced parts: OUTPUT LEDs (socket, bulb, glow layer) */}
              <PartInstances
                geometry={GEO.ledSocket}
                material={MAT.ledSocket}
                items={scene.ledSockets}
                castShadow
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />
              <PartInstances
                geometry={GEO.ledBulb}
                material={MAT.ledBulb}
                items={scene.ledBulbs}
                colored
                pickKind="led"
                ids={ledIds}
                castShadow
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />
              <PartInstances
                geometry={GEO.ledGlow}
                material={MAT.ledGlow}
                items={scene.ledGlows}
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />

              {/* Gate chips + top labels (shared geometry, two shared materials) */}
              {scene.gates.map((n) => (
                <group key={n.id} position={[n.x * PX, 0, n.y * PX]}>
                  <PickMesh
                    geometry={GEO.chip}
                    material={selectedId === n.id ? MAT.chipSelected : MAT.chip}
                    position={[0, CHIP_Y, 0]}
                    castShadow
                    pick={{ kind: 'gate', ids: [n.id] }}
                    registerPick={registerPick}
                    unregisterPick={unregisterPick}
                  />
                  <mesh
                    geometry={GEO.chipLabel}
                    material={gateDecal(n.type)}
                    position={[0, CHIP_TOP_Y, 0]}
                    raycast={NO_RAYCAST}
                  />
                </group>
              ))}

              {/* Bench labels in front of switches / LEDs (canvas textures) */}
              {scene.ioLabels.map((l) => (
                <mesh
                  key={l.key}
                  geometry={GEO.ioLabel}
                  material={ioDecal(l.kind, l.label)}
                  position={[l.x, 0.014, l.z + 0.86]}
                  raycast={NO_RAYCAST}
                />
              ))}

              {/* Wire-drag preview: a unit cylinder stretched between pin and cursor */}
              <WirePreview previewRef={previewRef} />

              <AdaptiveDpr />
            </Canvas>

            {/* Knife stroke overlay (screen space) */}
            {cut && (
              <svg className="knife-layer" aria-hidden="true">
                <line x1={cut.sx} y1={cut.sy} x2={cut.cx} y2={cut.cy} className="cut-stroke" />
              </svg>
            )}

            {/* Gesture legend */}
            <div className="pointer-events-none absolute bottom-3 left-3 z-10 hidden max-w-[540px] rounded-md border border-[#334155]/80 bg-[#0F172A]/85 px-3 py-2 text-[11px] leading-relaxed text-slate-400 lg:block">
              <span className="font-semibold text-slate-300">Left-drag</span> empty space: orbit ·{' '}
              <span className="font-semibold text-slate-300">{shiftPan ? 'Middle-drag (Shift held)' : 'Middle-drag or Shift+Middle'}</span>: pan ·{' '}
              <span className="font-semibold text-slate-300">Wheel</span>: zoom at cursor<br />
              <span className="font-semibold text-slate-300">Left-drag</span> a chip: move ·{' '}
              <span className="font-semibold text-slate-300">Drag a pin</span>: wire ·{' '}
              <span className="font-semibold text-red-400">Right-hold</span>: knife ·{' '}
              <span className="font-semibold text-slate-300">Click</span> a switch: toggle
            </div>
          </div>

          {panelOpen && <AnalysisPanel table={truthTable} explanation={explanation} />}
        </div>
      </div>
    </div>
  );
}
