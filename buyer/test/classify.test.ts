import { describe, expect, it } from "vitest";

import { FAMILIES, classify } from "../src/classify.ts";
import { listing } from "./fixtures.ts";

/** Descriptions below are paraphrased from real Arc mainnet listings. */
describe("classify", () => {
  it("calls question-answering endpoints answer, covering every family", () => {
    const cases = [
      listing("https://a.example/v1/answer", "Get a direct, cited answer to a question.", undefined, { method: "POST" }),
      listing("https://a.example/run/perplexity.search", "Ask Perplexity a web-grounded question and receive an answer"),
      listing("https://a.example/v1/chat/completions", "Chat completions with many AI models"),
      listing("https://a.example/v1/oracle", "Answer a yes-or-no question with an LLM"),
      listing("https://a.example/v1/ask", "Oracle endpoint", undefined, {
        method: "POST",
        input: { body: { type: "object", required: ["question"] } },
      }),
    ];
    for (const item of cases) {
      const result = classify(item);
      expect(result, item.resource).toMatchObject({ serviceClass: "answer", relevant: true });
      expect(result.families).toEqual(FAMILIES);
    }
  });

  it("does not take scraped Q&A posts or media generators for answers", () => {
    expect(classify(listing("https://a.example/stackoverflow/answers", "Read answers to a Stack Overflow question")).serviceClass).not.toBe("answer");
    const image = listing("https://a.example/v1/images/generations", "Image generation", undefined, {
      method: "POST",
      input: { body: { required: ["prompt"] } },
    });
    expect(classify(image)).toMatchObject({ serviceClass: "data", relevant: false });
  });

  it("does not take job-control endpoints for answers", () => {
    const cancel = listing("https://a.example/v1/research-run/{id}/cancel", "Cancel a running research task", undefined, { method: "POST" });
    expect(classify(cancel).serviceClass).not.toBe("answer");
    expect(classify(listing("https://a.example/v1/models", "List of ChatGPT models for LLM Responses")).serviceClass).not.toBe("answer");
  });

  it("maps structured endpoints to the families they plausibly cover", () => {
    const cases: Array<[string, string, string[]]> = [
      ["https://a.example/financials/income-statements", "Get income statements for a ticker", ["tenk_revenue", "tenk_net_income"]],
      ["https://a.example/filings", "Get SEC filings for a company", ["tenk_filing"]],
      ["https://a.example/macro/inflation", "Monthly US Consumer Price Index history", ["cpi_12m"]],
      ["https://a.example/macro/yield-curve", "The daily US Treasury par yield curve since 1990", ["treasury_10y"]],
      ["https://a.example/macro/interest-rates", "Historical interest rates for all major central banks", ["fed_funds"]],
      ["https://a.example/fred/series/{series_id}", "Get the latest value of a FRED economic series", ["cpi_12m", "mortgage_30y", "treasury_10y", "fed_funds"]],
    ];
    for (const [resource, description, families] of cases) {
      expect(classify(listing(resource, description)), resource).toMatchObject({ serviceClass: "data", families, relevant: true });
    }
  });

  it("ignores family words that appear only in the input schema", () => {
    const item = listing("https://a.example/v1/attest", "Create a signed receipt for an agent decision", undefined, {
      input: { body: { properties: { signer: { description: "Omit to have our treasury sign for you" } } } },
    });
    expect(classify(item)).toMatchObject({ families: [], relevant: false });
  });

  it("does not take a crypto treasury for Treasury yields", () => {
    expect(classify(listing("https://a.example/x", "Corporate crypto treasury holdings")).families).toEqual([]);
    expect(classify(listing("https://a.example/x", "Interest rate environment (Fed, Treasury curve, real rates)")).families).toEqual([
      "treasury_10y",
      "fed_funds",
    ]);
  });

  it("calls document and search endpoints search-only and leaves them out", () => {
    const result = classify(listing("https://a.example/serper/search", "Google Search - returns organic results"));
    expect(result).toMatchObject({ serviceClass: "search-only", relevant: false });
  });

  it("keeps a search-worded endpoint that serves a family, and says so", () => {
    const result = classify(
      listing("https://a.example/financials/search/line-items", "Search for specific financial metrics across income statements"),
    );
    expect(result).toMatchObject({ serviceClass: "data", relevant: true });
    expect(result.reason).toContain('also mentions "search"');
  });
});
