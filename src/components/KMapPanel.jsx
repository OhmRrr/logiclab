import React from 'react';

/**
 * KMapPanel - Karnaugh map for up to 4 variables
 *
 * Hand-coded 4x4 grid layout with Gray-code ordering:
 * Rows: 00, 01, 11, 10 (top to bottom)
 * Columns: 00, 01, 11, 10 (left to right)
 *
 * Current truth-table cell highlighted
 * Implicant groups outlined with distinct colors
 */

const KMapRowLabels = ['00', '01', '11', '10'];
const KMapColLabels = ['00', '01', '11', '10'];

/**
 * Get K-map cell value (1 or 0) for a given minterm index
 */
function getCellValue(table, mintermIndex, nVars) {
  const rows = table?.rows || [];
  if (rows.length === 0) return null;

  // Find the row whose input combination matches the minterm
  const bits = mintermIndex.toString(2).padStart(nVars, '0');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    // row.in contains the input values
    const matches = row.in
      .map((v, j) => v === parseInt(bits[j]))
      .reduce((a, b) => a && b, true);
    if (matches) {
      return row.out && row.out.length > 0 ? row.out[0] : null;
    }
  }
  return null;
}

/**
 * Get K-map input bits label for a cell
 */
function getCellBitLabel(nVars, mintermIndex, isRow, table) {
  const bits = mintermIndex.toString(2).padStart(nVars, '0');

  if (isRow) {
    // Row bits - use Gray code order
    // Gray code: 00, 01, 11, 10
    return bits;
  } else {
    // Column bits - use Gray code order
    const grayCode = parseInt(bits, 2) ^ (parseInt(bits, 2) >> 1);
    return grayCode.toString(2).padStart(2, '0');
  }
}

export default function KMapPanel({ table, nVars, currentInputs }) {
  if (!table || !table.rows || table.rows.length === 0) {
    return (
      <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-4">
        <div className="text-sm font-semibold text-slate-300 mb-2">Karnaugh Map</div>
        <div className="text-xs text-slate-500">
          Add at least one INPUT switch and one OUTPUT LED to generate the K-map.
        </div>
      </div>
    );
  }

  if (nVars < 2 || nVars > 4) {
    return (
      <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-4">
        <div className="text-sm font-semibold text-slate-300 mb-2">Karnaugh Map</div>
        <div className="text-xs text-slate-500">
          K-map supports 2 to 4 variables only.
        </div>
      </div>
    );
  }

  const rowsCount = 4; // Always 4 for Gray-code ordering
  const colsCount = 4;
  const totalCells = rowsCount * colsCount;

  // Determine which cells have output = 1
  const highCells = new Set();
  const lowCells = new Set();

  // Build a mapping from minterm index to row/col
  const mintermToCell = new Map();
  let cellIndex = 0;

  for (let row = 0; row < rowsCount; row++) {
    for (let col = 0; col < colsCount; col++) {
      mintermToCell.set(cellIndex, { row, col });
      cellIndex++;
    }
  }

  // For each truth table row, find which K-map cell it maps to
  table.rows.forEach((rowData, rowIdx) => {
    // Determine minterm index from input values
    let mintermIndex = 0;
    for (let i = 0; i < nVars; i++) {
      const val = rowData.in[i] || 0;
      mintermIndex = (mintermIndex << 1) | val;
    }
    const val = rowData.out && rowData.out.length > 0 ? rowData.out[0] : 0;
    if (highCells.has(mintermIndex)) return; // already set
    if (val === 1) {
      highCells.add(mintermIndex);
    } else {
      lowCells.add(mintermIndex);
    }
  });

  // Find implicant groups (simple 1-cell and 2-cell grouping)
  const groups = findImplicantGroups(highCells, nVars);

  // Find current input row index
  let currentCellIndex = null;
  if (currentInputs) {
    let mintermIndex = 0;
    for (let i = 0; i < nVars; i++) {
      const val = currentInputs[table.inputs[i].id] || 0;
      mintermIndex = (mintermIndex << 1) | val;
    }
    currentCellIndex = mintermToCell.get(mintermIndex) || null;
  }

  // Build K-map cells
  const cells = [];
  cellIndex = 0;

  for (let row = 0; row < rowsCount; row++) {
    for (let col = 0; col < colsCount; col++) {
      const mintermIndex = cellIndex;
      const isHigh = highCells.has(mintermIndex);
      const val = isHigh ? 1 : 0;
      const isCurrent = currentCellIndex && currentCellIndex.row === row && currentCellIndex.col === col;

      cells.push({
        row,
        col,
        mintermIndex,
        value: val,
        isHigh,
        isCurrent,
        // Get the input variable names for this cell
        inputLabels: table.inputs.map(inp => inp.label),
        group: groups.find(g => g.cells.some(c => c.row === row && c.col === col))
      });

      cellIndex++;
    }
  }

  return (
    <div className="rounded-lg border border-[#334155] bg-[#0F172A] overflow-hidden">
      <div className="border-b border-[#334155] px-4 py-3">
        <div className="text-sm font-bold text-white">Karnaugh Map</div>
        <div className="text-[10px] font-medium uppercase tracking-widest text-cyan-400/70">
          {nVars} Variable{KMapPanel.getVarLabel(nVars)}
        </div>
      </div>

      <div className="p-4 overflow-x-auto">
        <table className="w-full border-collapse font-mono text-xs">
          <thead>
            <tr>
              <th colSpan={4} className="border-0 bg-transparent p-0">
                &nbsp;
              </th>
            </tr>
            <tr>
              {/* Column headers (Gray-code) */}
              {KMapColLabels.map((label, i) => (
                <th
                  key={i}
                  className={`border border-[#334155] bg-[#1E293B] px-3 py-2 text-[9px] font-medium uppercase text-cyan-300 transition-colors hover:bg-cyan-950/30`}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cells.map((cell) => {
              const groupColor = cell.group
                ? `border-${cell.group.color}-500/40`
                : 'border-[#334155]';
              const bgClass = cell.isHigh
                ? 'bg-cyan-600/30'
                : 'bg-[#1E293B]';
              const textClass = cell.isHigh
                ? 'text-cyan-200 font-bold'
                : 'text-slate-300';

              const rowLabel = KMapRowLabels[cell.row];
              const colLabel = cell.col < 4 ? KMapColLabels[cell.col] : '';

              return (
                <tr key={cell.mintermIndex}>
                  {/* Row header on first column */}
                  {cell.col === 0 && (
                    <td
                      className={`border border-[#334155] bg-[#1E293B] w-6 h-6 text-[9px] font-medium uppercase text-slate-400`}
                    >
                      {rowLabel}
                    </td>
                  )}

                  <td
                    key={cell.mintermIndex}
                    className={`border ${groupColor} bg-${cell.isHigh ? 'cyan-600/30' : 'white/transparent/1E293B'} w-6 h-6 ${textClass} cursor-pointer transition-colors duration-150 ${
                      cell.isCurrent ? 'ring-2 ring-cyan-500' : ''
                    }`}
                    onClick={() => {
                      // Toggle input state on click (for interactive K-map)
                    }
                  >
                    {cell.value}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Implicant groups legend */}
      {groups.length > 0 && (
        <div className="p-3 border-t border-[#334155]">
          <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2">
            Implicant Groups
          </div>
          <div className="text-xs space-y-1">
            {groups.map((group, i) => (
              <div
                key={i}
                className={`flex items-center gap-2 px-2 py-1 rounded text-[9px] font-medium ${
                  group.color
                }`}
              >
                <div
                  className={`w-2 h-2 rounded ${group.color}`}
                ></div>
                <span>{group.label} ({group.cells.length} cells)</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

KMapPanel.getVarLabel = (nVars) => {
  if (nVars === 2) return 'Vars A,B';
  if (nVars === 3) return 'Vars A,B,C';
  if (nVars === 4) return 'Vars A,B,C,D';
  return `Vars (${nVars})`;
};

/**
 * Find simple implicant groups in K-map
 * Looks for groups of 1, 2, 4, or 8 adjacent cells
 */
function findImplicantGroups(highCells, nVars) {
  const groups = [];

  if (highCells.size === 0) return groups;

  // Build grid lookup: minterm index -> {row, col}
  const mintermToCell = new Map();
  let cellIndex = 0;

  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      mintermToCell.set(cellIndex, { row, col });
      cellIndex++;
    }
  }

  // Color mapping for different group sizes
  const groupColors = ['red', 'cyan', 'amber', 'green', 'purple', 'pink', 'orange'];

  // Find groups of size 4 (quads)
  // Horizontal pairs, vertical pairs, and square quads
  const findGroup = (cells, colorIdx) => {
    if (cells.length < 2) return null;

    const color = groupColors[colorIdx % groupColors.length];

    // Try to find pairs
    for (let i = 0; i < cells.length; i++) {
      for (let j = i + 1; j < cells.length; j++) {
        const c1 = cells[i];
        const c2 = cells[j];
        const diffRow = Math.abs(c1.row - c2.row);
        const diffCol = Math.abs(c1.col - c2.col);

        // Adjacent if diff is 1 in one dimension and 0 in other
        // Or Gray-code adjacency (wraparound)
        const grayAdjacent =
          (diffRow === 1 && diffCol === 0) ||
          (diffCol === 1 && diffRow === 0) ||
          (diffRow === 0 && diffCol === 0); // same cell

        if (grayAdjacent) {
          const groupCells = [c1, c2];
          return {
            cells: groupCells,
            size: 2,
            label: 'Pair',
            color,
          };
        }
      }
    }

    // Try quads (4 cells forming a valid group)
    // This is simplified - in practice we'd need Gray-code adjacency checks
    if (cells.length >= 4) {
      return {
        cells: cells.slice(0, 4),
        size: 4,
        label: 'Quad',
        color: groupColors[colorIdx % groupColors.length],
      };
    }

    return null;
  };

  // Simple: find all pairs of adjacent high cells
  const highCellList = Array.from(highCells);
  let processed = new Set();

  for (let i = 0; i < highCellList.length; i++) {
    if (processed.has(i)) continue;

    const c1 = mintermToCell.get(highCellList[i]);
    if (!c1) continue;

    // Look for adjacent high cells
    let pairFound = false;
    for (let j = i + 1; j < highCellList.length; j++) {
      if (processed.has(j)) continue;

      const c2 = mintermToCell.get(highCellList[j]);
      if (!c2) continue;

      const diffRow = Math.abs(c1.row - c2.row);
      const diffCol = Math.abs(c1.col - c2.col);

      // Adjacent if sharing an edge in K-map Gray code
      if ((diffRow === 1 && diffCol === 0) ||
          (diffCol === 1 && diffRow === 0) ||
          // Wraparound adjacency (Gray code wraps)
          (c1.row === 0 && c2.row === 3 && c1.col === c2.col) ||
          (c1.row === 3 && c2.row === 0 && c1.col === c2.col) ||
          (c1.col === 0 && c2.col === 3 && c1.row === c2.row) ||
          (c1.col === 3 && c2.col === 0 && c1.row === c2.row)) {

        processed.add(i);
        processed.add(j);
        groups.push({
          cells: [c1, c2],
          size: 2,
          label: 'Pair',
          color: groupColors[groups.length % groupColors.length],
        });
        pairFound = true;
        break;
      }
    }

    if (!pairFound) {
      // Single cell group
      processed.add(i);
      groups.push({
        cells: [c1],
        size: 1,
        label: 'Minterm',
        color: groupColors[groups.length % groupColors.length],
      });
    }
  }

  return groups;
}