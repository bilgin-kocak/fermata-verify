/**
 * c-855c3bfc: Financial Datasets Treasury yield curve, sold through Orthogonal. Declared family:
 * treasury_10y.
 *
 * Request (Orthogonal's catalog entry and Financial Datasets' docs): GET with `start_date` and
 * `end_date` both set to the asked day (both inclusive).
 *
 * Response: `{yield_curve: [...], next_page_url}`, one row per business day with `date` and the
 * par yields in percent by tenor (`1_month` … `10_year` … `30_year`), from the Treasury's daily
 * par yield curve, which is also the source of FRED's DGS10. The answer is the asked day's
 * `10_year`.
 */

import { type Adapter, arrayField, dataReply, numberText, readJson } from "../adapters.ts";
import type { Service } from "../services.ts";
import { getRequest, requireFamily, specText } from "./data.ts";

const FAMILIES = ["treasury_10y"];

export function fdYieldCurve(service: Service): Adapter {
  return {
    kind: "data",
    prepare: (question) => {
      requireFamily(service, question, FAMILIES);
      const day = specText(question, "date");
      return getRequest(service, [
        ["start_date", day],
        ["end_date", day],
      ]);
    },
    extract: (response, question) => {
      const day = specText(question, "date");
      const rows = arrayField(readJson(response), "yield_curve");
      const row = rows.find((r) => r.date === day);
      if (!row) {
        const dates = rows.map((r) => String(r.date)).join(", ") || "none";
        return dataReply(`Financial Datasets returned ${rows.length} yield-curve rows, none for ${day} (dates: ${dates}).`, null);
      }
      return dataReply(`Financial Datasets yield curve for ${day}: 10_year ${String(row["10_year"])}.`, numberText(row["10_year"]));
    },
  };
}
