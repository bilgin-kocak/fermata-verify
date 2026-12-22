/**
 * c-61a74007: Financial Datasets SEC filings, sold through Orthogonal. Declared family:
 * tenk_filing (filing date or accession number of a 10-K).
 *
 * Request (Orthogonal's catalog entry and Financial Datasets' docs): GET with `ticker`,
 * `filing_type=10-K` and `limit=10`, the 10 latest 10-Ks in one page (amendments are a separate
 * type, 10-K/A, and are not asked for). No later page is fetched: one call per question.
 *
 * Response: `{filings: [...], next_page_url}`, each with `accession_number`, `filing_type`,
 * `report_date` (the period end), `filing_date`, `ticker` and `url`.
 *
 * Selection: the 10-K whose `report_date` is the question's period end, or if there is none, one
 * within 7 days (52/53-week fiscal years); among several, the earliest filed, as the key is the
 * first 10-K for the period. The answer is its `filing_date` or its `accession_number`.
 */

import { type Adapter, arrayField, dataReply, readJson, rowsForPeriod } from "../adapters.ts";
import type { Service } from "../services.ts";
import { getRequest, requireFamily, specText } from "./data.ts";
import { preferOriginal } from "./fd-income-statements.ts";

const FAMILIES = ["tenk_filing"];
const FIELD: Record<string, string> = { filing_date: "filing_date", accession: "accession_number" };

export function fdFilings(service: Service): Adapter {
  return {
    kind: "data",
    prepare: (question) => {
      requireFamily(service, question, FAMILIES);
      return getRequest(service, [
        ["ticker", specText(question, "ticker")],
        ["filing_type", "10-K"],
        ["limit", "10"],
      ]);
    },
    extract: (response, question) => {
      const metric = specText(question, "metric");
      const field = FIELD[metric];
      if (!field) throw new Error(`${service.id}: no field for metric ${metric}`);
      const periodEnd = specText(question, "period_end");
      const rows = arrayField(readJson(response), "filings").filter((r) => r.filing_type === undefined || String(r.filing_type).toUpperCase().startsWith("10-K"));
      const row = preferOriginal(rowsForPeriod(rows, "report_date", periodEnd), "filing_type", "filing_date")[0];
      if (!row) {
        const dates = rows.map((r) => String(r.report_date)).join(", ") || "none";
        return dataReply(`Financial Datasets returned ${rows.length} 10-K filings, none for period end ${periodEnd} (report dates: ${dates}).`, null);
      }
      const value = row[field];
      const where = `Financial Datasets filing ${String(row.filing_type ?? "?")} for ${String(row.report_date)}, filed ${String(row.filing_date ?? "?")}, accession ${String(row.accession_number ?? "?")}`;
      if (typeof value !== "string" || value.trim() === "") return dataReply(`${where}: no ${field}.`, null);
      return dataReply(`${where}.`, value);
    },
  };
}
