#!/usr/bin/env node
// A stand-in for the Circle CLI: records each call to $FAKE_CIRCLE_LOG and answers as the CLI
// would, without a wallet or a network. $FAKE_CIRCLE_FAIL=estimate|pay makes that step fail.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_CIRCLE_LOG, `${JSON.stringify(args)}\n`);
const step = args[1] === "inspect" ? "inspect" : args.includes("--estimate") ? "estimate" : "pay";
if (process.env.FAKE_CIRCLE_FAIL === step) {
  console.error(`fake circle: ${step} failed`);
  process.exit(1);
}
const answers = {
  inspect: { url: args[2], input: { type: "object", properties: { series: { type: "string" } } } },
  estimate: { estimate: true, amount: "0.001", network: "eip155:5042002" },
  pay: { status: 200, body: "ANSWER: 4.21" },
};
console.log(JSON.stringify(answers[step]));
