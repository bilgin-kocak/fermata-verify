/**
 * c-80140fc1: Financial Datasets income statements, sold through Orthogonal. Declared families:
 * tenk_revenue, tenk_net_income.
 *
 * Request (Orthogonal's catalog entry and Financial Datasets' docs): GET with `ticker`,
 * `period=annual` and `limit=10`. `limit` is the total across pages and a page holds 10 records,
 * so one paid call returns the 10 latest annual statements, which reach back to fiscal 2017 or so
 * and cover every fiscal year in the question set (2019 on). No later page is fetched: the
 * protocol allows one call per question. The ticker is the question's, from SEC's ticker list.
 *
 * Response: `{income_statements: [...], next_page_url}`. Each statement has `report_period`
 * (the period end), `period`, `currency`, `form_type` (`10-K`, or `10-K/A` for an amendment),
 * `accession_number`, `revenue`, `net_income` and other lines, in whole currency units.
 *
 * Selection: the annual statement whose `report_period` is the question's period end, or if
 * there is none, one within 7 days (52/53-week fiscal years). An original 10-K is preferred to an
 * amendment, the earliest filed first, as the key comes from the first 10-K for the period.
 *
 * Fields: `revenue`; for net income, `net_income`. The questions ask for net income attributable
 * to the company's shareholders, the key is SEC's NetIncomeLoss (attributable to the parent), and
 * Financial Datasets reports the consolidated total, including non-controlling interests,
 * separately as `consolidated_income`. `net_income_common_stock` (after preferred dividends) is
 * not used. Values are converted to USD millions. A statement in another currency, or without the
 * field, gives `ANSWER: unknown`.
 */

import { type Adapter, arrayField, dataReply, dollarsToMillions, readJson, rowsForPeriod } from "../adapters.ts";
import type { Service } from "../services.ts";
import { getRequest, requireFamily, specText } from "./data.ts";

const FAMILIES = ["tenk_revenue", "tenk_net_income"];
const FIELD: Record<string, string> = { tenk_revenue: "revenue", tenk_net_income: "net_income" };
const NAME = "Financial Datasets";

type Row = Record<string, unknown>;

/** Original 10-Ks first, then amendments; earliest filed first within each. */
export function preferOriginal(rows: readonly Row[], formKey: string, filedKey: string): Row[] {
  const isAmendment = (r: Row) => String(r[formKey] ?? "").toUpperCase().endsWith("/A");
  const filed = (r: Row) => String(r[filedKey] ?? "");
  return [...rows].sort((a, b) => Number(isAmendment(a)) - Number(isAmendment(b)) || filed(a).localeCompare(filed(b)));
}

export function fdIncomeStatements(service: Service): Adapter {
  return {
    kind: "data",
    prepare: (question) => {
      requireFamily(service, question, FAMILIES);
      return getRequest(service, [
        ["ticker", specText(question, "ticker")],
        ["period", "annual"],
        ["limit", "10"],
      ]);
    },
    extract: (response, question) => {
      const field = FIELD[question.family];
      if (!field) throw new Error(`${service.id}: no field for family ${question.family}`);
      const periodEnd = specText(question, "period_end");
      const rows = arrayField(readJson(response), "income_statements").filter((r) => r.period === undefined || r.period === "annual");
      const matches = preferOriginal(rowsForPeriod(rows, "report_period", periodEnd), "form_type", "filing_date");
      const row = matches[0];
      if (!row) {
        const periods = rows.map((r) => String(r.report_period)).join(", ") || "none";
        return dataReply(`${NAME} returned ${rows.length} annual income statements, none for period end ${periodEnd} (periods: ${periods}).`, null);
      }
      const where = `${NAME} income statement for ${String(row.report_period)}, form ${String(row.form_type ?? "?")}, accession ${String(row.accession_number ?? "?")}`;
      const currency = typeof row.currency === "string" ? row.currency.toUpperCase() : "USD";
      if (currency !== "USD") return dataReply(`${where}: reported in ${currency}, not USD.`, null);
      const value = row[field];
      if (typeof value !== "number" || !Number.isFinite(value)) return dataReply(`${where}: no ${field} figure.`, null);
      return dataReply(`${where}: ${field} ${value} USD.`, dollarsToMillions(value));
    },
  };
}
