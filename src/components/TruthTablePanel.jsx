// ============================================================
// TruthTablePanel — live truth table for the current circuit.
// Up to 4 inputs (16 rows max). Highlights the row that matches
// the circuit's current input state so students can see which
// row of the table is "live" right now.
//
// Data contract (see engineAdapter.getTruthTable):
//   table = {
//     inputs:  [{ id, label, ... }],   // sorted top-to-bottom
//     outputs: [{ id, label, ... }],
//     rows:    [{ in: [0|1...], out: [0|1...] }],
//     expressions: [{ label, nodeId, sop }],
//     overflow: bool,                   // true when >4 inputs
//   }
//   currentInputValues = { inputNodeId: 0|1 }  // live switch states
// ============================================================

const rowOnBg = '#0B1120';
const rowOffBg = '#111C31';

export default function TruthTablePanel({ table, currentInputValues }) {
  if (!table || table.overflow) {
    return (
      <PanelShell title="Truth Table" subtitle="Up to 4 inputs (16 rows)">
        <div className="flex items-start gap-2 rounded-md border border-amber-800/40 bg-amber-950/30 px-3 py-2.5">
          <svg width="14" height="14" viewBox="0 0 16 16" className="mt-0.5 shrink-0" aria-hidden="true">
            <path d="M8 1.5 15 14H1L8 1.5Z" fill="none" stroke="#FBBF24" strokeWidth="1.4" strokeLinejoin="round" />
            <path d="M8 6v4" stroke="#FBBF24" strokeWidth="1.4" strokeLinecap="round" />
            <circle cx="8" cy="12.2" r="0.9" fill="#FBBF24" />
          </svg>
          <span className="font-mono text-xs leading-relaxed text-amber-300">
            This circuit has more than 4 inputs — the truth table supports up to 4 (16 rows).
          </span>
        </div>
      </PanelShell>
    );
  }

  const nIn = table.inputs.length;
  const nOut = table.outputs.length;
  const hasCircuit = nIn > 0 && nOut > 0;

  // Index of the row matching the live input switch states.
  let liveRow = -1;
  if (hasCircuit && currentInputValues) {
    liveRow = 0;
    for (let i = 0; i < nIn; i++) {
      const v = currentInputValues[table.inputs[i].id] ? 1 : 0;
      liveRow = (liveRow << 1) | v;
    }
  }

  return (
    <PanelShell
      title="Truth Table"
      subtitle={hasCircuit ? nIn + ' inputs · ' + nOut + ' outputs · ' + table.rows.length + ' rows' : 'Needs inputs + outputs'}
    >
      {!hasCircuit ? (
        <EmptyHint text="Add at least one INPUT switch and one OUTPUT LED to generate the truth table." />
      ) : (
        <table className="w-full border-collapse font-mono text-xs">
          <thead>
            <tr>
              <th className="border border-[#334155] bg-[#0F172A] px-1.5 py-1.5 text-[9px] font-bold uppercase tracking-widest text-cyan-400/80">
                #
              </th>
              {table.inputs.map(inp => (
                <th key={inp.id}
                  className="border border-[#334155] bg-[#0F172A] px-2 py-1.5 text-[11px] font-bold text-cyan-300">
                  {inp.label}
                </th>
              ))}
              {table.outputs.map(out => (
                <th key={out.id}
                  className="border border-[#334155] border-l-2 border-l-[#1E3A5F] bg-[#0F172A] px-2 py-1.5 text-[11px] font-bold text-emerald-300">
                  {out.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, idx) => {
              const isLive = idx === liveRow;
              return (
                <tr key={idx}
                  className={'transition-colors duration-150 ' + (isLive ? 'bg-cyan-950/50' : idx % 2 === 0 ? '' : '')}
                  style={{ backgroundColor: isLive ? 'rgba(8,51,68,0.65)' : (idx % 2 === 0 ? rowOnBg : rowOffBg) }}
                >
                  <td className={'border border-[#334155] px-1.5 py-1 text-center text-[10px] tabular-nums ' + (isLive ? 'text-cyan-300 font-bold' : 'text-slate-600')}>
                    {isLive ? '▸' : idx}
                  </td>
                  {row.in.map((v, i) => (
                    <td key={'i' + i}
                      className={'border border-[#334155] px-2 py-1 text-center font-semibold tabular-nums transition-colors duration-150 ' + (isLive ? 'text-cyan-100' : 'text-slate-300')}>
                      {v}
                    </td>
                  ))}
                  {row.out.map((v, i) => (
                    <td key={'o' + i}
                      className={'border border-[#334155] border-l-2 border-l-[#1E3A5F] px-2 py-1 text-center font-bold tabular-nums transition-colors duration-150 ' + (v === 1 ? 'text-emerald-300' : 'text-slate-500') + (isLive ? ' bg-cyan-900/20' : '')}>
                      {v}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </PanelShell>
  );
}

export function PanelShell({ title, subtitle, children, actions }) {
  return (
    <div className="rounded-lg border border-[#334155] bg-[#0F172A] shadow-[0_2px_12px_rgba(0,0,0,0.35)]">
      <div className="flex items-center justify-between border-b border-[#334155] px-3.5 py-2.5">
        <div>
          <div className="font-sans text-[13px] font-bold text-white">{title}</div>
          {subtitle && (
            <div className="mt-0.5 font-sans text-[10px] font-medium uppercase tracking-widest text-cyan-400/70">
              {subtitle}
            </div>
          )}
        </div>
        {actions}
      </div>
      <div className="p-3">{children}</div>
    </div>
  );
}

export function EmptyHint({ text }) {
  return (
    <div className="rounded-md border border-dashed border-[#334155] px-3 py-4 text-center font-sans text-xs leading-relaxed text-slate-500">
      {text}
    </div>
  );
}
