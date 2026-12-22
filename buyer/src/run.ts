/**
 * The runner's command line.
 *
 *   node src/run.ts --mocks URL --run-id ID [--questions PATH] [--dry-run] [--retry-unpaid]
 *                   [--reps N] [--k N] [--poll-rounds N] [--poll-interval SECONDS] [--no-poll]
 *   node src/run.ts poll --run-id ID [--poll-rounds N] [--poll-interval SECONDS]
 *   node src/run.ts reconcile --run-id ID
 *
 * A run:
 * 1. writes data/runs/<id>/manifest.json the first time, with the starting balances, the seed's
 *    commitment and every parameter, and checks them on resume;
 * 2. makes every planned call not yet in data/runs/<id>/calls.jsonl, under the caps;
 * 3. follows each payment until it is completed or failed (settlements.jsonl);
 * 4. writes reconciliation.json: the ledger's paid_usd against the change in balances.
 *
 * `--dry-run` loads no key and signs nothing: one unpaid request per service, then quotes.
 *
 * M3 runs only the mock sellers, on Arc testnet. Real services get their adapters in M5.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { privateKeyToAccount } from "viem/accounts";

import { type BuyerConfig, loadConfig } from "./config.ts";
import { DATA_DIR, loadBuyerKey } from "./keys.ts";
import { mockServices } from "./mock-adapters.ts";
import { MOCK_SELLERS } from "./mock-sellers.ts";
import { atomicToUsd, usdToAtomic } from "./money.ts";
import { createPaymentSigner } from "./payer.ts";
import { dryRun, formatDryRun, nextRunManifest, reconcile } from "./reconcile.ts";
import { loadProtocol, type Question, readJsonl } from "./records.ts";
import { runCalls, runPaths, type RunService } from "./runner.ts";
import { commitment, parseSeedHex } from "./seed.ts";
import { type Balances, pollSettlements, readBalances, type SettlementDeps } from "./settlement.ts";

const MOCK_QUESTIONS = new URL("../fixtures/mock/questions.jsonl", import.meta.url).pathname;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

interface Manifest {
  readonly run_id: string;
  readonly kind: "mock";
  readonly network: string;
  readonly services: readonly { readonly id: string; readonly endpoint: string; readonly rail: string; readonly families: readonly string[] }[];
  readonly questions_file: string;
  readonly questions_sha256: string;
  readonly repetitions: number;
  readonly k: number;
  readonly max_concurrent_per_service: number;
  readonly max_price_usd: string;
  readonly max_total_usd: string;
  readonly seed_sha256: string;
  readonly buyer: string;
  readonly created_at: string;
  readonly balances_before: SerializedBalances;
}

interface SerializedBalances {
  readonly gateway_usd: string;
  readonly pending_batch_usd: string;
  readonly wallet_usd: string;
  readonly gateway_raw: unknown;
  readonly read_at: string;
}

const serialize = (b: Balances): SerializedBalances => ({
  gateway_usd: atomicToUsd(b.gatewayAtomic),
  pending_batch_usd: atomicToUsd(b.pendingBatchAtomic),
  wallet_usd: atomicToUsd(b.walletAtomic),
  gateway_raw: b.gatewayRaw,
  read_at: b.read_at,
});
const deserialize = (b: SerializedBalances): Balances => ({
  gatewayAtomic: usdToAtomic(b.gateway_usd),
  pendingBatchAtomic: usdToAtomic(b.pending_batch_usd),
  walletAtomic: usdToAtomic(b.wallet_usd),
  gatewayRaw: b.gateway_raw,
  read_at: b.read_at,
});

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** A mock run's own seed, kept privately with the run. Never the benchmark's seed: a mock run's sampled flags would reveal it. */
function mockSeed(privateDir: string): Buffer {
  const path = join(privateDir, "seed.hex");
  if (!existsSync(path)) {
    mkdirSync(privateDir, { recursive: true });
    writeFileSync(path, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  }
  return parseSeedHex(readFileSync(path, "utf8"));
}

function int(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer`);
  return n;
}

function settlementDeps(config: BuyerConfig): SettlementDeps {
  return { fetch, network: config.network, rpcUrl: config.rpcUrl };
}

async function poll(config: BuyerConfig, runDir: string, rounds: number, intervalS: number): Promise<number> {
  const result = await pollSettlements(join(runDir, "calls.jsonl"), join(runDir, "settlements.jsonl"), settlementDeps(config), {
    rounds,
    intervalMs: intervalS * 1000,
    log: (line) => console.log(`settlement: ${line}`),
  });
  console.log(`settlements: ${result.final} final, ${result.pending} still open`);
  return result.pending;
}

async function reconcileRun(config: BuyerConfig, runDir: string, runId: string): Promise<void> {
  const manifest = JSON.parse(readFileSync(join(runDir, "manifest.json"), "utf8")) as Manifest;
  // Reading the live balance after a later run has spent would charge that run's calls to this
  // one. Deposits or withdrawals between runs still show as a difference.
  const next = nextRunManifest(join(DATA_DIR, "runs"), manifest) as Manifest | null;
  const after = next ? deserialize(next.balances_before) : await readBalances(manifest.buyer, settlementDeps(config));
  const afterSource = next ? `the opening balance of run ${next.run_id}, the next run by this buyer` : "read at reconciliation";
  const report = reconcile(runId, join(runDir, "calls.jsonl"), join(runDir, "settlements.jsonl"), deserialize(manifest.balances_before), after);
  writeJson(join(runDir, "reconciliation.json"), { ...report, balances_after: serialize(after), balances_after_source: afterSource });
  console.log(`balance after: ${afterSource}`);
  const g = report.gateway;
  console.log(
    `reconciliation (Gateway): ledger paid $${g.ledger_paid_usd} (completed $${g.completed_usd}, failed $${g.failed_usd}, open $${g.open_usd}); ` +
      `balance $${g.balance_before_usd} → $${g.balance_after_usd}, change $${g.balance_change_usd}; difference $${g.difference_usd}; ` +
      `pendingBatch $${g.pending_batch_before_usd} → $${g.pending_batch_after_usd}`,
  );
  if (report.vanilla.ledger_paid_usd !== "0.000000") {
    const v = report.vanilla;
    console.log(`reconciliation (vanilla): ledger paid $${v.ledger_paid_usd}; wallet change $${v.balance_change_usd}; difference $${v.difference_usd}`);
  }
}

async function main(argv: string[]): Promise<void> {
  const command = argv[0] === "poll" || argv[0] === "reconcile" ? argv.shift() : "run";
  const { values } = parseArgs({
    args: argv,
    options: {
      "run-id": { type: "string" },
      mocks: { type: "string" },
      questions: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "retry-unpaid": { type: "boolean", default: false },
      reps: { type: "string" },
      k: { type: "string" },
      "poll-rounds": { type: "string" },
      "poll-interval": { type: "string" },
      "no-poll": { type: "boolean", default: false },
    },
  });
  const config = loadConfig();
  const protocol = loadProtocol();
  const runId = values["run-id"];
  const pollRounds = int(values["poll-rounds"], "poll-rounds", 30);
  const pollInterval = int(values["poll-interval"], "poll-interval", 10);

  if (!values.mocks && command === "run") {
    throw new Error("M3 runs the mock sellers only: pass --mocks URL (real-service adapters come in M5)");
  }
  if (values.mocks && config.network.mainnet) throw new Error("mock runs are for Arc testnet only");

  const services: RunService[] = values.mocks ? mockServices(protocol, values.mocks.replace(/\/$/, ""), MOCK_SELLERS) : [];
  const questionsFile = resolve(values.questions ?? MOCK_QUESTIONS);
  const repetitions = int(values.reps, "reps", protocol.repetitions);
  const k = int(values.k, "k", protocol.sampling.k);

  if (command === "run" && values["dry-run"]) {
    const questions = readJsonl<Question>(questionsFile);
    const report = await dryRun({ services, questions, repetitions, network: config.network, maxPriceAtomic: config.maxPriceAtomic, maxTotalAtomic: config.maxTotalAtomic, deps: { fetch } });
    console.log(formatDryRun(report));
    return;
  }

  if (!runId || !RUN_ID.test(runId)) throw new Error("--run-id is required: letters, digits, '.', '_' and '-'");
  const paths = runPaths(DATA_DIR, runId);
  const runDir = dirname(paths.ledger);

  if (command === "poll") {
    await poll(config, runDir, pollRounds, pollInterval);
    return;
  }
  if (command === "reconcile") {
    await reconcileRun(config, runDir, runId);
    return;
  }

  const questionsText = readFileSync(questionsFile, "utf8");
  const questions = readJsonl<Question>(questionsFile);
  const seed = mockSeed(paths.privateDir);
  const account = privateKeyToAccount(loadBuyerKey(config.network));
  const manifestPath = join(runDir, "manifest.json");
  const wanted = {
    run_id: runId,
    kind: "mock" as const,
    network: config.network.caip2,
    services: services.map((s) => ({ id: s.id, endpoint: s.endpoint, rail: s.rail, families: s.families })),
    questions_file: questionsFile.startsWith(dirname(DATA_DIR)) ? questionsFile.slice(dirname(DATA_DIR).length + 1) : questionsFile,
    questions_sha256: createHash("sha256").update(questionsText).digest("hex"),
    repetitions,
    k,
    max_concurrent_per_service: protocol.max_concurrent_per_service,
    max_price_usd: atomicToUsd(config.maxPriceAtomic),
    max_total_usd: atomicToUsd(config.maxTotalAtomic),
    seed_sha256: commitment(seed),
    buyer: account.address,
  };
  if (existsSync(manifestPath)) {
    const existing = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
    for (const [field, value] of Object.entries(wanted)) {
      if (JSON.stringify((existing as unknown as Record<string, unknown>)[field]) !== JSON.stringify(value)) {
        throw new Error(`run ${runId} was started with a different ${field}; use a new --run-id`);
      }
    }
    console.log(`resuming run ${runId}`);
  } else {
    const before = await readBalances(account.address, settlementDeps(config));
    writeJson(manifestPath, { ...wanted, created_at: new Date().toISOString(), balances_before: serialize(before) } satisfies Manifest);
    console.log(`run ${runId}: buyer ${account.address}, Gateway balance $${atomicToUsd(before.gatewayAtomic)}`);
  }

  const stop = new AbortController();
  process.once("SIGINT", () => {
    console.log("stopping: no new calls; calls in flight finish and are recorded (Ctrl-C again to quit now)");
    stop.abort();
    process.once("SIGINT", () => process.exit(130));
  });

  const summary = await runCalls({
    runId,
    network: config.network,
    services,
    questions,
    repetitions,
    seed,
    k,
    maxPriceAtomic: config.maxPriceAtomic,
    maxTotalAtomic: config.maxTotalAtomic,
    maxConcurrent: protocol.max_concurrent_per_service,
    makeSigner: (budget) => createPaymentSigner(account, config.network, budget),
    payer: { fetch, attempts: protocol.pre_payment_attempts },
    paths,
    retryUnpaid: values["retry-unpaid"],
    stop: stop.signal,
    log: (line) => console.log(line),
  });
  console.log(
    `calls: ${summary.planned} planned, ${summary.alreadyDone} already recorded, ${summary.made} made now, ${summary.interrupted} recorded as interrupted; ` +
      `by stage ${JSON.stringify(summary.byStage)}; signed $${atomicToUsd(summary.signedAtomic)} in all`,
  );
  if (values["no-poll"]) return;
  await poll(config, runDir, pollRounds, pollInterval);
  await reconcileRun(config, runDir, runId);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`error: ${(error as Error).message}`);
  process.exitCode = 1;
});
