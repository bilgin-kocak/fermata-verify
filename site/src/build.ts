/**
 * Build the static site from a publication root written by `fermata-bench publish`.
 *
 *   node src/build.ts [--data DIR] [--out DIR]
 *
 * --data defaults to FERMATA_DATA, else data/published; use data/sample for the sample. --out
 * defaults to site/dist. The numbers come from the API's own queries (api/src/core.ts), so the
 * site and the API cannot disagree. The published files are copied under <out>/data/.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { Marked, type Tokens } from "marked";

import { confirmationOf, scores, tasks } from "../../api/src/core.ts";
import { DEFAULT_ROOT, loadPublication, type Publication, type PublishedRun } from "../../api/src/publication.ts";
import { accuracyAxis, accuracyChart, costChart, html, percent, raw, type Raw, seconds, shortHash, usd } from "./html.ts";

const REPO = resolve(new URL("../..", import.meta.url).pathname);
const ASSETS = resolve(new URL("../assets", import.meta.url).pathname);
const MARKER = ".fermata-site";

export const TITLES: Readonly<Record<string, string>> = {
  tenk_revenue: "10-K revenue",
  tenk_net_income: "10-K net income",
  tenk_filing: "10-K filing date and accession number",
  cpi_12m: "CPI, 12-month change",
  mortgage_30y: "30-year mortgage rate",
  treasury_10y: "10-year Treasury yield",
  fed_funds: "Effective federal funds rate",
};

const titleOf = (family: string): string => TITLES[family] ?? family;
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

const NETWORKS: Readonly<Record<string, string>> = { "eip155:5042": "Arc mainnet", "eip155:5042002": "Arc testnet" };

/** The documents the site renders, and the page each becomes. */
export const DOCS: readonly { file: string; page: string; title: string }[] = [
  { file: "docs/METHODOLOGY.md", page: "method.html", title: "Method" },
  { file: "docs/PROTOCOL.md", page: "protocol.html", title: "Protocol" },
  { file: "docs/LIMITATIONS.md", page: "limitations.html", title: "Limitations" },
  { file: "docs/DISPUTES.md", page: "disputes.html", title: "How to dispute" },
  { file: "docs/ANCHOR.md", page: "anchor.html", title: "The onchain anchor" },
];

interface Page {
  readonly path: string;
  readonly title: string;
  readonly body: Raw;
}

// --- layout -----------------------------------------------------------------------------------------

function prefixOf(path: string): string {
  return "../".repeat(path.split("/").length - 1);
}

function layout(pub: Publication, page: Page): string {
  const p = prefixOf(page.path);
  const nav: [string, string][] = [
    ["index.html", "Scores"],
    ["method.html", "Method"],
    ["limitations.html", "Limitations"],
    ["disputes.html", "Disputes"],
    ["data/index.json", "Data"],
  ];
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title} · Fermata Verify</title>
<link rel="stylesheet" href="${p}assets/style.css">
<script src="${p}assets/site.js" defer></script>
</head>
<body>
<header class="top"><a class="brand" href="${p}index.html">Fermata Verify</a>
<nav aria-label="Site">${nav.map(([href, label]) => html`<a href="${p}${href}"${href === page.path ? raw(' aria-current="page"') : ""}>${label}</a>`)}</nav></header>
${pub.sample ? html`<aside class="notice" role="note"><strong>Sample data.</strong> A run on Arc testnet against our own mock sellers, published to show the format. These are not results for real services.</aside>` : ""}
<main>
${page.body}
</main>
<footer><p>Independent scores of data services that agents buy on Arc. Every score is a snapshot of its run date. We paid for every call, and we run the notary. <a href="${p}limitations.html">Limitations</a> · <a href="${p}disputes.html">How to dispute</a> · <a href="${p}data/index.json">All published data</a></p></footer>
</body>
</html>
`.value;
}

// --- pieces ---------------------------------------------------------------------------------------

function txLink(explorer: string | null, tx: string, keep = 10): Raw {
  return explorer ? html`<a class="hash" href="${explorer}/tx/${tx}">${shortHash(tx, keep)}</a>` : html`<code class="hash">${shortHash(tx, keep)}</code>`;
}

/** The anchor transaction, linked to the explorer page the index records for it. */
function anchorLink(run: PublishedRun, keep = 10): Raw {
  return html`<a class="hash" href="${run.entry.anchor.explorer}">${shortHash(run.entry.anchor.tx, keep)}</a>`;
}

function tolerance(run: PublishedRun, family: string): string {
  const p = run.protocol.families[family];
  if (!p) return "";
  if (p.asks) return Object.entries(p.asks).map(([name, ask]) => `${name.replace(/_/g, " ")}: ${ask.unit}, exact match`).join("; ");
  const t = p.tolerance ?? {};
  if (t.rel !== undefined) return `${p.unit}, within ${percent(t.rel, 1)} relative`;
  if (t.abs !== undefined) return `${p.unit}, within ±${t.abs} ${p.unit === "percent" ? "percentage points" : (p.unit ?? "")}`.trim();
  return `${p.unit ?? ""}, exact match`;
}

function runMeta(run: PublishedRun, p: string): Raw {
  const e = run.entry;
  return html`<p class="meta">Scored <time datetime="${e.run_date}">${e.run_date}</time> · run <a href="${p}runs/${e.run_id}.html">${e.run_id}</a>${e.split ? ` · split ${e.split}` : ""} · ${NETWORKS[e.network] ?? e.network} · anchored in ${anchorLink(run)}</p>`;
}

function notCorrect(s: { wrong: number; wrong_period: number; abstained: number; no_answer: number }): Raw {
  const parts: string[] = [];
  if (s.wrong) parts.push(`${s.wrong} wrong${s.wrong_period ? ` (${s.wrong_period} other period)` : ""}`);
  if (s.abstained) parts.push(`${s.abstained} abstained`);
  if (s.no_answer) parts.push(`${s.no_answer} no answer`);
  return parts.length === 0 ? html`<span class="quiet">none</span>` : html`${parts.join(", ")}`;
}

// --- pages ----------------------------------------------------------------------------------------

function familyPage(pub: Publication, run: PublishedRun, family: string): Page {
  const path = `families/${family}.html`;
  const p = prefixOf(path);
  const rows = scores(pub, { family }).scores;
  const rec = run.analysis.recommendation?.[family];
  const threshold = Number(run.analysis.method.recommendation.min_accuracy);
  const maxCost = Math.max(0, ...rows.map((r) => Number(r.cost_per_correct_usd ?? 0)));
  const explorer = run.entry.explorer;
  const pick = rows.find((r) => r.service_id === rec?.pick);
  const runnerUp = rows.find((r) => r.service_id === rec?.runner_up);
  const confirmation = pick ? confirmationOf(pub, family, pick.service_id) : null;
  const protocol = run.protocol.families[family];
  const files = run.entry.files;
  const fileLink = (name: string, label: string) => (name in files ? html`<a href="${p}data/${run.entry.path}${name}">${label}</a>` : "");

  const body = html`
<p class="crumb"><a href="${p}index.html">Scores</a> / ${titleOf(family)}</p>
<h1>${titleOf(family)}</h1>
<p class="lede">${tolerance(run, family)}. Answer key: ${protocol?.key_source ?? "see the protocol"}. ${count(rows[0]?.questions ?? 0, "question")}, ${count(run.analysis.cells.find((c) => c.family === family)?.n ?? 0, "call")} per service.</p>
${runMeta(run, p)}
${pick
    ? html`<section class="pick" aria-label="Pick">
<p><span class="badge">Pick</span> <strong>${pick.name}</strong>: accuracy ${percent(pick.accuracy)} [${percent(pick.accuracy_interval?.low)}, ${percent(pick.accuracy_interval?.high)}], ${usd(pick.cost_per_correct_usd)} per correct answer, scored <time datetime="${pick.run_date}">${pick.run_date}</time>. ${rec?.pick_qualifies ? `It reaches ${percent(threshold, 0)}.` : `No service reaches ${percent(threshold, 0)}, so the pick is the most accurate.`}</p>
${runnerUp ? html`<p>Runner-up: ${runnerUp.name}. Confirmation on split B: ${confirmation?.status ?? "pending"}.</p>` : html`<p>Confirmation on split B: ${confirmation?.status ?? "pending"}.</p>`}
</section>`
    : html`<p>No pick for this family.</p>`}
<p id="ranking-note" class="quiet">Every service scored on ${titleOf(family)}, in the published ranking: services reaching ${percent(threshold, 0)} accuracy first, by cost per correct answer, then the rest by accuracy.</p>
<div class="table-wrap">
<table class="scores" aria-describedby="ranking-note">
<caption class="visually-hidden">Scores for ${titleOf(family)}, scored ${run.entry.run_date}</caption>
<thead><tr>
<th scope="col" class="num">Rank</th>
<th scope="col">Service</th>
<th scope="col" class="num">Accuracy [95% interval]</th>
<th scope="col" class="chart"><span class="visually-hidden">Accuracy chart</span>${accuracyAxis(threshold)}</th>
<th scope="col">Cost per correct answer</th>
<th scope="col" class="num">Price per call</th>
<th scope="col" class="num">Median latency</th>
<th scope="col">Not correct</th>
<th scope="col">Settled on Arc</th>
<th scope="col">Scored</th>
</tr></thead>
<tbody>
${rows.map((r) => {
    const role = r.service_id === rec?.pick ? "pick" : r.service_id === rec?.runner_up ? "runner-up" : "";
    const label = `${r.name}${role ? `, ${role}` : ""}`;
    return html`<tr class="${role}">
<td class="num">${r.rank ?? "–"}</td>
<td class="service"><span class="name">${r.name}</span>${role ? html` <span class="badge">${role === "pick" ? "Pick" : "Runner-up"}</span>` : ""}<br><span class="quiet">${r.service_id}</span></td>
<td class="num">${percent(r.accuracy)} <span class="quiet">(${r.correct}/${r.calls})</span><br><span class="quiet">[${percent(r.accuracy_interval?.low)}, ${percent(r.accuracy_interval?.high)}]</span><br>${r.qualifies ? html`<span class="ok">✓ qualifies</span>` : html`<span class="no">✗ below ${percent(threshold, 0)}</span>`}</td>
<td class="chart">${accuracyChart(r.accuracy, r.accuracy_interval?.low ?? null, r.accuracy_interval?.high ?? null, threshold, label)}</td>
<td class="cost">${r.cost_per_correct_usd === null ? html`<span class="quiet">no correct answer</span>` : html`<div class="cost"><span class="value">${usd(r.cost_per_correct_usd)}</span>${costChart(r.cost_per_correct_usd, maxCost, label)}</div>`}</td>
<td class="num">${usd(r.price_usd)}</td>
<td class="num">${seconds(r.median_latency_s)}</td>
<td class="wrap">${notCorrect(r)}</td>
<td>${r.settlement_txs.length === 0 ? html`<span class="quiet">none</span>` : r.settlement_txs.map((t, i) => html`${i ? raw("<br>") : ""}${txLink(explorer, t.tx, 6)}`)}</td>
<td><time datetime="${r.run_date}">${r.run_date}</time></td>
</tr>`;
  })}
</tbody>
</table>
</div>
<p class="quiet">Accuracy is correct answers over calls made, with a 95% bootstrap interval over questions. Cost per correct answer is the USDC charged for the family's calls over the correct answers. A call that was paid but delivered nothing counts as not correct, and as charged. <a href="${p}method.html">Method</a> · <a href="${p}limitations.html">Limitations</a> · <a href="${p}disputes.html">How to dispute</a></p>
<h2>Evidence</h2>
<ul>
<li>The run file, anchored on Arc: ${fileLink("run.json", "run.json")} (root <code class="hash">${shortHash(run.entry.root, 18)}</code>, ${anchorLink(run)}).</li>
<li>Every call, with its verdict, payment, settlement and the SHA-256 of its response body: ${fileLink("calls.jsonl", "calls.jsonl")}. Bodies themselves are not published.</li>
<li>Questions and keys: ${fileLink("questions.jsonl", "questions.jsonl")}, ${fileLink("keys.jsonl", "keys.jsonl")}. The analysis: ${fileLink("analysis.json", "analysis.json")}, ${fileLink(`charts/${family}.svg`, "chart")}.</li>
</ul>
`;
  return { path, title: titleOf(family), body };
}

function indexPage(pub: Publication): Page {
  const path = "index.html";
  if (pub.runs.size === 0 || !pub.index.scoring) {
    return {
      path,
      title: "Scores",
      body: html`<h1>Which data service gives a correct answer, and what does each one cost?</h1>
<p>No run has been published yet. <a href="method.html">How the scores will be made</a>.</p>`,
    };
  }
  const run = pub.runs.get(pub.index.scoring) as PublishedRun;
  const t = tasks(pub).tasks;
  const all = scores(pub, {}).scores;
  const totals = run.analysis.totals as { paid_calls?: number; cost_usd?: string; planned_calls?: number };
  const body = html`
<h1>Which data service gives a correct answer, and what does each one cost?</h1>
<p class="lede">We pay each data service on Circle's Agent Marketplace for questions whose answers we already know from official sources, and check every reply. Each family below shows accuracy with its interval, the cost per correct answer in USDC, and the Arc transactions behind it.</p>
${runMeta(run, "")}
<p class="meta">${totals.paid_calls ?? 0} paid calls of ${totals.planned_calls ?? 0} planned, ${usd(totals.cost_usd ?? null)} USDC charged.</p>
<div class="cards">
${t.map((task) => {
    const pick = all.find((s) => s.family === task.family && s.service_id === task.pick);
    return html`<a class="card" href="families/${task.family}.html">
<h2>${titleOf(task.family)}</h2>
${pick
      ? html`<p><span class="badge">Pick</span> ${pick.name}</p>
<p class="figure">${percent(pick.accuracy)}<span class="quiet"> accuracy</span></p>
<p>${usd(pick.cost_per_correct_usd)} per correct answer</p>`
      : html`<p>No pick</p>`}
<p class="quiet">${count(task.services_scored.length, "service")} · ${count(task.questions, "question")} · scored <time datetime="${run.entry.run_date}">${run.entry.run_date}</time></p>
</a>`;
  })}
</div>
<h2>For agents</h2>
<p>The same numbers, free and read-only, from the API on this host:</p>
<ul>
<li><code>GET /v1/recommend?family=treasury_10y&amp;max_price_usd=0.05</code>: the service to pay, its resource URL and x402 terms, and links to the evidence.</li>
<li><code>GET /v1/tasks</code>, <code>GET /v1/scores?family=&amp;split=</code>, <code>GET /v1/runs/:id</code>.</li>
<li>An MCP server with <code>list_tasks</code>, <code>get_scores</code> and <code>recommend_service</code>, over streamable HTTP at <code>/mcp</code>, or over stdio.</li>
</ul>
<p>The seller's live 402 is what an agent signs. Never pay more than the <code>max_amount_usd</code> it is given.</p>
<h2>Runs</h2>
${runsTable(pub, "")}
`;
  return { path, title: "Scores", body };
}

function runsTable(pub: Publication, p: string): Raw {
  return html`<div class="table-wrap"><table>
<thead><tr><th scope="col">Run</th><th scope="col">Role</th><th scope="col">Network</th><th scope="col">Split</th><th scope="col">Run date</th><th scope="col" class="num">Calls</th><th scope="col">Anchor</th></tr></thead>
<tbody>${pub.index.runs.map((e) => html`<tr><td><a href="${p}runs/${e.run_id}.html">${e.run_id}</a></td><td>${pub.index.scoring === e.run_id ? "scoring" : pub.index.confirmation === e.run_id ? "confirmation" : "earlier"}</td><td>${NETWORKS[e.network] ?? e.network}</td><td>${e.split ?? "none"}</td><td><time datetime="${e.run_date}">${e.run_date}</time></td><td class="num">${e.calls}</td><td>${anchorLink(pub.runs.get(e.run_id) as PublishedRun)}</td></tr>`)}</tbody>
</table></div>`;
}

function runPage(pub: Publication, run: PublishedRun): Page {
  const e = run.entry;
  const path = `runs/${e.run_id}.html`;
  const p = prefixOf(path);
  const recon = run.analysis.reconciliation as { tolerance_usd?: string; [rail: string]: unknown } | null;
  const rails = recon ? Object.entries(recon).filter(([, v]) => typeof v === "object" && v !== null && "ledger_paid_usd" in (v as object)) : [];
  const totals = run.analysis.totals as { paid_calls?: number; planned_calls?: number; cost_usd?: string; correct?: number; paid_not_delivered?: number };
  const body = html`
<p class="crumb"><a href="${p}index.html">Scores</a> / run ${e.run_id}</p>
<h1>Run ${e.run_id}</h1>
<dl class="facts">
<dt>Run date</dt><dd><time datetime="${e.run_date}">${e.run_date}</time></dd>
<dt>Kind</dt><dd>${e.kind === "mock" ? "mock sellers (sample)" : e.kind}</dd>
<dt>Network</dt><dd>${NETWORKS[e.network] ?? e.network} (<code>${e.network}</code>)</dd>
<dt>Split</dt><dd>${e.split ?? "none"}${pub.index.scoring === e.run_id ? ", the scoring run" : pub.index.confirmation === e.run_id ? ", the confirmation run" : ""}</dd>
<dt>Calls</dt><dd>${totals.paid_calls ?? 0} paid of ${totals.planned_calls ?? 0} planned, ${usd(totals.cost_usd ?? null)} USDC charged, ${totals.paid_not_delivered ?? 0} paid but not delivered</dd>
<dt>Questions</dt><dd>${e.questions}</dd>
</dl>
<h2>Anchor</h2>
<dl class="facts">
<dt>Root</dt><dd><code class="hash">${e.root}</code>, the SHA-256 of <a href="${p}data/${e.path}run.json">run.json</a></dd>
<dt>Transaction</dt><dd>${anchorLink(run, 66)}, block ${e.anchor.block}</dd>
<dt>Contract</dt><dd><code class="hash">${e.anchor.contract}</code></dd>
<dt>Publisher</dt><dd><code class="hash">${e.anchor.publisher}</code></dd>
<dt>URI</dt><dd><code>${e.anchor.uri}</code></dd>
</dl>
<p>To check it: download run.json, compute its SHA-256 (<code>sha256sum run.json</code>), and compare it with the root in the transaction's <code>Anchored</code> event. <a href="${p}anchor.html">How the anchor works</a>.</p>
${rails.length
    ? html`<h2>Reconciliation</h2>
<p>The payments the ledger records against the buyer's balance change on Arc, per rail. Tolerance ${usd(recon?.tolerance_usd ?? null)}.</p>
<div class="table-wrap"><table>
<thead><tr><th scope="col">Rail</th><th scope="col" class="num">Ledger paid</th><th scope="col" class="num">Balance change</th><th scope="col" class="num">Difference</th><th scope="col" class="num">Open</th><th scope="col">Within tolerance</th></tr></thead>
<tbody>${rails.map(([rail, v]) => {
        const r = v as { ledger_paid_usd: string; balance_change_usd: string; difference_usd: string; open_usd: string; within_tolerance: boolean };
        return html`<tr><td>${rail}</td><td class="num">${usd(r.ledger_paid_usd)}</td><td class="num">${usd(r.balance_change_usd)}</td><td class="num">${usd(r.difference_usd)}</td><td class="num">${usd(r.open_usd)}</td><td>${r.within_tolerance ? html`<span class="ok">✓ yes</span>` : html`<span class="no">✗ no</span>`}</td></tr>`;
      })}</tbody></table></div>`
    : ""}
${run.confirmation
    ? html`<h2>Confirmation</h2>
<p>This split-B run confirms run <a href="${p}runs/${run.confirmation.source_run_id}.html">${run.confirmation.source_run_id}</a>.</p>
<ul>${Object.entries(run.confirmation).filter(([k]) => k !== "run_id" && k !== "source_run_id").map(([family, v]) => html`<li>${titleOf(family)}: ${(v as { status?: string }).status ?? ""}</li>`)}</ul>`
    : ""}
<h2>Files</h2>
<div class="table-wrap"><table>
<thead><tr><th scope="col">File</th><th scope="col">SHA-256</th></tr></thead>
<tbody>${Object.entries(e.files).map(([name, sha]) => html`<tr><td><a href="${p}data/${e.path}${name}">${name}</a></td><td><code class="hash">${sha}</code></td></tr>`)}</tbody>
</table></div>
`;
  return { path, title: `Run ${e.run_id}`, body };
}

// --- documents --------------------------------------------------------------------------------------

function slug(text: string): string {
  return text.toLowerCase().replace(/<[^>]+>/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * Markdown to HTML, with each relative link pointed at its page or published file. A relative
 * link with no public target (a source file in a private repository) becomes plain text, so the
 * site has no broken links.
 */
export function renderDoc(markdown: string, links: Readonly<Record<string, string>>): string {
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }: Tokens.Heading): string {
        const inner = this.parser.parseInline(tokens);
        return `<h${depth} id="${slug(inner)}">${inner}</h${depth}>\n`;
      },
      link({ href, title, tokens }: Tokens.Link): string {
        const inner = this.parser.parseInline(tokens);
        const [target, hash] = href.split("#") as [string, string | undefined];
        let resolved: string | null;
        if (/^[a-z]+:/i.test(href)) resolved = href;
        else if (target === "") resolved = `#${hash ?? ""}`;
        else {
          const page = links[target.replace(/^\.\//, "")];
          resolved = page === undefined ? null : `${page}${hash ? `#${hash}` : ""}`;
        }
        if (resolved === null) return `<span class="unlinked">${inner}</span>`;
        return `<a href="${resolved.replace(/"/g, "&quot;")}"${title ? ` title="${title.replace(/"/g, "&quot;")}"` : ""}>${inner}</a>`;
      },
    },
  });
  return marked.parse(markdown, { async: false });
}

function docLinks(pub: Publication): Record<string, string> {
  const links: Record<string, string> = {};
  for (const d of DOCS) links[d.file.replace(/^docs\//, "")] = d.page;
  links["../data/notary.json"] = "data/notary.json";
  const run = pub.index.scoring ? pub.runs.get(pub.index.scoring) : undefined;
  if (run) {
    links["../config/protocol.json"] = `data/${run.entry.path}protocol.json`;
    if ("freeze.json" in run.entry.files) links["../data/freeze.json"] = `data/${run.entry.path}freeze.json`;
  }
  return links;
}

function docPages(pub: Publication): Page[] {
  const run = pub.index.scoring ? pub.runs.get(pub.index.scoring) : undefined;
  const links = docLinks(pub);
  return DOCS.map((d) => {
    // The protocol the run was frozen with, when there is one, rather than today's copy.
    const published = d.page === "protocol.html" && run && "protocol.md" in run.entry.files ? join(pub.root, run.entry.path, "protocol.md") : null;
    const markdown = readFileSync(published ?? join(REPO, d.file), "utf8");
    return { path: d.page, title: d.title, body: raw(`<article class="doc">\n${renderDoc(markdown, links)}</article>`) };
  });
}

// --- build ----------------------------------------------------------------------------------------

export function pages(pub: Publication): Page[] {
  const out: Page[] = [indexPage(pub), ...docPages(pub)];
  const scoring = pub.index.scoring ? pub.runs.get(pub.index.scoring) : undefined;
  if (scoring) for (const task of tasks(pub).tasks) out.push(familyPage(pub, scoring, task.family));
  for (const run of pub.runs.values()) out.push(runPage(pub, run));
  return out;
}

export function build(dataRoot: string, outDir: string): string[] {
  const out = resolve(outDir);
  if (existsSync(out) && readdirSync(out).length > 0 && !existsSync(join(out, MARKER))) {
    throw new Error(`refusing to replace ${out}: it is not empty and was not built by this script`);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, MARKER), "built by site/src/build.ts; replaced on every build\n");

  const pub = loadPublication(resolve(dataRoot));
  const written: string[] = [];
  for (const page of pages(pub)) {
    const file = join(out, page.path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, layout(pub, page));
    written.push(page.path);
  }
  cpSync(ASSETS, join(out, "assets"), { recursive: true });
  if (existsSync(join(pub.root, "index.json"))) cpSync(pub.root, join(out, "data"), { recursive: true });
  else mkdirSync(join(out, "data"), { recursive: true });
  cpSync(join(REPO, "data/notary.json"), join(out, "data/notary.json"));
  return written;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // `pnpm build -- --data x` passes the "--" along; skip it.
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const { values } = parseArgs({ args, options: { data: { type: "string" }, out: { type: "string" } } });
  const data = values.data ?? process.env.FERMATA_DATA ?? DEFAULT_ROOT;
  const out = values.out ?? resolve(new URL("../dist", import.meta.url).pathname);
  const written = build(data, out);
  console.log(`built ${written.length} pages from ${resolve(data)} into ${out}`);
}
