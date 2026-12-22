/**
 * A local stand-in for Circle Gateway's API, for offline tests only: the facilitator endpoints the
 * SDK's seller middleware calls (/v1/x402/supported, /verify, /settle), the transfer lookups the
 * settlement poller calls, and the balance endpoint the reconciliation reads.
 *
 * It is strict where it matters for the buyer: /verify checks the EIP-712 signature of the
 * TransferWithAuthorization against the GatewayWallet domain, the amount and the recipient, and
 * /settle refuses a nonce it has already settled, as Gateway does. `supported` is the real Arc
 * testnet answer, captured in fixtures/.
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { getAddress, pad, verifyTypedData } from "viem";

const SUPPORTED = JSON.parse(readFileSync(new URL("./fixtures/gateway-supported-arc-testnet.json", import.meta.url), "utf8")) as {
  kinds: unknown[];
  extensions: unknown[];
  signers: unknown;
};

const AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const STATUS_STEPS = ["received", "batched", "confirmed", "completed"] as const;

interface Authorization {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: `0x${string}`;
}

interface Requirements {
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  extra?: { version?: string; verifyingContract?: string };
}

export interface FakeTransfer {
  id: string;
  status: string;
  fromAddress: string;
  toAddress: string;
  amount: string;
  nonce: string;
  sendingNetwork: string;
  txHash: string | null;
  polls: number;
}

export interface FakeGateway {
  readonly url: string;
  readonly server: Server;
  readonly transfers: FakeTransfer[];
  readonly verifyCalls: number;
  readonly settleCalls: number;
  /** "ok" settles, "fail" answers success:false, "throw" answers HTTP 500. */
  settleMode: "ok" | "fail" | "throw";
  /** Gateway balance, atomic USDC, debited at settlement. */
  balanceAtomic: bigint;
  /** Polls a transfer takes to move one status step. */
  pollsPerStep: number;
  /** A transfer to fail instead of completing, by nonce. */
  failNonces: Set<string>;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

async function checkPayment(payload: { payload?: { authorization?: Authorization; signature?: `0x${string}` } }, req: Requirements): Promise<string | null> {
  const auth = payload.payload?.authorization;
  const signature = payload.payload?.signature;
  if (!auth || !signature) return "missing authorization or signature";
  if (auth.value !== req.amount) return `value ${auth.value} is not the required ${req.amount}`;
  if (getAddress(auth.to) !== getAddress(req.payTo)) return "wrong recipient";
  const now = Math.floor(Date.now() / 1000);
  if (Number(auth.validBefore) <= now || Number(auth.validAfter) > now) return "authorization not valid now";
  const version = String(req.extra?.version ?? "1");
  const domain = {
    name: "GatewayWalletBatched",
    version,
    chainId: Number(req.network.split(":")[1]),
    verifyingContract: getAddress(String(req.extra?.verifyingContract)),
    ...(version === "2" ? { salt: pad(getAddress(req.asset)) } : {}),
  };
  let ok = false;
  try {
    ok = await verifyTypedData({
    address: getAddress(auth.from),
    domain,
    types: AUTHORIZATION_TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: getAddress(auth.from),
      to: getAddress(auth.to),
      value: BigInt(auth.value),
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce,
    },
    signature,
  });
  } catch {
    ok = false;
  }
  return ok ? null : "invalid signature";
}

function advance(gateway: FakeGateway, transfer: FakeTransfer): void {
  transfer.polls++;
  if (transfer.status === "completed" || transfer.status === "failed") return;
  if (transfer.polls % gateway.pollsPerStep !== 0) return;
  if (gateway.failNonces.has(transfer.nonce) && transfer.status === "batched") {
    transfer.status = "failed";
    return;
  }
  const next = STATUS_STEPS[STATUS_STEPS.indexOf(transfer.status as (typeof STATUS_STEPS)[number]) + 1];
  if (next) transfer.status = next;
  if (transfer.status === "completed") transfer.txHash = `0x${transfer.nonce.slice(2, 66).padEnd(64, "0")}`;
}

export async function startFakeGateway(): Promise<FakeGateway> {
  const settledNonces = new Set<string>();
  const state = {
    transfers: [] as FakeTransfer[],
    verifyCalls: 0,
    settleCalls: 0,
    settleMode: "ok" as FakeGateway["settleMode"],
    balanceAtomic: 10_000_000n,
    pollsPerStep: 1,
    failNonces: new Set<string>(),
  };
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      try {
        if (req.method === "GET" && url.pathname === "/v1/x402/supported") return send(res, 200, SUPPORTED);
        if (req.method === "POST" && url.pathname === "/v1/x402/verify") {
          state.verifyCalls++;
          const body = (await readBody(req)) as { paymentPayload: never; paymentRequirements: Requirements };
          const problem = await checkPayment(body.paymentPayload, body.paymentRequirements);
          const payer = (body.paymentPayload as { payload?: { authorization?: Authorization } }).payload?.authorization?.from;
          return send(res, 200, problem ? { isValid: false, invalidReason: problem } : { isValid: true, payer });
        }
        if (req.method === "POST" && url.pathname === "/v1/x402/settle") {
          state.settleCalls++;
          const body = (await readBody(req)) as { paymentPayload: { payload: { authorization: Authorization } }; paymentRequirements: Requirements };
          const auth = body.paymentPayload.payload.authorization;
          if (state.settleMode === "throw") return send(res, 500, { message: "settlement service unavailable" });
          if (state.settleMode === "fail") return send(res, 200, { success: false, errorReason: "insufficient_balance", transaction: "", network: body.paymentRequirements.network });
          if (settledNonces.has(auth.nonce)) return send(res, 200, { success: false, errorReason: "nonce_already_used", transaction: "", network: body.paymentRequirements.network });
          settledNonces.add(auth.nonce);
          const transfer: FakeTransfer = {
            id: randomUUID(),
            status: "received",
            fromAddress: auth.from,
            toAddress: auth.to,
            amount: auth.value,
            nonce: auth.nonce,
            sendingNetwork: body.paymentRequirements.network,
            txHash: null,
            polls: 0,
          };
          state.transfers.push(transfer);
          state.balanceAtomic -= BigInt(auth.value);
          return send(res, 200, { success: true, transaction: transfer.id, network: transfer.sendingNetwork, payer: auth.from });
        }
        const byId = /^\/v1\/x402\/transfers\/([^/]+)$/.exec(url.pathname);
        if (req.method === "GET" && byId) {
          const transfer = state.transfers.find((t) => t.id === decodeURIComponent(byId[1] ?? ""));
          if (!transfer) return send(res, 404, { message: "not found" });
          advance(gateway, transfer);
          return send(res, 200, transfer);
        }
        if (req.method === "GET" && url.pathname === "/v1/x402/transfers") {
          const from = url.searchParams.get("from")?.toLowerCase();
          const nonce = url.searchParams.get("nonce");
          const found = state.transfers.filter((t) => (!from || t.fromAddress.toLowerCase() === from) && (!nonce || t.nonce === nonce));
          for (const transfer of found) advance(gateway, transfer);
          return send(res, 200, { transfers: found });
        }
        if (req.method === "POST" && url.pathname === "/v1/balances") {
          const atomic = state.balanceAtomic;
          const whole = atomic / 1_000_000n;
          const fraction = (atomic % 1_000_000n).toString().padStart(6, "0");
          return send(res, 200, { token: "USDC", balances: [{ domain: 26, depositor: "", balance: `${whole}.${fraction}`, pendingBatch: "0.000000" }] });
        }
        return send(res, 404, { message: `no route ${req.method} ${url.pathname}` });
      } catch (error) {
        return send(res, 500, { message: (error as Error).message });
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no address");
  const gateway: FakeGateway = Object.assign(state, {
    url: `http://127.0.0.1:${address.port}`,
    server,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
  return gateway;
}
