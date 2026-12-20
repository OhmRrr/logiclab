import React from 'react';

// ExpressionPanel - Minimal SOP Boolean expression display
// Computes from the truth table using Quine-McCluskey algorithm
// Displays expressions like: Y = A·B + Ā·C̄

export function formatSOPExpression(expr, outputLabel = 'Y') {
  if (!expr || !expr.sop) {
    return '—';
  }

  const sop = expr.sop;
  if (sop.constant === 1) return '1';
  if (sop.terms.length === 0) return '0';

  const terms = sop.terms.map(term => {
    if (!term || term.length === 0) return '1';
    return term.map(lit => {
      if (lit.neg) {
        // Overline for negation
        return (
          <span key={lit.v} className="line-through font-bold text-cyan-200">
            {lit.v}
          </span>
        );
      }
      return (
        <span key={lit.v} className="font-bold text-cyan-200">
          {lit.v}
        </span>
      );
    }).join('');
  });

  return terms.join(' + ');
}

export default function ExpressionPanel({ expressions, outputLabels }) {
  if (!expressions || expressions.length === 0) {
    return (
      <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-4">
        <div className="text-sm font-semibold text-slate-300 mb-2">Expression</div>
        <div className="text-xs text-slate-500">
          Compute SOP from truth table (supports up to 4 variables)
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-4">
      <div className="text-sm font-bold text-white mb-3">Expression</div>
      {expressions.map((expr, idx) => {
        const outputLabel = (outputLabels && outputLabels[idx]) || expr.label || 'Y';
        return (
          <div
            key={expr.nodeId || expr.label || idx}
            className="mb-3 last:mb-0"
          >
            <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-1">
              {outputLabel} = SOP
            </div>
            <div className="font-mono text-sm leading-relaxed text-cyan-300 break-all">
              {formatSOPExpression(expr.sop, outputLabel)}
            </div>
          </div>
        );
      })}
    </div>
  );
}