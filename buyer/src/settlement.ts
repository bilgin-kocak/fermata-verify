/**
 * Following payments until they settle, and reading balances for the reconciliation.
 *
 * - Gateway: `transaction` from the seller's PAYMENT-RESPONSE is logged raw. When it is a
 *   transfer id (a UUID), it is looked up with GET /v1/x402/transfers/{id}, as
 *   `GatewayClient.getTransferById` does. Otherwise the transfer is found by the authorization's
 *   payer and nonce with GET /v1/x402/transfers?from=&nonce=, as `searchTransfers` does. Its
 *   status goes received → batched → confirmed → completed, or failed.
 * - Vanilla `exact`: `transaction` is an Arc transaction hash; its receipt says whether it
 *   succeeded.
 *
 * None of this needs the buyer's key: the SDK's lookups send no credentials either, so these are
 * plain requests with an injectable fetch.
 */

import type { ArcNetwork } from "./networks.ts";
import { appendJsonl, type CallRecord, readJsonl } from "./records.ts";

export const FINAL_STATUSES = new Set(["completed", "failed"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

export interface SettlementDeps {
  readonly fetch: typeof fetch;
  readonly network: ArcNetwork;
  readonly rpcUrl: string;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly clock?: () => Date;
}

export interface SettlementUpdate {
  readonly run_id: string;
  readonly service_id: string;
  readonly question_id: string;
  readonly rep: number;
  readonly transfer_id: string | null;
  readonly settlement_status: string;
  readonly settlement_tx: string | null;
  readonly checked_at: string;
  /** The transfer or receipt as returned, minus nothing: its shape may change. */
  readonly raw: unknown;
  readonly error: string | null;
}

async function getJson(deps: SettlementDeps, url: string, init?: RequestInit): Promise<unknown> {
  const response = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${url}: HTTP ${response.status} ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

interface Transfer {
  readonly id?: string;
  readonly status?: string;
  readonly txHash?: string | null;
  readonly transactionHash?: string | null;
  readonly [key: string]: unknown;
}

function fromTransfer(transfer: Transfer): Pick<SettlementUpdate, "transfer_id" | "settlement_status" | "settlement_tx"> {
  return {
    transfer_id: transfer.id ?? null,
    settlement_status: transfer.status ?? "unknown",
    settlement_tx: transfer.txHash ?? transfer.transactionHash ?? null,
  };
}

/** The current settlement state of one paid call. */
export async function checkSettlement(record: CallRecord, deps: SettlementDeps): Promise<Omit<SettlementUpdate, "checked_at">> {
  const base = { run_id: record.run_id, service_id: record.service_id, question_id: record.question_id, rep: record.rep };
  const api = `${deps.network.gatewayApi}/v1/x402/transfers`;
  try {
    if (record.scheme === "gateway") {
      const transferId = record.transfer_id ?? (record.transaction && UUID.test(record.transaction) ? record.transaction : null);
      if (transferId) {
        const transfer = (await getJson(deps, `${api}/${encodeURIComponent(transferId)}`)) as Transfer;
        return { ...base, ...fromTransfer(transfer), raw: transfer, error: null };
      }
      const payer = record.payment?.payer;
      const nonce = record.payment?.nonce;
      if (!payer || !nonce) {
        return { ...base, transfer_id: null, settlement_status: "unknown", settlement_tx: null, raw: null, error: "no transfer id, payer or nonce to look it up by" };
      }
      const query = new URLSearchParams({ from: payer, nonce, network: deps.network.caip2 });
      const found = (await getJson(deps, `${api}?${query.toString().replaceAll("%3A", ":")}`)) as { transfers?: Transfer[] };
      const transfer = found.transfers?.[0];
      if (!transfer) return { ...base, transfer_id: null, settlement_status: "not_found", settlement_tx: null, raw: found, error: null };
      return { ...base, ...fromTransfer(transfer), raw: transfer, error: null };
    }
    if (record.scheme === "vanilla") {
      if (!record.transaction || !TX_HASH.test(record.transaction)) {
        return { ...base, transfer_id: null, settlement_status: "unknown", settlement_tx: null, raw: null, error: "no transaction hash" };
      }
      const reply = (await getJson(deps, deps.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [record.transaction] }),
      })) as { result?: { status?: string } | null; error?: { message?: string } };
      if (reply.error) throw new Error(`RPC: ${reply.error.message ?? "error"}`);
      const status = reply.result?.status === "0x1" ? "completed" : reply.result?.status === "0x0" ? "failed" : "pending";
      return { ...base, transfer_id: null, settlement_status: status, settlement_tx: record.transaction, raw: reply.result ?? null, error: null };
    }
    return { ...base, transfer_id: null, settlement_status: "none", settlement_tx: null, raw: null, error: "nothing was paid" };
  } catch (error) {
    return { ...base, transfer_id: null, settlement_status: "unknown", settlement_tx: null, raw: null, error: (error as Error).message };
  }
}

/** Calls worth following: something was sent with a payment that may have moved money. */
export function needsSettlement(record: CallRecord): boolean {
  return record.scheme !== null && record.payment?.stage === "sent" && record.paid_usd !== "0.000000";
}

/** The latest settlement update for each call, by triple. */
export function latestSettlements(path: string): Map<string, SettlementUpdate> {
  const out = new Map<string, SettlementUpdate>();
  for (const update of readJsonl<SettlementUpdate>(path)) {
    out.set(`${update.service_id}\u0000${update.question_id}\u0000${update.rep}`, update);
  }
  return out;
}

export interface PollOptions {
  readonly rounds: number;
  readonly intervalMs: number;
  readonly log?: (line: string) => void;
}

/**
 * Follow every paid call in a ledger until its settlement is completed or failed, or the rounds
 * run out. Each change is appended to the settlements file, so polling can stop and resume.
 */
export async function pollSettlements(
  ledgerPath: string,
  settlementsPath: string,
  deps: SettlementDeps,
  options: PollOptions,
): Promise<{ readonly final: number; readonly pending: number }> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const clock = deps.clock ?? (() => new Date());
  const records = readJsonl<CallRecord>(ledgerPath).filter(needsSettlement);
  const latest = latestSettlements(settlementsPath);
  const keyOf = (r: CallRecord) => `${r.service_id}\u0000${r.question_id}\u0000${r.rep}`;
  let open = records.filter((r) => !FINAL_STATUSES.has(latest.get(keyOf(r))?.settlement_status ?? ""));
  for (let round = 1; round <= options.rounds && open.length > 0; round++) {
    const still: CallRecord[] = [];
    for (const record of open) {
      const update = { ...(await checkSettlement(record, deps)), checked_at: clock().toISOString() };
      const previous = latest.get(keyOf(record));
      if (
        !previous ||
        previous.settlement_status !== update.settlement_status ||
        previous.settlement_tx !== update.settlement_tx ||
        previous.transfer_id !== update.transfer_id
      ) {
        appendJsonl(settlementsPath, update);
        latest.set(keyOf(record), update);
        options.log?.(`${record.service_id} ${record.question_id} rep ${record.rep}: ${update.settlement_status}${update.error ? ` (${update.error})` : ""}`);
      }
      if (!FINAL_STATUSES.has(update.settlement_status)) still.push(record);
    }
    open = still;
    if (open.length > 0 && round < options.rounds) await sleep(options.intervalMs);
  }
  return { final: records.length - open.length, pending: open.length };
}

export interface Balances {
  /** Gateway balance (available + withdrawing, as the SDK's getBalances counts it), atomic USDC. */
  readonly gatewayAtomic: bigint;
  /**
   * The Gateway API's `pendingBatch` for the depositor, atomic USDC. The SDK ignores this field
   * and its meaning is not documented; it is recorded so the reconciliation can show it.
   */
  readonly pendingBatchAtomic: bigint;
  /** The balances entry exactly as the Gateway API returned it. */
  readonly gatewayRaw: unknown;
  /** ERC-20 USDC in the wallet itself, atomic (6 decimals). */
  readonly walletAtomic: bigint;
  readonly read_at: string;
}

function decimalToAtomic(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6})\d*)?$/.exec(text.trim());
  if (!match) throw new Error(`not a balance: ${JSON.stringify(text)}`);
  return BigInt(match[1] ?? "0") * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
}

/** The buyer's Gateway and wallet USDC balances, read without its key. */
export async function readBalances(address: string, deps: SettlementDeps): Promise<Balances> {
  const gateway = (await getJson(deps, `${deps.network.gatewayApi}/v1/balances`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "USDC", sources: [{ depositor: address, domain: deps.network.gatewayDomain }] }),
  })) as { balances?: { balance?: string; withdrawing?: string; pendingBatch?: string }[] };
  const row = gateway.balances?.[0];
  if (!row?.balance) throw new Error("Gateway API returned no balance for the buyer");
  const gatewayAtomic = decimalToAtomic(row.balance) + decimalToAtomic(row.withdrawing ?? "0");
  const data = `0x70a08231${address.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;
  const reply = (await getJson(deps, deps.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: deps.network.usdc, data }, "latest"] }),
  })) as { result?: string; error?: { message?: string } };
  if (!reply.result) throw new Error(`USDC balanceOf failed: ${reply.error?.message ?? "no result"}`);
  return {
    gatewayAtomic,
    pendingBatchAtomic: decimalToAtomic(row.pendingBatch ?? "0"),
    gatewayRaw: row,
    walletAtomic: BigInt(reply.result),
    read_at: (deps.clock ?? (() => new Date()))().toISOString(),
  };
}
