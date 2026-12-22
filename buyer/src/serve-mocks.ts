/**
 * Serve the four mock sellers on Arc testnet for a real end-to-end run.
 *
 *   node src/serve-mocks.ts [--port 4021] [--seller 0xADDRESS]
 *                           [--tls-dir data/private/mock-tls [--tls13-port 4022]]
 *
 * With `--tls-dir` (certificates from `attest/scripts/gen-test-ca.sh <dir> localhost`) the
 * sellers speak HTTPS on https://localhost:<port>, so sampled calls can be proved. With
 * `--tls13-port` the same sellers also listen TLS 1.3-only there: TLSNotary cannot prove calls to
 * that listener (the run's `mock-answer-tls13` service).
 *
 * Payments go through Circle's testnet facilitator (FACILITATOR_URL, default
 * https://gateway-api-testnet.circle.com). The seller address defaults to the local testnet
 * seller key's address; the seller needs no key to be paid, only an address.
 */

import { parseArgs } from "node:util";

import { loadConfig } from "./config.ts";
import { testnetAddress } from "./keys.ts";
import type { FixtureKey } from "./mock-sellers.ts";
import { createMockSellerApp, listen, MOCK_SELLERS } from "./mock-sellers.ts";
import { type Question, readJsonl } from "./records.ts";

const FIXTURES = new URL("../fixtures/mock/", import.meta.url);

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { port: { type: "string", default: "4021" }, seller: { type: "string" }, "tls-dir": { type: "string" }, "tls13-port": { type: "string" } },
  });
  if (values["tls13-port"] && !values["tls-dir"]) throw new Error("--tls13-port needs --tls-dir");
  const config = loadConfig();
  if (config.network.mainnet) throw new Error("mock sellers run on Arc testnet only");
  const facilitatorUrl = process.env.FACILITATOR_URL?.trim() || config.network.gatewayApi;
  const sellerAddress = values.seller ?? testnetAddress("seller");
  const app = createMockSellerApp({
    sellerAddress,
    network: config.network.caip2,
    facilitatorUrl,
    questions: readJsonl<Question>(new URL("questions.jsonl", FIXTURES).pathname),
    keys: readJsonl<FixtureKey>(new URL("keys.jsonl", FIXTURES).pathname),
  });
  const tlsDir = values["tls-dir"];
  const { url } = await listen(app, Number(values.port), "127.0.0.1", tlsDir ? { dir: tlsDir } : undefined);
  console.log(`mock sellers on ${url} (${MOCK_SELLERS.join(", ")}), paying ${sellerAddress} on ${config.network.caip2} via ${facilitatorUrl}`);
  if (tlsDir && values["tls13-port"]) {
    const tls13 = await listen(app, Number(values["tls13-port"]), "127.0.0.1", { dir: tlsDir, minVersion: "TLSv1.3" });
    console.log(`the same sellers, TLS 1.3 only, on ${tls13.url}`);
  }
}

main().catch((error: unknown) => {
  console.error(`error: ${(error as Error).message}`);
  process.exitCode = 1;
});
