// ============================================================
// LogicLab — bounded undo / redo history for circuit edits
//
// Each sandbox (2D and 3D) owns its own history instance, so the two modes
// never share or mix undo stacks. The hook is transport-agnostic:
//   • call record(nodes, wires) with the state BEFORE a change
//   • call undo(nodes, wires) / redo(nodes, wires) with the CURRENT state;
//     they return the snapshot to restore (or null when nothing is left)
//     and keep the current state on the opposite stack.
// Snapshots are shallow copies of flat node / wire objects, bounded to
// `limit` entries (oldest dropped first).
// ============================================================
import { useCallback, useRef, useState } from 'react';

export const HISTORY_LIMIT = 50;

export function snapshotCircuit(nodes, wires) {
  const n = new Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) n[i] = { ...nodes[i] };
  const w = new Array(wires.length);
  for (let i = 0; i < wires.length; i++) w[i] = { ...wires[i] };
  return { nodes: n, wires: w };
}

export function useCircuitHistory(limit = HISTORY_LIMIT) {
  const pastRef = useRef([]);
  const futureRef = useRef([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const sync = useCallback(() => {
    setCanUndo(pastRef.current.length > 0);
    setCanRedo(futureRef.current.length > 0);
  }, []);

  const record = useCallback((nodes, wires) => {
    const past = pastRef.current;
    past.push(snapshotCircuit(nodes, wires));
    if (past.length > limit) past.shift();
    futureRef.current.length = 0; // a new edit invalidates the redo stack
    sync();
  }, [limit, sync]);

  const undo = useCallback((nodes, wires) => {
    const past = pastRef.current;
    if (past.length === 0) return null;
    const prev = past.pop();
    futureRef.current.push(snapshotCircuit(nodes, wires));
    sync();
    return prev;
  }, [sync]);

  const redo = useCallback((nodes, wires) => {
    const future = futureRef.current;
    if (future.length === 0) return null;
    const next = future.pop();
    pastRef.current.push(snapshotCircuit(nodes, wires));
    if (pastRef.current.length > limit) pastRef.current.shift();
    sync();
    return next;
  }, [limit, sync]);

  const reset = useCallback(() => {
    pastRef.current.length = 0;
    futureRef.current.length = 0;
    sync();
  }, [sync]);

  return { record, undo, redo, reset, canUndo, canRedo };
}
