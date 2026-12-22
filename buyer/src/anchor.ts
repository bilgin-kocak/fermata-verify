/**
 * Deploy ScoreAnchor and anchor run files on Arc (docs/ANCHOR.md).
 *
 *   node src/anchor.ts deploy                              deploy contracts/artifacts/ScoreAnchor.json
 *   node src/anchor.ts anchor --file PATH --uri URI [--out PATH]
 *   node src/anchor.ts verify --file PATH [--record PATH]  read-only: check an anchor against a file
 *   node src/anchor.ts root --file PATH                    the root of a run file
 *
 * The network is FERMATA_CHAIN's (testnet by default). `deploy` and `anchor` sign with the buyer
 * key and go through loadConfig, which refuses mainnet unless FERMATA_ALLOW_MAINNET=yes. `verify`
 * and `root` sign nothing.
 *
 * - **Root.** A run file is RFC 8785 (JCS) canonical JSON, written by `fermata-bench run-file`.
 *   Its root is the SHA-256 of those bytes. `anchor` refuses a file that is not already in
 *   canonical form, so the root is also the plain `sha256sum` of the file.
 * - **Deploy** sends the committed artifact's creation code, then checks that the code at the new
 *   address is the artifact's runtime code. It writes `contracts/deployments/<chain>.json` and
 *   refuses to deploy again on a chain that has one.
 * - **Anchor** simulates `anchor(root, uri)` first, sends it once, waits for the receipt, and checks
 *   the `Anchored` event before writing the record (by default `anchor.json` next to the file).
 * - **Verify** recomputes the root from the file and checks it against the transaction's event,
 *   from the recorded deployment, and that the code there is the committed contract's.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  type Abi,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  keccak256,
  toBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { loadConfig, loadNetwork } from "./config.ts";
import { DATA_DIR, loadBuyerKey } from "./keys.ts";
import type { Address, ArcNetwork } from "./networks.ts";

const REPO_DIR = dirname(DATA_DIR);
export const ARTIFACT_FILE = join(REPO_DIR, "contracts", "artifacts", "ScoreAnchor.json");
export const DEPLOYMENTS_DIR = join(REPO_DIR, "contracts", "deployments");
export const ANCHORED_TOPIC = keccak256(toBytes("Anchored(address,bytes32,string,uint256)"));
/** Arc's mempool refuses a maxFeePerGas under 20 gwei (PORTING_NOTES row 20). */
export const MIN_MAX_FEE_PER_GAS = 20_000_000_000n;

// --- RFC 8785 -------------------------------------------------------------------------------------

/**
 * RFC 8785 (JCS) canonical JSON, after the RFC's own reference code (appendix): ECMAScript's
 * JSON.stringify for strings and numbers, object keys sorted by UTF-16 code units (the order of
 * Array.prototype.sort), no whitespace. NaN and the infinities are refused.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`RFC 8785 has no form for ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  throw new Error(`RFC 8785 has no form for a ${typeof value}`);
}

export interface FileRoot {
  readonly root: Hex;
  /** Whether the file's bytes are already the canonical form. */
  readonly canonical: boolean;
}

export function rootOfBytes(bytes: Uint8Array): FileRoot {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const canonical = Buffer.from(canonicalJson(JSON.parse(text)), "utf8");
  return { root: `0x${createHash("sha256").update(canonical).digest("hex")}`, canonical: canonical.equals(Buffer.from(bytes)) };
}

// --- the artifact, deployments and anchors --------------------------------------------------------

export interface Artifact {
  readonly contract: string;
  readonly source: string;
  readonly source_sha256: string;
  readonly compiler: { readonly solc: string; readonly evm_version: string; readonly optimizer_runs: number };
  readonly abi: Abi;
  readonly bytecode: Hex;
  readonly deployed_bytecode: Hex;
}

export interface Deployment {
  readonly network: string;
  readonly chain_id: number;
  readonly address: Address;
  readonly tx: Hex;
  readonly block: number;
  readonly deployer: Address;
  readonly deployed_at: string;
  /** SHA-256 of contracts/artifacts/ScoreAnchor.json as deployed. */
  readonly artifact_sha256: string;
  readonly explorer: string;
}

export interface AnchorRecord {
  readonly network: string;
  readonly chain_id: number;
  readonly contract: Address;
  readonly tx: Hex;
  readonly block: number;
  readonly block_timestamp: number;
  readonly publisher: Address;
  readonly root: Hex;
  readonly uri: string;
  /** The anchored file's name, next to this record. */
  readonly file: string;
  readonly explorer: string;
}

export function loadArtifact(path: string = ARTIFACT_FILE): { artifact: Artifact; sha256: string } {
  const text = readFileSync(path);
  return { artifact: JSON.parse(text.toString("utf8")) as Artifact, sha256: createHash("sha256").update(text).digest("hex") };
}

export function deploymentFile(network: ArcNetwork, dir: string = DEPLOYMENTS_DIR): string {
  return join(dir, `${network.sdkChain}.json`);
}

// --- what the tool needs from a chain -------------------------------------------------------------

export interface Receipt {
  readonly status: "success" | "reverted";
  readonly transactionHash: Hex;
  readonly blockNumber: bigint;
  readonly contractAddress?: Address | null;
  readonly from: Address;
  readonly logs: readonly { readonly address: Address; readonly topics: readonly Hex[]; readonly data: Hex }[];
}

export interface ChainReader {
  readonly network: ArcNetwork;
  getCode(address: Address): Promise<Hex | undefined>;
  getReceipt(hash: Hex): Promise<Receipt>;
  getBlockTimestamp(block: bigint): Promise<bigint>;
}

export interface ChainWriter extends ChainReader {
  readonly account: Address;
  deploy(abi: Abi, bytecode: Hex): Promise<Hex>;
  /** Simulates `anchor(root, uri)`, then sends it once. */
  anchor(contract: Address, abi: Abi, root: Hex, uri: string): Promise<Hex>;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export async function deploy(chain: ChainWriter, artifact: Artifact, artifactSha256: string, now: () => Date = () => new Date()): Promise<Deployment> {
  const tx = await chain.deploy(artifact.abi, artifact.bytecode);
  const receipt = await chain.getReceipt(tx);
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`deploy transaction ${tx} failed`);
  const code = await chain.getCode(receipt.contractAddress);
  if (!code || !same(code, artifact.deployed_bytecode)) {
    throw new Error(`the code at ${receipt.contractAddress} is not the artifact's runtime code`);
  }
  return {
    network: chain.network.caip2,
    chain_id: chain.network.chainId,
    address: getAddress(receipt.contractAddress),
    tx,
    block: Number(receipt.blockNumber),
    deployer: getAddress(chain.account),
    deployed_at: now().toISOString(),
    artifact_sha256: artifactSha256,
    explorer: `${chain.network.explorer}/address/${getAddress(receipt.contractAddress)}`,
  };
}

export interface FoundAnchor {
  readonly publisher: Address;
  readonly root: Hex;
  readonly uri: string;
  readonly timestamp: bigint;
}

/** The one Anchored event that `contract` emitted in this receipt. */
export function anchoredEvent(receipt: Receipt, contract: Address, abi: Abi): FoundAnchor {
  const logs = receipt.logs.filter((log) => same(log.address, contract) && log.topics[0] === ANCHORED_TOPIC);
  if (logs.length !== 1) throw new Error(`expected one Anchored event from ${contract} in ${receipt.transactionHash}, found ${logs.length}`);
  const log = logs[0] as Receipt["logs"][number];
  const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics as [Hex, ...Hex[]], eventName: "Anchored" });
  const args = decoded.args as unknown as FoundAnchor;
  return { publisher: getAddress(args.publisher), root: args.root, uri: args.uri, timestamp: args.timestamp };
}

/** The uri approved for mainnet anchors (2026-12-22): a name, not a location, that names no person. */
export function mainnetUri(runId: string): string {
  return `urn:fermata-verify:run:${runId}`;
}

/**
 * What a mainnet anchor must be, as approved on 2026-12-22: a run file of a mainnet run, anchored
 * after its reconciliation is written (the gas comes from the buyer wallet, so anchoring during a
 * run would show up as a ledger difference), with the approved uri. Testnet anchors are not limited.
 */
export function checkMainnetAnchor(network: ArcNetwork, bytes: Uint8Array, uri: string): void {
  if (!network.mainnet) return;
  const doc = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
    schema?: unknown; run_id?: unknown; manifest?: { network?: unknown }; reconciliation?: unknown;
  };
  if (doc.schema !== "fermata-verify/run-file/1" || typeof doc.run_id !== "string") throw new Error("on mainnet only a run file (fermata-verify/run-file/1) is anchored");
  if (doc.manifest?.network !== network.caip2) throw new Error(`run ${doc.run_id} ran on ${String(doc.manifest?.network)}, not ${network.caip2}`);
  if (doc.reconciliation === null || doc.reconciliation === undefined) throw new Error(`run ${doc.run_id} has no reconciliation yet: reconcile it, then write the run file again`);
  if (uri !== mainnetUri(doc.run_id)) throw new Error(`the approved mainnet uri for run ${doc.run_id} is ${mainnetUri(doc.run_id)}`);
}

export async function anchorFile(
  chain: ChainWriter,
  artifact: Artifact,
  deployment: Deployment,
  file: { readonly name: string; readonly bytes: Uint8Array },
  uri: string,
): Promise<AnchorRecord> {
  if (deployment.chain_id !== chain.network.chainId) throw new Error(`the deployment is on chain ${deployment.chain_id}, not ${chain.network.chainId}`);
  const { root, canonical } = rootOfBytes(file.bytes);
  if (!canonical) throw new Error(`${file.name} is not in RFC 8785 canonical form; write it with \`fermata-bench run-file\``);
  if (uri.trim() === "") throw new Error("--uri is required: where the run file is served");
  checkMainnetAnchor(chain.network, file.bytes, uri);
  const tx = await chain.anchor(deployment.address, artifact.abi, root, uri);
  const receipt = await chain.getReceipt(tx);
  if (receipt.status !== "success") throw new Error(`anchor transaction ${tx} reverted`);
  const event = anchoredEvent(receipt, deployment.address, artifact.abi);
  if (event.root !== root || event.uri !== uri || !same(event.publisher, chain.account)) {
    throw new Error(`the Anchored event in ${tx} does not match what was sent`);
  }
  return {
    network: chain.network.caip2,
    chain_id: chain.network.chainId,
    contract: deployment.address,
    tx,
    block: Number(receipt.blockNumber),
    block_timestamp: Number(event.timestamp),
    publisher: event.publisher,
    root,
    uri,
    file: file.name,
    explorer: `${chain.network.explorer}/tx/${tx}`,
  };
}

export interface Verified {
  readonly root: Hex;
  readonly publisher: Address;
  readonly uri: string;
  readonly timestamp: bigint;
}

/** Check a recorded anchor against the file and the chain. Signs nothing. */
export async function verifyAnchor(
  chain: ChainReader,
  artifact: Artifact,
  deployment: Deployment,
  record: AnchorRecord,
  fileBytes: Uint8Array,
): Promise<Verified> {
  const { root } = rootOfBytes(fileBytes);
  if (root !== record.root) throw new Error(`the file's root is ${root}, the record's ${record.root}`);
  if (record.chain_id !== chain.network.chainId || deployment.chain_id !== chain.network.chainId) {
    throw new Error(`the record is for chain ${record.chain_id}, not ${chain.network.chainId}`);
  }
  if (!same(record.contract, deployment.address)) throw new Error(`the record names ${record.contract}, not the deployed ${deployment.address}`);
  const code = await chain.getCode(deployment.address);
  if (!code || !same(code, artifact.deployed_bytecode)) throw new Error(`the code at ${deployment.address} is not the committed ScoreAnchor`);
  const receipt = await chain.getReceipt(record.tx);
  if (receipt.status !== "success") throw new Error(`${record.tx} reverted`);
  const event = anchoredEvent(receipt, deployment.address, artifact.abi);
  if (event.root !== root) throw new Error(`${record.tx} anchored ${event.root}, not the file's ${root}`);
  if (event.uri !== record.uri || !same(event.publisher, record.publisher)) throw new Error(`${record.tx} does not match the record's publisher or uri`);
  return { root, publisher: event.publisher, uri: event.uri, timestamp: event.timestamp };
}

// --- viem -----------------------------------------------------------------------------------------

function chainOf(network: ArcNetwork, rpcUrl: string) {
  return defineChain({
    id: network.chainId,
    name: network.mainnet ? "Arc" : "Arc Testnet",
    // Native USDC, the gas token, has 18 decimals (PORTING_NOTES row 18).
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

export function viemReader(network: ArcNetwork, rpcUrl: string): ChainReader {
  const client = createPublicClient({ chain: chainOf(network, rpcUrl), transport: http(rpcUrl, { retryCount: 3, timeout: 30_000 }) });
  return {
    network,
    getCode: (address) => client.getCode({ address }),
    getReceipt: async (hash) => (await client.waitForTransactionReceipt({ hash, timeout: 120_000 })) as unknown as Receipt,
    getBlockTimestamp: async (block) => (await client.getBlock({ blockNumber: block })).timestamp,
  };
}

/** maxFeePerGas from the chain's estimate, but never under Arc's 20 gwei floor. */
export function withFloor(fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } {
  const maxFeePerGas = fees.maxFeePerGas < MIN_MAX_FEE_PER_GAS ? MIN_MAX_FEE_PER_GAS : fees.maxFeePerGas;
  return { maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas > maxFeePerGas ? maxFeePerGas : fees.maxPriorityFeePerGas };
}

export function viemWriter(network: ArcNetwork, rpcUrl: string, key: Hex): ChainWriter {
  const chain = chainOf(network, rpcUrl);
  const account = privateKeyToAccount(key);
  const transport = http(rpcUrl, { retryCount: 3, timeout: 30_000 });
  const publicClient = createPublicClient({ chain, transport });
  const wallet = createWalletClient({ chain, transport, account });
  const fees = async () => withFloor(await publicClient.estimateFeesPerGas());
  return {
    ...viemReader(network, rpcUrl),
    account: account.address,
    deploy: async (abi, bytecode) => wallet.deployContract({ abi, bytecode, ...(await fees()) }),
    anchor: async (contract, abi, root, uri) => {
      const data = encodeFunctionData({ abi, functionName: "anchor", args: [root, uri] });
      // Simulate first: eth_call throws on a revert, and nothing is sent.
      await publicClient.call({ account: account.address, to: contract, data });
      return wallet.sendTransaction({ to: contract, data, ...(await fees()) });
    },
  };
}

// --- command line ---------------------------------------------------------------------------------

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function writeNew(path: string, value: unknown): void {
  if (existsSync(path)) throw new Error(`${path} exists; an anchor or deployment record is never overwritten`);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
}

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: { file: { type: "string" }, uri: { type: "string" }, out: { type: "string" }, record: { type: "string" } },
  });
  const { artifact, sha256 } = loadArtifact();
  if (command === "root") {
    if (!values.file) throw new Error("--file is required");
    const { root, canonical } = rootOfBytes(readFileSync(resolve(values.file)));
    console.log(`${root}${canonical ? "" : "  (not canonical: this is the root of its canonical form)"}`);
    return;
  }
  if (command === "verify") {
    if (!values.file) throw new Error("--file is required");
    const file = resolve(values.file);
    const record = readJson<AnchorRecord>(resolve(values.record ?? join(dirname(file), "anchor.json")));
    const { network, rpcUrl } = loadNetwork();
    const deployment = readJson<Deployment>(deploymentFile(network));
    const ok = await verifyAnchor(viemReader(network, rpcUrl), artifact, deployment, record, readFileSync(file));
    console.log(`ok: ${basename(file)} has root ${ok.root}, anchored by ${ok.publisher} at ${new Date(Number(ok.timestamp) * 1000).toISOString()} in ${record.tx} (${record.explorer})`);
    return;
  }
  if (command !== "deploy" && command !== "anchor") throw new Error("usage: anchor.ts deploy | anchor --file PATH --uri URI | verify --file PATH | root --file PATH");

  const config = loadConfig(); // refuses mainnet unless FERMATA_ALLOW_MAINNET=yes
  const writer = viemWriter(config.network, config.rpcUrl, loadBuyerKey(config.network));
  const deploymentPath = deploymentFile(config.network);
  if (command === "deploy") {
    if (existsSync(deploymentPath)) throw new Error(`${deploymentPath} exists: ScoreAnchor is already deployed on ${config.network.caip2}`);
    console.log(`deploying ScoreAnchor on ${config.network.caip2} from ${writer.account}`);
    const deployment = await deploy(writer, artifact, sha256);
    writeNew(deploymentPath, deployment);
    console.log(`deployed at ${deployment.address} in ${deployment.tx}; wrote ${deploymentPath.slice(REPO_DIR.length + 1)}`);
    return;
  }
  if (!values.file || !values.uri) throw new Error("anchor needs --file and --uri");
  const file = resolve(values.file);
  const out = resolve(values.out ?? join(dirname(file), "anchor.json"));
  if (existsSync(out)) throw new Error(`${out} exists; this file is already anchored`);
  const deployment = readJson<Deployment>(deploymentPath);
  const record = await anchorFile(writer, artifact, deployment, { name: basename(file), bytes: readFileSync(file) }, values.uri);
  writeNew(out, record);
  console.log(`anchored ${record.root} in ${record.tx} (${record.explorer}); wrote ${out.slice(REPO_DIR.length + 1)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`error: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
