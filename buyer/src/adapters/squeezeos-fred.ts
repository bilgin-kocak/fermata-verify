/**
 * c-03cdf0a3: FRED series, sold by SqueezeOS on the vanilla x402 rail. Declared families:
 * cpi_12m, mortgage_30y, treasury_10y, fed_funds.
 *
 * Request (SqueezeOS's OpenAPI, GET /api/fred/series/{series_id}): the FRED series id in the path,
 * the only parameter documented. The ids are the questions' own: CPIAUCNS (CPI-U, NSA) for
 * cpi_12m, MORTGAGE30US, DGS10 and FEDFUNDS.
 *
 * Response: the OpenAPI describes it as "the latest official Federal Reserve economic-series
 * value and metadata", and the 402 challenge's bazaar extension gives the output example
 * `{date, info: {frequency, title, units}, product, series_id, source, status: "ready", value}`:
 * one observation, the latest. The adapter reads FRED's observation shape wherever it appears in
 * the body (objects with a `date`, YYYY-MM-DD, and a `value`, a number or FRED's numeric text,
 * "." for missing), so a body with more history would be read too. It answers only from an
 * observation dated on the asked period; for cpi_12m it computes the 12-month change from the
 * index for the asked month and the same month a year earlier, rounded half up to one decimal as
 * BLS publishes it. A body without the asked period, as the latest-only example will be for every
 * past date, gives `ANSWER: unknown`, and the reply says which dates it held.
 */

import { type Adapter, dataReply, isObject, monthsBefore, readJson } from "../adapters.ts";
import type { Question } from "../records.ts";
import type { Service } from "../services.ts";
import { requireFamily, specText } from "./data.ts";

const FAMILIES = ["cpi_12m", "mortgage_30y", "treasury_10y", "fed_funds"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUMBER = /^-?\d+(\.\d+)?$/;

export function fredSeriesId(question: Question): string {
  return question.family === "cpi_12m" ? specText(question, "fred_series") : specText(question, "series");
}

/** Every FRED-style observation in a JSON value: date → value text, first one seen wins. */
export function observations(json: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (node: unknown, depth: number): void => {
    if (depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (!isObject(node)) return;
    const { date, value } = node;
    const text = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim() : null;
    if (typeof date === "string" && DATE.test(date) && text !== null && NUMBER.test(text) && !out.has(date)) out.set(date, text);
    for (const child of Object.values(node)) walk(child, depth + 1);
  };
  walk(json, 0);
  return out;
}

/** A non-negative decimal text as an integer and its number of decimals. */
function parseDecimal(text: string): { readonly digits: bigint; readonly scale: number } {
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`not a non-negative decimal: ${text}`);
  const [whole, frac = ""] = text.split(".");
  return { digits: BigInt(`${whole}${frac}`), scale: frac.length };
}

/**
 * 100 × (now / then − 1), rounded to one decimal with ties away from zero, in exact decimal
 * arithmetic: the rule the keys were built with (Python's ROUND_HALF_UP, bench/build.py).
 */
export function twelveMonthChange(now: string, then: string): string {
  const x = parseDecimal(now);
  const y = parseDecimal(then);
  const scale = Math.max(x.scale, y.scale);
  const a = x.digits * 10n ** BigInt(scale - x.scale);
  const b = y.digits * 10n ** BigInt(scale - y.scale);
  if (b === 0n) throw new Error(`index ${then} is zero`);
  // Tenths of a percent: |a − b| × 1000 / b, rounded half up on the magnitude.
  const diff = a - b;
  const magnitude = diff < 0n ? -diff : diff;
  const tenths = (2n * magnitude * 1000n + b) / (2n * b);
  const sign = diff < 0n && tenths > 0n ? "-" : "";
  return `${sign}${tenths / 10n}.${tenths % 10n}`;
}

export function squeezeosFred(service: Service): Adapter {
  return {
    kind: "data",
    prepare: (question) => {
      requireFamily(service, question, FAMILIES);
      if (!service.url.includes("{series_id}")) throw new Error(`${service.id}: the URL has no {series_id}`);
      const url = service.url.replace("{series_id}", encodeURIComponent(fredSeriesId(question)));
      return { url, method: "GET", headers: { accept: "application/json" } };
    },
    extract: (response, question) => {
      const id = fredSeriesId(question);
      const period = specText(question, "date");
      const seen = observations(readJson(response));
      const held = [...seen.keys()].sort();
      const span = held.length === 0 ? "no observations" : `${held.length} observations, ${held[0]} to ${held[held.length - 1]}`;
      const value = seen.get(period);
      if (question.family === "cpi_12m") {
        const prior = monthsBefore(period, 12);
        const then = seen.get(prior);
        if (value === undefined || then === undefined) {
          return dataReply(`SqueezeOS ${id}: no index for both ${period} and ${prior} (${span}).`, null);
        }
        return dataReply(`SqueezeOS ${id}: index ${value} for ${period}, ${then} for ${prior}.`, twelveMonthChange(value, then));
      }
      if (value === undefined) return dataReply(`SqueezeOS ${id}: no observation for ${period} (${span}).`, null);
      return dataReply(`SqueezeOS ${id} for ${period}: ${value}.`, value);
    },
  };
}
