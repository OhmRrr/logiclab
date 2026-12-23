import { useState, useRef, useEffect, useCallback, useMemo } from 'react';

import {
  GATE_DEFS, TWO_INPUT_GATES, MAX_TRUTH_INPUTS, simulate, generateTruthTable, withPersistedValues,
} from './simulator.js';
import { PRESETS } from './presets.js';
import { explainCircuit } from './circuitExplainer.js';
import { useCircuitHistory } from './history.js';
import {
  CIRCUIT_FILENAME, PULSE_DEFAULT_HZ, PULSE_MAX_HZ, PULSE_MIN_HZ,
  downloadCircuit, normalizeHz, readCircuitFile,
} from './circuitIO.js';
import { addCircuit, addedMessage } from './circuitOps.js';

// ============================================================
// Constants
// ============================================================
const GRID = 20;
const GATE_W = 120;
const GATE_H = 60;
const IO_W = 120;
const IO_H = 44;
const PULSE_W = 170;   // PULSE GEN chip (square wave icon + slider + play/pause)
const PULSE_H = 72;

// Hardcoded palette (requirement: no .map() for palette grids)
const PALETTE_ITEMS = [
  { type: 'AND', group: 'Gates' },
  { type: 'OR', group: 'Gates' },
  { type: 'NOT', group: 'Gates' },
  { type: 'NAND', group: 'Gates' },
  { type: 'NOR', group: 'Gates' },
  { type: 'XOR', group: 'Gates' },
  { type: 'XNOR', group: 'Gates' },
  { type: 'BUFFER', group: 'Gates' },
  { type: 'INPUT', group: 'I/O' },
  { type: 'OUTPUT', group: 'I/O' },
];

// Hardcoded preset buttons (requirement: no .map())
const PRESET_LIST = PRESETS;

// ============================================================
// Geometry helpers
// ============================================================
function snap(v) {
  return Math.round(v / GRID) * GRID;
}

// Capture the pointer on the element that started a drag. Keeps pointermove /
// pointerup flowing while the cursor is outside that element. Safe to call
// even when capture is unavailable (the window-level listeners still work).
function capturePointer(e) {
  try {
    const el = e.currentTarget;
    if (el && el.setPointerCapture) el.setPointerCapture(e.pointerId);
  } catch {
    // ignore: unsupported pointer id
  }
}

// Chip footprint per element type (shared by rendering, ports and wires).
function nodeBox(type) {
  if (type === 'INPUT' || type === 'OUTPUT' || type === 'CONST1' || type === 'CONST0') {
    return { w: IO_W, h: IO_H };
  }
  if (type === 'PULSE') return { w: PULSE_W, h: PULSE_H };
  return { w: GATE_W, h: GATE_H };
}

function portPos(node, port, isOutput) {
  const box = nodeBox(node.type);
  const w = box.w;
  const h = box.h;
  const def = GATE_DEFS[node.type];
  if (isOutput) {
    // Multi-output cells (HA / FA) expose port 0 at 30% and port 1 at 70% height.
    if (def && def.outputs === 2) {
      return { x: node.x + w, y: node.y + (port === 0 ? h * 0.3 : h * 0.7) };
    }
    return { x: node.x + w, y: node.y + h / 2 };
  }
  const n = def ? def.inputs : 1;
  if (n === 1) return { x: node.x, y: node.y + h / 2 };
  if (n === 2) {
    return { x: node.x, y: node.y + (port === 0 ? h * 0.3 : h * 0.7) };
  }
  const step = h / (n + 1);
  return { x: node.x, y: node.y + step * (port + 1) };
}

// Hit-test the DOM at a viewport point and return the port under it:
// { nodeId, port, dir } or null. Every port carries data-port="nodeId:portIndex"
// and data-port-dir="in"|"out".
function portAtPoint(clientX, clientY) {
  const read = (el) => {
    if (!el || !el.closest) return null;
    const portEl = el.closest('[data-port]');
    if (!portEl) return null;
    const raw = portEl.getAttribute('data-port') || '';
    const sep = raw.lastIndexOf(':');
    if (sep < 0) return null;
    return {
      nodeId: raw.slice(0, sep),
      port: Number(raw.slice(sep + 1)),
      dir: portEl.getAttribute('data-port-dir'),
    };
  };
  const top = read(document.elementFromPoint(clientX, clientY));
  if (top) return top;
  // Fallback: scan the stack in case another element painted over the port
  if (document.elementsFromPoint) {
    const stack = document.elementsFromPoint(clientX, clientY);
    for (let i = 0; i < stack.length; i++) {
      const hit = read(stack[i]);
      if (hit) return hit;
    }
  }
  return null;
}

// Cubic Bézier path between two points (horizontal tangent style)
function wirePath(x1, y1, x2, y2) {
  const dx = Math.max(Math.abs(x2 - x1) * 0.5, 40);
  const c1x = x1 + dx;
  const c2x = x2 - dx;
  return 'M ' + x1 + ' ' + y1 +
    ' C ' + c1x + ' ' + y1 + ', ' + c2x + ' ' + y2 + ', ' + x2 + ' ' + y2;
}

// ---------- Wire cutter geometry (world space) ----------
// Same control points as wirePath(), sampled into straight segments so the
// cut stroke can be distance-tested against the curve.
function wireSamples(x1, y1, x2, y2, steps) {
  const dx = Math.max(Math.abs(x2 - x1) * 0.5, 40);
  const c1x = x1 + dx;
  const c2x = x2 - dx;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * x1 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x2;
    const y = u * u * u * y1 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y2;
    pts.push({ x, y });
  }
  return pts;
}

function pointSegDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  let t = len2 === 0 ? 0 : ((px - ax) * vx + (py - ay) * vy) / len2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  return Math.hypot(px - cx, py - cy);
}

function orient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

// Shortest distance between two line segments (0 when they cross).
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

// Distance from the cut stroke (sx,sy -> ex,ey) to the wire curve.
function strokeWireDist(sx, sy, ex, ey, x1, y1, x2, y2) {
  const pts = wireSamples(x1, y1, x2, y2, 16);
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = segSegDist(sx, sy, ex, ey, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y);
    if (d < best) best = d;
    if (best === 0) break;
  }
  return best;
}

// ============================================================
// SVG Gate body shapes (unique silhouettes per family)
// ============================================================
function GateBody({ type, w, h, selected }) {
  const fill = '#1E293B';
  const stroke = selected ? '#22D3EE' : '#334155';
  const sw = 1.5;
  const common = { fill, stroke, strokeWidth: sw };

  // ---------- Half / Full-adder cells: IEEE box with Σ ----------
  if (type === 'HA' || type === 'FA') {
    return (
      <g>
        <rect x={10} y={4} width={w - 20} height={h - 8} rx={6} {...common} className="gate-shape" />
        <line x1={30} y1={4} x2={30} y2={h - 4} stroke={stroke} strokeWidth={1} opacity={0.6} />
        <line x1={60} y1={4} x2={60} y2={h - 4} stroke={stroke} strokeWidth={1} opacity={0.6} />
      </g>
    );
  }

  // ---------- Schmitt trigger: buffer triangle with hysteresis symbol ----------
  if (type === 'SCHMITT') {
    const tri = 'M 14 ' + (h * 0.08) + ' L ' + (w - 34) + ' ' + (h / 2) +
      ' L 14 ' + (h * 0.92) + ' Z';
    return (
      <g>
        <path d={tri} {...common} className="gate-shape" />
        <path d="M 40 30 h 16 v 8 h -24 v 8 h 16" fill="none" stroke={stroke} strokeWidth={1.4} className="gate-shape" />
      </g>
    );
  }

  // ---------- Tri-state buffer: buffer triangle + EN pin from below ----------
  if (type === 'TRI' || type === 'TG') {
    const tri = type === 'TRI'
      ? 'M 14 ' + (h * 0.08) + ' L ' + (w - 30) + ' ' + (h / 2) + ' L 14 ' + (h * 0.92) + ' Z'
      : null;
    return (
      <g>
        {type === 'TRI' ? (
          <path d={tri} {...common} className="gate-shape" />
        ) : (
          <g>
            {/* transmission gate: two opposing triangles */}
            <path d={'M 18 14 L 54 ' + (h / 2) + ' L 18 ' + (h - 14) + ' Z'} {...common} className="gate-shape" />
            <path d={'M 86 14 L 50 ' + (h / 2) + ' L 86 ' + (h - 14) + ' Z'} {...common} className="gate-shape" />
          </g>
        )}
        <circle cx={w - 24} cy={h / 2} r={4} fill="none" stroke={stroke} strokeWidth={1.2} />
      </g>
    );
  }

  // ---------- Open-collector inverter: buffer triangle with diamond mark ----------
  if (type === 'OC') {
    const tri = 'M 14 ' + (h * 0.08) + ' L ' + (w - 32) + ' ' + (h / 2) +
      ' L 14 ' + (h * 0.92) + ' Z';
    return (
      <g>
        <path d={tri} {...common} className="gate-shape" />
        {/* open-collector / open-drain diamond with underline */}
        <path d={'M ' + (w - 26) + ' ' + (h / 2 - 8) + ' l 8 8 l -8 8 l -8 -8 Z'} fill="none" stroke={stroke} strokeWidth={1.4} className="gate-shape" />
        <line x1={w - 38} y1={h / 2 + 2} x2={w - 14} y2={h / 2 + 2} stroke={stroke} strokeWidth={1.2} />
      </g>
    );
  }

  if (type === 'NOT' || type === 'BUFFER') {
    const tri = 'M 14 ' + (h * 0.08) + ' L ' + (w - 34) + ' ' + (h / 2) +
      ' L 14 ' + (h * 0.92) + ' Z';
    return (
      <g>
        <path d={tri} {...common} className="gate-shape" />
        {type === 'NOT' && (
          <circle cx={w - 28} cy={h / 2} r={6} {...common} className="gate-shape" />
        )}
      </g>
    );
  }

  if (type === 'AND' || type === 'NAND' || type === 'AND3' || type === 'AND4' || type === 'NAND3') {
    const bodyW = w - 30;
    const r = h / 2;
    const d = 'M 14 6 L ' + (14 + bodyW - r) + ' 6 A ' + r + ' ' + r +
      ' 0 0 1 ' + (14 + bodyW - r) + ' ' + (h - 6) + ' L 14 ' + (h - 6) + ' Z';
    return (
      <g>
        <path d={d} {...common} className="gate-shape" />
        {(type === 'NAND' || type === 'NAND3') && (
          <circle cx={16 + bodyW} cy={h / 2} r={6} {...common} className="gate-shape" />
        )}
      </g>
    );
  }

  // OR / NOR / XOR / XNOR / OR3 / OR4 / XOR3 / PARITY / NOR3 shield shape
  const isXorFamily = type === 'XOR' || type === 'XNOR' || type === 'XOR3' || type === 'PARITY';
  const backOffset = isXorFamily ? 26 : 14;
  const bodyW = w - 30;
  const tipX = backOffset + bodyW - 6;
  const d = 'M ' + backOffset + ' 6 Q ' + (backOffset + bodyW * 0.55) + ' 6, ' + tipX + ' ' + (h / 2) +
    ' Q ' + (backOffset + bodyW * 0.55) + ' ' + (h - 6) + ', ' + backOffset + ' ' + (h - 6) +
    ' Q ' + (backOffset + 18) + ' ' + (h / 2) + ', ' + backOffset + ' 6 Z';
  const backArc = 'M ' + (backOffset - 10) + ' 6 Q ' + (backOffset + 8) + ' ' + (h / 2) + ', ' +
    (backOffset - 10) + ' ' + (h - 6);
  return (
    <g>
      <path d={d} {...common} className="gate-shape" />
      {isXorFamily && (
        <path d={backArc} fill="none" stroke={stroke} strokeWidth={sw} className="gate-shape" />
      )}
      {(type === 'NOR' || type === 'NOR3') && (
        <circle cx={tipX + 9} cy={h / 2} r={6} {...common} className="gate-shape" />
      )}
    </g>
  );
}

// ============================================================
// Port — 12px hit circle around a 5px visible dot.
// data-port="nodeId:portIndex" + data-port-dir="in"|"out" let the drag
// logic hit-test drops with document.elementFromPoint on pointerup and
// accept the drop only when the target is the opposite type.
// Pressing a port starts a WIRE drag (never a node move): the handler
// stops propagation so the gate body underneath does not start dragging,
// captures the pointer even if the cursor leaves the port, and bubbles
// nothing to the canvas.
// ============================================================
function Port({ nodeId, portIndex, dir, cx, cy, fill, onPortDown }) {
  const portId = nodeId + ':' + portIndex;
  return (
    <g
      className="port"
      data-port={portId}
      data-port-dir={dir}
      transform={'translate(' + cx + ',' + cy + ')'}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        capturePointer(e);
        if (onPortDown) onPortDown(portId, e);
      }}
    >
      <circle className="port-hit" r={12} fill="transparent" />
      <circle className="port-dot" r={5} fill={fill} stroke="#0B1120" strokeWidth={1.5} />
    </g>
  );
}

// ============================================================
// Node renderer (gates + input switches + output LEDs)
// ============================================================
function CircuitNode({
  node, selected, signal, onToggleInput, onPortDown, onSelect,
  onSetPulseHz, onTogglePulseRun,
}) {
  const box = nodeBox(node.type);
  const w = box.w;
  const h = box.h;
  const def = GATE_DEFS[node.type];
  const active = signal === 1;

  // ----- PULSE GENERATOR (clock source) -----
  // Square-wave icon + live state lamp, play/pause button, and a small inline
  // frequency slider (HTML range inside a foreignObject). The slider / button
  // stop pointerdown propagation so the chip body does not start dragging and
  // the canvas does not start panning.
  if (node.type === 'PULSE') {
    const hz = normalizeHz(node.hz);
    const running = node.running !== false;
    return (
      <g transform={'translate(' + node.x + ',' + node.y + ')'}>
        {selected && <rect className="ll-sel-halo" x={-6} y={-6} width={w + 12} height={h + 12} rx={14} />}
        <g className="gate gate-hitbox"
          onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.stopPropagation(); e.preventDefault(); capturePointer(e); onSelect(node.id, e); }}>
          <rect width={w} height={h} rx={10}
            fill="#1E293B"
            stroke={selected ? '#22D3EE' : (active ? '#0E7490' : '#334155')}
            strokeWidth={1.5}
            className="gate-shape" />
          {/* square-wave symbol */}
          <path d="M 10 29 h 7 v -14 h 11 v 14 h 11 v -14 h 7" fill="none"
            stroke={active ? '#67E8F9' : '#64748B'} strokeWidth={2}
            strokeLinejoin="round" strokeLinecap="round"
            style={{ pointerEvents: 'none' }} />
          <text x={54} y={25} fill="#94A3B8" fontSize={11} fontWeight={700}
            fontFamily="JetBrains Mono, monospace"
            style={{ pointerEvents: 'none' }}>PULSE</text>
          {/* live level lamp */}
          <circle cx={100} cy={21} r={5}
            fill={active ? '#22D3EE' : '#0F172A'}
            stroke={active ? '#67E8F9' : '#334155'} strokeWidth={1.5}
            className={active ? 'led-on' : ''}
            style={{ pointerEvents: 'none' }} />
        </g>
        {/* play / pause */}
        <g className="pulse-btn" data-pulse-run={node.id}
          onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.stopPropagation(); e.preventDefault(); capturePointer(e); onTogglePulseRun(node.id); }}
          style={{ cursor: 'pointer' }}>
          <title>{running ? 'Pause pulse generator' : 'Run pulse generator'}</title>
          <circle cx={146} cy={21} r={11}
            fill={running ? '#164E63' : '#0F172A'}
            stroke={running ? '#22D3EE' : '#475569'} strokeWidth={1.5} />
          {running ? (
            <g fill="#67E8F9" style={{ pointerEvents: 'none' }}>
              <rect x={141.4} y={16} width={3.2} height={10} rx={1} />
              <rect x={147.4} y={16} width={3.2} height={10} rx={1} />
            </g>
          ) : (
            <path d="M 142.5 15.5 L 152 21 L 142.5 26.5 Z" fill="#67E8F9" style={{ pointerEvents: 'none' }} />
          )}
        </g>
        {/* frequency slider: 0.5 .. 10 Hz */}
        <foreignObject x={9} y={38} width={114} height={28}>
          <div className="ll-pulse-slider" onPointerDown={(e) => e.stopPropagation()}>
            <input
              type="range"
              min={PULSE_MIN_HZ}
              max={PULSE_MAX_HZ}
              step={0.5}
              value={hz}
              onChange={(e) => onSetPulseHz(node.id, Number(e.target.value))}
              aria-label={'Pulse generator frequency (' + node.label + ')'}
              title={'Pulse frequency: ' + hz + ' Hz'}
            />
          </div>
        </foreignObject>
        <text x={129} y={57} fill={active ? '#67E8F9' : '#94A3B8'} fontSize={11} fontWeight={700}
          fontFamily="JetBrains Mono, monospace"
          style={{ pointerEvents: 'none' }}>{hz} Hz</text>
        {/* output port */}
        <Port nodeId={node.id} portIndex={0} dir="out" cx={w} cy={h / 2}
          fill={active ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      </g>
    );
  }

  // ----- Constant sources (CONST 1 / CONST 0) -----
  if (node.type === 'CONST1' || node.type === 'CONST0') {
    const one = node.type === 'CONST1';
    return (
      <g transform={'translate(' + node.x + ',' + node.y + ')'}>
        {selected && <rect className="ll-sel-halo" x={-6} y={-6} width={w + 12} height={h + 12} rx={13} />}
        <g className="gate gate-hitbox"
          onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.stopPropagation(); e.preventDefault(); capturePointer(e); onSelect(node.id, e); }}>
          <rect width={w} height={h} rx={10}
            fill="#1E293B"
            stroke={selected ? '#22D3EE' : (active ? '#0E7490' : '#334155')}
            strokeWidth={1.5}
            className="gate-shape" />
          <text x={12} y={h / 2 + 4} fill="#94A3B8" fontSize={11} fontWeight={700}
            fontFamily="JetBrains Mono, monospace"
            style={{ pointerEvents: 'none' }}>{one ? 'CONST 1' : 'CONST 0'}</text>
          <text x={w - 26} y={h / 2 + 5} fill={active ? '#22D3EE' : '#64748B'} fontSize={14}
            fontWeight={700} fontFamily="JetBrains Mono, monospace"
            style={{ pointerEvents: 'none' }}>{one ? '1' : '0'}</text>
        </g>
        <Port nodeId={node.id} portIndex={0} dir="out" cx={w} cy={h / 2}
          fill={active ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      </g>
    );
  }

  // ----- INPUT switch -----
  if (node.type === 'INPUT') {
    const knobX = node.state ? 22 : 4;
    return (
      <g transform={'translate(' + node.x + ',' + node.y + ')'}>
        {selected && <rect className="ll-sel-halo" x={-6} y={-6} width={w + 12} height={h + 12} rx={13} />}
        <g className="gate gate-hitbox"
          onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.stopPropagation(); e.preventDefault(); capturePointer(e); onSelect(node.id, e); }}>
          <rect width={w} height={h} rx={10}
            fill="#1E293B"
            stroke={selected ? '#22D3EE' : '#334155'}
            strokeWidth={1.5}
            className="gate-shape" />
          <text x={12} y={h / 2 + 5} fill="#94A3B8" fontSize={13} fontWeight={600}
            fontFamily="JetBrains Mono, monospace"
            style={{ pointerEvents: 'none' }}>{node.label}</text>
          <g onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.stopPropagation(); e.preventDefault(); onToggleInput(node.id); }}
            style={{ cursor: 'pointer' }}>
            <rect x={64} y={h / 2 - 12} width={44} height={24} rx={12}
              fill={node.state ? '#164E63' : '#0F172A'}
              stroke={node.state ? '#22D3EE' : '#334155'} strokeWidth={1.5} />
            <circle className="switch-knob" cx={64 + knobX + 10} cy={h / 2} r={8}
              fill={node.state ? '#22D3EE' : '#475569'} />
          </g>
          <text x={96} y={h / 2 - 18} fill={node.state ? '#22D3EE' : '#64748B'} fontSize={12}
            fontWeight={700} fontFamily="JetBrains Mono, monospace"
            style={{ pointerEvents: 'none' }}>{node.state ? '1' : '0'}</text>
        </g>
        {/* output port */}
        <Port nodeId={node.id} portIndex={0} dir="out" cx={w} cy={h / 2}
          fill={active ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      </g>
    );
  }

  // ----- OUTPUT LED -----
  if (node.type === 'OUTPUT') {
    return (
      <g transform={'translate(' + node.x + ',' + node.y + ')'}>
        {selected && <rect className="ll-sel-halo" x={-6} y={-6} width={w + 12} height={h + 12} rx={13} />}
        <g className="gate gate-hitbox"
          onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.stopPropagation(); e.preventDefault(); capturePointer(e); onSelect(node.id, e); }}>
          <rect x={10} width={w - 10} height={h} rx={10}
            fill="#1E293B"
            stroke={selected ? '#22D3EE' : '#334155'}
            strokeWidth={1.5}
            className="gate-shape" />
          <circle cx={40} cy={h / 2} r={11}
            fill={active ? '#22D3EE' : '#0F172A'}
            stroke={active ? '#67E8F9' : '#334155'} strokeWidth={1.5}
            className={active ? 'led-on' : ''} />
          <text x={60} y={h / 2 + 5} fill="#94A3B8" fontSize={13} fontWeight={600}
            fontFamily="JetBrains Mono, monospace" style={{ pointerEvents: 'none' }}>
            {node.label}
          </text>
          <text x={w - 26} y={h / 2 + 5} fill={active ? '#22D3EE' : '#64748B'} fontSize={14}
            fontWeight={700} fontFamily="JetBrains Mono, monospace"
            style={{ pointerEvents: 'none' }}>{active ? '1' : '0'}</text>
        </g>
        {/* input port — rendered last so its hit area sits on top of the body */}
        <Port nodeId={node.id} portIndex={0} dir="in" cx={0} cy={h / 2}
          fill={active ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      </g>
    );
  }

  // ----- Logic gates -----
  const nIn = def.inputs;
  const nOut = def.outputs;
  const label = GATE_DEFS[node.type].label;
  // Input pin Y for 1..4 inputs (2-input gates use the classic 30%/70% spacing)
  const inY = (p) => {
    if (nIn === 1) return h / 2;
    if (nIn === 2) return p === 0 ? h * 0.3 : h * 0.7;
    return (h / (nIn + 1)) * (p + 1);
  };
  const outY = (p) => (nOut === 2 ? (p === 0 ? h * 0.3 : h * 0.7) : h / 2);
  const isBox = node.type === 'HA' || node.type === 'FA';
  return (
    <g transform={'translate(' + node.x + ',' + node.y + ')'}>
      {selected && <rect className="ll-sel-halo" x={-7} y={-7} width={w + 14} height={h + 14} rx={13} />}
      {nIn >= 1 && (
        <Port nodeId={node.id} portIndex={0} dir="in"
          cx={0} cy={inY(0)}
          fill={selected ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      )}
      {nIn >= 2 && (
        <Port nodeId={node.id} portIndex={1} dir="in"
          cx={0} cy={inY(1)}
          fill={selected ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      )}
      {nIn >= 3 && (
        <Port nodeId={node.id} portIndex={2} dir="in"
          cx={0} cy={inY(2)}
          fill={selected ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      )}
      {nIn >= 4 && (
        <Port nodeId={node.id} portIndex={3} dir="in"
          cx={0} cy={inY(3)}
          fill={selected ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      )}
      <g className="gate gate-hitbox"
        onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.stopPropagation(); e.preventDefault(); capturePointer(e); onSelect(node.id, e); }}>
        <GateBody type={node.type} w={w} h={h} selected={selected} />
        {isBox ? (
          <g style={{ pointerEvents: 'none' }}>
            {/* IEEE distinctive-shape style for half/full-adder cells: rectangle with Σ / label */}
            <text x={w / 2} y={h / 2 - 4} fill="#CBD5E1" fontSize={12} fontWeight={700}
              textAnchor="middle" fontFamily="Inter, sans-serif">Σ</text>
            <text x={w / 2} y={h / 2 + 14} fill="#94A3B8" fontSize={9} fontWeight={700}
              textAnchor="middle" fontFamily="JetBrains Mono, monospace">{label} · CO</text>
          </g>
        ) : (
          <text x={w / 2 - 6} y={h / 2 + 5} fill="#CBD5E1" fontSize={nIn > 2 ? 10 : 12} fontWeight={700}
            textAnchor="middle" fontFamily="Inter, sans-serif" style={{ pointerEvents: 'none' }}>
            {label}
          </text>
        )}
      </g>
      {/* enable / output pins */}
      {nOut >= 1 && (
        <Port nodeId={node.id} portIndex={0} dir="out" cx={w} cy={outY(0)}
          fill={active ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      )}
      {nOut === 2 && (
        <Port nodeId={node.id} portIndex={1} dir="out" cx={w} cy={outY(1)}
          fill={active ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      )}
    </g>
  );
}

// ============================================================
// 2D Sandbox (the original LogicLab app — mode router lives in App.jsx)
// ============================================================
export default function Sandbox2D({ onSwitchMode }) {
  const [nodes, setNodes] = useState([]);
  const [wires, setWires] = useState([]);
  // Multi-selection: any number of gates / INPUT switches / OUTPUT LEDs,
  // or at most one selected wire when no node is selected.
  const [selectedIds, setSelectedIds] = useState([]);
  const [selectedWireId, setSelectedWireId] = useState(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false); // drawer toggle, only used below 900px
  const [explainOpen, setExplainOpen] = useState(false);
  const [pendingWire, setPendingWire] = useState(null); // {from, fromPort, fromDir, pointerId}
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState(null); // {id, dx, dy, pointerId}
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(null); // {startX, startY, panX, panY, pointerId, moved}
  const [zoom, setZoom] = useState(1); // 0.25 .. 4, screen = world * zoom + pan
  const [cut, setCut] = useState(null); // {pointerId, sx, sy, cx, cy, startWorld, curWorld, hits}
  const [marquee, setMarquee] = useState(null); // {pointerId, sx, sy, cx, cy, moved, additive, startWorld}
  const [palDrag, setPalDrag] = useState(null); // ghost {type, x, y, over} while dragging from the palette
  const [palPending, setPalPending] = useState(null); // {type, label, pointerId} pressed palette item
  const [ioError, setIoError] = useState(''); // import error banner text
  const [gateQuery, setGateQuery] = useState(''); // GATES search filter
  const [toast, setToast] = useState(''); // "Added Half Adder (6 nodes, 6 wires)."
  const toastTimerRef = useRef(0);

  const svgRef = useRef(null);
  const idCounter = useRef(1);
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const wiresRef = useRef([]);
  const nodesRef = useRef([]);
  const fileInputRef = useRef(null);
  const dragStartRef = useRef(null); // { nodes, wires } snapshot taken when a chip drag starts
  const dragMovedRef = useRef(false);
  const selectedIdsRef = useRef([]);
  const marqueeRef = useRef(null);
  const palPendingRef = useRef(null); // { type, label, pointerId, startX, startY, dragging }
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { panRef.current = pan; }, [pan]);
  useEffect(() => { wiresRef.current = wires; }, [wires]);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  useEffect(() => { selectedIdsRef.current = selectedIds; }, [selectedIds]);

  const clearSelection = useCallback(() => {
    setSelectedIds([]);
    setSelectedWireId(null);
  }, []);

  // ---------- Undo / redo (this sandbox's own 50-entry history) ----------
  const {
    record: recordHistory, undo: historyUndo, redo: historyRedo, canUndo, canRedo,
  } = useCircuitHistory();
  const recordRef = useRef(recordHistory);
  useEffect(() => { recordRef.current = recordHistory; }, [recordHistory]);

  // ---------- Simulation ----------
  // Simulate, then persist settled values back onto node objects so the
  // next simulation seeds latches with their held state (SR latch memory).
  // Render-phase setNodes is guarded: only fires when a prevValue actually
  // changed, and never for oscillating circuits (which would never settle).
  const simRef = useRef({ values: {}, cyclic: false });
  if (nodes.length > 0) {
    const { values, cyclic: oscillating } = simulate(nodes, wires);
    simRef.current = { values, cyclic: oscillating };
    if (!oscillating) {
      const persisted = withPersistedValues(nodes, values);
      let changed = false;
      for (let i = 0; i < persisted.length; i++) {
        if (persisted[i].prevValue !== nodes[i].prevValue) { changed = true; break; }
      }
      if (changed) setNodes(persisted);
    }
  } else {
    simRef.current = { values: {}, cyclic: false };
  }
  const sim = simRef.current;

  // ---------- Truth table (memoized on structure, not toggle state) ----------
  const structureKey = useMemo(() => {
    const nodePart = nodes.map(n => n.id + ':' + n.type).join('|');
    const wirePart = wires.map(w => w.from + '>' + w.to + ':' + w.toPort).join('|');
    return nodePart + '#' + wirePart;
  }, [nodes, wires]);

  // For circuits with more than MAX_TRUTH_INPUTS inputs the table holds the
  // extra inputs at their current state, so those toggle states are a real
  // dependency of the table (the first 8 stay free variables).
  const heldStateKey = useMemo(() => {
    const ins = [];
    for (let i = 0; i < nodes.length; i++) if (nodes[i].type === 'INPUT') ins.push(nodes[i]);
    if (ins.length <= MAX_TRUTH_INPUTS) return '';
    ins.sort((a, b) => (a.y - b.y) || (a.x - b.x));
    const parts = [];
    for (let i = MAX_TRUTH_INPUTS; i < ins.length; i++) {
      parts.push(ins[i].id + '=' + (ins[i].state ? 1 : 0));
    }
    return parts.join('|');
  }, [nodes]);

  const truthTable = useMemo(() => {
    return generateTruthTable(nodes, wires);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structureKey, heldStateKey]);

  // ---------- "Explain this circuit" (computed only while the box is open) ----------
  const explanation = useMemo(() => {
    if (!explainOpen) return null;
    return explainCircuit(nodes, wires, truthTable);
  }, [explainOpen, nodes, wires, truthTable]);

  // ---------- Canvas mouse helpers ----------
  // Screen (client) point -> world point, inverting translate(pan) then scale(zoom).
  const getSvgPoint = useCallback((clientX, clientY) => {
    const rect = svgRef.current.getBoundingClientRect();
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  }, [pan, zoom]);

  // Screen point relative to the canvas wrapper (for the knife overlay).
  const getScreenPoint = useCallback((clientX, clientY) => {
    const rect = svgRef.current ? svgRef.current.getBoundingClientRect() : { left: 0, top: 0 };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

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

  // ---------- Palette: drag a component from the sidebar onto the canvas ----------
  // There is NO click-to-add path: pressing a palette button only starts a
  // pending drag. Once the pointer travels PAL_DRAG_THRESHOLD screen px a
  // ghost follows the cursor; releasing over the canvas places the component
  // centred on the cursor (grid-snapped), selects it and records one undo
  // step. Releasing outside the canvas (or a plain click) adds nothing.
  const PAL_DRAG_THRESHOLD = 4;

  // Build a fresh node object of `type` at world position (x, y).
  const buildNode = useCallback((type, x, y) => {
    const n = idCounter.current;
    let node;
    if (type === 'INPUT') {
      node = { id: 'in_' + n, type, label: 'IN' + n, x, y, state: 0 };
    } else if (type === 'OUTPUT') {
      node = { id: 'led_' + n, type, label: 'OUT' + n, x, y, state: 0 };
    } else if (type === 'PULSE') {
      node = {
        id: 'pulse_' + n, type, label: 'PULSE', x, y,
        state: 0, hz: PULSE_DEFAULT_HZ, running: true,
      };
    } else if (type === 'CONST1' || type === 'CONST0') {
      node = {
        id: 'src_' + n, type, label: type === 'CONST1' ? '1' : '0',
        x, y, state: type === 'CONST1' ? 1 : 0,
      };
    } else {
      node = { id: 'g_' + n, type, label: type, x, y, state: 0 };
    }
    idCounter.current = n + 1;
    return node;
  }, []);

  const startPaletteDrag = useCallback((type, label, e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    palPendingRef.current = {
      type, label, pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY, dragging: false,
    };
    setPalPending({ type, label, pointerId: e.pointerId });
  }, []);

  const palPendingActive = !!palPending;
  useEffect(() => {
    if (!palPendingActive) return;
    const overCanvas = (clientX, clientY) => {
      const el = svgRef.current;
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
    };
    const onMove = (e) => {
      const p = palPendingRef.current;
      if (!p || e.pointerId !== p.pointerId) return;
      const travel = Math.abs(e.clientX - p.startX) + Math.abs(e.clientY - p.startY);
      if (!p.dragging && travel < PAL_DRAG_THRESHOLD) return;
      p.dragging = true;
      setPalDrag({ type: p.type, x: e.clientX, y: e.clientY, over: overCanvas(e.clientX, e.clientY) });
    };
    const finish = (e, cancelled) => {
      const p = palPendingRef.current;
      if (!p || e.pointerId !== p.pointerId) return;
      palPendingRef.current = null;
      setPalPending(null);
      setPalDrag(null);
      if (cancelled || !p.dragging) return; // plain click or cancelled: nothing added
      const el = svgRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) return; // dropped outside the canvas: cancel
      const box = nodeBox(p.type);
      const panNow = panRef.current;
      const zoomNow = zoomRef.current;
      // Same screen -> world mapping as getSvgPoint(), read from refs so the
      // drop always uses the live pan / zoom.
      const wx = (e.clientX - r.left - panNow.x) / zoomNow;
      const wy = (e.clientY - r.top - panNow.y) / zoomNow;
      const node = buildNode(p.type, snap(wx - box.w / 2), snap(wy - box.h / 2));
      recordRef.current(nodesRef.current, wiresRef.current);
      setNodes(prev => prev.concat([node]));
      setSelectedIds([node.id]);
      setSelectedWireId(null);
    };
    const onUp = (e) => finish(e, false);
    const onCancel = (e) => finish(e, true);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [palPendingActive, buildNode]);

  // Always-fresh pending wire for pointerup hit-testing
  const pendingWireRef = useRef(null);
  useEffect(() => { pendingWireRef.current = pendingWire; }, [pendingWire]);

  // ---------- Node move drag (Pointer Events + capture) ----------
  // Started ONLY by the gate body (never by a port). Ports stop propagation
  // so the two drag types can never run at the same time.
  // Group drag: pressing a node that is already part of the selection drags
  // every selected node by the same delta; pressing an unselected node moves
  // just that node and clears the rest of the selection.
  const handleNodePointerDown = useCallback((id, e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const node = nodes.find(n => n.id === id);
    if (!node) return;
    const p = getSvgPoint(e.clientX, e.clientY);
    setPendingWire(null);
    setPanning(null);
    setMarquee(null);
    setSelectedWireId(null);
    const current = selectedIdsRef.current;
    const ids = current.indexOf(id) !== -1 ? current.slice() : [id];
    if (ids.length === 1) setSelectedIds(ids);
    const anchors = {};
    const live = nodesRef.current;
    for (let i = 0; i < ids.length; i++) {
      for (let j = 0; j < live.length; j++) {
        if (live[j].id === ids[i]) { anchors[ids[i]] = { x: live[j].x, y: live[j].y }; break; }
      }
    }
    // snapshot for undo: recorded on pointer-up only if the chip actually moved
    dragStartRef.current = { nodes: nodesRef.current, wires: wiresRef.current };
    dragMovedRef.current = false;
    setDrag({
      ids, anchors, grabId: id,
      dx: p.x - node.x, dy: p.y - node.y, pointerId: e.pointerId,
    });
  }, [nodes, getSvgPoint]);

  // ---------- Wire drag: works in both directions ----------
  // portId is "nodeId:portIndex"; the direction comes from data-port-dir on
  // the port element that was pressed ("out" or "in").
  const startWireDrag = useCallback((portId, e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const sep = portId.lastIndexOf(':');
    const nodeId = portId.slice(0, sep);
    const portIndex = Number(portId.slice(sep + 1));
    let dir = 'out';
    try {
      dir = (e.currentTarget && e.currentTarget.getAttribute('data-port-dir')) || 'out';
    } catch {
      dir = 'out';
    }
    setDrag(null);
    setPanning(null);
    setMarquee(null);
    clearSelection();
    setPendingWire({ from: nodeId, fromPort: portIndex, fromDir: dir, pointerId: e.pointerId });
    setMousePos(getSvgPoint(e.clientX, e.clientY));
  }, [getSvgPoint, clearSelection]);

  // Resolve the port under the cursor at drop time and validate the pair.
  // A wire is always stored output -> input regardless of which end was dragged.
  const completeWireDrag = useCallback((clientX, clientY) => {
    const pw = pendingWireRef.current;
    if (!pw) return;
    setPendingWire(null);
    const hit = portAtPoint(clientX, clientY);
    if (!hit) return;                                  // dropped on empty canvas
    if (hit.dir === pw.fromDir) return;                // both outputs or both inputs
    if (hit.nodeId === pw.from) return;                // no self-loop
    const outSide = pw.fromDir === 'out'
      ? { nodeId: pw.from, port: pw.fromPort }
      : { nodeId: hit.nodeId, port: hit.port };
    const inSide = pw.fromDir === 'out'
      ? { nodeId: hit.nodeId, port: hit.port }
      : { nodeId: pw.from, port: pw.fromPort };
    if (wires.some(w => w.from === outSide.nodeId && w.to === inSide.nodeId && w.toPort === inSide.port)) return;
    recordRef.current(nodesRef.current, wiresRef.current);
    setWires(prev => prev.concat([{
      id: 'w_' + idCounter.current,
      from: outSide.nodeId, fromPort: outSide.port,
      to: inSide.nodeId, toPort: inSide.port,
    }]));
    idCounter.current += 1;
  }, [wires]);

  // ---------- Window-level drag listeners ----------
  // While a node drag, wire drag, or pan is active we listen on the window so
  // the drag keeps receiving pointermove / pointerup even if the pointer
  // capture target is re-rendered or the cursor leaves the element entirely.
  useEffect(() => {
    if (!pendingWire && !drag && !panning) return;
    const onMove = (e) => {
      const p = getSvgPoint(e.clientX, e.clientY);
      if (pendingWire && pendingWire.pointerId === e.pointerId) setMousePos(p);
      if (drag && drag.pointerId === e.pointerId) {
        dragMovedRef.current = true;
        // Grid-snapped target of the grabbed node; every selected node moves
        // by that same delta, so relative positions inside the group stay put.
        const grabAnchor = drag.anchors[drag.grabId];
        const ddx = snap(p.x - drag.dx) - grabAnchor.x;
        const ddy = snap(p.y - drag.dy) - grabAnchor.y;
        setNodes(prev => prev.map(n => {
          const a = drag.anchors[n.id];
          if (!a) return n;
          const nx = a.x + ddx;
          const ny = a.y + ddy;
          if (n.x === nx && n.y === ny) return n;
          return { ...n, x: nx, y: ny };
        }));
      }
      if (panning && panning.pointerId === e.pointerId) {
        setPan({
          x: panning.panX + (e.clientX - panning.startX),
          y: panning.panY + (e.clientY - panning.startY),
        });
        if (!panning.moved) setPanning({ ...panning, moved: true });
      }
    };
    const onUp = (e) => {
      if (pendingWire && pendingWire.pointerId === e.pointerId) {
        completeWireDrag(e.clientX, e.clientY);
      }
      if (drag && drag.pointerId === e.pointerId) {
        // one undo step per completed chip move
        if (dragMovedRef.current && dragStartRef.current) {
          recordRef.current(dragStartRef.current.nodes, dragStartRef.current.wires);
        }
        dragStartRef.current = null;
        dragMovedRef.current = false;
        setDrag(null);
      }
      if (panning && panning.pointerId === e.pointerId) setPanning(null);
    };
    const onCancel = () => {
      if (drag && dragMovedRef.current && dragStartRef.current) {
        recordRef.current(dragStartRef.current.nodes, dragStartRef.current.wires);
      }
      dragStartRef.current = null;
      dragMovedRef.current = false;
      setPendingWire(null);
      setDrag(null);
      setPanning(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [pendingWire, drag, panning, getSvgPoint, completeWireDrag]);

  // ---------- Right-button hold: wire cutter ----------
  // Wires whose curve comes within CUT_THRESHOLD world px of the cut stroke.
  const CUT_THRESHOLD = 8;
  const CUT_MIN_DRAG = 3; // screen px the pointer must travel before cutting

  const cutWireIds = useCallback((sx, sy, ex, ey) => {
    const ids = [];
    const ws = wiresRef.current;
    const ns = nodesRef.current;
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i];
      const fromNode = ns.find(n => n.id === w.from);
      const toNode = ns.find(n => n.id === w.to);
      if (!fromNode || !toNode) continue;
      const p1 = portPos(fromNode, w.fromPort, true);
      const p2 = portPos(toNode, w.toPort, false);
      // Works the same for input->output and output->input wires: the curve is
      // sampled from the stored endpoints, and the distance is symmetric.
      if (strokeWireDist(sx, sy, ex, ey, p1.x, p1.y, p2.x, p2.y) < CUT_THRESHOLD) {
        ids.push(w.id);
      }
    }
    return ids;
  }, []);

  const cutRef = useRef(null);
  useEffect(() => { cutRef.current = cut; }, [cut]);
  const cutActive = !!cut;

  useEffect(() => {
    if (!cutActive) return;
    const onMove = (e) => {
      const c = cutRef.current;
      if (!c || e.pointerId !== c.pointerId) return;
      const scr = getScreenPoint(e.clientX, e.clientY);
      const w = getSvgPoint(e.clientX, e.clientY);
      const moved = Math.abs(scr.x - c.sx) + Math.abs(scr.y - c.sy) > CUT_MIN_DRAG;
      const hits = moved ? cutWireIds(c.startWorld.x, c.startWorld.y, w.x, w.y) : [];
      setCut({ pointerId: c.pointerId, sx: c.sx, sy: c.sy, cx: scr.x, cy: scr.y, startWorld: c.startWorld, curWorld: w, hits, moved });
    };
    const onUp = (e) => {
      const c = cutRef.current;
      if (!c || e.pointerId !== c.pointerId) return;
      if (e.pointerType === 'mouse' && e.button !== 2) return; // wait for the right button
      const scr = getScreenPoint(e.clientX, e.clientY);
      const w = getSvgPoint(e.clientX, e.clientY);
      const moved = Math.abs(scr.x - c.sx) + Math.abs(scr.y - c.sy) > CUT_MIN_DRAG;
      const ids = moved ? cutWireIds(c.startWorld.x, c.startWorld.y, w.x, w.y) : [];
      setCut(null);
      if (ids.length > 0) {
        const kill = new Set(ids);
        recordRef.current(nodesRef.current, wiresRef.current);
        setWires(prev => prev.filter(wire => !kill.has(wire.id)));
        setSelectedWireId(prev => (prev && kill.has(prev) ? null : prev));
      }
    };
    const onCancel = (e) => {
      const c = cutRef.current;
      if (!c || e.pointerId !== c.pointerId) return;
      setCut(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [cutActive, cutWireIds, getScreenPoint, getSvgPoint]);

  // ---------- Left-drag on empty canvas: selection marquee ----------
  // The rectangle is drawn in screen space (like the knife overlay). On
  // release, the marquee's two screen corners are converted back to world
  // space with getSvgPoint(), and every node whose axis-aligned world
  // bounding box (nodeBox(type) at node.x/node.y) intersects that world box
  // is selected. A press that never moves is a plain click on empty canvas:
  // it clears the selection (Shift+click keeps it). Shift+drag adds the hit
  // nodes to the current selection instead of replacing it.
  const MARQUEE_MIN_DRAG = 3; // screen px of travel before it counts as a drag

  useEffect(() => { marqueeRef.current = marquee; }, [marquee]);
  const marqueeActive = !!marquee;

  useEffect(() => {
    if (!marqueeActive) return;
    const onMove = (e) => {
      const m = marqueeRef.current;
      if (!m || e.pointerId !== m.pointerId) return;
      const scr = getScreenPoint(e.clientX, e.clientY);
      const moved = m.moved || Math.abs(scr.x - m.sx) + Math.abs(scr.y - m.sy) > MARQUEE_MIN_DRAG;
      setMarquee({
        pointerId: m.pointerId, sx: m.sx, sy: m.sy, cx: scr.x, cy: scr.y,
        moved, additive: m.additive, startWorld: m.startWorld,
      });
    };
    const onUp = (e) => {
      const m = marqueeRef.current;
      if (!m || e.pointerId !== m.pointerId) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return; // wait for the left button
      const scr = getScreenPoint(e.clientX, e.clientY);
      const moved = m.moved || Math.abs(scr.x - m.sx) + Math.abs(scr.y - m.sy) > MARQUEE_MIN_DRAG;
      setMarquee(null);
      if (!moved) {
        if (!m.additive) {
          setSelectedIds([]);
          setSelectedWireId(null);
        }
        return;
      }
      const w = getSvgPoint(e.clientX, e.clientY);
      const mx1 = Math.min(m.startWorld.x, w.x);
      const mx2 = Math.max(m.startWorld.x, w.x);
      const my1 = Math.min(m.startWorld.y, w.y);
      const my2 = Math.max(m.startWorld.y, w.y);
      const ns = nodesRef.current;
      const hits = [];
      for (let i = 0; i < ns.length; i++) {
        const n = ns[i];
        const box = nodeBox(n.type);
        const nx1 = n.x;
        const ny1 = n.y;
        const nx2 = n.x + box.w;
        const ny2 = n.y + box.h;
        // Axis-aligned bounding-box intersection; touching counts as a hit.
        if (!(nx2 < mx1 || nx1 > mx2 || ny2 < my1 || ny1 > my2)) hits.push(n.id);
      }
      setSelectedWireId(null);
      if (m.additive) {
        setSelectedIds(prev => {
          const next = prev.slice();
          for (let i = 0; i < hits.length; i++) {
            if (next.indexOf(hits[i]) === -1) next.push(hits[i]);
          }
          return next;
        });
      } else {
        setSelectedIds(hits);
      }
    };
    const onCancel = (e) => {
      const m = marqueeRef.current;
      if (!m || e.pointerId !== m.pointerId) return;
      setMarquee(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [marqueeActive, getScreenPoint, getSvgPoint]);

  const handleCanvasPointerDown = useCallback((e) => {
    if (e.pointerType === 'mouse' && e.button === 2) {
      // Right button: start cut mode immediately (knife appears on press)
      e.preventDefault();
      capturePointer(e);
      const scr = getScreenPoint(e.clientX, e.clientY);
      const w = getSvgPoint(e.clientX, e.clientY);
      setPendingWire(null);
      setDrag(null);
      setPanning(null);
      setMarquee(null);
      setCut({ pointerId: e.pointerId, sx: scr.x, sy: scr.y, cx: scr.x, cy: scr.y, startWorld: w, curWorld: w, hits: [], moved: false });
      return;
    }
    // Middle button anywhere: pan
    if (e.pointerType === 'mouse' && e.button === 1) {
      e.preventDefault();
      capturePointer(e);
      setPendingWire(null);
      setDrag(null);
      setCut(null);
      setMarquee(null);
      setPanning({ startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y, pointerId: e.pointerId, button: e.button, moved: false });
      return;
    }
    // Left button on empty canvas: selection marquee. Only reaches here when
    // the press was NOT on a node, port, wire or the PULSE controls (they
    // stop propagation / handle their own pointerdown), so their gestures
    // are untouched.
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    capturePointer(e);
    const scr = getScreenPoint(e.clientX, e.clientY);
    const w = getSvgPoint(e.clientX, e.clientY);
    setPendingWire(null);
    setDrag(null);
    setCut(null);
    setPanning(null);
    setMarquee({
      pointerId: e.pointerId, sx: scr.x, sy: scr.y, cx: scr.x, cy: scr.y,
      moved: false, additive: !!e.shiftKey, startWorld: w,
    });
  }, [pan, getScreenPoint, getSvgPoint]);

  // ---------- Wheel = zoom to cursor (native non-passive listener) ----------
  // React's onWheel is passive, so e.preventDefault() there would not stop the
  // page from scrolling. Register a real wheel listener on the SVG instead.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= rect.height;
      const prev = zoomRef.current;
      let next = prev * Math.exp(-dy * 0.0015);
      if (next < 0.25) next = 0.25;
      else if (next > 4) next = 4;
      if (next === prev) return;
      const p = panRef.current;
      // Keep the world point under the cursor fixed: pan' = s - (s - pan) * next / prev
      setPan({ x: sx - (sx - p.x) * (next / prev), y: sy - (sy - p.y) * (next / prev) });
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // ---------- Toggle input ----------
  const toggleInput = useCallback((id) => {
    recordRef.current(nodesRef.current, wiresRef.current);
    setNodes(prev => prev.map(n =>
      n.type === 'INPUT' && n.id === id ? { ...n, state: n.state ? 0 : 1 } : n
    ));
  }, []);

  // ---------- PULSE generators (clock sources) ----------
  // Transport controls (frequency slider, play / pause) are intentionally
  // NOT recorded in undo history — like the 3D toolbar clock, they are live
  // instrument settings rather than circuit edits.
  const setPulseHz = useCallback((id, hz) => {
    const nextHz = normalizeHz(hz);
    setNodes(prev => prev.map(n => (
      n.id === id && n.type === 'PULSE' ? { ...n, hz: nextHz } : n
    )));
  }, []);

  const togglePulseRun = useCallback((id) => {
    recordRef.current(nodesRef.current, wiresRef.current);
    setNodes(prev => prev.map(n => (
      n.id === id && n.type === 'PULSE' ? { ...n, running: n.running === false } : n
    )));
  }, []);

  // Each running PULSE flips its own `state` every half period
  // (period = 1 / hz, 50 % duty). The simulator reads `state` as the source
  // level, so every toggle re-evaluates the whole circuit — a PULSE wired to
  // CLK / EN produces real rising edges for flip-flops and latches.
  // The spec string only changes when a pulse is added, removed, paused or
  // re-tuned, so the timers keep their phase while the circuit is edited.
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
        setNodes(prev => prev.map(n => (
          n.id === id && n.type === 'PULSE' && n.running !== false
            ? { ...n, state: n.state ? 0 : 1 }
            : n
        )));
        timers[i] = window.setTimeout(tick, half);
      };
      timers[i] = window.setTimeout(tick, half);
    }
    return () => {
      for (let i = 0; i < timers.length; i++) window.clearTimeout(timers[i]);
    };
  }, [pulseSpec]);

  // ---------- Delete ----------
  const deleteNode = useCallback((id) => {
    if (!nodesRef.current.some(n => n.id === id)) return;
    recordRef.current(nodesRef.current, wiresRef.current);
    setNodes(prev => prev.filter(n => n.id !== id));
    setWires(prev => prev.filter(w => w.from !== id && w.to !== id));
    setSelectedIds(prev => prev.filter(x => x !== id));
  }, []);

  // Delete / Backspace: removes every selected node (+ all wires touching
  // them) in ONE undo step, or the selected wire when the selection is a wire.
  const deleteSelected = useCallback(() => {
    const liveNodes = nodesRef.current;
    const liveWires = wiresRef.current;
    const ids = selectedIdsRef.current;
    const killIds = [];
    for (let i = 0; i < ids.length; i++) {
      if (liveNodes.some(n => n.id === ids[i])) killIds.push(ids[i]);
    }
    const wireId = selectedWireId;
    const isWire = killIds.length === 0 && !!wireId && liveWires.some(w => w.id === wireId);
    if (killIds.length === 0 && !isWire) return;
    recordRef.current(liveNodes, liveWires);
    if (isWire) {
      setWires(prev => prev.filter(w => w.id !== wireId));
    } else {
      const kill = new Set(killIds);
      setNodes(prev => prev.filter(n => !kill.has(n.id)));
      setWires(prev => prev.filter(w => !kill.has(w.from) && !kill.has(w.to)));
    }
    setSelectedIds([]);
    setSelectedWireId(null);
  }, [selectedWireId]);

  const selectWire = useCallback((id) => {
    setSelectedIds([]);
    setSelectedWireId(id);
  }, []);

  // ---------- Presets / clear ----------
  // ADDITIVE: loading a preset appends it to the current circuit (placed to
  // the right, 2 grid cells lower, with colliding ids regenerated) instead of
  // replacing what is already on the canvas. Clear Canvas is how to start
  // fresh. One undo step reverts the whole preset-add.
  const loadPreset = useCallback((key) => {
    const preset = PRESET_LIST.find(p => p.key === key);
    if (!preset) return;
    const built = preset.build();
    const res = addCircuit(nodesRef.current, wiresRef.current, built);
    recordRef.current(nodesRef.current, wiresRef.current);
    setNodes(res.nodes);
    setWires(res.wires);
    clearSelection();
    setPendingWire(null);
    showToast(addedMessage(preset.label, res));
  }, [showToast, clearSelection]);

  const clearCanvas = useCallback(() => {
    if (nodesRef.current.length === 0 && wiresRef.current.length === 0) return;
    recordRef.current(nodesRef.current, wiresRef.current);
    setNodes([]);
    setWires([]);
    clearSelection();
    setPendingWire(null);
  }, [clearSelection]);

  // ---------- Undo / redo ----------
  const applySnapshot = useCallback((snap) => {
    setNodes(snap.nodes);
    setWires(snap.wires);
    clearSelection();
    setPendingWire(null);
    setDrag(null);
    setCut(null);
    setMarquee(null);
    palPendingRef.current = null;
    setPalPending(null);
    setPalDrag(null);
    dragStartRef.current = null;
    dragMovedRef.current = false;
  }, [clearSelection]);

  const undo = useCallback(() => {
    const snap = historyUndo(nodesRef.current, wiresRef.current);
    if (snap) applySnapshot(snap);
  }, [historyUndo, applySnapshot]);

  const redo = useCallback(() => {
    const snap = historyRedo(nodesRef.current, wiresRef.current);
    if (snap) applySnapshot(snap);
  }, [historyRedo, applySnapshot]);

  // ---------- Export / Import (same JSON shape as the 3D sandbox) ----------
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
    recordRef.current(nodesRef.current, wiresRef.current);
    setNodes(res.nodes);
    setWires(res.wires);
    clearSelection();
    setPendingWire(null);
    setPan({ x: 40, y: 40 });
    idCounter.current += 500;
  }, [clearSelection]);

  const onFilePicked = useCallback((e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    input.value = ''; // allow picking the same file again
    if (!file) return;
    onImportFile(file).catch(() => setIoError('Could not read that file.'));
  }, [onImportFile]);

  const onPickFile = useCallback(() => {
    setIoError('');
    if (fileInputRef.current) fileInputRef.current.click();
  }, []);
  const dismissIoError = useCallback(() => setIoError(''), []);
  const onGateQuery = useCallback((e) => setGateQuery(e.target.value), []);
  const onSearchKey = useCallback((e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setGateQuery('');
      e.currentTarget.blur();
    }
  }, []);

  // ---------- Keyboard ----------
  //   Ctrl/Cmd+Z undo · Ctrl+Y / Ctrl+Shift+Z redo · Delete/Backspace remove selection
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      const tag = t && t.tagName ? t.tagName : '';
      const typing = (tag === 'INPUT' && t.type !== 'range') || tag === 'TEXTAREA' ||
        tag === 'SELECT' || (t && t.isContentEditable === true);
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
      if (key === 'Delete' || key === 'Backspace') { deleteSelected(); return; }
      if (key === 'Escape') {
        // Esc: cancel a marquee drag or clear the current selection.
        if (marqueeRef.current) setMarquee(null);
        clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteSelected, clearSelection, undo, redo]);

  // ---------- GATES search filter ----------
  const gateQueryNorm = gateQuery.trim().toLowerCase();
  const gateMatches = useCallback((label) => (
    gateQueryNorm.length === 0 || label.toLowerCase().indexOf(gateQueryNorm) !== -1
  ), [gateQueryNorm]);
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
  // SOURCES: clock-style power sources (pulse generator + constants). They
  // match the words "SOURCE" and "CLOCK" too, so a filter for either finds them.
  const sourcesMatch = gateMatches('PULSE GEN') || gateMatches('CLOCK') || gateMatches('SOURCE') ||
    gateMatches('CONST 1') || gateMatches('CONST 0');
  const showGroupSources = noFilter || sourcesMatch;
  const noGateMatches = !showGroupGates && !showGroupSpecial && !showGroupIO && !showGroupSources;

  // ============================================================
  // Render
  // ============================================================
  const gridPatternId = 'gridDots';

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0B1120] font-sans text-slate-200">

      {/* ================= Sidebar (Palette) ================= */}
      <aside className={'ll-sidebar' + (sidebarOpen ? ' ll-sidebar-open' : '')}>
        <div className="ll-sidebar-brand">
          <div className="flex items-center gap-2">
            <svg width="22" height="22" viewBox="0 0 32 32">
              <rect width="32" height="32" rx="8" fill="#164E63" />
              <circle cx="11" cy="16" r="4" fill="none" stroke="#22D3EE" strokeWidth="2" />
              <path d="M15 16h8" stroke="#22D3EE" strokeWidth="2" />
              <path d="M20 12l4 4-4 4" stroke="#22D3EE" strokeWidth="2" fill="none" />
            </svg>
            <div>
              <div className="text-sm font-extrabold tracking-tight text-white">LogicLab</div>
              <div className="text-[10px] font-medium uppercase tracking-widest text-cyan-400/70">
                Digital Logic Sandbox
              </div>
            </div>
          </div>
        </div>

        {/* ---------- GATES: its own scroll container, max-height 40vh, sticky header ---------- */}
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
            {showGroupSources && (
              <div className="ll-source-group">
                <div className="ll-subhead">Sources</div>
                <div className="ll-gate-grid">
                  {(noFilter || gateMatches('PULSE GEN') || gateMatches('CLOCK') || gateMatches('SOURCE')) && (
                    <PaletteButton type="PULSE" label="PULSE GEN" onDragStart={startPaletteDrag} accent wide />
                  )}
                  {gateMatches('CONST 1') && <PaletteButton type="CONST1" label="CONST 1" onDragStart={startPaletteDrag} compact />}
                  {gateMatches('CONST 0') && <PaletteButton type="CONST0" label="CONST 0" onDragStart={startPaletteDrag} compact />}
                </div>
              </div>
            )}
            {showGroupGates && (
              <div className="ll-gate-grid">
                {gateMatches('AND') && <PaletteButton type="AND" label="AND" onDragStart={startPaletteDrag} />}
                {gateMatches('OR') && <PaletteButton type="OR" label="OR" onDragStart={startPaletteDrag} />}
                {gateMatches('NOT') && <PaletteButton type="NOT" label="NOT" onDragStart={startPaletteDrag} />}
                {gateMatches('NAND') && <PaletteButton type="NAND" label="NAND" onDragStart={startPaletteDrag} />}
                {gateMatches('NOR') && <PaletteButton type="NOR" label="NOR" onDragStart={startPaletteDrag} />}
                {gateMatches('XOR') && <PaletteButton type="XOR" label="XOR" onDragStart={startPaletteDrag} />}
                {gateMatches('XNOR') && <PaletteButton type="XNOR" label="XNOR" onDragStart={startPaletteDrag} />}
                {gateMatches('BUFFER') && <PaletteButton type="BUFFER" label="BUFFER" onDragStart={startPaletteDrag} />}
                {gateMatches('AND3') && <PaletteButton type="AND3" label="AND3" onDragStart={startPaletteDrag} />}
                {gateMatches('AND4') && <PaletteButton type="AND4" label="AND4" onDragStart={startPaletteDrag} />}
                {gateMatches('OR3') && <PaletteButton type="OR3" label="OR3" onDragStart={startPaletteDrag} />}
                {gateMatches('OR4') && <PaletteButton type="OR4" label="OR4" onDragStart={startPaletteDrag} />}
                {gateMatches('NAND3') && <PaletteButton type="NAND3" label="NAND3" onDragStart={startPaletteDrag} />}
                {gateMatches('NOR3') && <PaletteButton type="NOR3" label="NOR3" onDragStart={startPaletteDrag} />}
                {gateMatches('XOR3') && <PaletteButton type="XOR3" label="XOR3" onDragStart={startPaletteDrag} />}
                {gateMatches('PARITY') && <PaletteButton type="PARITY" label="PARITY (4-in)" onDragStart={startPaletteDrag} />}
              </div>
            )}

            {showGroupSpecial && (
              <>
                <div className="ll-subhead">Special outputs &amp; cells</div>
                <div className="ll-gate-grid">
                  {gateMatches('TRANSMISSION GATE') && <PaletteButton type="TG" label="TRANSMISSION GATE" onDragStart={startPaletteDrag} compact wide />}
                  {gateMatches('TRI-STATE BUF') && <PaletteButton type="TRI" label="TRI-STATE BUF" onDragStart={startPaletteDrag} compact />}
                  {gateMatches('OPEN-COLLECTOR') && <PaletteButton type="OC" label="OPEN-COLLECTOR" onDragStart={startPaletteDrag} compact />}
                  {gateMatches('SCHMITT TRIGGER') && <PaletteButton type="SCHMITT" label="SCHMITT TRIGGER" onDragStart={startPaletteDrag} compact />}
                  {gateMatches('HALF-ADDER CELL') && <PaletteButton type="HA" label="HALF-ADDER CELL" onDragStart={startPaletteDrag} compact />}
                  {gateMatches('FULL-ADDER CELL') && <PaletteButton type="FA" label="FULL-ADDER CELL" onDragStart={startPaletteDrag} compact />}
                </div>
              </>
            )}

            {showGroupIO && (
              <>
                <div className="ll-subhead">I/O</div>
                <div className="ll-gate-grid">
                  {gateMatches('INPUT SWITCH') && <PaletteButton type="INPUT" label="INPUT SWITCH" onDragStart={startPaletteDrag} accent />}
                  {gateMatches('OUTPUT LED') && <PaletteButton type="OUTPUT" label="OUTPUT LED" onDragStart={startPaletteDrag} accent />}
                </div>
              </>
            )}
          </div>
        </section>

        {/* ---------- PRESETS: flex: 1 1 auto + min-height: 0 + overflow-y: auto ---------- */}
        <section className="ll-section ll-section-presets" aria-label="Presets">
          <div className="ll-section-head">Presets</div>
          <div className="ll-section-body ll-preset-list">
            <div className="ll-section-note">Presets are added to your canvas. Use Clear Canvas to start fresh.</div>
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

        {/* ---------- Footer: pinned at the bottom, always visible ---------- */}
        <div className="ll-sidebar-footer">
          <button onClick={clearCanvas} className="ll-clear-btn">
            Clear Canvas
          </button>
        </div>
      </aside>

      {sidebarOpen && (
        <div className="ll-sidebar-backdrop" onClick={() => setSidebarOpen(false)} />
      )}

      {/* ================= Main column ================= */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Toolbar */}
        <header className="ll-tbar">
          <div className="ll-tbar-left">
            {/* Only shown below 900px (CSS): opens the sidebar as a drawer */}
            <button
              type="button"
              className="ll-menu-btn"
              aria-label="Toggle components sidebar"
              onClick={() => setSidebarOpen(o => !o)}
            >
              ☰
            </button>
            <span className="whitespace-nowrap text-xs font-semibold text-slate-400">
              {nodes.length} components · {wires.length} wires
            </span>
            {sim.cyclic && (
              <span className="whitespace-nowrap rounded bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-400">
                ⚠ Feedback loop — fixpoint settling
              </span>
            )}
            {selectedIds.length > 0 && (
              <span
                className="ll-sel-count"
                data-selection-count={selectedIds.length}
                title="Drag any selected item to move them together · Delete/Backspace removes them · Esc clears"
              >
                {selectedIds.length === 1 ? '1 selected' : selectedIds.length + ' selected'}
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
              onClick={() => setExplainOpen(o => !o)}
              className={
                'll-tbtn' +
                (explainOpen ? ' ll-tbtn-on' : '')
              }
            >
              {explainOpen ? 'Hide Explanation' : 'Explain this circuit'}
            </button>
            <button
              type="button"
              onClick={() => setPanelOpen(o => !o)}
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
        {/* Drag ghost for drag-from-palette: follows the cursor in screen space */}
        {palDrag && (
          <div
            className={'ll-pal-ghost' + (palDrag.over ? ' ll-pal-ghost-over' : '')}
            style={{ left: palDrag.x, top: palDrag.y }}
            aria-hidden="true"
          >
            <PaletteIcon type={palDrag.type} />
            <span className="ll-pal-label">{palDrag.label}</span>
          </div>
        )}

        <div className="relative flex min-h-0 flex-1">
          {/* ---------- Canvas ---------- */}
          <div
            className={'canvas-wrap relative min-w-0 flex-1' + (cut ? ' cutting' : '')}
            onContextMenu={(e) => e.preventDefault()}
          >
            <svg
              ref={svgRef}
              className="canvas-surface absolute inset-0 h-full w-full"
              style={{
                cursor: cut
                  ? 'none'
                  : marquee
                    ? 'crosshair'
                    : panning
                      ? (panning.moved ? 'grabbing' : 'grab')
                      : 'default',
              }}
              onPointerDown={handleCanvasPointerDown}
              onContextMenu={(e) => e.preventDefault()}
            >
              <defs>
                <pattern id={gridPatternId} width={GRID} height={GRID} patternUnits="userSpaceOnUse">
                  <circle cx="1" cy="1" r="1" fill="#1E293B" />
                </pattern>
                <marker id="arrowActive" viewBox="0 0 10 10" refX="9" refY="5"
                  markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#22D3EE" />
                </marker>
                <marker id="arrowInactive" viewBox="0 0 10 10" refX="9" refY="5"
                  markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#475569" />
                </marker>
              </defs>

              {/* Pannable + zoomable world: screen = world * zoom + pan. The grid
                  pattern stays 20 world units, so snapping and the grid scale together. */}
              <g transform={'translate(' + pan.x + ',' + pan.y + ') scale(' + zoom + ')'}>
                <rect
                  x={-10000} y={-10000} width={20000} height={20000}
                  fill={'url(#' + gridPatternId + ')'}
                  className="canvas-grid"
                />

                {/* Wires */}
                {wires.map(w => {
                  const fromNode = nodes.find(n => n.id === w.from);
                  const toNode = nodes.find(n => n.id === w.to);
                  if (!fromNode || !toNode) return null;
                  const p1 = portPos(fromNode, w.fromPort, true);
                  const p2 = portPos(toNode, w.toPort, false);
                  const sig = sim.values[w.from] === 1;
                  const d = wirePath(p1.x, p1.y, p2.x, p2.y);
                  const cutHover = !!(cut && cut.hits && cut.hits.indexOf(w.id) !== -1);
                  return (
                    <path
                      key={w.id}
                      d={d}
                      fill="none"
                      strokeWidth={selectedWireId === w.id ? 3 : 2}
                      className={(sig ? 'wire wire-active wire-glow-transition' : 'wire wire-inactive wire-glow-transition') + (cutHover ? ' wire-cut' : '')}
                      markerEnd={sig ? 'url(#arrowActive)' : 'url(#arrowInactive)'}
                      onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; e.stopPropagation(); e.preventDefault(); selectWire(w.id); }}
                    />
                  );
                })}

                {/* Pending wire preview — anchored at the port the drag started from */}
                {pendingWire && (() => {
                  const fromNode = nodes.find(n => n.id === pendingWire.from);
                  if (!fromNode) return null;
                  const fromOut = pendingWire.fromDir !== 'in';
                  const anchor = portPos(fromNode, pendingWire.fromPort, fromOut);
                  const d = fromOut
                    ? wirePath(anchor.x, anchor.y, mousePos.x, mousePos.y)
                    : wirePath(mousePos.x, mousePos.y, anchor.x, anchor.y);
                  return (
                    <path d={d} fill="none" stroke="#22D3EE" strokeWidth={2}
                      strokeDasharray="6 4" opacity={0.7}
                      markerEnd="url(#arrowActive)"
                      className="wire-preview" style={{ pointerEvents: 'none' }} />
                  );
                })()}

                {/* Nodes — hardcoded JSX per element type via explicit render list */}
                <NodeLayer
                  nodes={nodes}
                  sim={sim}
                  selectedIds={selectedIds}
                  onSelect={handleNodePointerDown}
                  onPortDown={startWireDrag}
                  onToggleInput={toggleInput}
                  onDelete={deleteNode}
                  onSetPulseHz={setPulseHz}
                  onTogglePulseRun={togglePulseRun}
                />
              </g>
            </svg>

            {/* Selection marquee overlay — screen space, never intercepts the
                pointer. Thin cyan border + low-opacity fill. */}
            {marquee && (
              <svg className="marquee-layer" aria-hidden="true">
                <rect
                  className="ll-marquee"
                  x={Math.min(marquee.sx, marquee.cx)}
                  y={Math.min(marquee.sy, marquee.cy)}
                  width={Math.abs(marquee.cx - marquee.sx)}
                  height={Math.abs(marquee.cy - marquee.sy)}
                />
              </svg>
            )}

            {/* Wire cutter overlay — screen space, above gates and wires, never
                intercepts the pointer. Knife tip sits exactly on the pointer. */}
            {cut && (
              <svg className="knife-layer" aria-hidden="true">
                <line
                  className="cut-stroke"
                  x1={cut.sx} y1={cut.sy}
                  x2={cut.cx} y2={cut.cy}
                />
                <g className="knife-glow" transform={'translate(' + cut.cx + ',' + cut.cy + ') rotate(45)'}>
                  {/* blade: tip at (0,0) */}
                  <path d="M 0 0 L 22 -6 L 22 6 Z" fill="#E2E8F0" stroke="#F8FAFC" strokeWidth="0.75" strokeLinejoin="round" />
                  <path d="M 0 0 L 22 6 L 22 1 L 4 1 Z" fill="#94A3B8" opacity="0.55" />
                  {/* handle */}
                  <rect x="22" y="-4" width="10" height="8" rx="2.5" fill="#7F1D1D" />
                  {/* red edge along the blade */}
                  <path d="M 0 0 L 22 6" stroke="#EF4444" strokeWidth="1.2" fill="none" />
                </g>
              </svg>
            )}

            {/* Canvas hint */}
            {nodes.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="text-center">
                  <div className="text-sm font-semibold text-slate-500">
                    Drag a component from the sidebar onto the canvas to place it
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    Drag between an output port ● and an input port ● to wire components
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    Left-drag on empty canvas to select several items · Delete removes them · Esc clears
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ---------- Analysis panel ---------- */}
          {panelOpen && (
            <AnalysisPanel table={truthTable} explanation={explanation} />
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// Palette / preset buttons
// ============================================================
// Sidebar buttons — text never wraps (ellipsis is only a safety net; long
// gate labels get the `compact` class, which drops the font to 11px).
// There is NO click handler: pressing a palette item starts a drag
// (onDragStart) that places the component only when released over the canvas.
function PaletteButton({ type, label, onDragStart, accent, compact, wide }) {
  return (
    <button
      type="button"
      title={label + ' — drag onto the canvas to place'}
      aria-label={label + ' (drag onto the canvas to place)'}
      onPointerDown={(e) => { if (onDragStart) onDragStart(type, label, e); }}
      onDragStart={(e) => e.preventDefault()}
      className={
        'll-pal-btn' +
        (accent ? ' ll-pal-btn-accent' : '') +
        (compact ? ' ll-pal-btn-compact' : '') +
        (wide ? ' ll-span-2' : '')
      }
    >
      <PaletteIcon type={type} />
      <span className="ll-pal-label">{label}</span>
    </button>
  );
}

// ============================================================
// Palette icons — one hardcoded inline SVG per component type.
// No generated icon list, no .map(): every symbol is explicit JSX.
// All icons share a 24x16 viewBox; stroke is currentColor so the button
// hover / accent colours tint them automatically.
// ============================================================
function PaletteIcon({ type }) {
  const ic = {
    viewBox: '0 0 24 16',
    width: 24,
    height: 16,
    className: 'll-pal-ico',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  };
  const tx = {
    fill: 'currentColor',
    stroke: 'none',
    fontSize: 9,
    fontWeight: 700,
    fontFamily: 'JetBrains Mono, monospace',
    textAnchor: 'middle',
  };

  // ----- Sources -----
  if (type === 'PULSE') {
    return (
      <svg {...ic}>
        <path d="M1 11 H5 V5 H10 V11 H15 V5 H20 V11 H23" />
      </svg>
    );
  }
  if (type === 'CONST1' || type === 'CONST0') {
    return (
      <svg {...ic}>
        <rect x="4" y="2.5" width="16" height="11" rx="3" />
        <text x="12" y="11.2" {...tx}>{type === 'CONST1' ? '1' : '0'}</text>
      </svg>
    );
  }

  // ----- Basic gates -----
  if (type === 'AND') {
    return (
      <svg {...ic}>
        <path d="M1 4 H5 M1 12 H5 M5 2 H11 A6 6 0 0 1 11 14 H5 Z M17 8 H23" />
      </svg>
    );
  }
  if (type === 'OR') {
    return (
      <svg {...ic}>
        <path d="M1 4 H5 M1 12 H5 M5 2 Q11 2 15 8 Q11 14 5 14 Q8 8 5 2 Z M15 8 H23" />
      </svg>
    );
  }
  if (type === 'NAND') {
    return (
      <svg {...ic}>
        <path d="M1 4 H4 M1 12 H4 M4 2 H10 A6 6 0 0 1 10 14 H4 Z M19.5 8 H23" />
        <circle cx="17.8" cy="8" r="1.7" />
      </svg>
    );
  }
  if (type === 'NOR') {
    return (
      <svg {...ic}>
        <path d="M1 4 H4 M1 12 H4 M4 2 Q10 2 13.6 8 Q10 14 4 14 Q7 8 4 2 Z M17.1 8 H23" />
        <circle cx="15.4" cy="8" r="1.7" />
      </svg>
    );
  }
  if (type === 'XOR') {
    return (
      <svg {...ic}>
        <path d="M1 4 H6 M1 12 H6 M2 2 Q5 8 2 14 M6 2 Q12 2 16 8 Q12 14 6 14 Q9 8 6 2 Z M16 8 H23" />
      </svg>
    );
  }
  if (type === 'XNOR') {
    return (
      <svg {...ic}>
        <path d="M1 4 H5 M1 12 H5 M1 2 Q4 8 1 14 M5 2 Q11 2 14.4 8 Q11 14 5 14 Q8 8 5 2 Z M18 8 H23" />
        <circle cx="16.3" cy="8" r="1.7" />
      </svg>
    );
  }
  if (type === 'NOT') {
    return (
      <svg {...ic}>
        <path d="M1 8 H5 M5 2 L16 8 L5 14 Z M19.5 8 H23" />
        <circle cx="17.8" cy="8" r="1.7" />
      </svg>
    );
  }
  if (type === 'BUFFER') {
    return (
      <svg {...ic}>
        <path d="M1 8 H5 M5 2 L16.5 8 L5 14 Z M16.5 8 H23" />
      </svg>
    );
  }

  // ----- Multi-input variants: same family silhouette, extra input stubs -----
  if (type === 'AND3') {
    return (
      <svg {...ic}>
        <path d="M1 3 H5 M1 8 H5 M1 13 H5 M5 2 H11 A6 6 0 0 1 11 14 H5 Z M17 8 H23" />
      </svg>
    );
  }
  if (type === 'AND4') {
    return (
      <svg {...ic}>
        <path d="M1 2.5 H5 M1 6 H5 M1 10 H5 M1 13.5 H5 M5 2 H11 A6 6 0 0 1 11 14 H5 Z M17 8 H23" />
      </svg>
    );
  }
  if (type === 'OR3') {
    return (
      <svg {...ic}>
        <path d="M1 3 H5 M1 8 H5 M1 13 H5 M5 2 Q11 2 15 8 Q11 14 5 14 Q8 8 5 2 Z M15 8 H23" />
      </svg>
    );
  }
  if (type === 'OR4') {
    return (
      <svg {...ic}>
        <path d="M1 2.5 H5 M1 6 H5 M1 10 H5 M1 13.5 H5 M5 2 Q11 2 15 8 Q11 14 5 14 Q8 8 5 2 Z M15 8 H23" />
      </svg>
    );
  }
  if (type === 'NAND3') {
    return (
      <svg {...ic}>
        <path d="M1 3 H4 M1 8 H4 M1 13 H4 M4 2 H10 A6 6 0 0 1 10 14 H4 Z M19.5 8 H23" />
        <circle cx="17.8" cy="8" r="1.7" />
      </svg>
    );
  }
  if (type === 'NOR3') {
    return (
      <svg {...ic}>
        <path d="M1 3 H4 M1 8 H4 M1 13 H4 M4 2 Q10 2 13.6 8 Q10 14 4 14 Q7 8 4 2 Z M17.1 8 H23" />
        <circle cx="15.4" cy="8" r="1.7" />
      </svg>
    );
  }
  if (type === 'XOR3') {
    return (
      <svg {...ic}>
        <path d="M1 3 H6 M1 8 H6 M1 13 H6 M2 2 Q5 8 2 14 M6 2 Q12 2 16 8 Q12 14 6 14 Q9 8 6 2 Z M16 8 H23" />
      </svg>
    );
  }
  if (type === 'PARITY') {
    return (
      <svg {...ic}>
        <path d="M1 2.5 H5.8 M1 6 H5.8 M1 10 H5.8 M1 13.5 H5.8 M1.6 2 Q4.6 8 1.6 14 M3.2 2 Q6.2 8 3.2 14 M6.6 2 Q12 2 15.2 8 Q12 14 6.6 14 Q9.2 8 6.6 2 Z M15.2 8 H23" />
      </svg>
    );
  }

  // ----- Special outputs & cells (chip icon family) -----
  if (type === 'TG') {
    // Transmission gate: two opposing triangles (bowtie) with a centre node
    return (
      <svg {...ic}>
        <path d="M2 2 L10 8 L2 14 Z M22 2 L14 8 L22 14 Z" />
        <circle cx="12" cy="8" r="1.5" />
      </svg>
    );
  }
  if (type === 'TRI') {
    // Tri-state buffer: triangle + output bubble + enable line from below
    return (
      <svg {...ic}>
        <path d="M1 8 H4 M4 2 L14.5 8 L4 14 Z M9 15.5 V11.6 M17.9 8 H23" />
        <circle cx="16.2" cy="8" r="1.7" />
      </svg>
    );
  }
  if (type === 'OC') {
    // Open-collector inverter: triangle + bubble + open-collector diamond
    return (
      <svg {...ic}>
        <path d="M1 8 H4 M4 2 L14 8 L4 14 Z M17.2 10.6 L19.4 12.7 L17.2 14.8 L15 12.7 Z M18.9 8 H23" />
        <circle cx="16.2" cy="8" r="1.7" />
      </svg>
    );
  }
  if (type === 'SCHMITT') {
    // Schmitt trigger: buffer triangle with the hysteresis loop inside
    return (
      <svg {...ic}>
        <path d="M1 8 H5 M5 2 L17 8 L5 14 Z M17 8 H23 M8 10.2 H10.6 V5.8 H13.2" />
      </svg>
    );
  }
  if (type === 'HA' || type === 'FA') {
    // Adder cell: chip body with input pins (2 for HA, 3 for FA) and Σ
    return (
      <svg {...ic}>
        <rect x="5" y="2" width="14" height="12" rx="3" />
        {type === 'HA' ? (
          <path d="M1 5.5 H5 M1 10.5 H5 M19 5.5 H23 M19 10.5 H23" />
        ) : (
          <path d="M1 4 H5 M1 8 H5 M1 12 H5 M19 5.5 H23 M19 10.5 H23" />
        )}
        <text x="12" y="11" {...tx}>Σ</text>
      </svg>
    );
  }

  // ----- I/O -----
  if (type === 'INPUT') {
    // Lever / toggle switch: two terminals and a raised lever
    return (
      <svg {...ic}>
        <path d="M5.5 10.1 L16.4 4.2" />
        <circle cx="4" cy="11.5" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="20" cy="11.5" r="1.6" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (type === 'OUTPUT') {
    // Bulb: glass circle + screw base
    return (
      <svg {...ic}>
        <circle cx="11" cy="6.2" r="4.2" />
        <path d="M8.6 10.6 H13.4 M9.2 12.8 H12.8 M10 15 H12 M2.4 3.2 L3.8 4.4 M19.6 3.2 L18.2 4.4" />
      </svg>
    );
  }

  // Fallback (should not be reached for the 2D palette)
  return (
    <svg {...ic}>
      <rect x="4" y="2.5" width="16" height="11" rx="3" />
      <circle cx="12" cy="8" r="1.8" />
    </svg>
  );
}

function PresetButton({ label, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className="ll-preset-btn"
    >
      {label}
    </button>
  );
}

// ============================================================
// Node layer — renders each node as explicit JSX (no .map on grid)
// ============================================================
function NodeLayer({
  nodes, sim, selectedIds, onSelect, onPortDown, onToggleInput, onDelete,
  onSetPulseHz, onTogglePulseRun,
}) {
  // We intentionally iterate the *live* node list (circuit contents are
  // dynamic), but every element is rendered through the explicit
  // CircuitNode component — there is no grid of mapped cells.
  return (
    <g>
      {nodes.map(n => (
        <CircuitNode
          key={n.id}
          node={n}
          selected={selectedIds.indexOf(n.id) !== -1}
          signal={sim.values[n.id]}
          onSelect={onSelect}
          onPortDown={onPortDown}
          onToggleInput={onToggleInput}
          onDelete={onDelete}
          onSetPulseHz={onSetPulseHz}
          onTogglePulseRun={onTogglePulseRun}
        />
      ))}
    </g>
  );
}

// ============================================================
// Analysis panel — truth table + SOP expressions
// Supports up to 8 inputs (256 rows) inside a capped-height scroll box with
// a sticky two-row header. For circuits with more than 8 inputs the engine
// tabulates the first 8 inputs and holds the rest at their current state;
// `table.truncated` / `table.totalInputs` drive the notice below.
// ============================================================
function AnalysisPanel({ table, explanation }) {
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
          {table.truncated && (
            <div className="ll-tt-note" role="status">
              Showing first {nIn} inputs ({table.totalInputs} total) — reduce inputs to see the full table
            </div>
          )}

          {/* Capped-height scroll container; the two header rows stick to the
              top (see .ll-tt thead rules in index.css). */}
          <div className="ll-tt-wrap thin-scroll" data-truth-rows={table.rows.length}>
            <table className="ll-tt">
              <thead>
                <tr>
                  <TableHead span={nIn + 1} label="INPUTS" />
                  <TableHead span={nOut} label="OUTPUTS" divider />
                </tr>
                <tr>
                  <th className="ll-tt-th ll-tt-num">#</th>
                  {table.inputs.map(inp => (
                    <th key={inp.id} className="ll-tt-th ll-tt-in">{inp.label}</th>
                  ))}
                  {table.outputs.map(out => (
                    <th key={out.id} className="ll-tt-th ll-tt-out-h">{out.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, idx) => (
                  <tr key={idx} className={idx % 2 === 0 ? 'll-tt-even' : 'll-tt-odd'}>
                    <td className="ll-tt-td ll-tt-num">{idx}</td>
                    {row.in.map((v, i) => (
                      <td key={'i' + i} className="ll-tt-td ll-tt-in">{v}</td>
                    ))}
                    {row.out.map((v, i) => (
                      <td key={'o' + i} className={'ll-tt-td ll-tt-out' + (v ? ' ll-tt-out-one' : '')}>{v}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Expressions */}
          <div className="mt-4">
            <div className="mb-2 px-1 text-[10px] font-bold uppercase tracking-widest text-slate-500">
              Minimal SOP Expression
            </div>
            {table.expressions.map(expr => (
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

function TableHead({ span, label, divider }) {
  if (span <= 0) return null;
  return (
    <th colSpan={span}
      className={'ll-tt-th ll-tt-group ' + (divider ? 'll-tt-head-out' : 'll-tt-head-in')}>
      {label}
    </th>
  );
}

// Render structured SOP terms with proper overline via CSS
function formatSOP(sop) {
  if (!sop) return '—';
  if (sop.constant === 1) return '1';
  if (sop.terms.length === 0) return '0';
  return sop.terms.map(term => {
    if (term.length === 0) return '1';
    return term.map(lit => lit.neg ? '¬' + lit.v : lit.v).join('·');
  }).join(' + ');
}
