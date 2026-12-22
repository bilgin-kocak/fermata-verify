/**
 * Suggest a class and the question families for a Discovery listing.
 *
 * These are suggestions to speed up the human shortlist (M1 checkpoint), not decisions. They read
 * the endpoint's own text: its URL, path, description and input schema. Provider-level tags and
 * descriptions are ignored, because one provider tag such as "macro" is copied onto every
 * endpoint that provider lists.
 *
 * Classes (BUILD_PROMPT.md, M1):
 * - answer: answers a natural-language question, so it could cover any family;
 * - data: a structured endpoint we can map onto a question deterministically;
 * - search-only: returns documents or search results; left out of the MVP.
 */

import type { DiscoveryItem } from "./discovery.ts";

export const FAMILIES = [
  "tenk_revenue",
  "tenk_net_income",
  "tenk_filing",
  "cpi_12m",
  "mortgage_30y",
  "treasury_10y",
  "fed_funds",
] as const;
export type Family = (typeof FAMILIES)[number];

export type ServiceClass = "answer" | "data" | "search-only";

export interface Classification {
  readonly serviceClass: ServiceClass;
  readonly reason: string;
  /** Families the endpoint plausibly covers. For answer endpoints: all of them. */
  readonly families: readonly Family[];
  /** Worth a 402 probe and a human look: an answer or data endpoint with at least one family. */
  readonly relevant: boolean;
}

const FINANCIALS = /\b(income[ -]statements?|financial[ -]statements?|fundamentals|xbrl|companyfacts|net income)\b/;
const FILINGS = /\b(sec|edgar)\b[^.]{0,40}\bfilings?\b|\bfilings?\b[^.]{0,40}\b(sec|edgar)\b|\b10-k\b|\baccession\b/;
const FAMILY_RULES: ReadonlyArray<readonly [RegExp, readonly Family[]]> = [
  [FINANCIALS, ["tenk_revenue", "tenk_net_income"]],
  [FILINGS, ["tenk_filing"]],
  [/\b(cpi|inflation|consumer price)\b/, ["cpi_12m"]],
  [/\bmortgage\b/, ["mortgage_30y"]],
  [/\btreasury\b[^.]{0,30}\b(yields?|rates?|bills?|notes?|bonds?|curve|par)\b|\byield[ -]curve\b|\b10[ -]year\b|\bdgs10\b/, ["treasury_10y"]],
  [/\bfed(eral)?[ -]funds\b|\bfomc\b|\bfed\b|\binterest rates?\b[^.]{0,40}\bcentral banks?\b/, ["fed_funds"]],
  // A generic FRED series endpoint can serve every macro family.
  [/\bfred\b/, ["cpi_12m", "mortgage_30y", "treasury_10y", "fed_funds"]],
];

const RESEARCH_REASON = "research report (long-form, often async)";
const ANSWER_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\banswers? (a|any|the)\b[^.]{0,40}\bquestion/, "answers a question"],
  [/\b(direct|cited|sourced|grounded)\b[^.]{0,20}\banswer/, "returns a cited answer"],
  [/\bask\b[^.]{0,60}\b(question|prompt)\b/, "takes a question or prompt"],
  [/\bresearch(es)?\b[^.]{0,30}\bquestion\b/, "researches a question"],
  [/\b(deep|comprehensive|multi-step)\b[^.]{0,20}\bresearch\b|\bresearch (task|report)\b/, RESEARCH_REASON],
  [/\bchat[ /]completions?\b|\bllm completion\b|\btext completions?\b|\btext reply\b/, "LLM completion"],
];
/** Q&A sites whose "answers" are scraped posts, not answers to our question. */
const QA_SITES = /\b(stack ?overflow|zhihu|quora|reddit)\b/;
/** Media generators also take a "prompt", but return no answer. */
const MEDIA = /\b(images?|videos?|audio|speech|music|tts)\b[^.]{0,20}\bgenerat|\/(images|videos|audio)\//;
const SEARCH = /\b(search(es)?|serp|scrap(e|es|ed|ing)|crawl(s|ing)?|results|news|articles?)\b/;
/** Endpoints that manage a job rather than ask anything: cancel it, poll it, list options. */
const CONTROL = /^(cancel|poll|resume|list|get (the )?(status|result)|check (the )?status|request additional)\b/;
/** Input fields that carry a natural-language question. */
const QUESTION_FIELDS = new Set(["question", "prompt", "messages"]);

/** The endpoint's own words: its URL path and description. Schemas are left out on purpose. */
function endpointText(item: DiscoveryItem): string {
  const metadata = item.metadata ?? {};
  return [new URL(item.resource).pathname, metadata.description ?? ""].join(" ").toLowerCase();
}

function requiredInputFields(item: DiscoveryItem): string[] {
  const input = item.metadata?.input as
    | { body?: { required?: unknown }; queryParams?: { required?: unknown } }
    | undefined;
  return [input?.body?.required, input?.queryParams?.required].flatMap((list) =>
    Array.isArray(list) ? list.filter((field): field is string => typeof field === "string") : [],
  );
}

function answerReason(item: DiscoveryItem, text: string): string | null {
  if (QA_SITES.test(text) || MEDIA.test(text)) return null;
  if (CONTROL.test((item.metadata?.description ?? "").trim().toLowerCase())) return null;
  const pathname = new URL(item.resource).pathname.toLowerCase();
  for (const [rule, reason] of ANSWER_RULES) {
    // A "/search" endpoint that mentions deep research is still a search endpoint.
    if (reason === RESEARCH_REASON && /\bsearch\b/.test(pathname)) continue;
    if (rule.test(text)) return reason;
  }
  const lastSegment = pathname.split("/").filter(Boolean).at(-1) ?? "";
  if (lastSegment === "answer" || lastSegment === "answers") return "path ends in /answer";
  const field = requiredInputFields(item).find((name) => QUESTION_FIELDS.has(name.toLowerCase()));
  if (field) return `requires a "${field}" input`;
  return null;
}

export function classify(item: DiscoveryItem): Classification {
  const text = endpointText(item);
  const answer = answerReason(item, text);
  if (answer) {
    return { serviceClass: "answer", reason: answer, families: FAMILIES, relevant: true };
  }
  const families = new Set<Family>();
  const matched: string[] = [];
  for (const [rule, fams] of FAMILY_RULES) {
    const hit = rule.exec(text);
    if (hit) {
      matched.push(hit[0].replace(/\s+/g, " ").slice(0, 40));
      for (const family of fams) families.add(family);
    }
  }
  const ordered = FAMILIES.filter((family) => families.has(family));
  const search = SEARCH.exec(text);
  if (ordered.length === 0) {
    return search
      ? { serviceClass: "search-only", reason: `mentions "${search[0]}"`, families: [], relevant: false }
      : { serviceClass: "data", reason: "structured endpoint; no family matched", families: [], relevant: false };
  }
  // A family match wins over a search keyword ("Search for specific financial metrics across
  // income statements" is structured data), so a useful endpoint is never hidden; the reason
  // says so, and the human decides.
  const reason = `matched ${matched.map((m) => `"${m}"`).join(", ")}${search ? `; also mentions "${search[0]}"` : ""}`;
  return { serviceClass: "data", reason, families: ordered, relevant: true };
}
