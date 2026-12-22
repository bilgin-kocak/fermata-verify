/**
 * The runner's command line.
 *
 *   node src/run.ts --dry-run [--split A] [--services ID,ID] [--questions PATH]
 *   node src/run.ts --run-id ID --prove [--split A] [--services ID,ID]       a benchmark run
 *   node src/run.ts --run-id ID --prove --split B --plan PATH                 the split-B confirmation
 *   node src/run.ts --run-id ID --questions PATH [--services ID,ID]          a pilot run
 *   node src/run.ts --mocks URL --run-id ID [--questions PATH] [--mocks-ca PEM] [--mocks-tls13 URL]
 *     common: [--retry-unpaid] [--reps N] [--k N] [--poll-rounds N] [--poll-interval SECONDS]
 *             [--no-poll] [--prove [--notary HOST:PORT] [--attest-bin PATH]]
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
 * Three kinds of run:
 * - benchmark: the shortlist (config/services.yaml, each service with its adapter and only its
 *   declared families) on one split of the frozen questions (data/private/questions.jsonl), with
 *   the committed seed (data/private/seed.hex, whose hash protocol.json holds). The freeze is
 *   checked first, and the sample must be proved (`--prove`).
 * - pilot: the shortlist on another questions file (`--questions`), with the run's own seed,
 *   never the benchmark's. For checking adapters against live responses.
 * - mock: the mock sellers (`--mocks`), on Arc testnet only.
 *
 * `--plan` (benchmark runs only) keeps the (service, family) cells of a confirmation plan that
 * `fermata-bench analyze` wrote from the split-A analysis (`confirmation.ts`). Its split must be
 * the run's, and the manifest records the plan's hash.
 *
 * `--dry-run` loads no key and signs nothing: one unpaid request per service, then quotes. For
 * the shortlist it reads services.yaml's network (Arc mainnet) without FERMATA_ALLOW_MAINNET,
 * since nothing can be paid. It writes the quotes to data/dry-runs/ and the decoded 402
 * challenges, whose resource URLs can echo a question, to data/private/dry-runs/. Every paid run
 * goes through loadConfig, which refuses mainnet unless FERMATA_ALLOW_MAINNET=yes.
 *
 * `--prove` sends every sampled call through the TLSNotary prover (`attest/`, `prover.ts`): our
 * notary must be running at `--notary`, and its public key is read from data/notary.json, where
 * it is published. `--mocks-ca` trusts the mocks' test CA, in this process and in the prover.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { parseArgs } from "node:util";

import { privateKeyToAccount } from "viem/accounts";

import { realServices } from "./adapters/index.ts";
import { type BuyerConfig, loadCaps, loadConfig } from "./config.ts";
import { loadPlan, restrictToPlan } from "./confirmation.ts";
import { freezeProblems } from "./freeze.ts";
import { DATA_DIR, loadBuyerKey } from "./keys.ts";
import { mockServices } from "./mock-adapters.ts";
import { MOCK_SELLERS } from "./mock-sellers.ts";
import { atomicToUsd, usdToAtomic } from "./money.ts";
import { type ArcNetwork, NETWORKS } from "./networks.ts";
import { createPaymentSigner } from "./payer.ts";
import { checkProver, DEFAULT_PROVER, type ProverConfig, spawnExec } from "./prover.ts";
import { dryRun, formatDryRun, nextRunManifest, publicQuote, reconcile } from "./reconcile.ts";
import { loadProtocol, type Question, readJsonl } from "./records.ts";
import { runCalls, runPaths, type RunService } from "./runner.ts";
import { commitment, parseSeedHex } from "./seed.ts";
import { loadServices, type ServicesConfig } from "./services.ts";
import { type Balances, pollSettlements, readBalances, type SettlementDeps } from "./settlement.ts";

const MOCK_QUESTIONS = new URL("../fixtures/mock/questions.jsonl", import.meta.url).pathname;
const REPO_DIR = dirname(DATA_DIR);
const SERVICES_YAML = join(REPO_DIR, "config", "services.yaml");
/** The frozen benchmark questions and the seed whose commitment protocol.json holds. */
const BENCHMARK_QUESTIONS = join(DATA_DIR, "private", "questions.jsonl");
const BENCHMARK_SEED = join(DATA_DIR, "private", "seed.hex");
/** Dry-run quotes: the public summary, and the full challenges (which can echo a question) privately. */
const DRY_RUNS_DIR = join(DATA_DIR, "dry-runs");
const PRIVATE_DRY_RUNS_DIR = join(DATA_DIR, "private", "dry-runs");
const DEFAULT_ATTEST_BIN = join(REPO_DIR, "attest", "target", "release", "fermata-attest");
/** Where our notary's public key is published. */
const NOTARY_JSON = join(DATA_DIR, "notary.json");
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type RunKind = "benchmark" | "pilot" | "mock";

interface Manifest {
  readonly run_id: string;
  readonly kind: RunKind;
  readonly network: string;
  /** The split a benchmark run scores (or one picked with --split), else null. */
  readonly split: string | null;
  /** The confirmation plan a split-B run kept to (`--plan`), if any. */
  readonly plan?: { readonly file: string; readonly sha256: string; readonly source_run_id: string };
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
  /** How sampled calls are proved, or null when they are not. */
  readonly prover: { readonly notary_key: string; readonly notary: string; readonly attest: string; readonly max_sent: number; readonly max_recv: number } | null;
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

/**
 * A mock or pilot run's own seed, kept privately with the run. Never the benchmark's seed: such a
 * run's sampled flags would reveal it.
 */
function ownSeed(privateDir: string): Buffer {
  const path = join(privateDir, "seed.hex");
  if (!existsSync(path)) {
    mkdirSync(privateDir, { recursive: true });
    writeFileSync(path, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  }
  return parseSeedHex(readFileSync(path, "utf8"));
}

/** The committed seed, checked against protocol.json's commitment. */
function benchmarkSeed(expectedSha256: string): Buffer {
  if (!existsSync(BENCHMARK_SEED)) throw new Error(`a benchmark run needs the committed seed at ${BENCHMARK_SEED}`);
  const seed = parseSeedHex(readFileSync(BENCHMARK_SEED, "utf8"));
  if (commitment(seed) !== expectedSha256) throw new Error(`${BENCHMARK_SEED} does not match the seed commitment in protocol.json`);
  return seed;
}

function networkOf(caip2: string): ArcNetwork {
  const network = Object.values(NETWORKS).find((n) => n.caip2 === caip2);
  if (!network) throw new Error(`services.yaml names network ${caip2}, which is not an Arc network`);
  return network;
}

function int(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer`);
  return n;
}

/** Resolves once a TCP connection to host:port opens (then closes it). */
function tcpCheck(hostPort: string): Promise<void> {
  const i = hostPort.lastIndexOf(":");
  return new Promise((ok, fail) => {
    const socket = connect({ host: hostPort.slice(0, i), port: Number(hostPort.slice(i + 1)) });
    socket.setTimeout(3000, () => socket.destroy(new Error("timed out")));
    socket.once("connect", () => {
      socket.end();
      ok();
    });
    socket.once("error", fail);
  });
}

/** `localhost:PORT=127.0.0.1:PORT` for a mock base URL on localhost, so the prover dials IPv4 as the mocks listen. */
function localPin(url: string): string[] {
  const u = new URL(url);
  return u.hostname === "localhost" && u.port ? [`localhost:${u.port}=127.0.0.1:${u.port}`] : [];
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
      "mocks-ca": { type: "string" },
      "mocks-tls13": { type: "string" },
      prove: { type: "boolean", default: false },
      notary: { type: "string", default: "127.0.0.1:7047" },
      "attest-bin": { type: "string" },
      split: { type: "string" },
      services: { type: "string" },
      plan: { type: "string" },
    },
  });
  const protocol = loadProtocol();
  const runId = values["run-id"];
  const pollRounds = int(values["poll-rounds"], "poll-rounds", 30);
  const pollInterval = int(values["poll-interval"], "poll-interval", 10);

  if (command !== "run") {
    if (!runId || !RUN_ID.test(runId)) throw new Error("--run-id is required: letters, digits, '.', '_' and '-'");
    const config = loadConfig();
    const runDir = dirname(runPaths(DATA_DIR, runId).ledger);
    if (command === "poll") await poll(config, runDir, pollRounds, pollInterval);
    else await reconcileRun(config, runDir, runId);
    return;
  }

  const mocksUrl = values.mocks?.replace(/\/$/, "");
  const kind: RunKind = mocksUrl ? "mock" : values.questions ? "pilot" : "benchmark";
  if (kind !== "mock" && (values["mocks-ca"] || values["mocks-tls13"])) throw new Error("--mocks-ca and --mocks-tls13 are for mock runs only");
  if (kind === "mock" && values.services) throw new Error("--services picks shortlisted services; mock runs use the mock sellers");
  const shortlist: ServicesConfig | null = kind === "mock" ? null : loadServices(SERVICES_YAML);
  const only = values.services?.split(",").map((id) => id.trim()).filter((id) => id !== "");
  if (values.plan && kind !== "benchmark") throw new Error("--plan is for benchmark runs (the split-B confirmation)");
  if (values.plan && only) throw new Error("--plan names its own services; leave out --services");
  const plan = values.plan ? loadPlan(resolve(values.plan)) : null;
  // Checks on the configuration come first. A dry run of the shortlist needs none: it signs
  // nothing, so it reads services.yaml's network without FERMATA_ALLOW_MAINNET.
  const config = values["dry-run"] && shortlist ? null : loadConfig();
  if (kind === "mock" && config?.network.mainnet) throw new Error("mock runs are for Arc testnet only");
  if (config && shortlist && config.network.caip2 !== shortlist.network) {
    throw new Error(`services.yaml is for ${shortlist.network}, but FERMATA_CHAIN selects ${config.network.caip2}`);
  }
  if (kind === "benchmark" && !values["dry-run"] && !values.prove) throw new Error("a benchmark run proves its sample (PROTOCOL.md): pass --prove");

  const mocksCa = values["mocks-ca"] ? resolve(values["mocks-ca"]) : null;
  const tls13Url = values["mocks-tls13"]?.replace(/\/$/, "");
  const offered: RunService[] = shortlist ? realServices(protocol, shortlist, only) : mockServices(protocol, mocksUrl as string, MOCK_SELLERS, tls13Url);
  const services = plan ? restrictToPlan(offered, plan) : offered;
  const questionsFile = resolve(values.questions ?? (kind === "mock" ? MOCK_QUESTIONS : BENCHMARK_QUESTIONS));
  const split = values.split ?? plan?.split ?? (kind === "benchmark" ? "A" : null);
  if (plan && split !== plan.split) throw new Error(`the plan is for split ${plan.split}, not ${split}`);
  if (kind === "benchmark") {
    if (!split || !(split in protocol.splits)) throw new Error(`--split must be one of ${Object.keys(protocol.splits).join(", ")}`);
    const problems = freezeProblems(REPO_DIR);
    if (problems.length > 0) throw new Error(`the frozen files do not match data/freeze.json:\n  ${problems.join("\n  ")}`);
  }
  const allQuestions = readJsonl<Question>(questionsFile);
  const questions = split === null ? allQuestions : allQuestions.filter((q) => q.split === split);
  if (questions.length === 0) throw new Error(`no questions${split === null ? "" : ` in split ${split}`} in ${questionsFile}`);
  const repetitions = int(values.reps, "reps", protocol.repetitions);
  const k = int(values.k, "k", protocol.sampling.k);

  if (values["dry-run"]) {
    // Nothing is signed or paid, so the shortlist's own network needs no FERMATA_ALLOW_MAINNET.
    const network = shortlist ? networkOf(shortlist.network) : (config as BuyerConfig).network;
    const caps = loadCaps();
    const listed = new Map(shortlist?.services.map((s) => [s.id, s.listedPriceUsd]) ?? []);
    const report = await dryRun({ services, questions, repetitions, network, maxPriceAtomic: caps.maxPriceAtomic, maxTotalAtomic: caps.maxTotalAtomic, listed, deps: { fetch } });
    console.log(formatDryRun(report));
    if (shortlist) {
      const stamp = new Date().toISOString().replace(/:/g, "-");
      const full = { kind, split, ...(plan ? { plan: { sha256: plan.sha256, source_run_id: plan.source_run_id } } : {}), questions: questions.length, repetitions, ...report };
      const out = join(DRY_RUNS_DIR, `${stamp}.json`);
      const privateOut = join(PRIVATE_DRY_RUNS_DIR, `${stamp}.json`);
      writeJson(privateOut, full);
      if (kind === "benchmark") {
        // A pilot's quotes stay private with it: only the benchmark's estimate is public.
        writeJson(out, { ...full, services: report.services.map(publicQuote) });
        console.log(`\nwrote ${out.slice(REPO_DIR.length + 1)} (quotes) and ${privateOut.slice(REPO_DIR.length + 1)} (full challenges)`);
      } else {
        console.log(`\nwrote ${privateOut.slice(REPO_DIR.length + 1)}`);
      }
    }
    return;
  }

  if (!runId || !RUN_ID.test(runId)) throw new Error("--run-id is required: letters, digits, '.', '_' and '-'");
  if (!config) throw new Error("unreachable: a paid run always loads its configuration");
  if (mocksCa) {
    // The mocks' test CA, for this process's fetch. Only ever for mock runs (testnet, above).
    setDefaultCACertificates([...getCACertificates("default"), readFileSync(mocksCa, "utf8")]);
  }
  const paths = runPaths(DATA_DIR, runId);
  const runDir = dirname(paths.ledger);

  let prover: ProverConfig | null = null;
  if (values.prove) {
    if (!existsSync(NOTARY_JSON)) throw new Error(`--prove needs the published notary key in ${NOTARY_JSON}`);
    const published = JSON.parse(readFileSync(NOTARY_JSON, "utf8")) as { notary_key: string };
    prover = {
      ...DEFAULT_PROVER,
      bin: resolve(values["attest-bin"] ?? process.env.FERMATA_ATTEST_BIN ?? DEFAULT_ATTEST_BIN),
      notary: values.notary,
      notaryKey: published.notary_key,
      ca: mocksCa ? [mocksCa] : [],
      // Real sellers chain to Mozilla's roots; mock sellers only to their test CA.
      mozillaRoots: !mocksUrl,
      resolve: [mocksUrl, tls13Url].filter((u): u is string => u !== undefined).flatMap(localPin),
    };
    const version = await checkProver(prover, spawnExec, tcpCheck);
    console.log(`proving sampled calls with ${version} through the notary at ${prover.notary} (key ${prover.notaryKey})`);
  }

  const questionsText = readFileSync(questionsFile, "utf8");
  const seed = kind === "benchmark" ? benchmarkSeed(protocol.seed_sha256) : ownSeed(paths.privateDir);
  const account = privateKeyToAccount(loadBuyerKey(config.network));
  const manifestPath = join(runDir, "manifest.json");
  const wanted = {
    run_id: runId,
    kind,
    network: config.network.caip2,
    split,
    ...(plan ? { plan: { file: plan.path.startsWith(REPO_DIR) ? plan.path.slice(REPO_DIR.length + 1) : plan.path, sha256: plan.sha256, source_run_id: plan.source_run_id } } : {}),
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
    prover: prover
      ? { notary_key: prover.notaryKey, notary: prover.notary, attest: "fermata-attest (attest/), TLSNotary rev 47aee45b53e06648c1b2ad3689b367b8c923fdec", max_sent: prover.maxSent, max_recv: prover.maxRecv }
      : null,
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
    prover: prover ? { config: prover } : null,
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
