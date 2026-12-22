/**
 * Testnet wallet helper for M3.
 *
 *   node src/wallet.ts new buyer|seller     make a testnet key in data/private/testnet/, print its address
 *   node src/wallet.ts address buyer|seller
 *   node src/wallet.ts balances [buyer|seller|0xADDRESS]   Gateway and wallet USDC, read without a key
 *   node src/wallet.ts deposit <usd>         move testnet USDC from the buyer wallet into Gateway
 *
 * Testnet only: every command refuses FERMATA_CHAIN=arc. Funding the buyer address with testnet
 * USDC is done by hand at https://faucet.circle.com (Arc Testnet).
 */

import { GatewayClient } from "@circle-fin/x402-batching/client";

import { loadConfig } from "./config.ts";
import { createTestnetKey, type KeyRole, readTestnetKey, testnetAddress } from "./keys.ts";
import { atomicToUsd, usdToAtomic } from "./money.ts";
import { readBalances } from "./settlement.ts";

function role(value: string | undefined): KeyRole {
  if (value === "buyer" || value === "seller") return value;
  throw new Error(`expected "buyer" or "seller", got ${JSON.stringify(value)}`);
}

async function main(argv: readonly string[]): Promise<void> {
  const config = loadConfig();
  if (config.network.mainnet) throw new Error("the wallet helper is for Arc testnet only");
  const [command, arg] = argv;
  switch (command) {
    case "new": {
      const made = createTestnetKey(role(arg));
      console.log(`${arg} address on ${config.network.caip2}: ${made.address}`);
      console.log(`key written to ${made.path} (gitignored, mode 0600)`);
      return;
    }
    case "address":
      console.log(testnetAddress(role(arg)));
      return;
    case "balances": {
      const address = arg?.startsWith("0x") ? arg : testnetAddress(role(arg ?? "buyer"));
      const balances = await readBalances(address, { fetch, network: config.network, rpcUrl: config.rpcUrl });
      console.log(`${address} on ${config.network.caip2}`);
      console.log(`  Gateway balance: ${atomicToUsd(balances.gatewayAtomic)} USDC`);
      console.log(`  Wallet balance:  ${atomicToUsd(balances.walletAtomic)} USDC`);
      return;
    }
    case "deposit": {
      if (!arg) throw new Error("deposit needs an amount in USD, e.g. `deposit 1`");
      const atomic = usdToAtomic(arg);
      if (atomic <= 0n) throw new Error("deposit amount must be positive");
      if (atomic > config.maxTotalAtomic) {
        throw new Error(`deposit ${arg} is above MAX_TOTAL_USD (${atomicToUsd(config.maxTotalAtomic)}); Gateway should hold no more than one run's budget`);
      }
      const client = new GatewayClient({ chain: config.network.sdkChain, privateKey: readTestnetKey("buyer"), rpcUrl: config.rpcUrl });
      const result = await client.deposit(atomicToUsd(atomic));
      console.log(JSON.stringify(result, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2));
      return;
    }
    default:
      throw new Error("usage: wallet.ts new|address|balances|deposit ...");
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`error: ${(error as Error).message}`);
  process.exitCode = 1;
});
