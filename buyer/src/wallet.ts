/**
 * Wallet helper: the testnet keys of M3, and the dedicated mainnet buyer of M5.
 *
 *   pnpm wallet new buyer|seller      testnet: a key in data/private/testnet/
 *                                     mainnet (FERMATA_CHAIN=arc): a new buyer key, written to the
 *                                     repo's .env as BUYER_PRIVATE_KEY; refuses if one is set
 *   pnpm wallet address buyer|seller  (mainnet: buyer only)
 *   pnpm wallet balances [buyer|seller|0xADDRESS]   Gateway and wallet USDC, read only
 *   pnpm wallet deposit <usd>         move USDC from the buyer wallet into Gateway
 *
 * Only `deposit` signs anything. On mainnet it needs FERMATA_ALLOW_MAINNET=yes, may not take the
 * Gateway balance past MAX_TOTAL_USD, and keeps 0.05 USDC in the wallet for gas. The other
 * commands read FERMATA_CHAIN without that guard, because they spend nothing. No command prints a
 * key. Funding a testnet address is done by hand at https://faucet.circle.com (Arc Testnet); a
 * mainnet one, by sending USDC on Arc mainnet to the address `new` prints.
 */

import { GatewayClient } from "@circle-fin/x402-batching/client";

import { loadConfig, loadNetwork } from "./config.ts";
import { depositRefusal } from "./funding.ts";
import { buyerAddress, createMainnetBuyerKey, createTestnetKey, type KeyRole, loadBuyerKey, testnetAddress } from "./keys.ts";
import { atomicToUsd, usdToAtomic } from "./money.ts";
import { readBalances } from "./settlement.ts";

function role(value: string | undefined): KeyRole {
  if (value === "buyer" || value === "seller") return value;
  throw new Error(`expected "buyer" or "seller", got ${JSON.stringify(value)}`);
}

async function main(argv: readonly string[]): Promise<void> {
  const { network, rpcUrl } = loadNetwork();
  const [command, arg] = argv;
  const address = (who: KeyRole): string => {
    if (!network.mainnet) return testnetAddress(who);
    if (who !== "buyer") throw new Error("on mainnet there is only the buyer: our sellers are testnet mocks");
    return buyerAddress(network);
  };
  switch (command) {
    case "new": {
      const who = role(arg);
      if (network.mainnet) {
        if (who !== "buyer") throw new Error("on mainnet there is only the buyer: our sellers are testnet mocks");
        const made = createMainnetBuyerKey();
        console.log(`new buyer address on ${network.caip2}: ${made.address}`);
        console.log(`key written to ${made.path} as BUYER_PRIVATE_KEY (gitignored, mode 0600); it is the only copy`);
        return;
      }
      const made = createTestnetKey(who);
      console.log(`${who} address on ${network.caip2}: ${made.address}`);
      console.log(`key written to ${made.path} (gitignored, mode 0600)`);
      return;
    }
    case "address":
      console.log(address(role(arg)));
      return;
    case "balances": {
      const who = arg?.startsWith("0x") ? arg : address(role(arg ?? "buyer"));
      const balances = await readBalances(who, { fetch, network, rpcUrl });
      console.log(`${who} on ${network.caip2}`);
      console.log(`  Gateway balance: ${atomicToUsd(balances.gatewayAtomic)} USDC`);
      console.log(`  Wallet balance:  ${atomicToUsd(balances.walletAtomic)} USDC`);
      return;
    }
    case "deposit": {
      if (!arg) throw new Error("deposit needs an amount in USD, e.g. `deposit 1`");
      const config = loadConfig(); // refuses mainnet without FERMATA_ALLOW_MAINNET=yes
      const key = loadBuyerKey(config.network);
      const from = buyerAddress(config.network);
      const amountAtomic = usdToAtomic(arg);
      const before = await readBalances(from, { fetch, network: config.network, rpcUrl: config.rpcUrl });
      const refusal = depositRefusal({ amountAtomic, gatewayAtomic: before.gatewayAtomic, walletAtomic: before.walletAtomic, maxTotalAtomic: config.maxTotalAtomic });
      if (refusal) throw new Error(refusal);
      console.log(`depositing ${atomicToUsd(amountAtomic)} USDC from ${from} into Gateway on ${config.network.caip2}`);
      const client = new GatewayClient({ chain: config.network.sdkChain, privateKey: key, rpcUrl: config.rpcUrl });
      const result = await client.deposit(atomicToUsd(amountAtomic));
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
