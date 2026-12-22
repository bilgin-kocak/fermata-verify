/**
 * The real services' adapters (src/adapters/), against synthetic fixtures in each provider's
 * documented shape (fixtures/adapters/). Every company, date and figure here is made up.
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { type AdapterResponse, decimal, monthEnd, monthsBefore, promptFor } from "../src/adapters.ts";
import { ADAPTERS, adapterFor, realServices } from "../src/adapters/index.ts";
import { observations, twelveMonthChange } from "../src/adapters/squeezeos-fred.ts";
import { FAMILIES } from "../src/classify.ts";
import { DEFAULT_MAX_PRICE_USD } from "../src/config.ts";
import { usdToAtomic } from "../src/money.ts";
import { NETWORKS } from "../src/networks.ts";
import { loadProtocol, type Question } from "../src/records.ts";
import { publicQuote, type ServiceQuote } from "../src/reconcile.ts";
import { loadServices, type Service } from "../src/services.ts";

const PROTOCOL = loadProtocol();
const SERVICES = loadServices(new URL("../../config/services.yaml", import.meta.url));

function service(id: string): Service {
  const found = SERVICES.services.find((s) => s.id === id);
  if (!found) throw new Error(`no ${id} in services.yaml`);
  return found;
}

const adapter = (id: string) => adapterFor(PROTOCOL, service(id));

function fixture(id: string, name = "response.json"): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/adapters/${id}/${name}`, import.meta.url), "utf8"));
}

function response(json: unknown, status = 200): AdapterResponse {
  return { status, contentType: "application/json", body: Buffer.from(JSON.stringify(json)) };
}

function question(family: string, unit: string, spec: Record<string, string | number>): Question {
  return { id: `fixture-${family}-${String(spec.metric ?? spec.date ?? "")}`, family, unit, split: "A", question: `A made-up ${family} question?`, spec } as Question;
}

const COMPANY = { cik: 1, ticker: "EXMP", company: "Example Fixture Corp" };
const REVENUE_2022 = question("tenk_revenue", "USD millions", { ...COMPANY, fiscal_year: 2022, period_end: "2022-12-31", metric: "revenue" });
const NET_INCOME_2023 = question("tenk_net_income", "USD millions", { ...COMPANY, fiscal_year: 2023, period_end: "2023-12-31", metric: "net_income" });
const FILED_2022 = question("tenk_filing", "ISO date", { ...COMPANY, fiscal_year: 2022, period_end: "2022-12-31", metric: "filing_date", form: "10-K" });
const ACCESSION_2023 = question("tenk_filing", "accession number", { ...COMPANY, fiscal_year: 2023, period_end: "2023-12-31", metric: "accession", form: "10-K" });
const CPI_2024_06 = question("cpi_12m", "percent", { series: "CUUR0000SA0", fred_series: "CPIAUCNS", date: "2024-06-01", frequency: "monthly", measure: "12-month percent change" });
const MORTGAGE = question("mortgage_30y", "percent", { series: "MORTGAGE30US", date: "2024-05-02", frequency: "weekly" });
const TREASURY = question("treasury_10y", "percent", { series: "DGS10", date: "2024-03-15", frequency: "daily" });
const FED_FUNDS = question("fed_funds", "percent", { series: "FEDFUNDS", date: "2023-06-01", frequency: "monthly" });

function answerLine(text: string): string {
  const lines = text.trim().split("\n");
  return lines[lines.length - 1] as string;
}

describe("the shortlist and its adapters", () => {
  it("has exactly one adapter per shortlisted service, of the class services.yaml gives", () => {
    expect(Object.keys(ADAPTERS).sort()).toEqual(SERVICES.services.map((s) => s.id).sort());
    for (const s of SERVICES.services) expect(adapterFor(PROTOCOL, s).kind).toBe(s.class);
  });

  it("runs each service only on the families services.yaml declares, on its own rail and URL", () => {
    const run = realServices(PROTOCOL, SERVICES);
    expect(run.map((s) => s.id)).toEqual(SERVICES.services.map((s) => s.id));
    for (const s of run) {
      const listed = service(s.id);
      expect(s.families).toEqual(listed.families);
      expect(s.rail).toBe(listed.rail);
      expect(s.endpoint).toBe(listed.url);
    }
    expect(realServices(PROTOCOL, SERVICES, ["c-855c3bfc"]).map((s) => s.id)).toEqual(["c-855c3bfc"]);
    expect(() => realServices(PROTOCOL, SERVICES, ["c-nope"])).toThrow(/not in services.yaml/);
  });

  it("refuses a question a data adapter has no mapping for", () => {
    expect(() => adapter("c-855c3bfc").prepare(CPI_2024_06)).toThrow(/no mapping for family cpi_12m/);
    expect(() => adapter("c-80140fc1").prepare(FILED_2022)).toThrow(/no mapping for family tenk_filing/);
  });

  it("prepares every declared family for every service", () => {
    const byFamily: Record<string, Question> = {
      tenk_revenue: REVENUE_2022,
      tenk_net_income: NET_INCOME_2023,
      tenk_filing: ACCESSION_2023,
      cpi_12m: CPI_2024_06,
      mortgage_30y: MORTGAGE,
      treasury_10y: TREASURY,
      fed_funds: FED_FUNDS,
    };
    expect(Object.keys(byFamily).sort()).toEqual([...FAMILIES].sort());
    for (const s of SERVICES.services) {
      for (const family of s.families) {
        const request = adapterFor(PROTOCOL, s).prepare(byFamily[family] as Question);
        expect(request.method).toBe(s.method);
        expect(request.url.startsWith(s.url.split("{")[0] as string)).toBe(true);
      }
    }
  });
});

describe("answer services", () => {
  for (const [id, field] of [
    ["c-f7fd7f97", "prompt"],
    ["c-f5855c0d", "query"],
    ["c-0a40a7a5", "prompt"],
  ] as const) {
    it(`${id} sends the question and FORMAT instruction as \`${field}\`, and nothing else`, () => {
      const request = adapter(id).prepare(REVENUE_2022);
      expect(request).toMatchObject({ url: service(id).url, method: "POST" });
      expect(request.headers["content-type"]).toBe("application/json");
      expect(JSON.parse(request.body as string)).toEqual({ [field]: promptFor(PROTOCOL, REVENUE_2022) });
    });

    it(`${id} returns the service's own text`, () => {
      const text = adapter(id).extract(response(fixture(id)), REVENUE_2022);
      expect(answerLine(text)).toBe("ANSWER: 1234.5");
      expect(text).toContain("Example Fixture Corp");
    });
  }

  it("unwraps AnyAPI's output envelope and Orthogonal's run envelope for Perplexity", () => {
    const body = fixture("c-f7fd7f97") as Record<string, unknown>;
    const a = adapter("c-f7fd7f97");
    const wrapped = { success: true, priceCents: 1, requestId: "r", billing: {}, data: { output: body, costUsd: 0.0025 } };
    expect(answerLine(a.extract(response({ output: body }), REVENUE_2022))).toBe("ANSWER: 1234.5");
    expect(answerLine(a.extract(response(wrapped), REVENUE_2022))).toBe("ANSWER: 1234.5");
  });

  it("records Perplexity's found: false as a failed reply with its reason", () => {
    expect(() => adapter("c-f7fd7f97").extract(response(fixture("c-f7fd7f97", "not-found.json")), REVENUE_2022)).toThrow(
      "no answer: found is false (not_found)",
    );
  });

  it("keeps Airscale's not-found text (it has no ANSWER line) and fails a soft timeout", () => {
    const a = adapter("c-0a40a7a5");
    expect(a.extract(response(fixture("c-0a40a7a5", "not-found.json")), REVENUE_2022)).toBe("No relevant information found.");
    expect(() => a.extract(response(fixture("c-0a40a7a5", "timeout.json")), REVENUE_2022)).toThrow(/soft timeout/);
  });

  it("fails an answer body without text", () => {
    expect(() => adapter("c-f5855c0d").extract(response({ requestId: "r", citations: [] }), REVENUE_2022)).toThrow("no answer text in the response");
    expect(() => adapter("c-f5855c0d").extract({ status: 200, contentType: "text/html", body: Buffer.from("<html>") }, REVENUE_2022)).toThrow(
      /not JSON/,
    );
  });
});

describe("Financial Datasets income statements (c-80140fc1)", () => {
  const a = adapter("c-80140fc1");

  it("asks for the ticker's 10 latest annual statements in one page", () => {
    expect(a.prepare(REVENUE_2022)).toEqual({
      url: `${service("c-80140fc1").url}?ticker=EXMP&period=annual&limit=10`,
      method: "GET",
      headers: { accept: "application/json" },
    });
  });

  it("reads revenue from the original 10-K for the period, not the amendment, in USD millions", () => {
    const text = a.extract(response(fixture("c-80140fc1")), REVENUE_2022);
    expect(answerLine(text)).toBe("ANSWER: 1234.5");
    expect(text).toContain("form 10-K, accession 0000000001-23-000010");
  });

  it("reads net_income for net income attributable to shareholders", () => {
    expect(answerLine(a.extract(response(fixture("c-80140fc1")), NET_INCOME_2023))).toBe("ANSWER: 210.4");
  });

  it("takes a period end within 7 days when none matches exactly, and abstains beyond that", () => {
    const fy2021 = question("tenk_revenue", "USD millions", { ...COMPANY, fiscal_year: 2021, period_end: "2021-12-31", metric: "revenue" });
    expect(answerLine(a.extract(response(fixture("c-80140fc1")), fy2021))).toBe("ANSWER: 1180");
    const fy2019 = question("tenk_revenue", "USD millions", { ...COMPANY, fiscal_year: 2019, period_end: "2019-12-31", metric: "revenue" });
    const text = a.extract(response(fixture("c-80140fc1")), fy2019);
    expect(answerLine(text)).toBe("ANSWER: unknown");
    expect(text).toContain("none for period end 2019-12-31");
  });

  it("abstains on a statement in another currency or without the figure", () => {
    const body = { income_statements: [{ report_period: "2022-12-31", period: "annual", currency: "EUR", form_type: "10-K", revenue: 5 }] };
    expect(answerLine(a.extract(response(body), REVENUE_2022))).toBe("ANSWER: unknown");
    const missing = { income_statements: [{ report_period: "2022-12-31", period: "annual", form_type: "10-K", revenue: null }] };
    expect(answerLine(a.extract(response(missing), REVENUE_2022))).toBe("ANSWER: unknown");
  });

  it("fails a body without the documented array", () => {
    expect(() => a.extract(response({ error: "no data" }), REVENUE_2022)).toThrow("no income_statements array in the response");
  });
});

describe("Financial Datasets filings (c-61a74007)", () => {
  const a = adapter("c-61a74007");

  it("asks for the ticker's 10 latest 10-Ks in one page", () => {
    expect(a.prepare(ACCESSION_2023).url).toBe(`${service("c-61a74007").url}?ticker=EXMP&filing_type=10-K&limit=10`);
  });

  it("answers the filing date or accession number of the 10-K for the period", () => {
    expect(answerLine(a.extract(response(fixture("c-61a74007")), FILED_2022))).toBe("ANSWER: 2023-02-22");
    expect(answerLine(a.extract(response(fixture("c-61a74007")), ACCESSION_2023))).toBe("ANSWER: 0000000001-24-000012");
  });

  it("takes the earliest filed when two 10-Ks report the same period", () => {
    const body = {
      filings: [
        { accession_number: "0000000001-23-000050", filing_type: "10-K", report_date: "2022-12-31", filing_date: "2023-05-01" },
        { accession_number: "0000000001-23-000010", filing_type: "10-K", report_date: "2022-12-31", filing_date: "2023-02-22" },
      ],
    };
    expect(answerLine(a.extract(response(body), FILED_2022))).toBe("ANSWER: 2023-02-22");
  });
});

describe("Financial Datasets CPI (c-8ed1ecc8)", () => {
  const a = adapter("c-8ed1ecc8");

  it("asks for cpi_all_nsa for the asked month only", () => {
    expect(a.prepare(CPI_2024_06).url).toBe(`${service("c-8ed1ecc8").url}?series=cpi_all_nsa&start_date=2024-06-01&end_date=2024-06-01`);
  });

  it("answers the month's change_12m_pct", () => {
    expect(answerLine(a.extract(response(fixture("c-8ed1ecc8")), CPI_2024_06))).toBe("ANSWER: 3.4");
  });

  it("abstains when the month is missing", () => {
    expect(answerLine(a.extract(response({ inflation: [] }), CPI_2024_06))).toBe("ANSWER: unknown");
  });
});

describe("Financial Datasets yield curve (c-855c3bfc)", () => {
  const a = adapter("c-855c3bfc");

  it("asks for the asked day only and answers its 10_year yield", () => {
    expect(a.prepare(TREASURY).url).toBe(`${service("c-855c3bfc").url}?start_date=2024-03-15&end_date=2024-03-15`);
    expect(answerLine(a.extract(response(fixture("c-855c3bfc")), TREASURY))).toBe("ANSWER: 3.21");
  });

  it("does not answer from another day", () => {
    const other = question("treasury_10y", "percent", { series: "DGS10", date: "2024-03-14", frequency: "daily" });
    const text = a.extract(response(fixture("c-855c3bfc")), other);
    expect(answerLine(text)).toBe("ANSWER: unknown");
    expect(text).toContain("dates: 2024-03-15");
  });
});

describe("Financial Datasets interest rates (c-f07da905)", () => {
  const a = adapter("c-f07da905");

  it("asks for the Fed's rates over the asked month", () => {
    expect(a.prepare(FED_FUNDS).url).toBe(`${service("c-f07da905").url}?bank=FED&start_date=2023-06-01&end_date=2023-06-30`);
  });

  it("answers the mean midpoint over the month's rows it returned, and says so", () => {
    const text = a.extract(response(fixture("c-f07da905")), FED_FUNDS);
    expect(answerLine(text)).toBe("ANSWER: 2.575");
    expect(text).toContain("target-range midpoint");
    expect(text).toContain("mean of 10 daily rows 2023-06-21 to 2023-06-30");
  });

  it("ignores rows outside the month and abstains with none", () => {
    const body = { interest_rates: [{ bank: "FED", rate: 9, date: "2023-07-01" }] };
    expect(answerLine(a.extract(response(body), FED_FUNDS))).toBe("ANSWER: unknown");
  });
});

describe("SqueezeOS FRED series (c-03cdf0a3)", () => {
  const a = adapter("c-03cdf0a3");

  it("puts the question's FRED series id in the path", () => {
    const base = service("c-03cdf0a3").url;
    expect(a.prepare(CPI_2024_06).url).toBe(base.replace("{series_id}", "CPIAUCNS"));
    expect(a.prepare(MORTGAGE).url).toBe(base.replace("{series_id}", "MORTGAGE30US"));
    expect(a.prepare(TREASURY).url).toBe(base.replace("{series_id}", "DGS10"));
    expect(a.prepare(FED_FUNDS).url).toBe(base.replace("{series_id}", "FEDFUNDS"));
  });

  it("computes CPI's 12-month change from the index, rounded as BLS does", () => {
    const text = a.extract(response(fixture("c-03cdf0a3")), CPI_2024_06);
    expect(answerLine(text)).toBe("ANSWER: 3.4");
    expect(text).toContain("index 210.000 for 2024-06-01, 203.000 for 2023-06-01");
  });

  it("answers a level series from an observation on the asked date", () => {
    const body = { observations: [{ date: "2024-03-15", value: "3.21" }, { date: "2024-03-14", value: "3.19" }] };
    expect(answerLine(a.extract(response(body), TREASURY))).toBe("ANSWER: 3.21");
  });

  it("abstains when the body holds only the latest observation", () => {
    const text = a.extract(response(fixture("c-03cdf0a3", "latest-only.json")), TREASURY);
    expect(answerLine(text)).toBe("ANSWER: unknown");
    expect(text).toContain("no observation for 2024-03-15 (1 observations, 2026-12-18 to 2026-12-18)");
  });

  it("finds observations anywhere in the body and skips FRED's missing values", () => {
    const seen = observations({ a: { b: [{ date: "2024-01-01", value: "." }, { date: "2024-02-01", value: 1.5 }] }, latest: { date: "2024-03-01", value: "2" } });
    expect([...seen]).toEqual([
      ["2024-02-01", "1.5"],
      ["2024-03-01", "2"],
    ]);
  });
});

describe("helpers", () => {
  it("rounds the 12-month change half away from zero, exactly", () => {
    expect(twelveMonthChange("210.000", "203.000")).toBe("3.4");
    expect(twelveMonthChange("100.25", "100")).toBe("0.3"); // 0.25 → 0.3
    expect(twelveMonthChange("99.75", "100")).toBe("-0.3"); // −0.25 → −0.3
    expect(twelveMonthChange("100.04", "100")).toBe("0.0");
    expect(twelveMonthChange("99.96", "100")).toBe("0.0");
    expect(twelveMonthChange("251.712", "247.867")).toBe("1.6");
  });

  it("does month arithmetic and decimal text", () => {
    expect(monthEnd("2024-02-01")).toBe("2024-02-29");
    expect(monthEnd("2023-12-01")).toBe("2023-12-31");
    expect(monthsBefore("2024-01-01", 12)).toBe("2023-01-01");
    expect(monthsBefore("2024-03-01", 3)).toBe("2023-12-01");
    expect(decimal(1234.5, 6)).toBe("1234.5");
    expect(decimal(1e-7, 6)).toBe("0");
    expect(decimal(2.575, 4)).toBe("2.575");
  });
});


describe("the public dry-run summary", () => {
  it("drops the challenge, whose resource URL echoes the question, and keeps the quote", () => {
    const quote: ServiceQuote = {
      service_id: "c-80140fc1",
      endpoint: service("c-80140fc1").url,
      rail: "gateway",
      calls: 48,
      listed_usd: "0.025",
      quoted_usd: "0.025000",
      estimate_usd: "1.200000",
      over_per_call_cap: false,
      error: null,
      requirement: { scheme: "exact", network: "eip155:5042", amount: "25000", resource: `${service("c-80140fc1").url}?ticker=EXMP` },
      challenge: {
        resource: { url: `${service("c-80140fc1").url}?ticker=EXMP&period=annual&limit=10` },
        accepts: [{ network: "eip155:8453" }, { network: "eip155:5042" }],
      },
    };
    const summary = publicQuote(quote);
    expect(summary).not.toHaveProperty("challenge");
    expect(summary.resource_url).toBe(service("c-80140fc1").url);
    expect(summary.networks_offered).toEqual(["eip155:5042", "eip155:8453"]);
    expect(JSON.stringify(summary)).not.toContain("EXMP");
    expect(summary.requirement).toEqual({ scheme: "exact", network: "eip155:5042", amount: "25000" });
  });
});

describe("the recorded 402 challenges (mainnet dry run)", () => {
  const recorded = JSON.parse(readFileSync(new URL("../fixtures/adapters/challenges.json", import.meta.url), "utf8")) as {
    services: Record<string, { endpoint: string; rail: string; quoted_usd: string; resource_url: string | null; requirement: Record<string, unknown> }>;
  };

  it("has one for every shortlisted service, on its endpoint, in USDC on Arc mainnet, within the per-call cap", () => {
    expect(Object.keys(recorded.services).sort()).toEqual(SERVICES.services.map((s) => s.id).sort());
    for (const s of SERVICES.services) {
      const r = recorded.services[s.id];
      expect(r?.endpoint).toBe(s.url);
      expect(r?.requirement.network).toBe(SERVICES.network);
      expect(r?.requirement.asset).toBe(NETWORKS.arc.usdc);
      expect(usdToAtomic(r?.quoted_usd as string)).toBeLessThanOrEqual(usdToAtomic(DEFAULT_MAX_PRICE_USD));
      expect(usdToAtomic(r?.quoted_usd as string)).toBe(s.listedPriceAtomic);
    }
  });

  it("matches the rail services.yaml gives: Gateway batching through the mainnet GatewayWallet, or a plain USDC transfer", () => {
    for (const s of SERVICES.services) {
      const extra = recorded.services[s.id]?.requirement.extra as Record<string, string>;
      expect(recorded.services[s.id]?.requirement.scheme).toBe("exact");
      if (s.rail === "gateway") {
        expect(extra.name).toBe("GatewayWalletBatched");
        expect(extra.verifyingContract?.toLowerCase()).toBe(NETWORKS.arc.gatewayWallet.toLowerCase());
      } else {
        expect(extra.name).toBe("USDC");
      }
    }
  });
});

