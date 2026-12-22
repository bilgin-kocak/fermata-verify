/**
 * HTML with escaping by default, and the two inline charts of a family table.
 *
 * Every interpolation in `html` is escaped unless wrapped in `raw()`: service names, ids and
 * other published strings are data, never markup.
 */

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c] as string);
}

export class Raw {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
}

export const raw = (value: string): Raw => new Raw(value);

function piece(value: unknown): string {
  if (value instanceof Raw) return value.value;
  if (Array.isArray(value)) return value.map(piece).join("");
  if (value === null || value === undefined || value === false) return "";
  return esc(value);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = strings[0] ?? "";
  values.forEach((value, i) => {
    out += piece(value) + (strings[i + 1] ?? "");
  });
  return raw(out);
}

// --- numbers --------------------------------------------------------------------------------------

/** 0.95 -> "95%", 0.8333 -> "83.3%": up to `digits` decimals, trailing zeros dropped. */
export function percent(x: number | null | undefined, digits = 1): string {
  return x === null || x === undefined ? "n/a" : `${Number((100 * x).toFixed(digits))}%`;
}

/** "0.025000" -> "$0.025": the published 6-decimal amount, trailing zeros dropped past 3 decimals. */
export function usd(value: string | null | undefined): string {
  if (value === null || value === undefined) return "n/a";
  const [whole, frac = ""] = value.split(".");
  const trimmed = frac.replace(/0+$/, "").padEnd(3, "0");
  return `$${whole}.${trimmed}`;
}

export function seconds(x: number | null | undefined): string {
  return x === null || x === undefined ? "n/a" : `${x.toFixed(2)} s`;
}

export function shortHash(value: string, keep = 10): string {
  return value.length > keep + 4 ? `${value.slice(0, keep)}…` : value;
}

// --- charts ---------------------------------------------------------------------------------------
//
// One series per chart, so one color (categorical slot 1, validated on both surfaces) and no
// legend. The pick is named in text, never by color. Every value a chart shows is also printed
// beside it, so a tooltip never gates a number.

export const ACCURACY_WIDTH = 140;
const PAD = 6;
const x = (v: number): number => PAD + v * (ACCURACY_WIDTH - 2 * PAD);

/** Accuracy as a dot, its 95% interval as a 2px whisker, the qualifying threshold dashed. */
export function accuracyChart(estimate: number | null, low: number | null, high: number | null, threshold: number, label: string): Raw {
  if (estimate === null) return raw("");
  const lo = low ?? estimate;
  const hi = high ?? estimate;
  const tip = `${percent(estimate)}\n95% interval ${percent(lo)} to ${percent(hi)}\n${label}`;
  return html`<svg class="viz acc" width="${ACCURACY_WIDTH}" height="24" viewBox="0 0 ${ACCURACY_WIDTH} 24" role="img" aria-label="${`Accuracy ${percent(estimate)}, 95% interval ${percent(lo)} to ${percent(hi)}`}" tabindex="0" data-tip="${tip}">
<line class="grid" x1="${x(0)}" x2="${x(1)}" y1="12" y2="12"/>
<line class="ref" x1="${x(threshold).toFixed(1)}" x2="${x(threshold).toFixed(1)}" y1="0" y2="24"/>
<line class="whisker" x1="${x(lo).toFixed(1)}" x2="${x(hi).toFixed(1)}" y1="12" y2="12"/>
<circle class="dot" cx="${x(estimate).toFixed(1)}" cy="12" r="4"/>
</svg>`;
}

/** The axis above the accuracy column: 0%, 50%, 100%, and the threshold's name and number. */
export function accuracyAxis(threshold: number): Raw {
  const at = x(threshold).toFixed(1);
  return html`<svg class="viz axis" width="${ACCURACY_WIDTH}" height="30" viewBox="0 0 ${ACCURACY_WIDTH} 30" aria-hidden="true">
<text x="${x(0)}" y="10" text-anchor="start">0%</text>
<text x="${x(0.5)}" y="10" text-anchor="middle">50%</text>
<text x="${x(1)}" y="10" text-anchor="end">100%</text>
<text x="${(x(threshold) - 4).toFixed(1)}" y="26" text-anchor="end">${percent(threshold, 0)} to qualify</text>
<line class="ref" x1="${at}" x2="${at}" y1="16" y2="30"/>
</svg>`;
}

export const COST_WIDTH = 70;

/** Cost per correct answer as a thin bar from a shared baseline, 4px round at the data end. */
export function costChart(value: string | null, max: number, label: string): Raw {
  if (value === null || max <= 0) return raw("");
  const w = Math.max(2, (Number(value) / max) * (COST_WIDTH - 2));
  const r = Math.min(4, w / 2);
  const top = 7;
  const bottom = 17;
  const path = `M0,${top} H${(w - r).toFixed(2)} A${r},${r} 0 0 1 ${w.toFixed(2)},${top + r} V${bottom - r} A${r},${r} 0 0 1 ${(w - r).toFixed(2)},${bottom} H0 Z`;
  return html`<svg class="viz cost" width="${COST_WIDTH}" height="24" viewBox="0 0 ${COST_WIDTH} 24" role="img" aria-label="${`Cost per correct answer ${usd(value)}`}" tabindex="0" data-tip="${`${usd(value)} per correct answer\n${label}`}">
<path class="bar" d="${path}"/>
<line class="baseline" x1="0.5" x2="0.5" y1="3" y2="21"/>
</svg>`;
}
