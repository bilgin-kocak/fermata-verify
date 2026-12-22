/**
 * c-8ed1ecc8: Financial Datasets US CPI, sold through Orthogonal. Declared family: cpi_12m.
 *
 * Request (Orthogonal's catalog entry and Financial Datasets' docs): GET with `series`, and
 * `start_date` and `end_date` both set to the asked month (YYYY-MM-01; both are inclusive and
 * months are dated on the 1st). The questions ask for BLS series CUUR0000SA0, CPI-U all items,
 * not seasonally adjusted, which is Financial Datasets' `cpi_all_nsa`.
 *
 * Response: `{inflation: [...], next_page_url}`, each row with `series`, `date`, `value` (the
 * index), `change_1m_pct` and `change_12m_pct`. The docs say `change_12m_pct` is rounded to one
 * decimal and, for cpi_all_nsa, is the headline inflation rate: the question's quantity, in its
 * unit. The answer is the asked month's `change_12m_pct`.
 */

import { type Adapter, arrayField, dataReply, numberText, readJson } from "../adapters.ts";
import type { Service } from "../services.ts";
import { getRequest, requireFamily, specText } from "./data.ts";

const FAMILIES = ["cpi_12m"];
/** BLS series id in the question → Financial Datasets series id. */
export const FD_CPI_SERIES: Readonly<Record<string, string>> = { CUUR0000SA0: "cpi_all_nsa", CUSR0000SA0: "cpi_all_sa" };

function fdSeries(question: Parameters<Adapter["prepare"]>[0]): string {
  const series = specText(question, "series");
  const fd = FD_CPI_SERIES[series];
  if (!fd) throw new Error(`no Financial Datasets series for ${series}`);
  return fd;
}

export function fdInflation(service: Service): Adapter {
  return {
    kind: "data",
    prepare: (question) => {
      requireFamily(service, question, FAMILIES);
      const month = specText(question, "date");
      return getRequest(service, [
        ["series", fdSeries(question)],
        ["start_date", month],
        ["end_date", month],
      ]);
    },
    extract: (response, question) => {
      const month = specText(question, "date");
      const series = fdSeries(question);
      const rows = arrayField(readJson(response), "inflation");
      const row = rows.find((r) => r.date === month && (r.series === undefined || r.series === series));
      if (!row) {
        const dates = rows.map((r) => String(r.date)).join(", ") || "none";
        return dataReply(`Financial Datasets returned ${rows.length} ${series} rows, none for ${month} (dates: ${dates}).`, null);
      }
      const change = numberText(row.change_12m_pct);
      return dataReply(`Financial Datasets ${series} for ${month}: change_12m_pct ${String(row.change_12m_pct)}, index ${String(row.value)}.`, change);
    },
  };
}
