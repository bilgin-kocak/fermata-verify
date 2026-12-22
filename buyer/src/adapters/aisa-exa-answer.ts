/**
 * c-f5855c0d: Exa answer, sold by AIsa.
 *
 * The listing's endpoint is /apis/v2/exa/answer. AIsa's published OpenAPI documents the same
 * operation as /apis/v1/exa/answer (operationId post_exa_answer, upstream path /answer); the v2
 * path is the one that answers with an x402 challenge, and is taken to have the same contract.
 *
 * Request: POST a JSON body with `query`, the only required field. `type` (retrieval mode),
 * `text` (full citation text) and `outputSchema` are left at their defaults.
 *
 * Response: `{requestId, answer, citations, costDollars}`, where `answer` is a string (an object
 * only when outputSchema is sent, which we never do). An enveloped body (`{success, data}`) is
 * unwrapped. The reply is `answer`, Exa's own text, which the checker reads.
 */

import { type Adapter, answerText, isObject, readJson, unwrapEnvelope } from "../adapters.ts";
import type { Protocol } from "../records.ts";
import type { Service } from "../services.ts";
import { answerRequest } from "./answer.ts";

export function aisaExaAnswer(protocol: Protocol, service: Service): Adapter {
  return {
    kind: "answer",
    prepare: (question) => answerRequest(protocol, service, question, "query"),
    extract: (response) => {
      const body = unwrapEnvelope(readJson(response));
      if (!isObject(body)) throw new Error("response is not a JSON object");
      return answerText(body.answer, "answer");
    },
  };
}
