import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { depositRefusal } from "../src/funding.ts";
import { buyerAddress, createMainnetBuyerKey } from "../src/keys.ts";
import { usdToAtomic } from "../src/money.ts";
import { NETWORKS } from "../src/networks.ts";

const run = promisify(execFile);
const WALLET = new URL("../src/wallet.ts", import.meta.url).pathname;

function envFile(text?: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "fermata-env-")), ".env");
  if (text !== undefined) writeFileSync(path, text);
  return path;
}

function keyIn(path: string): string {
  const match = /^BUYER_PRIVATE_KEY=(0x[0-9a-f]{64})$/m.exec(readFileSync(path, "utf8"));
  if (!match?.[1]) throw new Error("no key written");
  return match[1];
}

describe("createMainnetBuyerKey", () => {
  it("writes a new key to the env file at mode 0600 and returns only its address", () => {
    const path = envFile();
    const made = createMainnetBuyerKey(path);
    expect(Object.keys(made).sort()).toEqual(["address", "path"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(buyerAddress(NETWORKS.arc, { BUYER_PRIVATE_KEY: keyIn(path) })).toBe(made.address);
  });

  it("fills an empty BUYER_PRIVATE_KEY line and keeps the other settings", () => {
    const path = envFile("FERMATA_CHAIN=arc\nBUYER_PRIVATE_KEY=\nMAX_TOTAL_USD=20\n");
    createMainnetBuyerKey(path);
    const lines = readFileSync(path, "utf8").split("\n");
    expect(lines[0]).toBe("FERMATA_CHAIN=arc");
    expect(lines[1]).toMatch(/^BUYER_PRIVATE_KEY=0x[0-9a-f]{64}$/);
    expect(lines[2]).toBe("MAX_TOTAL_USD=20");
    expect(lines.filter((l) => l.startsWith("BUYER_PRIVATE_KEY"))).toHaveLength(1);
  });

  it("adds the line to a file without one, after a missing final newline", () => {
    const path = envFile("MAX_TOTAL_USD=20");
    createMainnetBuyerKey(path);
    expect(readFileSync(path, "utf8")).toMatch(/^MAX_TOTAL_USD=20\nBUYER_PRIVATE_KEY=0x[0-9a-f]{64}\n$/);
  });

  it("never replaces a key that is already set, whose wallet may hold funds", () => {
    const path = envFile();
    createMainnetBuyerKey(path);
    const first = keyIn(path);
    expect(() => createMainnetBuyerKey(path)).toThrow(/already sets BUYER_PRIVATE_KEY/);
    writeFileSync(path, `export BUYER_PRIVATE_KEY="${first}"\n`);
    expect(() => createMainnetBuyerKey(path)).toThrow(/already sets BUYER_PRIVATE_KEY/);
    expect(readFileSync(path, "utf8")).toContain(first);
  });
});

describe("depositRefusal", () => {
  const usd = (v: string) => usdToAtomic(v);
  const base = { amountAtomic: usd("20"), gatewayAtomic: 0n, walletAtomic: usd("21"), maxTotalAtomic: usd("20") };

  it("allows a deposit up to the run cap that leaves gas money in the wallet", () => {
    expect(depositRefusal(base)).toBeNull();
    expect(depositRefusal({ ...base, walletAtomic: usd("20.05") })).toBeNull();
  });

  it("refuses to take Gateway past MAX_TOTAL_USD, counting what it already holds", () => {
    expect(depositRefusal({ ...base, amountAtomic: usd("20.000001") })).toMatch(/above MAX_TOTAL_USD/);
    expect(depositRefusal({ ...base, amountAtomic: usd("5"), gatewayAtomic: usd("15.5") })).toMatch(/Gateway would hold 20.5/);
  });

  it("refuses when the wallet can't cover the amount and the gas reserve, and refuses nothing at all", () => {
    expect(depositRefusal({ ...base, walletAtomic: usd("20.04") })).toMatch(/not enough for 20/);
    expect(depositRefusal({ ...base, amountAtomic: 0n })).toMatch(/positive/);
  });
});

describe("wallet.ts on mainnet", () => {
  const mainnet = { ...process.env, FERMATA_CHAIN: "arc", FERMATA_ALLOW_MAINNET: "", BUYER_PRIVATE_KEY: "" };

  it("refuses a deposit without FERMATA_ALLOW_MAINNET=yes, before reading any key", async () => {
    await expect(run(process.execPath, [WALLET, "deposit", "1"], { env: mainnet })).rejects.toMatchObject({ stderr: expect.stringMatching(/Refusing Arc mainnet/) });
  }, 30_000);

  it("has no seller, and no buyer address without BUYER_PRIVATE_KEY", async () => {
    await expect(run(process.execPath, [WALLET, "new", "seller"], { env: mainnet })).rejects.toMatchObject({ stderr: expect.stringMatching(/only the buyer/) });
    await expect(run(process.execPath, [WALLET, "address", "buyer"], { env: mainnet })).rejects.toMatchObject({ stderr: expect.stringMatching(/BUYER_PRIVATE_KEY is not set/) });
  }, 30_000);
});
