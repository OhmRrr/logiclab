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
//   - animation (camera fit, signal pulses) runs in useFrame and only touches
//     refs / shared materials; invalidate() is called while something moves
//   - contact shadows use a retained 256² map that is re-baked on demand
//     (structure edit / preset load / chip drag end), never per frame
// ============================================================
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { AdaptiveDpr, Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { HorizontalBlurShader } from 'three/addons/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/addons/shaders/VerticalBlurShader.js';

import {
  GATE_DEFS, simulate, generateTruthTable, withPersistedValues,
} from '../simulator.js';
import { PRESETS } from '../presets.js';
import { explainCircuit } from '../circuitExplainer.js';
import { useCircuitHistory } from '../history.js';
import {
  CIRCUIT_FILENAME, PULSE_DEFAULT_HZ, PULSE_MAX_HZ, PULSE_MIN_HZ,
  downloadCircuit, normalizeHz, readCircuitFile,
} from '../circuitIO.js';
import { addCircuit, addedMessage } from '../circuitOps.js';
import { componentTooltip, portLabel } from '../gateHints.js';
import {
  PX, CHIP_W, CHIP_Y, CHIP_TOP_Y, PIN_LEN, PIN_Y, SWITCH_PORT_DX, LED_PORT_DX, BENCH,
  GEO, MAT, NO_RAYCAST, portZOffsets, portWorldPos, portsOfNodes,
  gateLabelTexture, ioLabelTexture, wireCurve, wireLane, buildWireGeometry,
} from './resources.js';
import { computeFitCamera } from './fit.js';
import { computeWireSignals } from './signals.js';

// ---------- camera / lighting constants ----------
const CAM_START = [15, 32, 47];
const CAM_TARGET = [15, 0, 10];
const CAM_MIN_DIST = 5;
const CAM_MAX_DIST = 90;     // far enough to frame the largest presets on narrow viewports
const FIT_DURATION = 0.55;   // seconds, Fit to View / auto-frame
const RESET_DURATION = 0.45; // seconds, Reset view
const LIGHT_OFFSET = [-13, 30, 19];
const SHADOW_FRUSTUM = { half: 21, halfV: 16 };

// Contact shadows sit just above the bench decals and just below the chips.
const CONTACT_Y = 0.016;
const IO_LABEL_Y = 0.009;
const GRID_Y = 0.004;

// ---------- signal pulse constants ----------
const PULSE_DURATION = 0.2; // seconds: spark travel time source -> destination
const PULSE_POOL = 12;      // max simultaneous sparks / pulsed wires
const SPARK_ARGS = [GEO.spark, MAT.spark, PULSE_POOL];

// ---------- clock constants ----------
const CLOCK_LABEL_RE = /^(CLK|CK|CP|EN)$/i; // INPUT switches that act as a clock / enable
const CLOCK_MIN_HZ = 0.5;
const CLOCK_MAX_HZ = 4;
const CLOCK_PULSE_MS = 140; // Step Clock high time before it falls back to 0
function isClockNode(n) {
  return n.type === 'INPUT' && CLOCK_LABEL_RE.test(n.label || '');
}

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
const WIRE_POLY_SEGMENTS = 24; // samples of wireCurve for the knife (same curve as the tube)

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
    case 'set-clock': {
      // Clock edge: drives every clocked INPUT switch (CLK / CK / CP / EN) to
      // one level through the same simulator — no extra engine, no history.
      // A PULSE generator clocked by its own play/pause button is untouched
      // here so the toolbar clock and a running PULSE can never fight.
      const level = action.value ? 1 : 0;
      let changed = false;
      const next = [];
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (isClockNode(n) && (n.state ? 1 : 0) !== level) {
          next.push({ ...n, state: level });
          changed = true;
        } else {
          next.push(n);
        }
      }
      if (!changed) return state;
      return { nodes: settle(next, wires), wires };
    }
    case 'pulse-tick': {
      // One half-period of a PULSE generator: flip its own state, then settle
      // the whole circuit (a rising edge on CLK latches flip-flops / latches).
      let toggled = false;
      const next = [];
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.type === 'PULSE' && n.id === action.id && n.running !== false) {
          next.push({ ...n, state: n.state ? 0 : 1 });
          toggled = true;
        } else {
          next.push(n);
        }
      }
      if (!toggled) return state;
      return { nodes: settle(next, wires), wires };
    }
    case 'set-pulse-hz': {
      // Live instrument setting (not recorded in undo history, like the clock).
      const hz = action.hz;
      let changed = false;
      const next = [];
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.type === 'PULSE' && n.id === action.id && n.hz !== hz) {
          next.push({ ...n, hz });
          changed = true;
        } else {
          next.push(n);
        }
      }
      if (!changed) return state;
      return { nodes: next, wires };
    }
    case 'toggle-pulse-run': {
      let changed = false;
      const next = [];
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.type === 'PULSE' && n.id === action.id) {
          next.push({ ...n, running: n.running === false });
          changed = true;
        } else {
          next.push(n);
        }
      }
      if (!changed) return state;
      return { nodes: next, wires };
    }
    case 'restore':
      // Undo / redo: the snapshot already carries settled prevValues.
      return { nodes: action.nodes, wires: action.wires };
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

// Camera flights for "Fit to View", "Reset view" and auto-framing. The tween
// lives in a ref and is stepped in useFrame (no setState); invalidate() keeps
// frames coming only while a flight is running. Any pointer press or wheel
// cancels the flight so the user always wins.
function CameraRig({ rigRef }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls);
  const invalidate = useThree((s) => s.invalidate);
  const tween = useRef(null);

  useEffect(() => {
    rigRef.current = {
      flyTo(targetPos, camPos, duration) {
        const ct = controls ? controls.target : null;
        tween.current = {
          t: 0,
          dur: Math.max(0.05, duration || FIT_DURATION),
          fromT: ct ? [ct.x, ct.y, ct.z] : [CAM_TARGET[0], CAM_TARGET[1], CAM_TARGET[2]],
          toT: [targetPos[0], targetPos[1], targetPos[2]],
          fromP: [camera.position.x, camera.position.y, camera.position.z],
          toP: [camPos[0], camPos[1], camPos[2]],
        };
        if (controls) controls.enabled = true;
        invalidate();
      },
      cancel() {
        tween.current = null;
      },
    };
    return () => { rigRef.current = null; };
  }, [camera, controls, invalidate, rigRef]);

  useFrame((_, delta) => {
    const tw = tween.current;
    if (!tw) return;
    tw.t += Math.min(delta, 0.05); // clamp tab-switch hitches
    let k = tw.t / tw.dur;
    if (k > 1) k = 1;
    // easeInOutQuad
    const e = k < 0.5 ? 2 * k * k : 1 - ((-2 * k + 2) * (-2 * k + 2)) / 2;
    camera.position.set(
      tw.fromP[0] + (tw.toP[0] - tw.fromP[0]) * e,
      tw.fromP[1] + (tw.toP[1] - tw.fromP[1]) * e,
      tw.fromP[2] + (tw.toP[2] - tw.fromP[2]) * e
    );
    if (controls) {
      controls.target.set(
        tw.fromT[0] + (tw.toT[0] - tw.fromT[0]) * e,
        tw.fromT[1] + (tw.toT[1] - tw.fromT[1]) * e,
        tw.fromT[2] + (tw.toT[2] - tw.fromT[2]) * e
      );
    }
    if (k >= 1) {
      tween.current = null;
      if (controls) controls.update();
    } else {
      invalidate();
    }
  });
  return null;
}

// ---------- Signal pulses ----------
// Small emissive sparks travel source -> destination along the wire curve
// while the changed wires' shared pulse materials ramp up and settle back.
// One InstancedMesh with a fixed pool (PULSE_POOL) draws every spark.
const _pulsePoint = new THREE.Vector3();
const _pulseDummy = new THREE.Object3D();

function pulseRamp(k) {
  // quick attack, short hold, smooth settle
  if (k < 0.25) return k / 0.25;
  if (k < 0.55) return 1;
  const d = (k - 0.55) / 0.45;
  return d >= 1 ? 0 : 1 - d;
}
function restoreWireMaterial(p, traceSet) {
  if (!p.mesh) return;
  // A wire that is part of the 3D Signal Trace stays amber after a pulse ends.
  if (traceSet && traceSet.has(p.id)) p.mesh.material = MAT.wireTrace;
  else p.mesh.material = p.on ? MAT.wireOn : MAT.wire;
}

function Pulses({ pulseRef, wireMeshesRef, traceRef }) {
  const meshRef = useRef(null);
  const invalidate = useThree((s) => s.invalidate);
  const stRef = useRef({ active: [] });

  useLayoutEffect(() => {
    // start with an empty pool: nothing is drawn until trigger() is called
    if (meshRef.current) meshRef.current.count = 0;
  }, []);

  useEffect(() => {
    const st = stRef.current;
    const traceSet = () => (traceRef ? traceRef.current : null);
    const api = {
      trigger(entries) {
        // A new burst replaces the old one: settle whatever was still glowing.
        for (let i = 0; i < st.active.length; i++) restoreWireMaterial(st.active[i], traceSet());
        st.active = [];
        const n = Math.min(entries.length, PULSE_POOL);
        const traced = traceSet();
        for (let i = 0; i < n; i++) {
          const e = entries[i];
          const mesh = wireMeshesRef.current.get(e.id) || null;
          const inTrace = !!(traced && traced.has(e.id));
          if (mesh && !inTrace) mesh.material = e.on ? MAT.wirePulseOn : MAT.wirePulseOff;
          // Each spark follows the same stacked-lane curve as its wire tube.
          st.active.push({ id: e.id, on: !!e.on, mesh, t: 0, curve: wireCurve(e.a, e.b, e.lane) });
        }
        if (st.active.length > 0) invalidate();
      },
    };
    pulseRef.current = api;
    return () => {
      if (pulseRef.current === api) pulseRef.current = null;
      for (let i = 0; i < st.active.length; i++) restoreWireMaterial(st.active[i], traceSet());
      st.active = [];
      MAT.wirePulseOn.emissiveIntensity = 1.0;
      MAT.wirePulseOff.emissiveIntensity = 0.0;
    };
  }, [pulseRef, wireMeshesRef, traceRef, invalidate]);

  useFrame((_, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const active = stRef.current.active;
    if (active.length === 0) {
      if (mesh.count !== 0) mesh.count = 0;
      return;
    }
    const dt = Math.min(delta, 0.05);
    const traced = traceRef ? traceRef.current : null;
    let alive = 0;
    let peakOn = 0;
    let peakOff = 0;
    for (let i = 0; i < active.length; i++) {
      const p = active[i];
      p.t += dt;
      const k = p.t / PULSE_DURATION;
      if (k >= 1) {
        restoreWireMaterial(p, traced);
        continue;
      }
      const ramp = pulseRamp(k);
      if (p.on) { if (ramp > peakOn) peakOn = ramp; } else if (ramp > peakOff) peakOff = ramp;
      p.curve.getPoint(k, _pulsePoint);
      const s = 0.7 + 1.0 * Math.sin(Math.PI * k); // grows mid-flight, shrinks at the ends
      _pulseDummy.position.copy(_pulsePoint);
      _pulseDummy.rotation.set(0, 0, 0);
      _pulseDummy.scale.set(s, s, s);
      _pulseDummy.updateMatrix();
      mesh.setMatrixAt(alive, _pulseDummy.matrix);
      active[alive] = p;
      alive += 1;
    }
    active.length = alive;
    mesh.count = alive;
    MAT.wirePulseOn.emissiveIntensity = 1.0 + 1.7 * peakOn;
    MAT.wirePulseOff.emissiveIntensity = 1.2 * peakOff;
    if (alive > 0) {
      mesh.instanceMatrix.needsUpdate = true;
      invalidate();
    }
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={SPARK_ARGS}
      raycast={NO_RAYCAST}
      frustumCulled={false}
    />
  );
}

// ---------- 3D-only Signal Trace probes ----------
// Slow-motion glowing probes loop along every wire on the forward path from
// the selected chip (selected node -> every downstream chip). Unlike the
// short-lived edge pulses, these drift at a constant pace so the eye can follow
// the signal through stacked-lane 3D arcs at any orbit angle.
// One InstancedMesh pool draws every probe (no per-wire meshes).
const TRACE_PROBES_PER_WIRE = 2;
const TRACE_POOL = 48;
const TRACE_PERIOD = 3.2; // seconds for a probe to travel one wire
const TRACE_ARGS = [GEO.spark, MAT.traceSpark, TRACE_POOL];
const _tracePoint = new THREE.Vector3();
const _traceDummy = new THREE.Object3D();

function TracePulses({ wires }) {
  const meshRef = useRef(null);
  const invalidate = useThree((s) => s.invalidate);
  const tRef = useRef(0);
  const curves = useMemo(
    () => wires.map((w) => wireCurve(w.a, w.b, w.lane)),
    [wires]
  );

  useLayoutEffect(() => {
    if (meshRef.current) meshRef.current.count = 0;
  }, []);

  useEffect(() => {
    // Re-render once whenever the traced set changes (including turning off,
    // which must clear the previously drawn probes).
    invalidate();
  }, [curves, invalidate]);

  useFrame((_, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    if (curves.length === 0) {
      if (mesh.count !== 0) mesh.count = 0;
      tRef.current = 0;
      return;
    }
    tRef.current = (tRef.current + Math.min(delta, 0.05)) % (TRACE_PERIOD * 12);
    let n = 0;
    for (let i = 0; i < curves.length && n < TRACE_POOL; i++) {
      for (let j = 0; j < TRACE_PROBES_PER_WIRE && n < TRACE_POOL; j++) {
        const u = (tRef.current / TRACE_PERIOD + j / TRACE_PROBES_PER_WIRE + i * 0.23) % 1;
        curves[i].getPoint(u, _tracePoint);
        const s = 1.25 + 0.55 * Math.sin(Math.PI * u); // swell mid-arc, taper at pins
        _traceDummy.position.copy(_tracePoint);
        _traceDummy.rotation.set(0, 0, 0);
        _traceDummy.scale.set(s, s, s);
        _traceDummy.updateMatrix();
        mesh.setMatrixAt(n, _traceDummy.matrix);
        n += 1;
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    invalidate(); // keep the slow-motion probes looping while Trace is on
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={TRACE_ARGS}
      raycast={NO_RAYCAST}
      frustumCulled={false}
    />
  );
}

// ---------- Baked contact shadows ----------
// A low-resolution depth render from just under the bench, blurred with a
// separable 9-tap Gaussian into a soft dark pool beneath every part. All GPU
// resources are created once and disposed on unmount; a new bake runs only
// when `bakeKey` changes (structure edit, preset load, chip drag end), so the
// steady-state per-frame cost is a single transparent quad (one draw call).
const CONTACT_POS = [BENCH.cx, CONTACT_Y, BENCH.cz];
const CONTACT_W = BENCH.w;
const CONTACT_D = BENCH.d;
const CONTACT_RES = 256;
const CONTACT_FAR = 1.8;     // only things within 1.8 units above the plane cast
const CONTACT_BLUR = 2.4;
const CONTACT_OPACITY = 0.34;
const CONTACT_TINT = '#020617';

function ContactShadowMap({ bakeKey }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const groupRef = useRef(null);
  const camRef = useRef(null);
  const pendingRef = useRef(true);
  const ctxRef = useRef(null); // { gl, scene, res } — set in a layout effect

  const res = useMemo(() => {
    const rt = new THREE.WebGLRenderTarget(CONTACT_RES, CONTACT_RES);
    const rtBlur = new THREE.WebGLRenderTarget(CONTACT_RES, CONTACT_RES);
    rt.texture.generateMipmaps = false;
    rtBlur.texture.generateMipmaps = false;
    rt.texture.minFilter = THREE.LinearFilter;
    rtBlur.texture.minFilter = THREE.LinearFilter;

    // The whole scene is rendered with this depth material; the two shader
    // patches turn linear depth into a tinted, alpha-weighted shadow blob.
    const depthMat = new THREE.MeshDepthMaterial();
    depthMat.depthTest = false;
    depthMat.depthWrite = false;
    depthMat.onBeforeCompile = (shader) => {
      shader.uniforms.ucolor = { value: new THREE.Color(CONTACT_TINT) };
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform vec3 ucolor;\nvoid main() {')
        .replace(
          'vec4( vec3( 1.0 - fragCoordZ ), opacity );',
          'vec4( ucolor * fragCoordZ * 2.0, ( 1.0 - fragCoordZ ) * 1.0 );'
        );
    };

    const planeGeo = new THREE.PlaneGeometry(CONTACT_W, CONTACT_D).rotateX(Math.PI / 2);
    const hMat = new THREE.ShaderMaterial(HorizontalBlurShader);
    const vMat = new THREE.ShaderMaterial(VerticalBlurShader);
    hMat.depthTest = false;
    vMat.depthTest = false;
    const blurQuad = new THREE.Mesh(planeGeo);
    blurQuad.frustumCulled = false;
    const viewMat = new THREE.MeshBasicMaterial({
      map: rt.texture, transparent: true, opacity: CONTACT_OPACITY, depthWrite: false,
    });
    return { rt, rtBlur, depthMat, planeGeo, hMat, vMat, blurQuad, viewMat };
  }, []);

  useLayoutEffect(() => {
    ctxRef.current = { gl, scene, res };
    return () => { ctxRef.current = null; };
  }, [gl, scene, res]);

  useEffect(() => () => {
    res.rt.dispose();
    res.rtBlur.dispose();
    res.depthMat.dispose();
    res.planeGeo.dispose();
    res.hMat.dispose();
    res.vMat.dispose();
    res.viewMat.dispose();
  }, [res]);

  // Re-bake whenever the circuit structure or a chip position changes.
  useEffect(() => {
    pendingRef.current = true;
    invalidate();
  }, [bakeKey, invalidate]);

  useFrame(() => {
    if (!pendingRef.current) return;
    const ctx = ctxRef.current;
    const group = groupRef.current;
    const cam = camRef.current;
    if (!ctx || !group || !cam) return;
    pendingRef.current = false;
    const { gl, scene, res } = ctx;

    const prevBg = scene.background;
    const prevOverride = scene.overrideMaterial;
    const prevTarget = gl.getRenderTarget();
    const prevShadowAuto = gl.shadowMap.autoUpdate;
    gl.shadowMap.autoUpdate = false; // depth-only renders do not need the light's shadow map

    group.visible = false;
    scene.background = null;
    scene.overrideMaterial = res.depthMat;

    // 1) depth of everything above CONTACT_Y, seen from below
    gl.setRenderTarget(res.rt);
    gl.render(scene, cam);

    // 2) separable blur, two ping-pong passes (second one softer = smooth)
    const pass = (amount) => {
      res.blurQuad.material = res.hMat;
      res.hMat.uniforms.tDiffuse.value = res.rt.texture;
      res.hMat.uniforms.h.value = amount / CONTACT_RES;
      gl.setRenderTarget(res.rtBlur);
      gl.render(res.blurQuad, cam);
      res.blurQuad.material = res.vMat;
      res.vMat.uniforms.tDiffuse.value = res.rtBlur.texture;
      res.vMat.uniforms.v.value = amount / CONTACT_RES;
      gl.setRenderTarget(res.rt);
      gl.render(res.blurQuad, cam);
    };
    pass(CONTACT_BLUR);
    pass(CONTACT_BLUR * 0.4);

    gl.setRenderTarget(prevTarget);
    scene.overrideMaterial = prevOverride;
    scene.background = prevBg;
    gl.shadowMap.autoUpdate = prevShadowAuto;
    group.visible = true;
  });

  return (
    <group ref={groupRef} position={CONTACT_POS} rotation={[Math.PI / 2, 0, 0]}>
      <mesh
        geometry={res.planeGeo}
        material={res.viewMat}
        scale={[1, -1, 1]}
        rotation={[-Math.PI / 2, 0, 0]}
        raycast={NO_RAYCAST}
        frustumCulled={false}
      />
      <orthographicCamera
        ref={camRef}
        args={[
          -CONTACT_W / 2, CONTACT_W / 2, CONTACT_D / 2, -CONTACT_D / 2, 0, CONTACT_FAR,
        ]}
      />
    </group>
  );
}

// Hover tooltip anchored to a 3D position (Drei <Html>, never intercepts the pointer).
function HoverTip({ hover }) {
  if (!hover) return null;
  return (
    <Html
      position={hover.pos}
      center
      zIndexRange={[30, 10]}
      style={{ pointerEvents: 'none' }}
      className="ll-tip-anchor"
    >
      <div className="ll-tip" role="tooltip">
        <div className="ll-tip-title">{hover.title}</div>
        {hover.hint ? <div className="ll-tip-hint">{hover.hint}</div> : null}
      </div>
    </Html>
  );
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
// The mesh registers itself so the pulse driver can swap its material for a
// few frames without re-rendering React.
function WireMesh({
  id, ax, ay, az, bx, by, bz, on, lane, trace, registerWire, unregisterWire,
}) {
  const meshRef = useRef(null);
  const geo = useMemo(
    // `lane` raises the arch: 3D-only stacked wire heights so crossing wires
    // pass over each other at different levels instead of sharing one plane.
    () => buildWireGeometry({ x: ax, y: ay, z: az }, { x: bx, y: by, z: bz }, lane || 0),
    [ax, ay, az, bx, by, bz, lane]
  );
  useEffect(() => () => geo.dispose(), [geo]);
  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return undefined;
    registerWire(id, mesh);
    return () => unregisterWire(id, mesh);
  }, [id, registerWire, unregisterWire]);
  return (
    <mesh
      ref={meshRef}
      geometry={geo}
      material={trace ? MAT.wireTrace : on ? MAT.wireOn : MAT.wire}
      raycast={NO_RAYCAST}
      frustumCulled={false}
    />
  );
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
  const [hover, setHover] = useState(null); // tooltip { key, pos, title, hint }
  const [bakeTick, setBakeTick] = useState(0); // re-bakes the contact-shadow map after moves
  const [pulseEpoch, setPulseEpoch] = useState(0); // forces a pulse scan after load / undo / redo
  const [ioError, setIoError] = useState(''); // import error banner text
  const [gateQuery, setGateQuery] = useState(''); // GATES search filter
  const [clockHz, setClockHz] = useState(1); // continuous clock speed (0.5 .. 4 Hz)
  const [clockRunning, setClockRunning] = useState(false);
  const [clockLit, setClockLit] = useState(false); // HUD dot: flips on every clock edge
  const [toast, setToast] = useState(''); // "Added Half Adder (6 nodes, 6 wires)."
  const [traceOn, setTraceOn] = useState(false); // 3D-only Signal Trace mode

  const wrapRef = useRef(null);
  const apiRef = useRef(null);
  const rigRef = useRef(null); // { flyTo, cancel } — filled by <CameraRig>
  const previewRef = useRef(null);
  const pickablesRef = useRef([]);
  const idCounter = useRef(1);
  const engineRef = useRef(null); // { down } — filled by the pointer-engine effect
  const wireMeshesRef = useRef(new Map()); // wire id -> mesh (pulse material swap)
  const pulseRef = useRef(null); // { trigger(entries) } — filled by <Pulses>
  const hoverKeyRef = useRef(null);
  const prevWireRef = useRef(null); // wire id -> 0|1, for pulse diffing
  const fileInputRef = useRef(null);
  const stepTimerRef = useRef(0);
  const clockIdsRef = useRef([]);
  const clockHzRef = useRef(1);
  const didInitialFit = useRef(false);
  const toastTimerRef = useRef(0);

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

  // ---------- 3D-only Signal Trace ----------
  // When Trace is on and a node is selected, highlight the whole forward
  // signal path: the selected node, every wire reachable from its outputs and
  // every downstream chip those wires reach. Pure graph reachability over the
  // wire list; depends on `wires` (stable across value-only updates).
  const trace = useMemo(() => {
    const nodeIds = new Set();
    const wireIds = new Set();
    if (!traceOn || !selectedId) return { nodeIds, wireIds };
    const adj = new Map();
    for (let i = 0; i < wires.length; i++) {
      const w = wires[i];
      const list = adj.get(w.from);
      if (list) list.push(w);
      else adj.set(w.from, [w]);
    }
    nodeIds.add(selectedId);
    const queue = [selectedId];
    for (let q = 0; q < queue.length; q++) {
      const outs = adj.get(queue[q]);
      if (!outs) continue;
      for (let i = 0; i < outs.length; i++) {
        const w = outs[i];
        wireIds.add(w.id);
        if (!nodeIds.has(w.to)) {
          nodeIds.add(w.to);
          queue.push(w.to);
        }
      }
    }
    return { nodeIds, wireIds };
  }, [traceOn, selectedId, wires]);
  // Mirror for the pulse driver (reads through a ref, never re-renders).
  const traceWireRef = useRef(trace.wireIds);
  useEffect(() => { traceWireRef.current = trace.wireIds; }, [trace]);

  // The selected PULSE generator (if any) gets live frequency / play-pause
  // controls in the toolbar — 3D has no DOM slider inside the WebGL canvas.
  const selectedPulse = useMemo(() => {
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].id === selectedId && nodes[i].type === 'PULSE') return nodes[i];
    }
    return null;
  }, [nodes, selectedId]);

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
  const registerWire = useCallback((id, mesh) => {
    wireMeshesRef.current.set(id, mesh);
  }, []);
  const unregisterWire = useCallback((id, mesh) => {
    if (wireMeshesRef.current.get(id) === mesh) wireMeshesRef.current.delete(id);
  }, []);

  // ---------- Undo / redo (this sandbox's own 50-entry history) ----------
  const {
    record: recordHistory, undo: historyUndo, redo: historyRedo, canUndo, canRedo,
  } = useCircuitHistory();
  // The pointer engine (mounted once) reads the recorder through a ref.
  const recordRef = useRef(recordHistory);
  useEffect(() => { recordRef.current = recordHistory; }, [recordHistory]);

  // ---------- Camera: Fit to View / Reset view / auto-frame ----------
  const fitToView = useCallback((list) => {
    const api = apiRef.current;
    const rig = rigRef.current;
    if (!api || !rig) return;
    const cam = api.camera;
    const ct = api.controls ? api.controls.target : null;
    const wx = wrapRef.current ? wrapRef.current.clientWidth : 0;
    const wy = wrapRef.current ? wrapRef.current.clientHeight : 0;
    const aspect = cam.aspect || (wx > 0 && wy > 0 ? wx / wy : 16 / 9);
    const dir = [
      cam.position.x - (ct ? ct.x : CAM_TARGET[0]),
      cam.position.y - (ct ? ct.y : CAM_TARGET[1]),
      cam.position.z - (ct ? ct.z : CAM_TARGET[2]),
    ];
    const fit = computeFitCamera(list, aspect, cam.fov || 40, dir, CAM_MIN_DIST, CAM_MAX_DIST);
    rig.flyTo(fit.target, fit.position, FIT_DURATION);
  }, []);

  const resetView = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const rig = rigRef.current;
    if (rig) {
      rig.flyTo(CAM_TARGET, CAM_START, RESET_DURATION);
      return;
    }
    api.camera.position.set(CAM_START[0], CAM_START[1], CAM_START[2]);
    if (api.controls) {
      api.controls.target.set(CAM_TARGET[0], CAM_TARGET[1], CAM_TARGET[2]);
      api.controls.update();
    }
    api.invalidate();
  }, []);

  // Auto-frame once on first mount (the initial circuit is the Half Adder preset).
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (didInitialFit.current) return;
      didInitialFit.current = true;
      fitToView(INITIAL.nodes);
    });
    return () => cancelAnimationFrame(raf);
  }, [fitToView]);

  const applySnapshot = useCallback((snap) => {
    dispatch({ type: 'restore', nodes: snap.nodes, wires: snap.wires });
    setSelectedId(null);
    setClockRunning(false);
    setBakeTick((t) => t + 1);
    setPulseEpoch((e) => e + 1);
  }, []);

  const undo = useCallback(() => {
    const snap = historyUndo(nodesRef.current, wiresRef.current);
    if (snap) applySnapshot(snap);
  }, [historyUndo, applySnapshot]);

  const redo = useCallback(() => {
    const snap = historyRedo(nodesRef.current, wiresRef.current);
    if (snap) applySnapshot(snap);
  }, [historyRedo, applySnapshot]);

  // ---------- Toast (preset added, ...) ----------
  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = 0;
      setToast('');
    }, 3200);
  }, []);
  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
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
    else if (type === 'PULSE') {
      node = {
        id: 'pulse_' + k, type, label: 'PULSE', x, y,
        state: 0, hz: PULSE_DEFAULT_HZ, running: true,
      };
    } else if (type === 'CONST1' || type === 'CONST0') {
      node = {
        id: 'src_' + k, type, label: type === 'CONST1' ? '1' : '0', x, y,
        state: type === 'CONST1' ? 1 : 0,
      };
    } else node = { id: 'g_' + k, type, label: type, x, y, state: 0 };
    idCounter.current += 1;
    recordHistory(nodesRef.current, wiresRef.current);
    dispatch({ type: 'add-node', node });
    setSelectedId(node.id);
    // No auto-frame on a single added gate — only presets / imports re-frame.
  }, [recordHistory]);

  // ADDITIVE: a preset is appended to the current circuit (shifted right and
  // 2 grid cells down, colliding ids regenerated by addCircuit) instead of
  // replacing it. One undo step reverts the whole preset-add; the camera then
  // auto-fits the combined circuit so old and new chips are both in frame.
  const loadPreset = useCallback((key) => {
    const preset = PRESETS.find((p) => p.key === key);
    if (!preset) return;
    const built = preset.build();
    const res = addCircuit(nodesRef.current, wiresRef.current, built);
    recordHistory(nodesRef.current, wiresRef.current);
    dispatch({ type: 'load', nodes: res.nodes, wires: res.wires });
    setSelectedId(null);
    setBakeTick((t) => t + 1);
    setPulseEpoch((e) => e + 1);
    fitToView(res.nodes); // auto-frame old + newly added circuits together
    showToast(addedMessage(preset.label, res));
  }, [recordHistory, fitToView, showToast]);

  const clearCanvas = useCallback(() => {
    if (nodesRef.current.length === 0 && wiresRef.current.length === 0) return;
    recordHistory(nodesRef.current, wiresRef.current);
    setClockRunning(false);
    dispatch({ type: 'clear' });
    setSelectedId(null);
    setPulseEpoch((e) => e + 1);
  }, [recordHistory]);

  const deleteSelected = useCallback(() => {
    const id = selectedRef.current;
    if (!id) return;
    if (!nodesRef.current.some((n) => n.id === id)) return;
    recordHistory(nodesRef.current, wiresRef.current);
    dispatch({ type: 'delete-node', id });
    setSelectedId(null);
    setBakeTick((t) => t + 1);
  }, [recordHistory]);

  const toggleExplain = useCallback(() => {
    setExplainOpen((o) => !o);
    setPanelOpen(true); // the explanation lives at the top of the analysis panel
  }, []);

  // ---------- Export / Import (same JSON shape as the 2D sandbox) ----------
  const onExport = useCallback(() => {
    downloadCircuit(nodesRef.current, wiresRef.current, CIRCUIT_FILENAME);
  }, []);

  const onImportFile = useCallback(async (file) => {
    const res = await readCircuitFile(file);
    if (!res.ok) {
      setIoError(res.error || 'Could not read that file.');
      return;
    }
    setIoError('');
    recordHistory(nodesRef.current, wiresRef.current);
    setClockRunning(false);
    dispatch({ type: 'load', nodes: res.nodes, wires: res.wires });
    setSelectedId(null);
    setBakeTick((t) => t + 1);
    setPulseEpoch((e) => e + 1);
    idCounter.current += 500;
    fitToView(res.nodes); // auto-frame the imported circuit
  }, [recordHistory, fitToView]);

  const onFilePicked = useCallback((e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    input.value = ''; // allow picking the same file again
    if (!file) return;
    onImportFile(file).catch(() => setIoError('Could not read that file.'));
  }, [onImportFile]);

  // ---------- Clock (sequential presets: INPUT switches labelled CLK / CK / CP / EN) ----------
  const clockInputs = useMemo(() => {
    const ids = [];
    for (let i = 0; i < nodes.length; i++) if (isClockNode(nodes[i])) ids.push(nodes[i].id);
    return ids;
  }, [nodes]);
  const clockCount = clockInputs.length;
  const clockAvailable = clockCount > 0; // enables the Step / Run clock buttons
  useEffect(() => { clockIdsRef.current = clockInputs; }, [clockInputs]);
  useEffect(() => { clockHzRef.current = clockHz; }, [clockHz]);

  // One clock edge: drive every clock input to 1, then back to 0 after a short
  // high time. The simulator sees a normal rising edge — no new engine.
  const stepClock = useCallback(() => {
    if (clockIdsRef.current.length === 0) return;
    dispatch({ type: 'set-clock', value: 1 });
    setClockLit(true);
    if (stepTimerRef.current) window.clearTimeout(stepTimerRef.current);
    stepTimerRef.current = window.setTimeout(() => {
      stepTimerRef.current = 0;
      dispatch({ type: 'set-clock', value: 0 });
      setClockLit(false);
    }, CLOCK_PULSE_MS);
  }, []);
  useEffect(() => () => {
    if (stepTimerRef.current) window.clearTimeout(stepTimerRef.current);
  }, []);

  // Continuous clock: self-scheduling timer; the period is read from a ref so
  // moving the speed slider does not restart the pulse train.
  useEffect(() => {
    if (!clockRunning || clockCount === 0) return undefined;
    let high = false;
    let timer = 0;
    const tick = () => {
      high = !high;
      dispatch({ type: 'set-clock', value: high ? 1 : 0 });
      setClockLit(high);
      timer = window.setTimeout(tick, 500 / clockHzRef.current);
    };
    tick();
    return () => {
      window.clearTimeout(timer);
      dispatch({ type: 'set-clock', value: 0 });
      setClockLit(false);
    };
  }, [clockRunning, clockCount]);

  // ---------- PULSE generators (clock sources on the bench) ----------
  // Each running PULSE flips its own `state` every half period (period = 1/hz,
  // 50 % duty). The reducer settles the whole circuit on every tick, so a
  // rising edge on a flip-flop's CLK / EN pin latches data exactly like a
  // manual toggle would, and the wire-pulse diff turns every edge into sparks.
  // The spec string only changes when a pulse is added, removed, paused or
  // re-tuned, so running timers keep their phase while the circuit is edited.
  const pulseSpec = useMemo(() => {
    const parts = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.type === 'PULSE' && n.running !== false) {
        parts.push(n.id + ':' + normalizeHz(n.hz));
      }
    }
    return parts.join('|');
  }, [nodes]);

  useEffect(() => {
    if (pulseSpec.length === 0) return undefined;
    const entries = pulseSpec.split('|');
    const timers = [];
    for (let i = 0; i < entries.length; i++) {
      const cut = entries[i].lastIndexOf(':');
      const id = entries[i].slice(0, cut);
      const hz = Number(entries[i].slice(cut + 1)) || 1;
      const half = Math.max(50, 500 / hz);
      let alive = true;
      const tick = () => {
        if (!alive) return;
        dispatch({ type: 'pulse-tick', id });
        timers[i] = window.setTimeout(tick, half);
      };
      timers[i] = window.setTimeout(tick, half);
    }
    return () => {
      for (let i = 0; i < timers.length; i++) window.clearTimeout(timers[i]);
    };
  }, [pulseSpec]);

  const onSetPulseHz = useCallback((id, hz) => {
    // Live instrument setting — not recorded in undo history (like the clock).
    dispatch({ type: 'set-pulse-hz', id, hz: normalizeHz(hz) });
  }, []);
  const onTogglePulseRun = useCallback((id) => {
    recordRef.current(nodesRef.current, wiresRef.current);
    dispatch({ type: 'toggle-pulse-run', id });
  }, []);

  // ---------- GATES search filter ----------
  const gateQueryNorm = gateQuery.trim().toLowerCase();
  const gateMatches = useCallback((label) => (
    gateQueryNorm.length === 0 || label.toLowerCase().indexOf(gateQueryNorm) !== -1
  ), [gateQueryNorm]);

  // ---------- Keyboard ----------
  //   Ctrl/Cmd+Z undo · Ctrl+Y / Ctrl+Shift+Z redo · F fit to view
  //   R reset view · Delete/Backspace remove selected component · Esc deselect
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      const tag = t && t.tagName ? t.tagName : '';
      const isRange = tag === 'INPUT' && t.type === 'range';
      const typing = (tag === 'INPUT' && !isRange) || tag === 'TEXTAREA' || tag === 'SELECT' ||
        (t && t.isContentEditable === true);
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (mod || e.altKey) return;
      if (key === 'f') {
        e.preventDefault();
        fitToView(nodesRef.current);
        return;
      }
      if (key === 'r') {
        e.preventDefault();
        resetView();
        return;
      }
      if (key === 'Escape') {
        setSelectedId(null);
        return;
      }
      if (key === 'Delete' || key === 'Backspace') {
        if (!selectedRef.current) return;
        e.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, fitToView, resetView, deleteSelected]);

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

    // ---- hover tooltip (only setState when the hovered target changes) ----
    let hoverRaf = 0;
    let hoverCX = 0;
    let hoverCY = 0;
    function setHoverInfo(next) {
      const key = next ? next.key : null;
      if (hoverKeyRef.current === key) return;
      hoverKeyRef.current = key;
      setHover(next);
    }
    function hoverAt(clientX, clientY) {
      const api = apiRef.current;
      const rect = wrapRect();
      if (!api || !rect) return;
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
        setHoverInfo(null);
        return;
      }
      const ns = nodesRef.current;
      const port = nearestPort(clientX, clientY, PORT_PICK_PX, null);
      if (port) {
        let pn = null;
        for (let i = 0; i < ns.length; i++) if (ns[i].id === port.nodeId) { pn = ns[i]; break; }
        if (!pn) { setHoverInfo(null); return; }
        setHoverInfo({
          key: 'p:' + port.nodeId + ':' + port.dir + ':' + port.port,
          pos: [port.world.x, port.world.y + 0.26, port.world.z],
          title: portLabel(pn, port.port, port.dir) + ' · ' + pn.label,
          hint: port.dir === 'out'
            ? 'Output pin — drag to an input pin to wire'
            : 'Input pin — drag to an output pin to wire',
        });
        return;
      }
      const hit = pickAt(clientX, clientY);
      if (!hit) { setHoverInfo(null); return; }
      let node = null;
      for (let i = 0; i < ns.length; i++) if (ns[i].id === hit.id) { node = ns[i]; break; }
      if (!node) { setHoverInfo(null); return; }
      const info = componentTooltip(node);
      const top = node.type === 'INPUT' ? 0.94 : node.type === 'OUTPUT' ? 0.72 : 0.56;
      setHoverInfo({
        key: 'n:' + node.id + ':' + node.type + ':' + node.label,
        pos: [node.x * PX, top, node.y * PX],
        title: info.title,
        hint: info.hint,
      });
    }
    function queueHover(clientX, clientY) {
      hoverCX = clientX;
      hoverCY = clientY;
      if (hoverRaf) return;
      hoverRaf = requestAnimationFrame(() => {
        hoverRaf = 0;
        if (gesture) return;
        hoverAt(hoverCX, hoverCY);
      });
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
        // Same stacked-lane curve as the rendered tube, so the knife cuts the
        // wire where it appears on screen.
        const pts3 = wireCurve(a, b, wireLane(i)).getPoints(WIRE_POLY_SEGMENTS);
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
        g.moved = true;
        dispatch({ type: 'move', id: g.id, x: pd.x, y: pd.y });
      });
    }
    // Records one undo step for a completed chip drag (snapshot taken at press).
    function commitDrag(g) {
      if (!g.moved) return;
      recordRef.current(g.histNodes, g.histWires);
      setBakeTick((t) => t + 1); // re-bake contact shadows for the new layout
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
      if (rigRef.current) rigRef.current.cancel(); // a camera flight never fights the pointer
      setHoverInfo(null);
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
        // undo snapshot + "actually moved" flag for this gesture
        histNodes: nodesRef.current, histWires: wiresRef.current, moved: false,
      };
      api.invalidate();
    }

    function move(e) {
      const g = gesture;
      if (!g) {
        // No gesture: track what is under the pointer for the hover tooltip.
        const wrap = wrapRef.current;
        const tgt = e.target;
        if (wrap && tgt && typeof tgt.nodeType === 'number' && !wrap.contains(tgt)) {
          setHoverInfo(null);
        } else {
          queueHover(e.clientX, e.clientY);
        }
        return;
      }
      if (e.pointerId !== g.pointerId) return;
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
          commitDrag(g);
        } else if (g.raf) {
          cancelAnimationFrame(g.raf);
        } else {
          // No drag: a click. Toggle switches; LEDs keep their selection.
          const node = nodesRef.current.find((n) => n.id === g.id);
          if (node && node.type === 'INPUT') {
            recordRef.current(nodesRef.current, wiresRef.current);
            dispatch({ type: 'toggle-input', id: g.id });
          }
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
            recordRef.current(nodesRef.current, wiresRef.current);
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
          recordRef.current(nodesRef.current, wiresRef.current);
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
        if (g.dragging) {
          flushDrag(g);
          commitDrag(g);
        }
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
      if (hoverRaf) cancelAnimationFrame(hoverRaf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
    };
  }, []);

  const onDownCapture = useCallback((e) => {
    if (rigRef.current) rigRef.current.cancel();
    if (engineRef.current) engineRef.current.down(e);
  }, []);

  // With frameloop="demand" nothing renders on its own; this guarantees a
  // frame is scheduled for wheel zoom as soon as the wheel event arrives
  // (OrbitControls handles the same event right after, before that frame runs).
  const onWheelCapture = useCallback(() => {
    if (rigRef.current) rigRef.current.cancel(); // user zoom wins over a camera flight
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
    const pulseLamps = [];
    const pulseGlows = [];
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
        if (n.type === 'PULSE') {
          // Blinking clock lamp sitting on the chip's top-right corner: lit
          // while the generator's level is high, dark while low or paused.
          const on = n.state ? 1 : 0;
          const lp = [x + CHIP_W / 2 - 0.34, CHIP_TOP_Y + 0.1, z + 0.3];
          pulseLamps.push({ p: lp, s: [0.62, 0.62, 0.62], c: on ? LED_ON : LED_OFF });
          if (on) pulseGlows.push({ p: lp, s: [0.62, 0.62, 0.62] });
        }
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
    return {
      gates, pinItems, tipItems, switchBases, levers, ledSockets, ledBulbs, ledGlows,
      pulseLamps, pulseGlows, ioLabels,
    };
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
      // lane: 3D-only stacked arch height (stable per wire index).
      out.push({ id: w.id, a, b, on: wireOn[w.id] === 1, lane: wireLane(i) });
    }
    return out;
  }, [nodes, wires, wireOn]);

  // ---------- Signal pulse trigger ----------
  // Compares the previous wire -> signal map with the new one and pulses the
  // wires that are new or changed their value (on-wires first, capped at the
  // spark pool size). pulseEpoch forces a re-scan after load / import / undo.
  useEffect(() => {
    const prev = prevWireRef.current;
    const next = new Map();
    const turnedOn = [];
    const turnedOff = [];
    for (let i = 0; i < wireList.length; i++) {
      const w = wireList[i];
      const v = w.on ? 1 : 0;
      next.set(w.id, v);
      if (!prev) continue;
      const old = prev.get(w.id);
      if (old === undefined || old !== v) {
        if (w.on) turnedOn.push({ id: w.id, on: true, a: w.a, b: w.b, lane: w.lane });
        else turnedOff.push({ id: w.id, on: false, a: w.a, b: w.b, lane: w.lane });
      }
    }
    prevWireRef.current = next;
    if (!prev) return; // first render: baseline only
    const changed = turnedOn.concat(turnedOff).slice(0, PULSE_POOL);
    if (changed.length > 0 && pulseRef.current) pulseRef.current.trigger(changed);
  }, [wireList, pulseEpoch]);

  // World-space curves of the traced wires, for the slow-motion trace probes.
  const traceWires = useMemo(() => {
    if (trace.wireIds.size === 0) return [];
    const out = [];
    for (let i = 0; i < wireList.length; i++) {
      const w = wireList[i];
      if (trace.wireIds.has(w.id)) out.push({ id: w.id, a: w.a, b: w.b, lane: w.lane });
    }
    return out;
  }, [trace, wireList]);

  const clearHover = useCallback(() => {
    if (hoverKeyRef.current === null) return;
    hoverKeyRef.current = null;
    setHover(null);
  }, []);

  const onGateQuery = useCallback((e) => setGateQuery(e.target.value), []);
  const onClockHz = useCallback((e) => setClockHz(Number(e.target.value)), []);
  const onPickFile = useCallback(() => {
    setIoError('');
    if (fileInputRef.current) fileInputRef.current.click();
  }, []);
  const dismissIoError = useCallback(() => setIoError(''), []);
  const togglePanel = useCallback(() => setPanelOpen((o) => !o), []);
  const toggleClock = useCallback(() => setClockRunning((r) => !r), []);
  const onSearchKey = useCallback((e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setGateQuery('');
      e.currentTarget.blur();
    }
  }, []);

  // Which palette groups have at least one label matching the GATES filter
  const noFilter = gateQueryNorm.length === 0;
  const showGroupGates = noFilter || gateMatches('AND') || gateMatches('OR') || gateMatches('NOT') ||
    gateMatches('NAND') || gateMatches('NOR') || gateMatches('XOR') || gateMatches('XNOR') ||
    gateMatches('BUFFER') || gateMatches('AND3') || gateMatches('AND4') || gateMatches('OR3') ||
    gateMatches('OR4') || gateMatches('NAND3') || gateMatches('NOR3') || gateMatches('XOR3') ||
    gateMatches('PARITY');
  const showGroupSpecial = noFilter || gateMatches('TRANSMISSION GATE') || gateMatches('TRI-STATE BUF') ||
    gateMatches('OPEN-COLLECTOR') || gateMatches('SCHMITT TRIGGER') || gateMatches('HALF-ADDER CELL') ||
    gateMatches('FULL-ADDER CELL');
  const showGroupIO = noFilter || gateMatches('INPUT SWITCH') || gateMatches('OUTPUT LED');
  // SOURCES: clock-style power sources (pulse generator + constants).
  const showGroupSources = noFilter || gateMatches('PULSE GEN') || gateMatches('CLOCK') ||
    gateMatches('SOURCE') || gateMatches('CONST 1') || gateMatches('CONST 0');
  const noGateMatches = !showGroupGates && !showGroupSpecial && !showGroupIO && !showGroupSources;
  const toggleTrace = useCallback(() => setTraceOn((t) => !t), []);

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
            <input
              type="search"
              className="ll-search"
              placeholder="Filter gates…"
              aria-label="Filter gates and components"
              value={gateQuery}
              onChange={onGateQuery}
              onKeyDown={onSearchKey}
            />
            {noGateMatches && (
              <div className="ll-search-empty">No component matches “{gateQuery.trim()}”.</div>
            )}
            {showGroupGates && (
              <div className="ll-gate-grid">
                {gateMatches('AND') && <PaletteButton label="AND"  onClick={() => addComponent('AND')} />}
                {gateMatches('OR') && <PaletteButton label="OR"   onClick={() => addComponent('OR')} />}
                {gateMatches('NOT') && <PaletteButton label="NOT"  onClick={() => addComponent('NOT')} />}
                {gateMatches('NAND') && <PaletteButton label="NAND" onClick={() => addComponent('NAND')} />}
                {gateMatches('NOR') && <PaletteButton label="NOR"  onClick={() => addComponent('NOR')} />}
                {gateMatches('XOR') && <PaletteButton label="XOR"  onClick={() => addComponent('XOR')} />}
                {gateMatches('XNOR') && <PaletteButton label="XNOR" onClick={() => addComponent('XNOR')} />}
                {gateMatches('BUFFER') && <PaletteButton label="BUFFER" onClick={() => addComponent('BUFFER')} />}
                {gateMatches('AND3') && <PaletteButton label="AND3" onClick={() => addComponent('AND3')} />}
                {gateMatches('AND4') && <PaletteButton label="AND4" onClick={() => addComponent('AND4')} />}
                {gateMatches('OR3') && <PaletteButton label="OR3"  onClick={() => addComponent('OR3')} />}
                {gateMatches('OR4') && <PaletteButton label="OR4"  onClick={() => addComponent('OR4')} />}
                {gateMatches('NAND3') && <PaletteButton label="NAND3" onClick={() => addComponent('NAND3')} />}
                {gateMatches('NOR3') && <PaletteButton label="NOR3" onClick={() => addComponent('NOR3')} />}
                {gateMatches('XOR3') && <PaletteButton label="XOR3" onClick={() => addComponent('XOR3')} />}
                {gateMatches('PARITY') && <PaletteButton label="PARITY (4-in)" onClick={() => addComponent('PARITY')} />}
              </div>
            )}

            {showGroupSpecial && (
              <>
                <div className="ll-subhead">Special outputs &amp; cells</div>
                <div className="ll-gate-grid">
                  {gateMatches('TRANSMISSION GATE') && <PaletteButton label="TRANSMISSION GATE" onClick={() => addComponent('TG')} compact wide />}
                  {gateMatches('TRI-STATE BUF') && <PaletteButton label="TRI-STATE BUF" onClick={() => addComponent('TRI')} compact />}
                  {gateMatches('OPEN-COLLECTOR') && <PaletteButton label="OPEN-COLLECTOR" onClick={() => addComponent('OC')} compact />}
                  {gateMatches('SCHMITT TRIGGER') && <PaletteButton label="SCHMITT TRIGGER" onClick={() => addComponent('SCHMITT')} compact />}
                  {gateMatches('HALF-ADDER CELL') && <PaletteButton label="HALF-ADDER CELL" onClick={() => addComponent('HA')} compact />}
                  {gateMatches('FULL-ADDER CELL') && <PaletteButton label="FULL-ADDER CELL" onClick={() => addComponent('FA')} compact />}
                </div>
              </>
            )}

            {showGroupIO && (
              <>
                <div className="ll-subhead">I/O</div>
                <div className="ll-gate-grid">
                  {gateMatches('INPUT SWITCH') && <PaletteButton label="INPUT SWITCH" onClick={() => addComponent('INPUT')} accent />}
                  {gateMatches('OUTPUT LED') && <PaletteButton label="OUTPUT LED" onClick={() => addComponent('OUTPUT')} accent />}
                </div>
              </>
            )}

            {showGroupSources && (
              <div className="ll-source-group">
                <div className="ll-subhead">Sources</div>
                <div className="ll-gate-grid">
                  {(noFilter || gateMatches('PULSE GEN') || gateMatches('CLOCK') || gateMatches('SOURCE')) && (
                    <PaletteButton label="PULSE GEN" onClick={() => addComponent('PULSE')} accent wide />
                  )}
                  {gateMatches('CONST 1') && <PaletteButton label="CONST 1" onClick={() => addComponent('CONST1')} compact />}
                  {gateMatches('CONST 0') && <PaletteButton label="CONST 0" onClick={() => addComponent('CONST0')} compact />}
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="ll-section ll-section-presets" aria-label="Presets">
          <div className="ll-section-head">Presets</div>
          <div className="ll-section-body ll-preset-list">
            <div className="ll-section-note">Presets are added to your workbench. Use Clear Canvas to start fresh.</div>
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
        <header className="ll-tbar">
          <div className="ll-tbar-left">
            <button
              type="button"
              className="ll-menu-btn"
              aria-label="Toggle components sidebar"
              onClick={() => setSidebarOpen((o) => !o)}
            >
              ☰
            </button>
            <span className="whitespace-nowrap text-xs font-semibold text-slate-400">
              {nodes.length} components · {wires.length} wires
            </span>
            <span className="hidden rounded border border-cyan-900/60 bg-cyan-950/30 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-cyan-300 md:inline">
              3D
            </span>
            {sim.cyclic && (
              <span className="whitespace-nowrap rounded bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-400">
                ⚠ Feedback loop — fixpoint settling
              </span>
            )}
          </div>
          <div className="ll-tbar-actions">
            <button
              type="button"
              className="ll-tbtn ll-tbtn-icon"
              onClick={undo}
              disabled={!canUndo}
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
            >
              ↶
            </button>
            <button
              type="button"
              className="ll-tbtn ll-tbtn-icon"
              onClick={redo}
              disabled={!canRedo}
              title="Redo (Ctrl+Y or Ctrl+Shift+Z)"
              aria-label="Redo"
            >
              ↷
            </button>
            <span className="ll-tbar-sep" aria-hidden="true" />

            <button
              type="button"
              className="ll-tbtn"
              onClick={onExport}
              title="Export the circuit as logiclab-circuit.json"
            >
              Export
            </button>
            <button
              type="button"
              className="ll-tbtn"
              onClick={onPickFile}
              title="Import a circuit JSON file exported from LogicLab"
            >
              Import
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="ll-file-input"
              onChange={onFilePicked}
              aria-label="Import circuit JSON file"
              tabIndex={-1}
            />
            <span className="ll-tbar-sep" aria-hidden="true" />

            {/* Clock: drives INPUT switches labelled CLK / CK / CP / EN */}
            <span className="ll-clock-group">
              <span
                className={'ll-clock-dot' + (clockLit ? ' ll-clock-dot-on' : '')}
                title={clockAvailable ? 'Clock signal (lights while high)' : 'No clock input in this circuit'}
                aria-hidden="true"
              />
              <button
                type="button"
                className="ll-tbtn"
                onClick={stepClock}
                disabled={!clockAvailable}
                title={clockAvailable
                  ? 'Step Clock — one rising edge (1 then 0) on every CLK / EN input'
                  : 'No clock input here — add an INPUT switch labelled CLK, CK, CP or EN'}
              >
                Step Clock
              </button>
              <button
                type="button"
                className={'ll-tbtn ll-tbtn-icon' + (clockRunning && clockAvailable ? ' ll-tbtn-on' : '')}
                onClick={toggleClock}
                disabled={!clockAvailable}
                title={clockRunning ? 'Pause the clock' : 'Run the clock continuously'}
                aria-label={clockRunning ? 'Pause clock' : 'Run clock'}
              >
                {clockRunning ? '⏸' : '▶'}
              </button>
              <input
                type="range"
                className="ll-clock-slider"
                min={CLOCK_MIN_HZ}
                max={CLOCK_MAX_HZ}
                step={0.5}
                value={clockHz}
                onChange={onClockHz}
                aria-label="Clock speed in hertz"
                title={'Clock speed: ' + clockHz + ' Hz'}
              />
              <span className="ll-clock-hz">{clockHz} Hz</span>
            </span>
            {selectedPulse && (
              <span className="ll-clock-group" data-pulse-controls={selectedPulse.id}>
                <button
                  type="button"
                  className={'ll-tbtn ll-tbtn-icon' + (selectedPulse.running !== false ? ' ll-tbtn-on' : '')}
                  onClick={() => onTogglePulseRun(selectedPulse.id)}
                  title={selectedPulse.running !== false ? 'Pause this pulse generator' : 'Run this pulse generator'}
                  aria-label={selectedPulse.running !== false ? 'Pause pulse generator' : 'Run pulse generator'}
                >
                  {selectedPulse.running !== false ? '⏸' : '▶'}
                </button>
                <span className="ll-clock-hz">PULSE</span>
                <input
                  type="range"
                  className="ll-clock-slider"
                  min={PULSE_MIN_HZ}
                  max={PULSE_MAX_HZ}
                  step={0.5}
                  value={normalizeHz(selectedPulse.hz)}
                  onChange={(e) => onSetPulseHz(selectedPulse.id, Number(e.target.value))}
                  aria-label="Pulse generator frequency in hertz"
                  title={'Pulse frequency: ' + normalizeHz(selectedPulse.hz) + ' Hz'}
                />
                <span className="ll-clock-hz">{normalizeHz(selectedPulse.hz)} Hz</span>
              </span>
            )}
            <span className="ll-tbar-sep" aria-hidden="true" />

            {/* 3D-only Signal Trace: highlights the forward signal path from the
                selected chip with slow-motion probes along stacked-height arcs */}
            <button
              type="button"
              className={'ll-tbtn' + (traceOn ? ' ll-tbtn-on' : '')}
              onClick={toggleTrace}
              aria-pressed={traceOn}
              title={traceOn
                ? 'Signal Trace is on — select a chip to light its whole downstream path (click to turn off)'
                : 'Signal Trace (3D only) — select a chip to light every wire and chip its signal feeds'}
              data-trace-toggle
            >
              Signal Trace
            </button>
            <button
              type="button"
              className="ll-tbtn"
              onClick={() => fitToView(nodesRef.current)}
              title="Fit to View (F) — frame every chip and wire"
            >
              Fit to View
            </button>
            <button
              type="button"
              className="ll-tbtn"
              onClick={resetView}
              title="Reset view (R) — return to the default camera"
            >
              Reset view
            </button>
            <button
              type="button"
              onClick={onSwitchMode}
              title="Back to mode selector (2D / 3D)"
              className="ll-tbtn ll-tbtn-ghost"
            >
              Switch mode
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
              onClick={togglePanel}
              className="ll-tbtn"
            >
              {panelOpen ? 'Hide Analysis' : 'Show Analysis'}
            </button>
          </div>
        </header>
        {ioError && (
          <div className="ll-io-error" role="alert">
            <span><strong>Import failed:</strong> {ioError}</span>
            <button type="button" onClick={dismissIoError} aria-label="Dismiss import error">✕</button>
          </div>
        )}
        {toast && (
          <div className="ll-toast" role="status" aria-live="polite">{toast}</div>
        )}

        <div className="relative flex min-h-0 flex-1">
          {/* ---------- 3D viewport ---------- */}
          <div
            ref={wrapRef}
            className={'canvas-wrap relative min-w-0 flex-1' + (cut ? ' cutting' : '')}
            style={{ background: '#0B1120' }}
            onPointerDownCapture={onDownCapture}
            onWheelCapture={onWheelCapture}
            onPointerLeave={clearHover}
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
                maxDistance={90}
                target={target}
                mouseButtons={MOUSE_BUTTONS}
              />
              <ControlsLoop />
              <CameraRig rigRef={rigRef} />

              {/* One shadow-casting key light + low ambient fill */}
              <KeyLight cx={focus[0]} cz={focus[1]} />
              <ambientLight intensity={0.55} color="#9DB2D0" />

              {/* Workbench floor + grid. Both sit below CONTACT_Y so they are
                  never captured by the contact-shadow bake pass. */}
              <mesh
                geometry={GEO.floor}
                material={MAT.floor}
                position={[BENCH.cx, -0.002, BENCH.cz]}
                receiveShadow
                raycast={NO_RAYCAST}
              />
              <gridHelper
                args={[BENCH.w, 72, '#1E3A57', '#16243A']}
                position={[BENCH.cx, GRID_Y, BENCH.cz]}
                material-opacity={0.55}
                material-transparent
                material-depthWrite={false}
                raycast={NO_RAYCAST}
              />

              {/* Soft contact shadows under every component. The 256² map is
                  baked on demand — only when the structure (structureKey) or a
                  chip position (bakeTick) changes — and reused for every frame
                  in between (one transparent quad in the main pass). */}
              <ContactShadowMap bakeKey={structureKey + '|' + bakeTick} />

              {/* Wires */}
              {wireList.map((w) => (
                <WireMesh
                  key={w.id}
                  id={w.id}
                  ax={w.a.x} ay={w.a.y} az={w.a.z}
                  bx={w.b.x} by={w.b.y} bz={w.b.z}
                  on={w.on}
                  lane={w.lane}
                  trace={trace.wireIds.has(w.id)}
                  registerWire={registerWire}
                  unregisterWire={unregisterWire}
                />
              ))}
              {/* Signal-pulse sparks: one InstancedMesh, pool of PULSE_POOL */}
              <Pulses pulseRef={pulseRef} wireMeshesRef={wireMeshesRef} traceRef={traceWireRef} />
              {/* 3D-only Signal Trace: slow-motion probes looping along the traced wires */}
              <TracePulses wires={traceWires} />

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

              {/* PULSE generator lamps: one instanced pool, blinking at each pulse's level */}
              <PartInstances
                geometry={GEO.ledBulb}
                material={MAT.ledBulb}
                items={scene.pulseLamps}
                colored
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />
              <PartInstances
                geometry={GEO.ledGlow}
                material={MAT.ledGlow}
                items={scene.pulseGlows}
                registerPick={registerPick}
                unregisterPick={unregisterPick}
              />

              {/* Gate chips + top labels (shared geometry, two shared materials) */}
              {scene.gates.map((n) => (
                <group key={n.id} position={[n.x * PX, 0, n.y * PX]}>
                  <PickMesh
                    geometry={GEO.chip}
                    material={selectedId === n.id
                      ? MAT.chipSelected
                      : trace.nodeIds.has(n.id) ? MAT.chipTrace : MAT.chip}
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
                  position={[l.x, IO_LABEL_Y, l.z + 0.86]}
                  raycast={NO_RAYCAST}
                />
              ))}

              {/* Wire-drag preview: a unit cylinder stretched between pin and cursor */}
              <WirePreview previewRef={previewRef} />

              {/* Hover tooltip (billboarded DOM label, pointer-events: none) */}
              <HoverTip hover={hover} />

              <AdaptiveDpr />
            </Canvas>

            {/* Knife stroke overlay (screen space) */}
            {cut && (
              <svg className="knife-layer" aria-hidden="true">
                <line x1={cut.sx} y1={cut.sy} x2={cut.cx} y2={cut.cy} className="cut-stroke" />
              </svg>
            )}

            {/* Gesture legend */}
            <div className="pointer-events-none absolute bottom-3 left-3 z-10 hidden max-w-[620px] rounded-md border border-[#334155]/80 bg-[#0F172A]/85 px-3 py-2 text-[11px] leading-relaxed text-slate-400 lg:block">
              <span className="font-semibold text-slate-300">Left-drag</span> empty space: orbit ·{' '}
              <span className="font-semibold text-slate-300">{shiftPan ? 'Middle-drag (Shift held)' : 'Middle-drag or Shift+Middle'}</span>: pan ·{' '}
              <span className="font-semibold text-slate-300">Wheel</span>: zoom at cursor<br />
              <span className="font-semibold text-slate-300">Left-drag</span> a chip: move ·{' '}
              <span className="font-semibold text-slate-300">Drag a pin</span>: wire ·{' '}
              <span className="font-semibold text-red-400">Right-hold</span>: knife ·{' '}
              <span className="font-semibold text-slate-300">Click</span> a switch: toggle<br />
              <span className="font-semibold text-slate-300">F</span>: fit to view ·{' '}
              <span className="font-semibold text-slate-300">R</span>: reset view ·{' '}
              <span className="font-semibold text-slate-300">Ctrl+Z</span> / <span className="font-semibold text-slate-300">Ctrl+Y</span>: undo / redo ·{' '}
              <span className="font-semibold text-slate-300">Delete</span>: remove selected · hover a chip or pin for details
            </div>
          </div>

          {panelOpen && <AnalysisPanel table={truthTable} explanation={explanation} />}
        </div>
      </div>
    </div>
  );
}
