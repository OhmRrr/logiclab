// ============================================================
// Engine Adapter - isolates simulator.js integration
// This module provides a documented interface for the visualization layer
// to interact with the simulation engine without depending on its
// internal implementation details.
//
// Engine API Contract:
//   step(circuit, inputs, state) -> {outputs, nextState, unstable}
//
// circuit: { nodes: [], wires: [] }
// inputs: { nodeId: '0' | '1' } // keyed by INPUT node IDs
// state: { values: {}, cyclic: boolean } // persisted latch states
//
// Returns:
//   outputs: { nodeId: '0' | '1' } // current output node values
//   nextState: same shape as input state (for persisting latch values)
//   unstable: boolean (true if circuit is oscillating)
//
// Timing Panel Ring Buffer Contract:
//   The TimingPanel expects a ring buffer of snapshots maintained in App.jsx.
//   Snapshot format: { clock: 0|1, inputs: {id: val}, outputs: {id: val}, cycle: number }
//   maxCycles: 16 (configurable via TimingPanelProps)
// ============================================================

import { simulate, withPersistedValues, generateTruthTable, GATE_DEFS } from './simulator.js';

/**
 * Run a single simulation step for the circuit with given inputs.
 * @param {Array} nodes - Circuit nodes
 * @param {Array} wires - Circuit wires
 * @param {Object} inputStates - Map of input node ID to 0 or 1
 * @returns {Object} { outputs, values, cyclic }
 */
export function stepCircuit(nodes, wires, inputStates = {}) {
  // Apply input states to nodes before simulation
  const nodesWithInputs = nodes.map(n => {
    if (n.type === 'INPUT') {
      return { ...n, state: inputStates[n.id] !== undefined ? inputStates[n.id] : n.state };
    }
    return n;
  });

  const { values, cyclic } = simulate(nodesWithInputs, wires);

  // Extract output values
  const outputs = {};
  const outputNodes = nodes.filter(n => n.type === 'OUTPUT');
  outputNodes.forEach(n => {
    outputs[n.id] = values[n.id] ? 1 : 0;
  });

  return {
    outputs,
    values,
    cyclic
  };
}

/**
 * Generate truth table for the current circuit.
 * Returns data for TruthTablePanel, KMapPanel, and ExpressionPanel.
 * @param {Array} nodes - Circuit nodes
 * @param {Array} wires - Circuit wires
 * @returns {Object} Truth table data structure
 */
export function getTruthTable(nodes, wires) {
  return generateTruthTable(nodes, wires);
}

/**
 * Compute minimal SOP expression from truth table.
 * @param {Array} minterms - List of minterm indices where output is 1
 * @param {Array} varNames - Variable names (input labels)
 * @param {number} nVars - Number of input variables
 * @returns {Object} { terms: [{v, neg}], constant: 0|1 }
 */
export function computeSOP(minterms, varNames, nVars) {
  // Import the minimizeSOP from simulator
  const { minimizeSOP } = require('./simulator.js');
  return minimizeSOP(varNames, minterms, nVars);
}

/**
 * Get current input states from a set of nodes.
 * @param {Array} nodes - Circuit nodes
 * @returns {Object} Map of input node ID to 0 or 1
 */
export function getInputStates(nodes) {
  const states = {};
  nodes.filter(n => n.type === 'INPUT').forEach(n => {
    states[n.id] = n.state ? 1 : 0;
  });
  return states;
}

/**
 * Create simulation state snapshot for timing diagram.
 * Used by ring buffer in App.jsx.
 * @param {Array} nodes - Circuit nodes
 * @param {Array} wires - Circuit wires
 * @param {number} cycle - Current cycle number
 * @returns {Object} Snapshot object
 */
export function createSnapshot(nodes, wires, cycle) {
  const { values } = simulate(nodes, wires);
  const inputs = {};
  const outputs = {};

  nodes.forEach(n => {
    if (n.type === 'INPUT') {
      inputs[n.id] = values[n.id] ? 1 : 0;
    } else if (n.type === 'OUTPUT') {
      outputs[n.id] = values[n.id] ? 1 : 0;
    }
  });

  return {
    clock: cycle % 2, // alternating clock
    inputs,
    outputs,
    cycle
  };
}

/**
 * Find all clock nodes in circuit (identified by 'CLK' label).
 * @param {Array} nodes - Circuit nodes
 * @returns {Array} Clock node IDs
 */
export function findClockNodes(nodes) {
  return nodes.filter(n =>
    n.type === 'INPUT' && n.label.toUpperCase().includes('CLK')
  ).map(n => n.id);
}

/**
 * Find flip-flop nodes (memory elements in circuit).
 * These are identified by being part of a feedback loop.
 * @param {Array} nodes - Circuit nodes
 * @param {Array} wires - Circuit wires
 * @returns {Array} Flip-flop node IDs
 */
export function findFlipFlops(nodes, wires) {
  // For now, detect nodes that are part of feedback loops
  // This is a simplified detection based on circuit structure
  const ffTypes = ['SR-LATCH', 'JK-FLIPFLOP', 'D-FLIPFLOP', 'T-FLIPFLOP'];

  // Check for cross-coupled NOR gates (SR latch signature)
  const nodesByLabel = new Map(nodes.map(n => [n.label, n]));
  const ffNodes = [];

  // Simple detection: NOR gates with feedback
  nodes.forEach(n => {
    if (n.type === 'NOR') {
      // Check if this NOR has feedback wires
      const incomingWires = wires.filter(w => w.to === n.id);
      const outgoingWires = wires.filter(w => w.from === n.id);

      // Check for wire from output back to input
      for (const out of outgoingWires) {
        const targetNode = nodes.find(node => node.id === out.to);
        if (!targetNode || targetNode.type !== 'NOR') continue;
        const backWire = wires.find(w => w.from === targetNode.id);
        if (backWire && w.to === n.id) {
          ffNodes.push(n.id, targetNode.id);
        }
      }
    }
  });

  return [...new Set(ffNodes)];
}