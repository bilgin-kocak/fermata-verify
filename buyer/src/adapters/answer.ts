/**
 * The request every answer service gets: the question and the FORMAT instruction, in the one
 * field the service's API documents for it, and nothing else. Prompts are the same for every
 * answer service (PROTOCOL.md), so no provider option is set: each runs on its defaults, as an
 * agent that only read the listing would call it.
 */

import { promptFor } from "../adapters.ts";
import type { HttpRequest } from "../payer.ts";
import type { Protocol, Question } from "../records.ts";
import type { Service } from "../services.ts";

export function answerRequest(protocol: Protocol, service: Service, question: Question, field: "prompt" | "query"): HttpRequest {
  if (service.method !== "POST") throw new Error(`${service.id}: answer services are called with POST`);
  return {
    url: service.url,
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ [field]: promptFor(protocol, question) }),
  };
}
