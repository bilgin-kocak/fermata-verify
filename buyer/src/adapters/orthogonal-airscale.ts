/**
 * c-0a40a7a5: Airscale airsearch, sold through Orthogonal's nanopayment route.
 *
 * Request (Airscale's API reference for POST /v1/airsearch): a JSON body with `prompt`. The
 * optional `schema` (extra output fields) is not sent, so the answer comes back as text.
 *
 * Response: `{status, response, reasoning, sources, confidence_score, certainty_tag,
 * duration_ms}`. `status` is `success`, `not_found` or `timeout`; Airscale documents that a soft
 * timeout can arrive as 200 with `status: "timeout"`, which is recorded as a failed reply. For
 * `success` and `not_found` the reply is `response`, Airscale's own text, which the checker reads
 * (a not-found text has no ANSWER line, so it scores `no_answer`). An enveloped body
 * (`{success, data}`) is unwrapped.
 */

import { type Adapter, answerText, isObject, readJson, unwrapEnvelope } from "../adapters.ts";
import type { Protocol } from "../records.ts";
import type { Service } from "../services.ts";
import { answerRequest } from "./answer.ts";

export function orthogonalAirscale(protocol: Protocol, service: Service): Adapter {
  return {
    kind: "answer",
    prepare: (question) => answerRequest(protocol, service, question, "prompt"),
    extract: (response) => {
      const body = unwrapEnvelope(readJson(response));
      if (!isObject(body)) throw new Error("response is not a JSON object");
      if (body.status === "timeout") throw new Error("Airscale answered status timeout (a soft timeout, no answer)");
      return answerText(body.response, "response");
    },
  };
}
