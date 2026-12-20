// ============================================================
// ExpressionPanel — minimal SOP Boolean expressions, live.
// Expressions arrive from the simulator's Quine-McCluskey pass
// via engineAdapter.getTruthTable() → table.expressions.
//
// Rendered as "Y = A·B̄ + Ā·B" using proper CSS overlines
// (not strike-through or ¬ prefixes) so it reads like a textbook.
//
// sop = { terms: [[{ v, neg }...], ...], constant: 0|1 }
// ============================================================

import { PanelShell, EmptyHint } from './TruthTablePanel.jsx';

// One product term: literals joined by the middle-dot conjunction.
function ProductTerm({ term }) {
  if (!term || term.length === 0) return <span>1</span>;
  return (
    <span className="whitespace-nowrap">
      {term.map((lit, i) => (
        <span key={lit.v + '-' + i}>
          {i > 0 && <span className="text-slate-500">·</span>}
          {lit.neg ? (
            <span className="sop-lit-neg">{lit.v}</span>
          ) : (
            <span className="sop-lit-pos">{lit.v}</span>
          )}
        </span>
      ))}
    </span>
  );
}

export default function ExpressionPanel({ table }) {
  if (!table || table.overflow) {
    return (
      <PanelShell title="Expression" subtitle="Minimal SOP">
        <EmptyHint text="Expressions are available for circuits with up to 4 inputs." />
      </PanelShell>
    );
  }

  const hasCircuit = table.inputs.length > 0 && table.outputs.length > 0;
  if (!hasCircuit) {
    return (
      <PanelShell title="Expression" subtitle="Minimal SOP">
        <EmptyHint text="Add at least one INPUT switch and one OUTPUT LED to compute expressions." />
      </PanelShell>
    );
  }

  return (
    <PanelShell title="Expression" subtitle="Minimal SOP · Quine-McCluskey">
      <div className="space-y-2">
        {table.expressions.map(expr => (
          <div key={expr.nodeId}
            className="rounded-md border border-[#334155] bg-[#111C31] px-3 py-2.5 transition-colors duration-200">
            <div className="mb-1 font-sans text-[10px] font-bold uppercase tracking-widest text-emerald-400/90">
              {expr.label}
            </div>
            <div className="font-mono text-[13px] leading-relaxed text-cyan-300">
              <span className="text-slate-500">{expr.label}&nbsp;=&nbsp;</span>
              <ExpressionBody sop={expr.sop} />
            </div>
          </div>
        ))}
      </div>
    </PanelShell>
  );
}

function ExpressionBody({ sop }) {
  if (!sop) return <span className="text-slate-600">—</span>;
  if (sop.constant === 1) return <span className="text-emerald-300">1</span>;
  if (sop.terms.length === 0) return <span className="text-slate-500">0</span>;

  return (
    <span>
      {sop.terms.map((term, i) => (
        <span key={i}>
          {i > 0 && <span className="mx-1.5 text-amber-400/90">+</span>}
          <ProductTerm term={term} />
        </span>
      ))}
    </span>
  );
}
