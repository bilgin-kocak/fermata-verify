/**
 * Read a listing's x402 payment requirements without paying.
 *
 * The request carries no payment header and nothing is ever signed: no key is loaded anywhere in
 * the discovery path. A paid x402 server answers 402 with its requirements, which we parse and
 * keep; we never store the response body.
 *
 * Why not `GatewayClient.supports(url)`: in @circle-fin/x402-batching 4.0.0 it needs a private
 * key to construct, always sends a plain GET with no body, reads only the x402 v2
 * `PAYMENT-REQUIRED` header, and reports only Gateway options. Here we use the listing's own
 * method and a schema-shaped body, read v1 and v2, and keep vanilla options too. Gateway options
 * are still recognised with the SDK's `supportsBatching` (see discovery.ts).
 *
 * Some sellers send a `PAYMENT-REQUIRED` header near 16 KiB, which is Node's default limit for
 * all response headers (fetch then fails with UND_ERR_HEADERS_OVERFLOW). Run with
 * `--max-http-header-size=65536`, as the `discover` script does.
 */

import {
  type ArcOption,
  type DiscoveryItem,
  type HttpDeps,
  type PaymentRequirement,
  DEFAULT_USER_AGENT,
  arcOptions,
  fetchWithBackoff,
} from "./discovery.ts";
import type { ArcNetwork } from "./networks.ts";

export interface ProbeResult {
  readonly url: string;
  readonly method: string;
  /** HTTP status, or null if the request failed. */
  readonly status: number | null;
  /** Where the requirements came from: the v2 header or a v1 JSON body. */
  readonly source: "header" | "body" | null;
  readonly x402Version: number | null;
  readonly arc: ArcOption[];
  readonly error: string | null;
  readonly latencyMs: number;
}

export interface ProbeDeps extends HttpDeps {
  readonly timeoutMs?: number;
}

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

interface ParamSchema {
  readonly example?: unknown;
  readonly default?: unknown;
  readonly enum?: readonly unknown[];
}

/** Fill `{name}` path templates from the input schema's example, default or first enum value. */
export function probeUrl(item: DiscoveryItem): string {
  const input = item.metadata?.input as { pathParams?: { properties?: Record<string, ParamSchema> } } | undefined;
  const properties = input?.pathParams?.properties ?? {};
  return item.resource.replace(/\{([^}/]+)\}/g, (_, name: string) => {
    const schema = properties[name];
    const value = schema?.example ?? schema?.default ?? schema?.enum?.[0] ?? "probe";
    return encodeURIComponent(String(value));
  });
}

interface JsonSchema extends ParamSchema {
  readonly type?: string | readonly string[];
  readonly properties?: Record<string, JsonSchema>;
  readonly required?: readonly string[];
  readonly items?: JsonSchema;
}

/**
 * A small value that satisfies a JSON schema: the schema's example, default or first enum value,
 * else a placeholder of the right type, filling only required object fields. Many servers check
 * the body before the payment, so an empty `{}` gets 400 instead of 402.
 */
export function exampleValue(schema: JsonSchema | undefined, depth = 0): unknown {
  if (!schema) return "probe";
  const given = schema.example ?? schema.default ?? schema.enum?.[0];
  if (given !== undefined) return given;
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
  switch (type) {
    case "object":
      return objectExample(schema, depth);
    case "array":
      return depth < 4 && schema.items ? [exampleValue(schema.items, depth + 1)] : [];
    case "integer":
    case "number":
      return 1;
    case "boolean":
      return false;
    case undefined:
      return schema.properties ? objectExample(schema, depth) : "probe";
    default:
      return "probe";
  }
}

function objectExample(schema: JsonSchema, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (depth >= 4) return out;
  for (const name of schema.required ?? []) out[name] = exampleValue(schema.properties?.[name], depth + 1);
  return out;
}

/** The JSON body for an unpaid probe, built from the listing's input body schema. */
export function probeBody(item: DiscoveryItem): unknown {
  const body = (item.metadata?.input as { body?: JsonSchema } | undefined)?.body;
  return body ? exampleValue({ type: "object", ...body }) : {};
}

function describeError(error: unknown): string {
  const err = error as Error & { cause?: { code?: string; message?: string } };
  const cause = err.cause?.code ?? err.cause?.message;
  return cause ? `${err.message} (${cause})` : err.message;
}

function decodeHeader(value: string): unknown {
  return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
}

interface PaymentRequired {
  readonly x402Version?: number;
  readonly accepts?: readonly PaymentRequirement[];
}

function asPaymentRequired(value: unknown): PaymentRequired | null {
  if (value === null || typeof value !== "object" || !Array.isArray((value as PaymentRequired).accepts)) return null;
  return value as PaymentRequired;
}

/** Send the listing's request once without payment and read what the 402 asks for. */
export async function probe402(item: DiscoveryItem, network: ArcNetwork, deps: ProbeDeps): Promise<ProbeResult> {
  const method = (item.metadata?.method ?? "GET").toUpperCase();
  const url = probeUrl(item);
  const started = performance.now();
  const base = { url, method };
  const elapsed = () => Math.round(performance.now() - started);
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": deps.userAgent ?? DEFAULT_USER_AGENT,
  };
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000) };
  if (BODY_METHODS.has(method)) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(probeBody(item));
  }

  let response: Response;
  try {
    response = await fetchWithBackoff(url, init, deps, 2);
  } catch (error) {
    return { ...base, status: null, source: null, x402Version: null, arc: [], error: describeError(error), latencyMs: elapsed() };
  }
  const status = response.status;
  const done = (fields: Pick<ProbeResult, "source" | "x402Version" | "arc" | "error">): ProbeResult => ({
    ...base,
    status,
    ...fields,
    latencyMs: elapsed(),
  });

  if (status !== 402) {
    await response.body?.cancel();
    return done({ source: null, x402Version: null, arc: [], error: `expected 402, got ${status}` });
  }

  const header = response.headers.get("payment-required");
  if (header) {
    await response.body?.cancel();
    let parsed: PaymentRequired | null;
    try {
      parsed = asPaymentRequired(decodeHeader(header));
    } catch {
      parsed = null;
    }
    if (!parsed) return done({ source: "header", x402Version: null, arc: [], error: "unreadable PAYMENT-REQUIRED header" });
    return done({
      source: "header",
      x402Version: parsed.x402Version ?? 2,
      arc: arcOptions(parsed.accepts, network),
      error: null,
    });
  }

  // x402 v1 puts the requirements in the JSON body of the 402.
  let parsed: PaymentRequired | null = null;
  try {
    parsed = asPaymentRequired(await response.json());
  } catch {
    parsed = null;
  }
  if (!parsed) return done({ source: null, x402Version: null, arc: [], error: "402 without readable payment requirements" });
  return done({
    source: "body",
    x402Version: parsed.x402Version ?? 1,
    arc: arcOptions(parsed.accepts, network),
    error: null,
  });
}

/**
 * Group probes by registrable domain, not host: one provider often serves each endpoint from its
 * own subdomain (a.example.xyz, b.example.xyz), and the limit is per provider.
 */
export function siteKey(resource: string): string {
  return new URL(resource).hostname.split(".").slice(-2).join(".");
}

/**
 * Run `task` over `items` with at most `perKey` tasks in flight for any one key (a host) and at
 * most `total` overall. Results keep the input order.
 */
export async function mapLimited<T, R>(
  items: readonly T[],
  key: (item: T) => string,
  perKey: number,
  total: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const active = new Map<string, number>();
  const waiting = items.map((item, index) => ({ item, index, key: key(item) }));
  let running = 0;
  return new Promise((resolve, reject) => {
    const pump = () => {
      if (waiting.length === 0 && running === 0) return resolve(results);
      for (let i = 0; i < waiting.length && running < total; ) {
        const next = waiting[i]!;
        if ((active.get(next.key) ?? 0) >= perKey) {
          i++;
          continue;
        }
        waiting.splice(i, 1);
        running++;
        active.set(next.key, (active.get(next.key) ?? 0) + 1);
        task(next.item).then(
          (result) => {
            results[next.index] = result;
            running--;
            active.set(next.key, (active.get(next.key) ?? 1) - 1);
            pump();
          },
          reject,
        );
      }
    };
    pump();
  });
}
