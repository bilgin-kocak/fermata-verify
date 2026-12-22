/**
 * c-f7fd7f97: Perplexity search, run by AnyAPI, sold through Orthogonal's nanopayment route.
 *
 * Request (Orthogonal's catalog entry for anyapi /v1/run/perplexity.search): POST a JSON body
 * with `prompt`. The routing fields (`source`, `allowFallbacks`, `ignoreSources`,
 * `preferLatencyUnderMs`, `requireFields`) and the query options (`fields`, `max_items`,
 * `summary`, `jq`, `max_cost_usd`) are left at their defaults.
 *
 * Response (AnyAPI's published output schema for perplexity.search): `{found, data, reason?}`,
 * where `data` is `{prompt, answer, answerMarkdown, citations}` or null, and `found: false` with
 * `reason: "not_found"` is a successful call with no answer. AnyAPI's run envelope may hold that
 * object under `output`, and Orthogonal's run envelope under `data`; both are unwrapped. The reply
 * is `answer`, Perplexity's own text, which the checker reads.
 */

import { type Adapter, isObject, readJson, unwrapEnvelope } from "../adapters.ts";
import type { Protocol } from "../records.ts";
import type { Service } from "../services.ts";
import { answerRequest } from "./answer.ts";

/** AnyAPI's `{found, data}` object, from the body or from an `output` envelope around it. */
function anyapiResult(json: unknown): Record<string, unknown> {
  const body = unwrapEnvelope(json);
  if (isObject(body) && isObject(body.output)) return body.output;
  if (isObject(body)) return body;
  throw new Error("response is not a JSON object");
}

export function orthogonalPerplexity(protocol: Protocol, service: Service): Adapter {
  return {
    kind: "answer",
    prepare: (question) => answerRequest(protocol, service, question, "prompt"),
    extract: (response) => {
      const result = anyapiResult(readJson(response));
      if (result.found === false) {
        throw new Error(`no answer: found is false${typeof result.reason === "string" ? ` (${result.reason})` : ""}`);
      }
      const data = isObject(result.data) ? result.data : result;
      if (typeof data.answer === "string") return data.answer;
      if (typeof data.answerMarkdown === "string") return data.answerMarkdown;
      throw new Error("no answer text in the response");
    },
  };
}
