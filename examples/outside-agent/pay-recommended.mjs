#!/usr/bin/env node
/**
 * Ask Fermata Verify which service to pay for a family of questions, then pay it with your own
 * Circle Agent Wallet: what an agent does through the MCP server, without an LLM.
 *
 *   node pay-recommended.mjs --family treasury_10y --max-price 0.05 --address 0xYOURWALLET
 *       # shows the recommended service's input schema; nothing is paid
 *   node pay-recommended.mjs --family treasury_10y --max-price 0.05 --address 0xYOURWALLET \
 *     --query 'start_date=2025-06-02&end_date=2025-06-02'
 *       # asks the seller for its current terms; nothing is paid
 *   node pay-recommended.mjs ... --pay
 *       # pays once, at most the price published with the score
 *
 * Without a request body (-d) or query (--query), it shows the service's input schema
 * (`circle services inspect`) and stops. Without --pay, it asks the seller for its current
 * payment requirements (`circle services pay --estimate`) and prints the command it would run.
 * With --pay, it runs that command once: `--max-amount` is the price published with the score, so
 * a seller that has raised its price since the run is refused, not paid. A paid request is never
 * sent again.
 *
 * Needs Node 20.18 or later and the Circle CLI (`npm install -g @circle-fin/cli`), logged in, with
 * a funded wallet. No dependencies.
 */

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The Circle CLI's chain names, by the CAIP-2 network the scores were paid on. */
export const CHAINS = { "eip155:5042": "ARC", "eip155:5042002": "ARC-TESTNET" };

const USAGE = `Usage: node pay-recommended.mjs --family <family> --address <wallet> [options]

  --api <url>            Fermata Verify server (default: $FERMATA_VERIFY_URL, else http://localhost:8787)
  --family <family>      the question family, e.g. treasury_10y (see <api>/v1/tasks)
  --max-price <usd>      the most you pay per call, e.g. 0.05
  --min-accuracy <0-1>   the lowest accuracy you accept (default: the published threshold)
  --address <wallet>     your Circle Agent Wallet address
  --chain <chain>        ARC or ARC-TESTNET (default: the network the scores were paid on)
  -d, --data <json>      the request body, for a POST service
  --query <k=v&...>      query parameters, appended to the service's URL
  --pay                  pay. Without it, nothing is paid
  --circle <path>        the Circle CLI (default: circle)
  -h, --help`;

/** "0.001000" -> "0.001": the CLI's --max-amount takes a plain decimal. */
export function plainUsd(value) {
  const [whole, frac = ""] = String(value).split(".");
  const trimmed = frac.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : whole;
}

/** The service URL with the caller's query parameters appended. */
export function requestUrl(resourceUrl, query) {
  if (!query) return resourceUrl;
  const url = new URL(resourceUrl);
  for (const [key, value] of new URLSearchParams(query)) url.searchParams.append(key, value);
  return url.toString();
}

/**
 * The `circle services pay` arguments for a recommendation. `--direct` for a seller paid by a plain
 * onchain x402 transfer (the vanilla rail) rather than through Gateway.
 *
 * @param {{ service: { resource_url: string, method?: string | null }, payment: { max_amount_usd: string, rail?: string | null } }} recommendation
 * @param {{ address: string, chain: string, data?: string | undefined, query?: string | undefined, estimate?: boolean }} options
 */
export function payArgs(recommendation, { address, chain, data, query, estimate }) {
  const args = ["services", "pay", requestUrl(recommendation.service.resource_url, query), "--address", address, "--chain", chain];
  if (recommendation.service.method) args.push("-X", recommendation.service.method);
  if (data !== undefined) args.push("-d", data);
  args.push("--max-amount", plainUsd(recommendation.payment.max_amount_usd));
  if (recommendation.payment.rail === "vanilla") args.push("--direct");
  if (estimate) args.push("--estimate");
  args.push("--output", "json");
  return args;
}

/** A command line someone can paste into a shell. */
export function shellLine(command, args) {
  const quote = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
  return [command, ...args].map(quote).join(" ");
}

function fail(message, code = 2) {
  console.error(`error: ${message}`);
  return code;
}

/** The exit code when the Circle CLI is not installed: the recommendation was shown, nothing paid. */
export const NO_CLI = 4;

/** Run the Circle CLI. Returns its result, or an exit code when it could not be started. */
function runCircle(circle, args) {
  const r = spawnSync(circle, args, { stdio: "inherit" });
  if (!r.error) return r;
  if (r.error.code === "ENOENT") {
    console.log(`\nThe Circle CLI (${circle}) is not installed, so this stops here and nothing was paid.`);
    console.log("The recommendation above is what an agent would pay. To go on: npm install -g @circle-fin/cli,");
    console.log("then log in to your Circle Agent Wallet (circle wallet login, with your email).");
    return NO_CLI;
  }
  return fail(`could not run ${circle}: ${r.error.message}`);
}

function percent(x) {
  return x === null || x === undefined ? "n/a" : `${Number((100 * x).toFixed(1))}%`;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        api: { type: "string" },
        family: { type: "string" },
        "max-price": { type: "string" },
        "min-accuracy": { type: "string" },
        address: { type: "string" },
        chain: { type: "string" },
        data: { type: "string", short: "d" },
        query: { type: "string" },
        pay: { type: "boolean", default: false },
        circle: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (error) {
    return fail(`${error.message}\n\n${USAGE}`);
  }
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (!values.family || !values.address) return fail(`--family and --address are required\n\n${USAGE}`);
  if (values.data !== undefined) {
    try {
      JSON.parse(values.data);
    } catch {
      return fail("--data is not JSON");
    }
  }
  const api = (values.api ?? env.FERMATA_VERIFY_URL ?? "http://localhost:8787").replace(/\/+$/, "");
  const circle = values.circle ?? "circle";

  // 1. Ask for the recommendation: the same query as the MCP tool recommend_service.
  const query = new URLSearchParams({ family: values.family });
  if (values["max-price"]) query.set("max_price_usd", values["max-price"]);
  if (values["min-accuracy"]) query.set("min_accuracy", values["min-accuracy"]);
  let answer;
  try {
    const response = await fetch(`${api}/v1/recommend?${query}`);
    answer = await response.json();
    if (!response.ok) return fail(`${api} answered ${response.status}: ${answer.error ?? JSON.stringify(answer)}`);
  } catch (error) {
    return fail(`could not ask ${api}: ${error.message}`);
  }
  if (answer.notice) console.log(`NOTE: ${answer.notice}\n`);
  const rec = answer.recommendation;
  if (!rec) {
    console.log(`No service in ${values.family} meets your limits. What was considered, in the published ranking:`);
    for (const c of answer.considered) console.log(`  ${c.rank}. ${c.service_id}: ${c.reasons.join("; ") || "meets the limits"}`);
    return 1;
  }

  if (!rec.payment || !rec.service.resource_url) return fail(`the recommendation for ${rec.service.id} has no payment terms or URL`);
  const s = rec.score;
  console.log(`Recommended for ${answer.family}: ${rec.service.name} (${rec.service.id}), by ${rec.service.provider ?? "unknown provider"}`);
  console.log(`  ${rec.service.method ?? "GET"} ${rec.service.resource_url}`);
  console.log(`  accuracy ${percent(s.accuracy)} [${percent(s.accuracy_interval?.low)}, ${percent(s.accuracy_interval?.high)}], ${s.cost_per_correct_usd ?? "n/a"} USDC per correct answer, scored ${answer.run.run_date}`);
  console.log(`  ${rec.is_published_pick ? "the published pick" : `not the published pick (${answer.published_pick}): the first within your limits`}; split B: ${rec.confirmation.status}`);
  console.log(`  price ${rec.payment.price_usd} USDC on ${rec.payment.network}, paid ${rec.payment.rail === "vanilla" ? "onchain (--direct)" : "through Gateway"}`);
  console.log(`  evidence: run ${rec.evidence.run_id}, anchored in ${rec.evidence.anchor_url}\n`);

  // 2. The wallet must be on the network the score was paid on.
  const network = rec.payment.network;
  const chain = values.chain ?? CHAINS[network];
  if (!chain) return fail(`the recommendation is for ${network}, which the Circle CLI does not name here`);
  if (CHAINS[network] !== chain) return fail(`the recommendation was scored and is paid on ${network} (${CHAINS[network] ?? "?"}), not ${chain}`);

  // 3. No request yet: show what the service takes, and stop.
  if (values.data === undefined && values.query === undefined) {
    console.log("No request given (-d for a body, --query for parameters). What the service takes:\n");
    const inspect = ["services", "inspect", rec.service.resource_url, "--output", "json"];
    if (rec.service.method) inspect.splice(3, 0, "-X", rec.service.method);
    const r = runCircle(circle, inspect);
    if (typeof r === "number") return r;
    return r.status === 0 ? 3 : r.status ?? 2;
  }

  // 4. Ask the seller for its current terms, without paying.
  const options = { address: values.address, chain, data: values.data, query: values.query };
  console.log("Current payment requirements (nothing is paid):");
  const estimate = runCircle(circle, payArgs(rec, { ...options, estimate: true }));
  if (typeof estimate === "number") return estimate;
  if (estimate.status !== 0) return fail("the estimate failed, so nothing was paid", estimate.status ?? 2);

  const pay = payArgs(rec, { ...options, estimate: false });
  if (!values.pay) {
    console.log(`\nNot paid. To pay once, at most ${plainUsd(rec.payment.max_amount_usd)} USDC, run this again with --pay, or:\n\n  ${shellLine(circle, pay)}`);
    return 0;
  }

  // 5. Pay, once. A failed paid call is not sent again.
  console.log(`\nPaying at most ${plainUsd(rec.payment.max_amount_usd)} USDC:`);
  const paid = runCircle(circle, pay);
  if (typeof paid === "number") return paid;
  if (paid.status !== 0) return fail("the paid request failed; it was not sent again. The Circle CLI keeps a debug log in ~/.circle-cli/payments/", paid.status ?? 2);
  return 0;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invoked) process.exitCode = await main();
