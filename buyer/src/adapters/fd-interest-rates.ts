/**
 * c-f07da905: Financial Datasets central-bank interest rates, sold through Orthogonal. Declared
 * family: fed_funds.
 *
 * Request (Orthogonal's catalog entry and Financial Datasets' docs): GET with `bank=FED`, and
 * `start_date` and `end_date` set to the first and last day of the asked month.
 *
 * Response: `{interest_rates: [...], next_page_url}`, daily rows with `bank`, `name`, `rate` and
 * `date`, newest first, 10 rows a page. One paid call therefore returns at most 10 days of the
 * month; no later page is fetched (one call per question).
 *
 * The docs say that for the Fed `rate` is the midpoint of the target range. The questions ask for
 * the monthly average effective federal funds rate (FRED FEDFUNDS), a different quantity that has
 * sat a few basis points from the midpoint, against a tolerance of 0.005 points. The adapter
 * answers with what the service serves, the mean `rate` over the month's rows it returned, so a
 * wrong verdict here reflects that mismatch (PORTING_NOTES.md, M5) as much as the data.
 */

import { type Adapter, arrayField, dataReply, decimal, monthEnd, readJson } from "../adapters.ts";
import type { Service } from "../services.ts";
import { getRequest, requireFamily, specText } from "./data.ts";

const FAMILIES = ["fed_funds"];

export function fdInterestRates(service: Service): Adapter {
  return {
    kind: "data",
    prepare: (question) => {
      requireFamily(service, question, FAMILIES);
      const month = specText(question, "date");
      return getRequest(service, [
        ["bank", "FED"],
        ["start_date", month],
        ["end_date", monthEnd(month)],
      ]);
    },
    extract: (response, question) => {
      const month = specText(question, "date");
      const prefix = month.slice(0, 7);
      const rows = arrayField(readJson(response), "interest_rates").filter(
        (r) => (r.bank === undefined || r.bank === "FED") && typeof r.date === "string" && r.date.startsWith(prefix),
      );
      const rates = rows.map((r) => (typeof r.rate === "number" ? r.rate : Number.NaN)).filter(Number.isFinite);
      if (rates.length === 0) return dataReply(`Financial Datasets returned no FED rates dated in ${prefix}.`, null);
      const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
      const dates = rows.map((r) => String(r.date)).sort();
      return dataReply(
        `Financial Datasets FED rate (target-range midpoint), mean of ${rates.length} daily rows ${dates[0]} to ${dates[dates.length - 1]}.`,
        decimal(mean, 4),
      );
    },
  };
}
