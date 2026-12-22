/**
 * Load and validate config/services.yaml: the shortlist picked at the M1 checkpoint.
 *
 * Validation is strict on purpose. A typo in a family or a URL would silently drop questions or
 * pay the wrong endpoint, so any unknown field, missing field or bad value is an error.
 */

import { readFileSync } from "node:fs";

import { parse } from "yaml";

import { FAMILIES, type Family } from "./classify.ts";
import { usdToAtomic } from "./money.ts";

export const SERVICES_VERSION = 1;
export const MIN_SERVICES = 5;
export const MAX_SERVICES = 10;

export type ServiceClassName = "answer" | "data";
export type ServiceRail = "gateway" | "vanilla";

export interface Service {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  /** The API behind a reseller, when there is one. */
  readonly source: string;
  readonly class: ServiceClassName;
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly rail: ServiceRail;
  /** The catalog price when the service was picked, as decimal USD text. */
  readonly listedPriceUsd: string;
  readonly listedPriceAtomic: bigint;
  readonly docs: string;
  readonly families: readonly Family[];
}

export interface ServicesConfig {
  readonly version: number;
  readonly network: string;
  readonly services: readonly Service[];
}

const SERVICE_FIELDS = [
  "id",
  "name",
  "provider",
  "source",
  "class",
  "method",
  "url",
  "rail",
  "listed_price_usd",
  "docs",
  "families",
] as const;

function fail(where: string, message: string): never {
  throw new Error(`services.yaml: ${where}: ${message}`);
}

function text(raw: Record<string, unknown>, field: string, where: string): string {
  const value = raw[field];
  if (typeof value !== "string" || value.trim() === "") fail(where, `${field} must be a non-empty string`);
  return value;
}

function oneOf<T extends string>(raw: Record<string, unknown>, field: string, allowed: readonly T[], where: string): T {
  const value = text(raw, field, where);
  if (!(allowed as readonly string[]).includes(value)) fail(where, `${field} must be one of ${allowed.join(", ")}, got ${JSON.stringify(value)}`);
  return value as T;
}

function httpsUrl(raw: Record<string, unknown>, field: string, where: string): string {
  const value = text(raw, field, where);
  let url: URL;
  try {
    // Path templates such as {series_id} are allowed; the adapter fills them.
    url = new URL(value);
  } catch {
    fail(where, `${field} is not a URL: ${value}`);
  }
  if (url.protocol !== "https:") fail(where, `${field} must use https: ${value}`);
  return value;
}

function parseService(raw: unknown, index: number): Service {
  const where = `services[${index}]`;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) fail(where, "must be a mapping");
  const entry = raw as Record<string, unknown>;
  for (const key of Object.keys(entry)) {
    if (!(SERVICE_FIELDS as readonly string[]).includes(key)) fail(where, `unknown field ${JSON.stringify(key)}`);
  }
  const id = text(entry, "id", where);
  const at = `${where} (${id})`;
  if (!/^c-[0-9a-f]{8}$/.test(id)) fail(at, "id must be a candidate id like c-1234abcd");

  const priceText = text(entry, "listed_price_usd", at);
  let listedPriceAtomic: bigint;
  try {
    listedPriceAtomic = usdToAtomic(priceText);
  } catch (error) {
    fail(at, `listed_price_usd: ${(error as Error).message}`);
  }

  const families = entry.families;
  if (!Array.isArray(families) || families.length === 0) fail(at, "families must be a non-empty list");
  for (const family of families) {
    if (!(FAMILIES as readonly unknown[]).includes(family)) fail(at, `unknown family ${JSON.stringify(family)}`);
  }
  if (new Set(families).size !== families.length) fail(at, "families has duplicates");

  const serviceClass = oneOf(entry, "class", ["answer", "data"] as const, at);
  // An answer service takes any question, so it is scored on every family.
  if (serviceClass === "answer" && families.length !== FAMILIES.length) fail(at, "an answer service claims every family");

  return {
    id,
    name: text(entry, "name", at),
    provider: text(entry, "provider", at),
    source: text(entry, "source", at),
    class: serviceClass,
    method: oneOf(entry, "method", ["GET", "POST"] as const, at),
    url: httpsUrl(entry, "url", at),
    rail: oneOf(entry, "rail", ["gateway", "vanilla"] as const, at),
    listedPriceUsd: priceText,
    listedPriceAtomic,
    docs: httpsUrl(entry, "docs", at),
    families: FAMILIES.filter((family) => families.includes(family)),
  };
}

export function parseServices(source: string): ServicesConfig {
  const raw = parse(source) as Record<string, unknown> | null;
  if (raw === null || typeof raw !== "object") fail("top level", "must be a mapping");
  for (const key of Object.keys(raw)) {
    if (!["version", "network", "services"].includes(key)) fail("top level", `unknown field ${JSON.stringify(key)}`);
  }
  if (raw.version !== SERVICES_VERSION) fail("top level", `version must be ${SERVICES_VERSION}`);
  if (typeof raw.network !== "string" || !/^eip155:\d+$/.test(raw.network)) fail("top level", "network must be a CAIP-2 eip155 id");
  if (!Array.isArray(raw.services)) fail("top level", "services must be a list");
  if (raw.services.length < MIN_SERVICES || raw.services.length > MAX_SERVICES) {
    fail("top level", `pick ${MIN_SERVICES} to ${MAX_SERVICES} services, found ${raw.services.length}`);
  }
  const services = raw.services.map(parseService);
  const seen = new Set<string>();
  for (const service of services) {
    const key = `${service.method} ${service.url}`;
    if (seen.has(service.id) || seen.has(key)) fail(service.id, "listed twice");
    seen.add(service.id);
    seen.add(key);
  }
  return { version: SERVICES_VERSION, network: raw.network, services };
}

export function loadServices(path: string | URL): ServicesConfig {
  return parseServices(readFileSync(path, "utf8"));
}

/** Families that at least one service claims, and those that none does. */
export function familyCoverage(config: ServicesConfig): { covered: Map<Family, string[]>; uncovered: Family[] } {
  const covered = new Map<Family, string[]>();
  for (const service of config.services) {
    for (const family of service.families) covered.set(family, [...(covered.get(family) ?? []), service.id]);
  }
  return { covered, uncovered: FAMILIES.filter((family) => !covered.has(family)) };
}
