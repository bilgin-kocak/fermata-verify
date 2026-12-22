import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { scores } from "../../api/src/core.ts";
import { loadPublication, SAMPLE_ROOT } from "../../api/src/publication.ts";
import { build, DOCS, renderDoc } from "../src/build.ts";
import { accuracyChart, costChart, html, percent, raw, usd } from "../src/html.ts";

const pub = loadPublication(SAMPLE_ROOT);
const FAMILIES = ["tenk_revenue", "tenk_net_income", "tenk_filing", "treasury_10y", "fed_funds"];
let out: string;
let written: string[];
const page = (path: string): string => readFileSync(join(out, path), "utf8");

beforeAll(() => {
  out = join(mkdtempSync(join(tmpdir(), "fermata-site-")), "dist");
  written = build(SAMPLE_ROOT, out);
});

/** A copy of the sample publication, changed by `edit`, to build from. */
function sampleCopy(edit: (root: string) => void): string {
  const root = join(mkdtempSync(join(tmpdir(), "fermata-pub-")), "root");
  cpSync(SAMPLE_ROOT, root, { recursive: true });
  edit(root);
  return root;
}

describe("the site built from the sample", () => {
  it("has a page per family, per run, and for the method, protocol, limitations, disputes and anchor", () => {
    expect(written.sort()).toEqual(
      ["index.html", ...DOCS.map((d) => d.page), ...FAMILIES.map((f) => `families/${f}.html`), "runs/testnet-m4-2.html"].sort(),
    );
    expect(existsSync(join(out, "data/index.json"))).toBe(true);
    expect(existsSync(join(out, "data/notary.json"))).toBe(true);
    expect(existsSync(join(out, "data/testnet-m4-2/run.json"))).toBe(true);
  });

  it("shows the run date on every score", () => {
    for (const family of FAMILIES) {
      const body = page(`families/${family}.html`);
      const rows = body.slice(body.indexOf("<tbody>"), body.indexOf("</tbody>")).split("<tr").slice(1);
      expect(rows).toHaveLength(scores(pub, { family }).scores.length);
      for (const row of rows) expect(row).toContain('<time datetime="2026-12-22">2026-12-22</time>');
      expect(body).toContain("Scored <time");
    }
  });

  it("links the anchor transaction and every settlement transaction on the explorer", () => {
    const anchor = pub.index.runs[0]?.anchor.explorer as string;
    expect(anchor).toMatch(/^https:\/\/explorer\.testnet\.arc\.io\/tx\/0x[0-9a-f]{64}$/);
    for (const family of FAMILIES) {
      const body = page(`families/${family}.html`);
      expect(body).toContain(`href="${anchor}"`);
      for (const s of scores(pub, { family }).scores) {
        expect(s.settlement_txs.length).toBeGreaterThan(0);
        for (const t of s.settlement_txs) expect(body).toContain(`href="https://explorer.testnet.arc.io/tx/${t.tx}"`);
      }
    }
  });

  it("shows the interval and cost per correct answer of every service, and names the pick in text", () => {
    const body = page("families/tenk_revenue.html");
    for (const s of scores(pub, { family: "tenk_revenue" }).scores) {
      expect(body).toContain(`[${percent(s.accuracy_interval?.low)}, ${percent(s.accuracy_interval?.high)}]`);
      if (s.cost_per_correct_usd) expect(body).toContain(usd(s.cost_per_correct_usd));
    }
    expect(body).toMatch(/<span class="badge">Pick<\/span>/);
    expect(body).toContain("Confirmation on split B: pending");
  });

  it("says it is sample data on every page", () => {
    for (const path of written) expect(page(path), path).toContain("<strong>Sample data.</strong>");
  });

  it("has no broken local link", () => {
    for (const path of written) {
      for (const [, href] of page(path).matchAll(/(?:href|src)="([^"]+)"/g)) {
        if (/^(https?:|#)/.test(href as string)) continue;
        const target = resolve(dirname(join(out, path)), (href as string).split("#")[0] as string);
        expect(existsSync(target), `${path} -> ${href}`).toBe(true);
      }
    }
  });

  it("renders the docs with their links pointed at pages, and no link into the private repository", () => {
    const disputes = page("disputes.html");
    expect(disputes).toContain('<a href="limitations.html">LIMITATIONS.md</a>');
    expect(disputes).toContain('<a href="data/notary.json">');
    expect(disputes).toContain("How to dispute");
    const method = page("method.html");
    expect(method).toContain('<a href="protocol.html">PROTOCOL.md</a>');
    expect(method).toContain('<a href="data/testnet-m4-2/protocol.json">');
    for (const path of written) expect(page(path), path).not.toMatch(/href="(?![^"]*data\/)[^"]*\.md(#[^"]*)?"/);
  });

  it("serves the protocol the run was frozen with", () => {
    expect(page("protocol.html")).toContain(renderDoc(readFileSync(join(SAMPLE_ROOT, "testnet-m4-2/protocol.md"), "utf8"), {}).slice(0, 60));
  });
});

describe("building", () => {
  it("escapes published strings", () => {
    const root = sampleCopy((r) => {
      const path = join(r, "testnet-m4-2/services.json");
      const services = JSON.parse(readFileSync(path, "utf8"));
      services.services[0].name = '<script>alert("x")</script>';
      writeFileSync(path, JSON.stringify(services));
    });
    const dir = join(mkdtempSync(join(tmpdir(), "fermata-site-")), "dist");
    build(root, dir);
    const all = FAMILIES.map((f) => readFileSync(join(dir, `families/${f}.html`), "utf8")).join("");
    expect(all).not.toContain("<script>alert");
    expect(all).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });

  it("drops the sample notice for real results", () => {
    const root = sampleCopy((r) => {
      const path = join(r, "index.json");
      const index = JSON.parse(readFileSync(path, "utf8"));
      for (const run of index.runs) run.kind = "benchmark";
      writeFileSync(path, JSON.stringify(index));
    });
    const dir = join(mkdtempSync(join(tmpdir(), "fermata-site-")), "dist");
    build(root, dir);
    expect(readFileSync(join(dir, "index.html"), "utf8")).not.toContain("Sample data.");
  });

  it("builds a site that says nothing is published yet from an empty root", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "fermata-site-")), "dist");
    const pages = build(join(tmpdir(), "no-such-publication"), dir);
    expect(pages.sort()).toEqual(["index.html", ...DOCS.map((d) => d.page)].sort());
    expect(readFileSync(join(dir, "index.html"), "utf8")).toContain("No run has been published yet.");
  });

  it("refuses to replace a folder it did not build", () => {
    const dir = mkdtempSync(join(tmpdir(), "fermata-site-"));
    mkdirSync(join(dir, "keep"));
    expect(() => build(SAMPLE_ROOT, dir)).toThrow(/refusing to replace/);
    expect(existsSync(join(dir, "keep"))).toBe(true);
    build(SAMPLE_ROOT, out); // its own output it replaces
  });
});

describe("html and charts", () => {
  it("escapes every interpolation unless marked raw", () => {
    expect(html`<p>${'<b>"&'}</p>`.value).toBe("<p>&lt;b&gt;&quot;&amp;</p>");
    expect(html`<p>${raw("<b>")}${["a", "<"]}${null}${false}</p>`.value).toBe("<p><b>a&lt;</p>");
  });

  it("formats percentages and dollars as published", () => {
    expect(percent(1)).toBe("100%");
    expect(percent(0.8333)).toBe("83.3%");
    expect(percent(null)).toBe("n/a");
    expect(usd("0.001000")).toBe("$0.001");
    expect(usd("0.012500")).toBe("$0.0125");
    expect(usd("1.000000")).toBe("$1.000");
  });

  it("draws accuracy on a 0-100% scale with its interval, and cost on a shared baseline", () => {
    const acc = accuracyChart(0.5, 0.25, 0.75, 0.95, "x").value;
    expect(acc).toContain('cx="70.0"');
    expect(acc).toContain('x1="38.0" x2="102.0"');
    expect(acc).toContain('aria-label="Accuracy 50%, 95% interval 25% to 75%"');
    expect(accuracyChart(null, null, null, 0.95, "x").value).toBe("");
    const half = costChart("0.005000", 0.01, "x").value;
    expect(half).toMatch(/A4,4 0 0 1 34\.00,/);
    expect(costChart(null, 0.01, "x").value).toBe("");
  });
});
