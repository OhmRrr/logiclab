# Audit Report - LogicLab

## Findings

| Severity | File:Line | Description |
| :--- | :--- | :--- |
| Crash | src/App.jsx:207 | Potential crash if invalid node type accessed (GATE_DEFS[node.type].label) |
| Crash | src/engineAdapter.js:164 | ReferenceError: 'w' is not defined in feedback loop detection |
| Nit | src/App.jsx:766+ | Key props on non-JSX HTML elements (<th>/<td>) |

## Details
1. **src/App.jsx:207**: Accessing `GATE_DEFS[node.type].label` without a null check on `GATE_DEFS[node.type]` is a crash risk. Fixed by guarding with `if (!def) return null;`.
2. **src/engineAdapter.js:164**: Variable 'w' is referenced but not defined in the scope. This will cause a ReferenceError crash when a NOR gate feedback loop is processed.
3. **src/App.jsx**: Table header and cell elements (`<th>`, `<td>`) have `key` props which are unnecessary and technically incorrect in JSX, though React 19 handles it.
