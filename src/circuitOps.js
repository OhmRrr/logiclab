// ============================================================
// LogicLab — additive circuit edits shared by the 2D sandbox, the 3D
// workbench and the engine tests.
//
// addCircuit(existingNodes, existingWires, built) APPENDS a built preset
// (or any { nodes, wires } pair) to the current canvas instead of replacing
// it:
//   - existing nodes and wires are kept exactly as they are (same objects,
//     same positions, same ids);
//   - the incoming block is shifted so it sits to the right of the existing
//     circuit (4 grid cells right) and 2 grid cells lower, which keeps the
//     two blocks readable side by side without overlap. An empty canvas gets
//     the preset unshifted.
//   - any node / wire id that is already in use is regenerated (and the
//     incoming wires are re-pointed to the new node ids), so loading the same
//     preset twice — or adding a preset to an imported circuit — can never
//     produce duplicate ids.
//
// Pure: returns fresh arrays, never mutates its arguments.
// ============================================================

export const CIRCUIT_GRID = 20;   // schematic pixels per grid cell
export const ADD_GAP_X = 80;      // 4 grid cells to the right of existing content
export const ADD_DROP_Y = 40;     // 2 grid cells down from the top of existing content

function snapUp(v) {
  return Math.ceil(v / CIRCUIT_GRID) * CIRCUIT_GRID;
}

function boundsOf(list) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

function uniqueId(base, used) {
  const start = typeof base === 'string' && base.length > 0 ? base : 'id';
  let id = start;
  let k = 2;
  while (used.has(id)) {
    id = start + '_' + k;
    k += 1;
  }
  used.add(id);
  return id;
}

// Where the incoming block will land. Exported so the UI can animate to it.
export function addOffset(existingNodes, incomingNodes) {
  if (!existingNodes || existingNodes.length === 0) return { dx: 0, dy: 0 };
  if (!incomingNodes || incomingNodes.length === 0) return { dx: 0, dy: 0 };
  const eb = boundsOf(existingNodes);
  const ib = boundsOf(incomingNodes);
  return {
    dx: snapUp(eb.maxX + ADD_GAP_X - ib.minX),
    dy: snapUp(eb.minY + ADD_DROP_Y - ib.minY),
  };
}

// Append `incoming` ({ nodes, wires }) to `existingNodes` / `existingWires`.
// Returns {
//   nodes, wires,                 // combined circuit (new arrays)
//   addedNodes, addedWires,       // counts of the appended block
//   nodeIds,                      // ids of the appended nodes (in order)
//   offsets: { dx, dy },          // how far the incoming block was shifted
// }
export function addCircuit(existingNodes, existingWires, incoming) {
  const baseNodes = existingNodes || [];
  const baseWires = existingWires || [];
  const inNodes = (incoming && incoming.nodes) || [];
  const inWires = (incoming && incoming.wires) || [];
  const off = addOffset(baseNodes, inNodes);

  const usedNodeIds = new Set();
  for (let i = 0; i < baseNodes.length; i++) usedNodeIds.add(baseNodes[i].id);
  const idMap = {};
  const addedNodes = [];
  const nodeIds = [];
  for (let i = 0; i < inNodes.length; i++) {
    const n = inNodes[i];
    const id = uniqueId(n.id, usedNodeIds);
    idMap[n.id] = id;
    nodeIds.push(id);
    addedNodes.push({ ...n, id, x: n.x + off.dx, y: n.y + off.dy });
  }

  const usedWireIds = new Set();
  for (let i = 0; i < baseWires.length; i++) usedWireIds.add(baseWires[i].id);
  const addedWires = [];
  for (let i = 0; i < inWires.length; i++) {
    const w = inWires[i];
    const from = idMap[w.from];
    const to = idMap[w.to];
    if (from === undefined || to === undefined) continue; // dangling wire: skip
    addedWires.push({ ...w, id: uniqueId(w.id, usedWireIds), from, to });
  }

  return {
    nodes: baseNodes.concat(addedNodes),
    wires: baseWires.concat(addedWires),
    addedNodes: addedNodes.length,
    addedWires: addedWires.length,
    nodeIds,
    offsets: off,
  };
}

// Summary line for the toast: "Added Half Adder (6 nodes, 6 wires)."
export function addedMessage(label, result) {
  return 'Added ' + label + ' (' + result.addedNodes + ' node' + (result.addedNodes === 1 ? '' : 's') +
    ', ' + result.addedWires + ' wire' + (result.addedWires === 1 ? '' : 's') + ').';
}
