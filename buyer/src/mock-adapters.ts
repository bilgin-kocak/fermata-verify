/**
 * Adapters and services for the four mock sellers (`mock-sellers.ts`).
 */

import { type Adapter, promptFor, readJson, renderAnswer, seriesOf } from "./adapters.ts";
import { FAMILIES } from "./classify.ts";
import type { MockSellerName } from "./mock-sellers.ts";
import type { Protocol, Question } from "./records.ts";
import type { RunService } from "./runner.ts";

function answerAdapter(protocol: Protocol, url: string): Adapter {
  return {
    kind: "answer",
    prepare: (question: Question) => ({
      url,
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ prompt: promptFor(protocol, question) }),
    }),
    extract: (response) => {
      const answer = (readJson(response) as { answer?: unknown }).answer;
      if (typeof answer !== "string") throw new Error("no answer text in the response");
      return answer;
    },
  };
}

function dataAdapter(url: string): Adapter {
  return {
    kind: "data",
    prepare: (question: Question) => {
      const { id, period } = seriesOf(question);
      const query = new URLSearchParams({ series: id, period });
      return { url: `${url}?${query}`, method: "GET", headers: { accept: "application/json" } };
    },
    extract: (response) => {
      const value = (readJson(response) as { value?: string | number | null }).value;
      return renderAnswer(value);
    },
  };
}

/** One RunService per mock seller at `baseUrl`, claiming every family. */
export function mockServices(protocol: Protocol, baseUrl: string, names: readonly MockSellerName[]): RunService[] {
  const services: Record<MockSellerName, RunService> = {
    answer: { id: "mock-answer", endpoint: `${baseUrl}/answer`, rail: "gateway", families: FAMILIES, adapter: answerAdapter(protocol, `${baseUrl}/answer`) },
    data: { id: "mock-data", endpoint: `${baseUrl}/data`, rail: "gateway", families: FAMILIES, adapter: dataAdapter(`${baseUrl}/data`) },
    "fails-after-payment": {
      id: "mock-fails-after-payment",
      endpoint: `${baseUrl}/fails-after-payment`,
      rail: "gateway",
      families: FAMILIES,
      adapter: answerAdapter(protocol, `${baseUrl}/fails-after-payment`),
    },
    "wrong-period": {
      id: "mock-wrong-period",
      endpoint: `${baseUrl}/wrong-period`,
      rail: "gateway",
      families: FAMILIES,
      adapter: dataAdapter(`${baseUrl}/wrong-period`),
    },
  };
  return names.map((name) => services[name]);
}
