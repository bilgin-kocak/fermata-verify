import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";

import { type Abi, encodeAbiParameters, encodeEventTopics, getAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  ANCHORED_TOPIC,
  anchoredEvent,
  anchorFile,
  type Artifact,
  canonicalJson,
  type ChainWriter,
  checkMainnetAnchor,
  deploy,
  loadArtifact,
  type Receipt,
  rootOfBytes,
  verifyAnchor,
  withFloor,
} from "../src/anchor.ts";
import { type Address, NETWORKS } from "../src/networks.ts";

const run = promisify(execFile);
const SAMPLE = new URL("../../data/runs/testnet-m4-2/run.json", import.meta.url);
const { artifact, sha256: artifactSha256 } = loadArtifact();

const ACCOUNT: Address = getAddress("0x00000000000000000000000000000000000a11ce");
const CONTRACT: Address = getAddress("0x0000000000000000000000000000000000a4c4a0");

/** A chain that records what it is sent and answers with the receipts a real one would. */
function fakeChain(options: { code?: Hex; timestamp?: bigint } = {}): ChainWriter & { sent: { root: Hex; uri: string }[] } {
  const receipts = new Map<Hex, Receipt>();
  const sent: { root: Hex; uri: string }[] = [];
  let next = 1;
  const hash = (): Hex => `0x${(next++).toString(16).padStart(64, "0")}`;
  return {
    network: NETWORKS.arcTestnet,
    account: ACCOUNT,
    sent,
    getCode: async () => options.code ?? artifact.deployed_bytecode,
    getReceipt: async (tx) => {
      const receipt = receipts.get(tx);
      if (!receipt) throw new Error(`no receipt ${tx}`);
      return receipt;
    },
    getBlockTimestamp: async () => options.timestamp ?? 1_800_000_000n,
    deploy: async () => {
      const tx = hash();
      receipts.set(tx, { status: "success", transactionHash: tx, blockNumber: 7n, contractAddress: CONTRACT, from: ACCOUNT, logs: [] });
      return tx;
    },
    anchor: async (contract, abi, root, uri) => {
      const tx = hash();
      sent.push({ root, uri });
      const topics = encodeEventTopics({ abi, eventName: "Anchored", args: { publisher: ACCOUNT, root } }) as Hex[];
      const data = encodeAbiParameters([{ type: "string" }, { type: "uint256" }], [uri, options.timestamp ?? 1_800_000_000n]);
      receipts.set(tx, { status: "success", transactionHash: tx, blockNumber: 9n, from: ACCOUNT, logs: [{ address: contract, topics, data }] });
      return tx;
    },
  };
}

const bytes = (text: string): Uint8Array => Buffer.from(text, "utf8");
const sha = (data: Uint8Array): Hex => `0x${createHash("sha256").update(data).digest("hex")}`;

describe("RFC 8785", () => {
  it("writes numbers as ECMAScript does and sorts keys by UTF-16 code units", () => {
    const doc = { b: [1e21, 1e-7, 0.000001, -0, 1.0, 4.31], a: "\u20ac\n", "\ue000": 1, "\u{1f600}": 2 };
    // The same document and bytes as bench/tests/test_runfile.py checks in Python.
    expect(canonicalJson(doc)).toBe('{"a":"\u20ac\\n","b":[1e+21,1e-7,0.000001,0,1,4.31],"\u{1f600}":2,"\ue000":1}');
    expect(() => canonicalJson({ x: Number.NaN })).toThrow(/no form/);
  });

  it("agrees with the Python writer on the committed testnet run file", () => {
    const file = readFileSync(SAMPLE);
    const { root, canonical } = rootOfBytes(file);
    expect(canonical).toBe(true);
    expect(root).toBe(sha(file));
  });

  it("gives the root of the canonical form for any layout of the same JSON", () => {
    const canonical = bytes('{"a":[true,null],"z":1}');
    const pretty = bytes('{\n  "z": 1,\n  "a": [true, null]\n}\n');
    expect(rootOfBytes(pretty)).toEqual({ root: sha(canonical), canonical: false });
  });
});

describe("the committed artifact", () => {
  it("is ScoreAnchor with the event and function the tool uses", () => {
    expect(artifact.contract).toBe("ScoreAnchor");
    expect(artifact.compiler.evm_version).toBe("osaka");
    const names = (artifact.abi as Abi).map((item) => ("name" in item ? item.name : item.type));
    expect(names).toEqual(expect.arrayContaining(["anchor", "Anchored", "EmptyRoot"]));
    expect(names).not.toContain("owner");
    // The topic the Solidity test also checks.
    expect(ANCHORED_TOPIC).toBe("0x53102cde77b0a0c50f5ffdae9955983ef17cff9e7a5ca374ef82fc0ccefc98f2");
  });
});

describe("deploy, anchor and verify", () => {
  it("deploys, then checks the code at the new address", async () => {
    const deployment = await deploy(fakeChain(), artifact, artifactSha256, () => new Date("2026-12-22T00:00:00Z"));
    expect(deployment).toMatchObject({ network: "eip155:5042002", chain_id: 5042002, address: CONTRACT, block: 7, deployer: ACCOUNT, artifact_sha256: artifactSha256 });
    await expect(deploy(fakeChain({ code: "0x00" }), artifact, artifactSha256)).rejects.toThrow(/not the artifact's runtime code/);
  });

  it("anchors a canonical file once, and records what the event says", async () => {
    const chain = fakeChain();
    const deployment = await deploy(chain, artifact, artifactSha256);
    const file = bytes('{"run_id":"r","schema":"fermata-verify/run-file/1"}');
    const record = await anchorFile(chain, artifact, deployment, { name: "run.json", bytes: file }, "urn:fermata-verify:run:r");
    expect(chain.sent).toEqual([{ root: sha(file), uri: "urn:fermata-verify:run:r" }]);
    expect(record).toMatchObject({ root: sha(file), uri: "urn:fermata-verify:run:r", publisher: ACCOUNT, contract: CONTRACT, block: 9, block_timestamp: 1_800_000_000, file: "run.json" });
    expect(record.explorer).toBe(`https://explorer.testnet.arc.io/tx/${record.tx}`);

    const verified = await verifyAnchor(chain, artifact, deployment, record, file);
    expect(verified.root).toBe(sha(file));
    await expect(verifyAnchor(chain, artifact, deployment, record, bytes('{"run_id":"other"}'))).rejects.toThrow(/the file's root/);
    await expect(verifyAnchor(fakeChain({ code: "0x00" }), artifact, deployment, record, file)).rejects.toThrow(/not the committed ScoreAnchor/);
  });

  it("refuses a file that is not canonical, an empty uri and another chain's deployment", async () => {
    const chain = fakeChain();
    const deployment = await deploy(chain, artifact, artifactSha256);
    const name = "run.json";
    await expect(anchorFile(chain, artifact, deployment, { name, bytes: bytes('{ "a": 1 }') }, "urn:x")).rejects.toThrow(/canonical form/);
    await expect(anchorFile(chain, artifact, deployment, { name, bytes: bytes('{"a":1}') }, " ")).rejects.toThrow(/--uri/);
    await expect(anchorFile(chain, artifact, { ...deployment, chain_id: 5042 }, { name, bytes: bytes('{"a":1}') }, "urn:x")).rejects.toThrow(/chain 5042/);
    expect(chain.sent).toEqual([]);
  });

  it("reads only the contract's own Anchored event", async () => {
    const chain = fakeChain();
    const deployment = await deploy(chain, artifact, artifactSha256);
    const record = await anchorFile(chain, artifact, deployment, { name: "f", bytes: bytes('{"a":1}') }, "urn:x");
    const receipt = await chain.getReceipt(record.tx);
    const other: Address = "0x0000000000000000000000000000000000000bad";
    expect(() => anchoredEvent({ ...receipt, logs: receipt.logs.map((l) => ({ ...l, address: other })) }, CONTRACT, artifact.abi)).toThrow(/found 0/);
    expect(() => anchoredEvent({ ...receipt, logs: [...receipt.logs, ...receipt.logs] }, CONTRACT, artifact.abi)).toThrow(/found 2/);
  });
});

describe("the approved terms for mainnet anchors", () => {
  const runFile = (fields: Record<string, unknown>): Uint8Array =>
    bytes(canonicalJson({ schema: "fermata-verify/run-file/1", run_id: "mainnet-a-1", manifest: { network: "eip155:5042" }, reconciliation: { calls: 504 }, ...fields }));
  const ok = "urn:fermata-verify:run:mainnet-a-1";

  it("takes a reconciled mainnet run file with its approved uri", () => {
    expect(() => checkMainnetAnchor(NETWORKS.arc, runFile({}), ok)).not.toThrow();
  });

  it("refuses another uri, an unreconciled run, a testnet run and a file that is not a run file", () => {
    expect(() => checkMainnetAnchor(NETWORKS.arc, runFile({}), "https://example.org/run.json")).toThrow(/approved mainnet uri/);
    expect(() => checkMainnetAnchor(NETWORKS.arc, runFile({ reconciliation: null }), ok)).toThrow(/no reconciliation/);
    expect(() => checkMainnetAnchor(NETWORKS.arc, runFile({ manifest: { network: "eip155:5042002" } }), ok)).toThrow(/ran on eip155:5042002/);
    expect(() => checkMainnetAnchor(NETWORKS.arc, bytes('{"a":1}'), ok)).toThrow(/only a run file/);
  });

  it("leaves testnet anchors alone", () => {
    expect(() => checkMainnetAnchor(NETWORKS.arcTestnet, bytes('{"a":1}'), "urn:x")).not.toThrow();
  });
});

describe("fees", () => {
  it("never offers less than Arc's 20 gwei floor", () => {
    expect(withFloor({ maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n })).toEqual({ maxFeePerGas: 20_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n });
    expect(withFloor({ maxFeePerGas: 30_000_000_000n, maxPriorityFeePerGas: 40_000_000_000n })).toEqual({ maxFeePerGas: 30_000_000_000n, maxPriorityFeePerGas: 30_000_000_000n });
  });
});

describe("the command line", () => {
  const cli = new URL("../src/anchor.ts", import.meta.url).pathname;
  const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };

  it("refuses to deploy or anchor on mainnet without FERMATA_ALLOW_MAINNET", { timeout: 30_000 }, async () => {
    for (const args of [["deploy"], ["anchor", "--file", "x", "--uri", "y"]]) {
      const outcome = await run(process.execPath, [cli, ...args], { env: { ...env, FERMATA_CHAIN: "arc" } }).catch((e: { stderr: string; code: number }) => e);
      expect("code" in outcome && outcome.code).toBe(1);
      expect((outcome as { stderr: string }).stderr).toMatch(/FERMATA_ALLOW_MAINNET/);
    }
  });

  it("prints a file's root without a key or a network", { timeout: 30_000 }, async () => {
    const { stdout } = await run(process.execPath, [cli, "root", "--file", SAMPLE.pathname], { env });
    expect(stdout.trim()).toBe(sha(readFileSync(SAMPLE)));
  });
});

export type { Artifact };
