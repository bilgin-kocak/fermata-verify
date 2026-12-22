/**
 * One paid call: read the 402, check the caps, sign, send once.
 *
 * Why not `GatewayClient.pay()` (@circle-fin/x402-batching 4.0.0): it pays only Gateway options
 * (SqueezeOS is on the vanilla rail), it throws away the HTTP status, body and PAYMENT-RESPONSE
 * header when a paid call fails, it has no timeout, and it resends a signed request when an
 * `onPaymentResponse` hook asks it to. Here the signing is the SDK's own (`BatchEvmScheme` and
 * `ExactEvmScheme` behind `x402Client`, as `registerBatchScheme` sets them up), and the transport
 * is ours:
 *
 * 1. The unpaid request is retried on network errors, 429, 5xx and an unreadable 402, with
 *    backoff, up to the protocol's `pre_payment_attempts`. No payment exists yet.
 * 2. The Arc USDC option for the service's rail is chosen, and its price is checked against
 *    MAX_PRICE_USD and what is left of MAX_TOTAL_USD. A price above a cap is refused here, before
 *    any key is used.
 * 3. The same checks run again inside the SDK's `onBeforePaymentCreation` hook, on the exact
 *    requirement it is about to sign, and the SDK's own spend control is set to the per-call cap.
 * 4. The signed request is sent once. Whatever happens next (an error status, a timeout, a
 *    dropped connection), it is never resent: the call is recorded as it ended.
 *
 * The send itself is a `SendPaid` transport: `fetch` by default, the TLSNotary prover for a
 * sampled call (`prover.ts`). A transport gets the signed header and sends it at most once.
 */

import { createHash } from "node:crypto";

import { isBatchPayment, supportsBatching } from "@circle-fin/x402-batching";
import { registerBatchScheme } from "@circle-fin/x402-batching/client";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import type { LocalAccount } from "viem";

import { Budget, CapRefusal } from "./budget.ts";
import type { ArcNetwork } from "./networks.ts";
import type { Scheme } from "./records.ts";

export interface HttpRequest {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface PayerDeps {
  readonly fetch: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Wall clock for started_at and finished_at. */
  readonly clock?: () => Date;
  /** Monotonic milliseconds, for latency. */
  readonly now?: () => number;
  readonly unpaidTimeoutMs?: number;
  readonly paidTimeoutMs?: number;
  /** Attempts for the unpaid request (the protocol's pre_payment_attempts). */
  readonly attempts?: number;
  /**
   * Called after signing and before the signed request is sent. The runner journals the call
   * here, so a crash in between can never lead to paying for it again on resume. If it throws,
   * nothing is sent.
   */
  readonly onSigned?: (signed: SignedPayment) => void;
  /** Sends the signed request (once). Defaults to `fetchSend(fetch)`. */
  readonly sendPaid?: SendPaid;
}

/** What the one send of a signed request produced. */
export type PaidSend =
  | {
      readonly kind: "response";
      readonly status: number;
      /** A response header by (case-insensitive) name. */
      readonly header: (name: string) => string | null;
      readonly body: Buffer | null;
      readonly bodyError: string | null;
      readonly latencyS: number;
    }
  | { readonly kind: "failed"; readonly error: string; readonly latencyS: number | null };

/**
 * The defaults Node's fetch adds to every request, with `accept-encoding: identity` in place of
 * compression, which the prover must ask for so the body in the transcript is readable.
 */
const PAID_DEFAULT_HEADERS: Readonly<Record<string, string>> = {
  accept: "*/*",
  "accept-language": "*",
  "sec-fetch-mode": "cors",
  "user-agent": "node",
  "accept-encoding": "identity",
};

/**
 * The headers of a paid request, the same whether it goes through the prover or not, so a seller
 * cannot pick out the sampled calls by their HTTP headers: lowercase names, the request's own
 * headers, the payment header, then fetch's defaults where the request set none. The TLS layer
 * still differs (docs/PORTING_NOTES.md row 52).
 */
export function paidHeaders(request: Readonly<Record<string, string>>, paymentHeader: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(request)) out[name.toLowerCase()] = value;
  out["payment-signature"] = paymentHeader;
  for (const [name, value] of Object.entries(PAID_DEFAULT_HEADERS)) out[name] ??= value;
  return out;
}

/** Sends `headers` (the request's own plus the signed payment header) once, never again. */
export type SendPaid = (request: HttpRequest, headers: Readonly<Record<string, string>>, timeoutMs: number) => Promise<PaidSend>;

/** The default transport: one `fetch`. */
export function fetchSend(fetchFn: typeof fetch, now: () => number = () => performance.now()): SendPaid {
  return async (request, headers, timeoutMs) => {
    const sentAt = now();
    let response: Response;
    try {
      response = await fetchFn(request.url, requestInit(request, headers, timeoutMs));
    } catch (error) {
      return { kind: "failed", error: describeError(error), latencyS: (now() - sentAt) / 1000 };
    }
    let body: Buffer | null = null;
    let bodyError: string | null = null;
    try {
      body = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      bodyError = describeError(error);
    }
    return {
      kind: "response",
      status: response.status,
      header: (name) => response.headers.get(name),
      body,
      bodyError,
      latencyS: (now() - sentAt) / 1000,
    };
  };
}

export interface SignedPayment {
  readonly scheme: Scheme;
  readonly priceAtomic: bigint;
  readonly payer: string;
  readonly nonce: string | null;
  readonly network: string;
  readonly payTo: string;
}

export interface Quote {
  readonly x402Version: number;
  readonly paymentRequired: PaymentRequired;
  readonly requirement: PaymentRequirements;
  readonly priceAtomic: bigint;
  readonly batchingVersion: string | null;
}

export type QuoteResult =
  | { readonly ok: true; readonly quote: Quote; readonly attempts: number }
  /** The endpoint answered without a 402 (no payment asked). */
  | { readonly ok: false; readonly kind: "no_402"; readonly status: number; readonly body: Buffer; readonly attempts: number; readonly error: string }
  | { readonly ok: false; readonly kind: "failed" | "unusable"; readonly attempts: number; readonly error: string; readonly status: number | null };

export interface CallOutcome {
  readonly stage: "refused" | "unpaid_failed" | "signed_not_sent" | "sent";
  readonly scheme: Scheme | null;
  readonly quotedAtomic: bigint | null;
  /** What the call counts as paid. */
  readonly paidAtomic: bigint;
  readonly httpStatus: number | null;
  readonly latencyS: number | null;
  readonly body: Buffer | null;
  readonly contentType: string | null;
  readonly transaction: string | null;
  readonly paymentResponse: unknown;
  readonly x402Version: number | null;
  readonly network: string | null;
  readonly payTo: string | null;
  readonly payer: string | null;
  readonly nonce: string | null;
  readonly batchingVersion: string | null;
  readonly preAttempts: number;
  readonly error: string | null;
  readonly startedAt: string;
  readonly finishedAt: string;
}

const DEFAULT_UNPAID_TIMEOUT_MS = 30_000;
/**
 * A paid call cut off here is paid and lost, so the bound is generous: Airscale documents a
 * 150 s soft timeout, and AnyAPI reports Perplexity search's p99 latency at about 120 s.
 */
const DEFAULT_PAID_TIMEOUT_MS = 180_000;
/** The facilitator's reason when settlement is accepted but not final yet. */
const SETTLEMENT_PENDING = "settlement_pending";

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function describeError(error: unknown): string {
  const err = error as Error & { cause?: { code?: string; message?: string } };
  const cause = err.cause?.code ?? err.cause?.message;
  return cause ? `${err.message} (${cause})` : String(err.message ?? error);
}

function batchingVersion(requirement: PaymentRequirements): string | null {
  const version = requirement.extra?.version;
  return isBatchPayment(requirement) && version !== undefined ? String(version) : null;
}

/**
 * The requirement to pay, from a 402's options: USDC on this Arc network, on the service's rail.
 * For Gateway, the highest batching version the SDK can sign, as `preferHighestBatchingVersion`
 * does.
 */
export function chooseRequirement(
  accepts: readonly PaymentRequirements[],
  network: ArcNetwork,
  rail: Scheme,
): PaymentRequirements | null {
  const onArc = accepts.filter(
    (r) => r.network === network.caip2 && r.asset?.toLowerCase() === network.usdc.toLowerCase() && /^\d+$/.test(r.amount ?? ""),
  );
  if (rail === "gateway") {
    const gateway = onArc.filter(
      (r) =>
        isBatchPayment(r) &&
        supportsBatching(r) &&
        String(r.extra?.verifyingContract ?? "").toLowerCase() === network.gatewayWallet.toLowerCase(),
    );
    gateway.sort((a, b) => Number(batchingVersion(b)) - Number(batchingVersion(a)));
    return gateway[0] ?? null;
  }
  return onArc.find((r) => r.scheme === "exact" && !isBatchPayment(r)) ?? null;
}

function requestInit(request: HttpRequest, headers: Record<string, string>, timeoutMs: number): RequestInit {
  const init: RequestInit = { method: request.method, headers, signal: AbortSignal.timeout(timeoutMs) };
  if (request.body !== undefined) init.body = request.body;
  return init;
}

function retryDelay(response: Response | null, attempt: number): number {
  const retryAfter = Number(response?.headers.get("retry-after"));
  return Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 500 * 2 ** attempt;
}

/** Send the request without payment, retrying what fails before payment, and read the 402. */
export async function quote(request: HttpRequest, network: ArcNetwork, rail: Scheme, deps: PayerDeps): Promise<QuoteResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const attempts = deps.attempts ?? 4;
  let lastError = "no attempt made";
  let lastStatus: number | null = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let response: Response | null = null;
    try {
      response = await deps.fetch(request.url, requestInit(request, { ...request.headers }, deps.unpaidTimeoutMs ?? DEFAULT_UNPAID_TIMEOUT_MS));
    } catch (error) {
      lastError = `unpaid request failed: ${describeError(error)}`;
      lastStatus = null;
      if (attempt < attempts) await sleep(retryDelay(null, attempt));
      continue;
    }
    lastStatus = response.status;
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel();
      lastError = `unpaid request got ${response.status}`;
      if (attempt < attempts) await sleep(retryDelay(response, attempt));
      continue;
    }
    if (response.status !== 402) {
      const body = Buffer.from(await response.arrayBuffer());
      return {
        ok: false,
        kind: "no_402",
        status: response.status,
        body,
        attempts: attempt,
        error: `expected 402 before payment, got ${response.status}`,
      };
    }
    const header = response.headers.get("payment-required");
    await response.body?.cancel();
    let paymentRequired: PaymentRequired;
    try {
      if (!header) throw new Error("no PAYMENT-REQUIRED header (x402 v1 is not supported)");
      paymentRequired = decodePaymentRequiredHeader(header);
      if (paymentRequired.x402Version !== 2) throw new Error(`x402 version ${paymentRequired.x402Version} is not supported`);
      if (!Array.isArray(paymentRequired.accepts)) throw new Error("no accepts list");
    } catch (error) {
      lastError = `unreadable 402: ${describeError(error)}`;
      if (attempt < attempts) await sleep(retryDelay(null, attempt));
      continue;
    }
    const requirement = chooseRequirement(paymentRequired.accepts, network, rail);
    if (!requirement) {
      return {
        ok: false,
        kind: "unusable",
        status: 402,
        attempts: attempt,
        error: `the 402 offers no ${rail} option for USDC on ${network.caip2}`,
      };
    }
    return {
      ok: true,
      attempts: attempt,
      quote: {
        x402Version: 2,
        paymentRequired,
        requirement,
        priceAtomic: BigInt(requirement.amount),
        batchingVersion: batchingVersion(requirement),
      },
    };
  }
  return { ok: false, kind: "failed", attempts, error: lastError, status: lastStatus };
}

/** What signs payments: the SDK's x402Client for this network, with our caps inside it. */
export interface PaymentSigner {
  readonly address: string;
  /** Sign `paymentRequired`, whose one option costs `reservedAtomic`, already reserved in the budget. */
  sign(paymentRequired: PaymentRequired, reservedAtomic: bigint): Promise<PaymentPayload>;
}

/**
 * The SDK's client for one Arc network: Gateway batching and vanilla `exact`, both signed by the
 * buyer account. Each call gets its own client, whose spend control is the per-call cap and whose
 * before-signing hook checks the exact requirement it is about to sign: the reserved price, on
 * this network, in USDC, with the run still within its cap. A requirement that slipped past the
 * transport's checks still cannot be signed.
 */
export function createPaymentSigner(account: LocalAccount, network: ArcNetwork, budget: Budget): PaymentSigner {
  return {
    address: account.address,
    sign(paymentRequired, reservedAtomic) {
      const client = new x402Client();
      client.setSpendControls({
        maxAmountPerPayment: false,
        allowedAssets: [{ network: network.caip2, asset: network.usdc, maxAmountPerPayment: budget.maxPriceAtomic.toString() }],
      });
      registerBatchScheme(client, { signer: account, fallbackScheme: new ExactEvmScheme(account), networks: [network.caip2] });
      client.onBeforePaymentCreation(async ({ selectedRequirements: r }) => {
        if (r.network !== network.caip2) return { abort: true, reason: `network ${r.network}` };
        if (r.asset.toLowerCase() !== network.usdc.toLowerCase()) return { abort: true, reason: `asset ${r.asset}` };
        if (BigInt(r.amount) !== reservedAtomic) return { abort: true, reason: `amount ${r.amount} is not the reserved ${reservedAtomic}` };
        if (!budget.holds(reservedAtomic)) return { abort: true, reason: "over a cap" };
        return undefined;
      });
      return client.createPaymentPayload(paymentRequired);
    },
  };
}

function authorizationOf(payload: PaymentPayload): { from?: string; nonce?: string } {
  const auth = (payload.payload as { authorization?: { from?: string; nonce?: string } }).authorization;
  return auth ?? {};
}

/** Make one call: quote, check caps, sign, send once. Never throws for a call that went wrong. */
export async function payOnce(
  request: HttpRequest,
  network: ArcNetwork,
  rail: Scheme,
  signer: PaymentSigner,
  budget: Budget,
  deps: PayerDeps,
): Promise<CallOutcome> {
  const clock = deps.clock ?? (() => new Date());
  const now = deps.now ?? (() => performance.now());
  const startedAt = clock().toISOString();
  const base = {
    scheme: null,
    quotedAtomic: null,
    paidAtomic: 0n,
    httpStatus: null,
    latencyS: null,
    body: null,
    contentType: null,
    transaction: null,
    paymentResponse: null,
    x402Version: null,
    network: null,
    payTo: null,
    payer: null,
    nonce: null,
    batchingVersion: null,
    startedAt,
  } as const;
  const finish = (fields: Partial<CallOutcome> & Pick<CallOutcome, "stage" | "error" | "preAttempts">): CallOutcome => ({
    ...base,
    ...fields,
    finishedAt: clock().toISOString(),
  });

  const quoted = await quote(request, network, rail, deps);
  if (!quoted.ok) {
    if (quoted.kind === "no_402") {
      return finish({
        stage: "unpaid_failed",
        httpStatus: quoted.status,
        body: quoted.body,
        error: quoted.error,
        preAttempts: quoted.attempts,
      });
    }
    return finish({
      stage: quoted.kind === "unusable" ? "refused" : "unpaid_failed",
      httpStatus: quoted.status,
      error: quoted.error,
      preAttempts: quoted.attempts,
    });
  }
  const { requirement, priceAtomic, paymentRequired, batchingVersion: version } = quoted.quote;
  const quoteFields = {
    quotedAtomic: priceAtomic,
    x402Version: 2,
    network: requirement.network,
    payTo: requirement.payTo,
    batchingVersion: version,
    preAttempts: quoted.attempts,
  };

  // Caps first: a refused price never reaches the signer.
  try {
    budget.reserve(priceAtomic);
  } catch (error) {
    if (error instanceof CapRefusal) return finish({ ...quoteFields, stage: "refused", error: `refused by cap: ${error.message}` });
    throw error;
  }

  let payload: PaymentPayload;
  let header: string;
  try {
    // Hand the SDK only the chosen requirement, so it signs exactly what was checked.
    payload = await signer.sign({ ...paymentRequired, accepts: [requirement] }, priceAtomic);
    header = encodePaymentSignatureHeader(payload);
  } catch (error) {
    // Nothing left the buyer, so the reservation is given back.
    budget.release(priceAtomic);
    return finish({ ...quoteFields, stage: "refused", error: `signing refused or failed: ${describeError(error)}` });
  }
  const scheme: Scheme = isBatchPayment(requirement) ? "gateway" : "vanilla";
  const auth = authorizationOf(payload);
  const signed = { ...quoteFields, scheme, payer: auth.from ?? signer.address, nonce: auth.nonce ?? null };

  try {
    deps.onSigned?.({
      scheme,
      priceAtomic,
      payer: signed.payer,
      nonce: signed.nonce,
      network: requirement.network,
      payTo: requirement.payTo,
    });
  } catch (error) {
    budget.release(priceAtomic);
    return finish({ ...signed, stage: "signed_not_sent", error: `not sent, journal failed: ${describeError(error)}` });
  }

  // From here on the payment exists. One send, never a second.
  const send = deps.sendPaid ?? fetchSend(deps.fetch, now);
  const sent = await send(request, paidHeaders(request.headers, header), deps.paidTimeoutMs ?? DEFAULT_PAID_TIMEOUT_MS);
  if (sent.kind === "failed") {
    return finish({
      ...signed,
      stage: "sent",
      paidAtomic: priceAtomic,
      latencyS: sent.latencyS,
      error: `paid request failed after signing; not retried: ${sent.error}`,
    });
  }
  const response = { status: sent.status, ok: sent.status >= 200 && sent.status < 300, header: sent.header };
  const body = sent.body;
  const bodyError = sent.bodyError === null ? null : `response body failed after payment; not retried: ${sent.bodyError}`;
  const latencyS = sent.latencyS;

  interface SellerReport {
    readonly success?: boolean | undefined;
    readonly transaction?: string | undefined;
    readonly errorReason?: string | undefined;
  }
  let paymentResponse: SellerReport | null = null;
  const responseHeader = response.header("payment-response");
  if (responseHeader) {
    try {
      paymentResponse = decodePaymentResponseHeader(responseHeader) as unknown as SellerReport;
    } catch {
      paymentResponse = { errorReason: "unreadable PAYMENT-RESPONSE header" };
    }
  }

  // What the call counts as paid. A seller that reports a failed (not pending) settlement, or a
  // 402 with no settlement header, took nothing. Anything else is counted until the settlement
  // poller says otherwise.
  let paidAtomic = priceAtomic;
  if (paymentResponse?.success === false && paymentResponse.errorReason !== SETTLEMENT_PENDING) paidAtomic = 0n;
  if (!paymentResponse && response.status === 402) paidAtomic = 0n;

  let error = bodyError;
  if (!error && !response.ok) {
    error =
      paidAtomic === 0n
        ? `payment not taken: HTTP ${response.status}${paymentResponse?.errorReason ? ` (${paymentResponse.errorReason})` : ""}`
        : `HTTP ${response.status} after payment; not retried`;
  }
  return finish({
    ...signed,
    stage: "sent",
    paidAtomic,
    httpStatus: response.status,
    latencyS,
    body,
    contentType: response.header("content-type"),
    transaction: paymentResponse?.transaction ? String(paymentResponse.transaction) : null,
    paymentResponse,
    error,
  });
}
