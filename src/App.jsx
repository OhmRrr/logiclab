import { useState, useRef, useEffect, useCallback, useMemo } from 'react';

import {
  GATE_DEFS, TWO_INPUT_GATES, simulate, generateTruthTable, withPersistedValues,
} from './simulator.js';
import { PRESETS } from './presets.js';

// ============================================================
// Constants
// ============================================================
const GRID = 20;
const GATE_W = 120;
const GATE_H = 60;
const IO_W = 120;
const IO_H = 44;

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

function portPos(node, port, isOutput) {
  const isIO = node.type === 'INPUT' || node.type === 'OUTPUT';
  const w = isIO ? IO_W : GATE_W;
  const h = isIO ? IO_H : GATE_H;
  if (isOutput) {
    return { x: node.x + w, y: node.y + h / 2 };
  }
  const def = GATE_DEFS[node.type];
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

// ============================================================
// SVG Gate body shapes (unique silhouettes per family)
// ============================================================
function GateBody({ type, w, h, selected }) {
  const fill = '#1E293B';
  const stroke = selected ? '#22D3EE' : '#334155';
  const sw = 1.5;
  const common = { fill, stroke, strokeWidth: sw };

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

  if (type === 'AND' || type === 'NAND') {
    const bodyW = w - 30;
    const r = h / 2;
    const d = 'M 14 6 L ' + (14 + bodyW - r) + ' 6 A ' + r + ' ' + r +
      ' 0 0 1 ' + (14 + bodyW - r) + ' ' + (h - 6) + ' L 14 ' + (h - 6) + ' Z';
    return (
      <g>
        <path d={d} {...common} className="gate-shape" />
        {type === 'NAND' && (
          <circle cx={16 + bodyW} cy={h / 2} r={6} {...common} className="gate-shape" />
        )}
      </g>
    );
  }

  // OR / NOR / XOR / XNOR shield shape
  const backOffset = (type === 'XOR' || type === 'XNOR') ? 26 : 14;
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
      {(type === 'XOR' || type === 'XNOR') && (
        <path d={backArc} fill="none" stroke={stroke} strokeWidth={sw} className="gate-shape" />
      )}
      {type === 'NOR' && (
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
function CircuitNode({ node, selected, signal, onToggleInput, onPortDown, onSelect }) {
  const isIO = node.type === 'INPUT' || node.type === 'OUTPUT';
  const w = isIO ? IO_W : GATE_W;
  const h = isIO ? IO_H : GATE_H;
  const def = GATE_DEFS[node.type];
  const active = signal === 1;

  // ----- INPUT switch -----
  if (node.type === 'INPUT') {
    const knobX = node.state ? 22 : 4;
    return (
      <g transform={'translate(' + node.x + ',' + node.y + ')'}>
        <g className="gate gate-hitbox"
          onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); capturePointer(e); onSelect(node.id, e); }}>
          <rect width={w} height={h} rx={10}
            fill="#1E293B"
            stroke={selected ? '#22D3EE' : '#334155'}
            strokeWidth={1.5}
            className="gate-shape" />
          <text x={12} y={h / 2 + 5} fill="#94A3B8" fontSize={13} fontWeight={600}
            fontFamily="JetBrains Mono, monospace"
            style={{ pointerEvents: 'none' }}>{node.label}</text>
          <g onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); onToggleInput(node.id); }}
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
        <g className="gate gate-hitbox"
          onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); capturePointer(e); onSelect(node.id, e); }}>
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
  const label = GATE_DEFS[node.type].label;
  return (
    <g transform={'translate(' + node.x + ',' + node.y + ')'}>
      {nIn >= 1 && (
        <Port nodeId={node.id} portIndex={0} dir="in"
          cx={0} cy={nIn === 2 ? h * 0.3 : h / 2}
          fill={selected ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      )}
      {nIn === 2 && (
        <Port nodeId={node.id} portIndex={1} dir="in"
          cx={0} cy={h * 0.7}
          fill={selected ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
      )}
      <g className="gate gate-hitbox"
        onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); capturePointer(e); onSelect(node.id, e); }}>
        <GateBody type={node.type} w={w} h={h} selected={selected} />
        <text x={w / 2 - 6} y={h / 2 + 5} fill="#CBD5E1" fontSize={12} fontWeight={700}
          textAnchor="middle" fontFamily="Inter, sans-serif" style={{ pointerEvents: 'none' }}>
          {label}
        </text>
      </g>
      {/* output port */}
      <Port nodeId={node.id} portIndex={0} dir="out" cx={w} cy={h / 2}
        fill={active ? '#22D3EE' : '#475569'} onPortDown={onPortDown} />
    </g>
  );
}

// ============================================================
// Main App
// ============================================================
export default function App() {
  const [nodes, setNodes] = useState([]);
  const [wires, setWires] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [pendingWire, setPendingWire] = useState(null); // {from, fromPort, fromDir, pointerId}
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState(null); // {id, dx, dy, pointerId}
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(null); // {startX, startY, panX, panY}

  const svgRef = useRef(null);
  const idCounter = useRef(1);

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

  const truthTable = useMemo(() => {
    return generateTruthTable(nodes, wires);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structureKey]);

  // ---------- Canvas mouse helpers ----------
  const getSvgPoint = useCallback((clientX, clientY) => {
    const rect = svgRef.current.getBoundingClientRect();
    return {
      x: clientX - rect.left - pan.x,
      y: clientY - rect.top - pan.y,
    };
  }, [pan]);

  // ---------- Palette: add component at canvas center ----------
  const addComponent = useCallback((type) => {
    const rect = svgRef.current ? svgRef.current.getBoundingClientRect() : { width: 1200, height: 800 };
    const cx = snap((rect.width / 2 - pan.x) - GATE_W / 2 + (idCounter.current % 7) * 40);
    const cy = snap((rect.height / 2 - pan.y) - GATE_H / 2 + (idCounter.current % 5) * 50 - 100);

    let node;
    if (type === 'INPUT') {
      node = { id: 'in_' + idCounter.current, type, label: 'IN' + idCounter.current, x: cx, y: cy, state: 0 };
    } else if (type === 'OUTPUT') {
      node = { id: 'led_' + idCounter.current, type, label: 'OUT' + idCounter.current, x: cx, y: cy, state: 0 };
    } else {
      node = { id: 'g_' + idCounter.current, type, label: type, x: cx, y: cy, state: 0 };
    }
    idCounter.current += 1;
    setNodes(prev => prev.concat([node]));
    setSelectedId(node.id);
  }, [pan]);

  // Always-fresh pending wire for pointerup hit-testing
  const pendingWireRef = useRef(null);
  useEffect(() => { pendingWireRef.current = pendingWire; }, [pendingWire]);

  // ---------- Node move drag (Pointer Events + capture) ----------
  // Started ONLY by the gate body (never by a port). Ports stop propagation
  // so the two drag types can never run at the same time.
  const handleNodePointerDown = useCallback((id, e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const node = nodes.find(n => n.id === id);
    if (!node) return;
    const p = getSvgPoint(e.clientX, e.clientY);
    setPendingWire(null);
    setPanning(null);
    setDrag({ id, dx: p.x - node.x, dy: p.y - node.y, pointerId: e.pointerId });
    setSelectedId(id);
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
    setSelectedId(null);
    setPendingWire({ from: nodeId, fromPort: portIndex, fromDir: dir, pointerId: e.pointerId });
    setMousePos(getSvgPoint(e.clientX, e.clientY));
  }, [getSvgPoint]);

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
        setNodes(prev => prev.map(n =>
          n.id === drag.id
            ? { ...n, x: snap(p.x - drag.dx), y: snap(p.y - drag.dy) }
            : n
        ));
      }
      if (panning && panning.pointerId === e.pointerId) {
        setPan({
          x: panning.panX + (e.clientX - panning.startX),
          y: panning.panY + (e.clientY - panning.startY),
        });
      }
    };
    const onUp = (e) => {
      if (pendingWire && pendingWire.pointerId === e.pointerId) {
        completeWireDrag(e.clientX, e.clientY);
      }
      if (drag && drag.pointerId === e.pointerId) setDrag(null);
      if (panning && panning.pointerId === e.pointerId) setPanning(null);
    };
    const onCancel = () => {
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

  const handleCanvasPointerDown = useCallback((e) => {
    // left or middle button on empty canvas starts panning
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    capturePointer(e);
    setSelectedId(null);
    setPendingWire(null);
    setDrag(null);
    setPanning({ startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y, pointerId: e.pointerId });
  }, [pan]);

  const handleWheel = useCallback((e) => {
    // Pan with wheel; no zoom to keep grid math simple and robust
    setPan(prev => ({ x: prev.x - e.deltaX, y: prev.y - e.deltaY }));
  }, []);

  // ---------- Toggle input ----------
  const toggleInput = useCallback((id) => {
    setNodes(prev => prev.map(n =>
      n.type === 'INPUT' && n.id === id ? { ...n, state: n.state ? 0 : 1 } : n
    ));
  }, []);

  // ---------- Delete ----------
  const deleteNode = useCallback((id) => {
    setNodes(prev => prev.filter(n => n.id !== id));
    setWires(prev => prev.filter(w => w.from !== id && w.to !== id));
    setSelectedId(null);
  }, []);

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    // If selected is a wire, delete the wire; else the node.
    const isWire = wires.some(w => w.id === selectedId);
    if (isWire) {
      setWires(prev => prev.filter(w => w.id !== selectedId));
    } else {
      setNodes(prev => prev.filter(n => n.id !== selectedId));
      setWires(prev => prev.filter(w => w.from !== selectedId && w.to !== selectedId));
    }
    setSelectedId(null);
  }, [selectedId, wires]);

  const selectWire = useCallback((id) => {
    setSelectedId(id);
  }, []);

  // ---------- Presets / clear ----------
  const loadPreset = useCallback((key) => {
    const preset = PRESET_LIST.find(p => p.key === key);
    if (!preset) return;
    const built = preset.build();
    setNodes(built.nodes);
    setWires(built.wires);
    setSelectedId(null);
    setPendingWire(null);
    setPan({ x: 40, y: 40 });
    idCounter.current += 500; // avoid id collisions across loads
  }, []);

  const clearCanvas = useCallback(() => {
    setNodes([]);
    setWires([]);
    setSelectedId(null);
    setPendingWire(null);
  }, []);

  // ---------- Keyboard ----------
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteSelected]);

  // ============================================================
  // Render
  // ============================================================
  const gridPatternId = 'gridDots';

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0B1120] font-sans text-slate-200">

      {/* ================= Sidebar (Palette) ================= */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-[#334155] bg-[#0F172A]">
        <div className="border-b border-[#334155] px-4 py-4">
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

        <div className="thin-scroll flex-1 overflow-y-auto p-3">
          <div className="mb-2 px-1 text-[10px] font-bold uppercase tracking-widest text-slate-500">
            Gates
          </div>
          <PaletteButton label="AND"  onClick={() => addComponent('AND')} />
          <PaletteButton label="OR"   onClick={() => addComponent('OR')} />
          <PaletteButton label="NOT"  onClick={() => addComponent('NOT')} />
          <PaletteButton label="NAND" onClick={() => addComponent('NAND')} />
          <PaletteButton label="NOR"  onClick={() => addComponent('NOR')} />
          <PaletteButton label="XOR"  onClick={() => addComponent('XOR')} />
          <PaletteButton label="XNOR" onClick={() => addComponent('XNOR')} />
          <PaletteButton label="BUFFER" onClick={() => addComponent('BUFFER')} />

          <div className="mb-2 mt-4 px-1 text-[10px] font-bold uppercase tracking-widest text-slate-500">
            I/O
          </div>
          <PaletteButton label="INPUT SWITCH" onClick={() => addComponent('INPUT')} accent />
          <PaletteButton label="OUTPUT LED" onClick={() => addComponent('OUTPUT')} accent />
        </div>

        <div className="border-t border-[#334155] p-3">
          <div className="mb-2 px-1 text-[10px] font-bold uppercase tracking-widest text-slate-500">
            Presets
          </div>
          <PresetButton label="Half Adder" onClick={() => loadPreset('half-adder')} />
          <PresetButton label="Full Adder" onClick={() => loadPreset('full-adder')} />
          <PresetButton label="SR Latch" onClick={() => loadPreset('sr-latch')} />
          <PresetButton label="2:1 MUX" onClick={() => loadPreset('mux')} />
          <PresetButton label="2-4 Decoder" onClick={() => loadPreset('decoder')} />
          <button
            onClick={clearCanvas}
            className="mt-2 w-full rounded-md border border-red-900/50 bg-red-950/30 px-3 py-1.5 text-xs font-semibold text-red-400 transition-colors hover:bg-red-950/60"
          >
            Clear Canvas
          </button>
        </div>
      </aside>

      {/* ================= Main column ================= */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Toolbar */}
        <header className="flex h-12 shrink-0 items-center gap-3 border-b border-[#334155] bg-[#0F172A] px-4">
          <span className="text-xs font-semibold text-slate-400">
            {nodes.length} components · {wires.length} wires
          </span>
          {sim.cyclic && (
            <span className="rounded bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-400">
              ⚠ Feedback loop — fixpoint settling
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={() => setPanelOpen(o => !o)}
              className="rounded-md border border-[#334155] bg-[#1E293B] px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:border-cyan-600 hover:text-cyan-300"
            >
              {panelOpen ? 'Hide Analysis' : 'Show Analysis'}
            </button>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1">
          {/* ---------- Canvas ---------- */}
          <div className="canvas-wrap relative min-w-0 flex-1">
            <svg
              ref={svgRef}
              className="canvas-surface absolute inset-0 h-full w-full"
              style={{ cursor: panning ? 'grabbing' : 'default' }}
              onPointerDown={handleCanvasPointerDown}
              onWheel={handleWheel}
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

              {/* Pannable world */}
              <g transform={'translate(' + pan.x + ',' + pan.y + ')'}>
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
                  return (
                    <path
                      key={w.id}
                      d={d}
                      fill="none"
                      strokeWidth={selectedId === w.id ? 3 : 2}
                      className={(sig ? 'wire wire-active wire-glow-transition' : 'wire wire-inactive wire-glow-transition')}
                      markerEnd={sig ? 'url(#arrowActive)' : 'url(#arrowInactive)'}
                      onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); selectWire(w.id); }}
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
                  selectedId={selectedId}
                  onSelect={handleNodePointerDown}
                  onPortDown={startWireDrag}
                  onToggleInput={toggleInput}
                  onDelete={deleteNode}
                />
              </g>
            </svg>

            {/* Canvas hint */}
            {nodes.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="text-center">
                  <div className="text-sm font-semibold text-slate-500">
                    Click a component in the sidebar to place it
                  </div>
                  <div className="mt-1 text-xs text-slate-600">
                    Drag between an output port ● and an input port ● to wire components
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ---------- Analysis panel ---------- */}
          {panelOpen && (
            <AnalysisPanel table={truthTable} />
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// Palette / preset buttons
// ============================================================
function PaletteButton({ label, onClick, accent }) {
  return (
    <button
      onClick={onClick}
      className={
        'mb-1.5 w-full rounded-md border px-3 py-2 text-left text-xs font-semibold transition-all active:scale-[0.98] ' +
        (accent
          ? 'border-cyan-900/60 bg-cyan-950/20 text-cyan-300 hover:border-cyan-600 hover:bg-cyan-950/40'
          : 'border-[#334155] bg-[#1E293B] text-slate-300 hover:border-cyan-700 hover:text-cyan-300')
      }
    >
      {label}
    </button>
  );
}

function PresetButton({ label, onClick }) {
  return (
    <button
      onClick={onClick}
      className="mb-1.5 w-full rounded-md border border-[#334155] bg-[#1E293B] px-3 py-2 text-left text-xs font-semibold text-slate-300 transition-all hover:border-cyan-700 hover:text-cyan-300 active:scale-[0.98]"
    >
      {label}
    </button>
  );
}

// ============================================================
// Node layer — renders each node as explicit JSX (no .map on grid)
// ============================================================
function NodeLayer({ nodes, sim, selectedId, onSelect, onPortDown, onToggleInput, onDelete }) {
  // We intentionally iterate the *live* node list (circuit contents are
  // dynamic), but every element is rendered through the explicit
  // CircuitNode component — there is no grid of mapped cells.
  return (
    <g>
      {nodes.map(n => (
        <CircuitNode
          key={n.id}
          node={n}
          selected={selectedId === n.id}
          signal={sim.values[n.id]}
          onSelect={onSelect}
          onPortDown={onPortDown}
          onToggleInput={onToggleInput}
          onDelete={onDelete}
        />
      ))}
    </g>
  );
}

// ============================================================
// Analysis panel — truth table + SOP expressions
// ============================================================
function AnalysisPanel({ table }) {
  if (table.overflow) {
    return (
      <aside className="panel-enter w-72 shrink-0 overflow-y-auto border-l border-[#334155] bg-[#0F172A] p-4 thin-scroll">
        <div className="text-xs font-semibold text-amber-400">
          Too many inputs — truth table supports up to 4 (16 rows).
        </div>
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
                {table.inputs.map(inp => (
                  <th key={inp.id} className="border border-[#334155] bg-[#1E293B] px-2 py-1 text-[11px] font-bold text-cyan-300">
                    {inp.label}
                  </th>
                ))}
                {table.outputs.map(out => (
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
      className={'border border-[#334155] bg-[#0F172A] px-2 py-1 text-[9px] font-bold uppercase tracking-widest ' +
        (divider ? 'text-emerald-400/80' : 'text-cyan-400/80')}>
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
