/**
 * One adapter per shortlisted service in config/services.yaml, by service id. A service is
 * called only for the families services.yaml declares for it; a shortlisted service without an
 * adapter here is an error, never silently skipped.
 */

import type { Adapter } from "../adapters.ts";
import type { Protocol } from "../records.ts";
import type { RunService } from "../runner.ts";
import type { Service, ServicesConfig } from "../services.ts";
import { aisaExaAnswer } from "./aisa-exa-answer.ts";
import { fdFilings } from "./fd-filings.ts";
import { fdIncomeStatements } from "./fd-income-statements.ts";
import { fdInflation } from "./fd-inflation.ts";
import { fdInterestRates } from "./fd-interest-rates.ts";
import { fdYieldCurve } from "./fd-yield-curve.ts";
import { orthogonalAirscale } from "./orthogonal-airscale.ts";
import { orthogonalPerplexity } from "./orthogonal-perplexity.ts";
import { squeezeosFred } from "./squeezeos-fred.ts";

type Factory = (protocol: Protocol, service: Service) => Adapter;

export const ADAPTERS: Readonly<Record<string, Factory>> = {
  "c-f7fd7f97": orthogonalPerplexity,
  "c-f5855c0d": aisaExaAnswer,
  "c-0a40a7a5": orthogonalAirscale,
  "c-80140fc1": (_p, s) => fdIncomeStatements(s),
  "c-61a74007": (_p, s) => fdFilings(s),
  "c-8ed1ecc8": (_p, s) => fdInflation(s),
  "c-855c3bfc": (_p, s) => fdYieldCurve(s),
  "c-f07da905": (_p, s) => fdInterestRates(s),
  "c-03cdf0a3": (_p, s) => squeezeosFred(s),
};

export function adapterFor(protocol: Protocol, service: Service): Adapter {
  const factory = ADAPTERS[service.id];
  if (!factory) throw new Error(`no adapter for shortlisted service ${service.id} (${service.name})`);
  const adapter = factory(protocol, service);
  if (adapter.kind !== service.class) throw new Error(`${service.id}: adapter kind ${adapter.kind}, but services.yaml says ${service.class}`);
  return adapter;
}

/** The shortlist as run services: every one with its adapter and only its declared families. */
export function realServices(protocol: Protocol, config: ServicesConfig, only?: readonly string[]): RunService[] {
  const wanted = only && only.length > 0 ? new Set(only) : null;
  if (wanted) {
    const unknown = [...wanted].filter((id) => !config.services.some((s) => s.id === id));
    if (unknown.length > 0) throw new Error(`not in services.yaml: ${unknown.join(", ")}`);
  }
  return config.services
    .filter((s) => !wanted || wanted.has(s.id))
    .map((s) => ({ id: s.id, endpoint: s.url, rail: s.rail, families: s.families, adapter: adapterFor(protocol, s) }));
}
