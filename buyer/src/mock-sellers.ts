/**
 * Mock sellers for M3, behind Circle's real seller middleware (`createGatewayMiddleware`), so a
 * test or a testnet run goes through the same 402, verify and settle steps a real seller does.
 *
 * Four sellers, all answering from a fixture key set (questions and keys that are not part of the
 * benchmark):
 * - `answer`: POST {prompt} returns text ending in the right ANSWER line, like an answer service.
 * - `data`: GET ?series=&period= returns {series, period, value}, like a data endpoint.
 * - `fails-after-payment`: POST {prompt}; the middleware settles the payment, then the handler
 *   answers 500. The buyer must record the call as paid and failed, and not retry it.
 * - `wrong-period`: GET ?series=&period= returns the value for the neighbouring period of the same
 *   series: the AIsa study's main failure, which the checker must flag as `wrong_period`.
 *
 * Point `facilitatorUrl` at https://gateway-api-testnet.circle.com for Arc testnet, or at a local
 * stand-in for offline tests. Only testnet networks are allowed here.
 *
 * `listen` serves plain HTTP, or HTTPS with a test certificate (`attest/scripts/gen-test-ca.sh`)
 * so the TLSNotary prover can prove calls to the mocks (M4). `minVersion: "TLSv1.3"` makes a
 * seller this TLSNotary build (TLS 1.2 only) cannot speak to, for the unprovable path.
 */

import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { join } from "node:path";
import type { SecureVersion } from "node:tls";

import { createGatewayMiddleware } from "@circle-fin/x402-batching/server";
import express from "express";

import type { Question } from "./records.ts";

export interface FixtureKey {
  readonly id: string;
  readonly value: string | number;
  readonly series: { readonly id: string; readonly values: Readonly<Record<string, string | number>> };
}

export interface MockSellerConfig {
  readonly sellerAddress: string;
  /** CAIP-2 network; must be a testnet. */
  readonly network: string;
  readonly facilitatorUrl: string;
  readonly questions: readonly Question[];
  readonly keys: readonly FixtureKey[];
  /** Decimal USD per call for each seller; defaults to $0.001. */
  readonly prices?: Partial<Record<MockSellerName, string>>;
}

export const MOCK_SELLERS = ["answer", "data", "fails-after-payment", "wrong-period"] as const;
export type MockSellerName = (typeof MOCK_SELLERS)[number];

const TESTNETS = new Set(["eip155:5042002"]);
const DEFAULT_PRICE = "0.001";

/** The value one period away in the same series: the previous period, or the next for the first. */
export function neighbourValue(key: FixtureKey, period: string): string | number | null {
  const periods = Object.keys(key.series.values).sort();
  const index = periods.indexOf(period);
  if (index < 0 || periods.length < 2) return null;
  const other = periods[index === 0 ? 1 : index - 1];
  return other === undefined ? null : (key.series.values[other] ?? null);
}

export function createMockSellerApp(config: MockSellerConfig): express.Express {
  if (!TESTNETS.has(config.network)) throw new Error(`mock sellers run on testnet only, not ${config.network}`);
  const gateway = createGatewayMiddleware({
    sellerAddress: config.sellerAddress,
    networks: [config.network],
    facilitatorUrl: config.facilitatorUrl,
    description: "Fermata Verify mock seller (testnet)",
  });
  const price = (name: MockSellerName) => `$${config.prices?.[name] ?? DEFAULT_PRICE}`;
  const keysById = new Map(config.keys.map((key) => [key.id, key]));
  const bySeries = new Map(config.keys.map((key) => [key.series.id, key]));

  const answerFor = (prompt: string): string => {
    const question = config.questions.find((q) => prompt.startsWith(q.question));
    const key = question ? keysById.get(question.id) : undefined;
    if (!question || !key) return "I could not find that figure.\nANSWER: unknown";
    return `According to the source, the figure is ${String(key.value)}.\nANSWER: ${String(key.value)}`;
  };

  const app = express();
  app.use(express.json({ limit: "64kb" }));

  app.post("/answer", gateway.require(price("answer")), (req, res) => {
    const body = req.body as { prompt?: unknown } | undefined;
    const prompt = typeof body?.prompt === "string" ? body.prompt : "";
    res.json({ answer: answerFor(prompt) });
  });

  app.get("/data", gateway.require(price("data")), (req, res) => {
    const series = String(req.query.series ?? "");
    const period = String(req.query.period ?? "");
    const value = bySeries.get(series)?.series.values[period];
    res.json({ series, period, value: value ?? null });
  });

  app.post("/fails-after-payment", gateway.require(price("fails-after-payment")), (_req, res) => {
    res.status(500).json({ error: "upstream data source failed" });
  });

  app.get("/wrong-period", gateway.require(price("wrong-period")), (req, res) => {
    const series = String(req.query.series ?? "");
    const period = String(req.query.period ?? "");
    const key = bySeries.get(series);
    res.json({ series, period, value: key ? neighbourValue(key, period) : null });
  });

  return app;
}

export interface MockTls {
  /** Directory with server.pem and server-key.pem (from gen-test-ca.sh). */
  readonly dir: string;
  /** The name the certificate is for; the base URL uses it. Default localhost. */
  readonly hostname?: string;
  readonly minVersion?: SecureVersion;
}

/**
 * Listen on a local port (0 picks one); resolves with the server and its base URL. With `tls`,
 * HTTPS on `host`, with a base URL that names the certificate's host.
 */
export function listen(app: express.Express, port = 0, host = "127.0.0.1", tls?: MockTls): Promise<{ server: Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server: Server = tls
      ? createHttpsServer(
          {
            key: readFileSync(join(tls.dir, "server-key.pem")),
            cert: readFileSync(join(tls.dir, "server.pem")),
            minVersion: tls.minVersion ?? "TLSv1.2",
          },
          app,
        )
      : (app.listen(port, host) as Server);
    const ready = () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("no address"));
        return;
      }
      resolve({ server, url: tls ? `https://${tls.hostname ?? "localhost"}:${address.port}` : `http://${host}:${address.port}` });
    };
    server.on("error", reject);
    if (tls) server.listen(port, host, ready);
    else server.once("listening", ready);
  });
}
