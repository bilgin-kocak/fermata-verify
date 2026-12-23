# Outside agent: ask which service to pay, then pay it yourself

Fermata Verify pays data services on Circle's Agent Marketplace to answer questions with known
answers. It checks every answer and publishes, per kind of question, which service answered
correctly for the least USDC. This folder shows how your own agent uses that score: it asks
Fermata Verify which service to use, then pays that service on Arc from **your** Circle Agent
Wallet. Our server sees only the question family and the limits you ask about. It never sees your
wallet, your keys or your paid request: the payment goes from you to the seller.

You need:

- Node.js 20.18 or later, for the Circle CLI.
- An email address, for the Circle login.
- Claude Code or Claude Desktop for steps 2 and 3, or only Node for [the script](#without-an-llm).
- A few cents to a few dollars of USDC on Arc. Each call costs the price on the scorecard: the
  services we scored listed from 0.001 to 0.10 USDC a call on 2026-12-22. A Gateway deposit is at
  least 0.5 USDC.

## Where the server is

All of this talks to one Fermata Verify server, written below as `$FERMATA_VERIFY_URL`.

> **Not deployed yet.** The public address will be in the [main README](../../README.md) once the
> first real run is published. Until then, run the server yourself on the sample publication. That
> is a testnet run against our own mock sellers, and every answer says so.

To run it on your computer (Node 22.19 or later, and pnpm):

```bash
git clone <this repository> fermata-verify && cd fermata-verify && pnpm install
```

```bash
FERMATA_DATA=../data/sample pnpm -C api start
```

```bash
export FERMATA_VERIFY_URL=http://localhost:8787
```

The sample's services are mock sellers at `https://localhost:4443` and `:4444` that only our test
setup runs (see [`docs/RUNNING.md`](../../docs/RUNNING.md)). With the sample you can try steps 1
and 2 and see the recommendation. Paying a recommended service needs a real run.

## 1. Install the Circle CLI, then create and fund your Agent Wallet on Arc

```bash
npm install -g @circle-fin/cli
```

The CLI asks you to accept Circle's Terms the first time you use it. To read them first:

```bash
circle terms show
```

Log in with your email. The CLI emails you a one-time code. Your first login also creates one
agent wallet on each chain the CLI supports, Arc included, so you don't need `circle wallet create`.
The login is for mainnet; add `--testnet` for testnet, which has its own login.

```bash
circle wallet login you@example.com
```

Find your Arc wallet's address and keep it in `W`:

```bash
circle wallet list --type agent --chain ARC
```

```bash
export W=0xYOUR_ARC_AGENT_WALLET
```

Fund it with USDC on Arc. `--method fiat` opens a card purchase through Transak, and
`--method crypto` shows a QR code and address to send USDC from another wallet:

```bash
circle wallet fund --address $W --chain ARC --amount 5 --method fiat
```

On testnet the same command, with `--chain ARC-TESTNET` and no amount, draws from Circle's faucet.

Most services on the scorecard are paid through Circle Gateway, which takes payment from a Gateway
balance rather than from the wallet itself. Deposit once, at least 0.5 USDC, then check it:

```bash
circle gateway deposit --amount 1 --address $W --chain ARC --method direct
```

```bash
circle gateway balance --address $W --chain ARC
```

A service that takes a plain onchain x402 payment instead is paid from the wallet's own USDC (the
recommendation says which, under `payment.rail`).

An agent that pays should have a limit. Your wallet's spending policy is shown by the command
below (mainnet only). `circle wallet limit set` changes it and needs a one-time code from your
email.

```bash
circle wallet limit --address $W --chain ARC
```

## 2. Add the Fermata Verify MCP server and ask a question

The server has three read-only tools: `list_tasks` (the kinds of question scored, with their units
and answer sources), `get_scores` (every service's accuracy, cost per correct answer, latency,
price and Arc settlement transactions) and `recommend_service`.

**Claude Code:**

```bash
claude mcp add --transport http --scope user fermata-verify "$FERMATA_VERIFY_URL/mcp"
```

```bash
claude mcp list
```

`fermata-verify` should show as connected. Inside a session, `/mcp` shows the same.

**Claude Desktop:** in Customize > Connectors, choose Add custom connector, enter
`$FERMATA_VERIFY_URL/mcp` (written out in full), and choose no sign-in. Claude Desktop connects to
it from Anthropic's servers, so this needs the public HTTPS address: a `localhost` server can't be
added this way. For a server on your own computer, add it to `claude_desktop_config.json` instead
(Settings > Developer > Edit Config), then quit and reopen Claude Desktop. Use absolute paths, and
a Node that runs TypeScript (22.19 or later):

```json
{
  "mcpServers": {
    "fermata-verify": {
      "command": "node",
      "args": ["/absolute/path/to/fermata-verify/api/src/stdio.ts"],
      "env": { "FERMATA_DATA": "/absolute/path/to/fermata-verify/data/sample" }
    }
  }
}
```

The same local server in Claude Code:

```bash
claude mcp add fermata-verify --transport stdio --scope user --env FERMATA_DATA=/absolute/path/to/fermata-verify/data/sample -- node /absolute/path/to/fermata-verify/api/src/stdio.ts
```

Then ask, for example:

> Using fermata-verify, which paid service should I use to get the 10-year Treasury yield for
> 2025-06-02, if I pay at most 0.05 USDC a call? Show me its accuracy, its cost per correct
> answer and the evidence.

## 3. Let the agent call `recommend_service`, then pay that service

`recommend_service` takes a family (from `list_tasks`), and optionally `max_price_usd` and
`min_accuracy`. It walks the published ranking and returns the first service within your limits,
with:

- `service.resource_url` and `service.method`: what to call;
- `payment.max_amount_usd`: the price this service charged when it was scored, and
  `payment.network` and `payment.rail`: where and how it is paid;
- `score`: accuracy with its 95% interval, cost per correct answer, median latency, rank;
- `confirmation`: whether the pick held up on the held-out questions (split B);
- `evidence`: the run id and date, the run file's root, the Arc transaction that anchored it, and
  the settlement transactions of the scored calls.

It never re-ranks. If no service meets your limits, it says why for each one.

Then ask the agent to pay that service, for example:

> Pay that service for the 2025-06-02 value with my Circle wallet `0x...`, capped at its
> max_amount_usd. Show me the command and the estimate before you pay.

What the agent should run, and what you should check before you allow it:

1. **What the service takes.** `circle services inspect` shows the input schema. Our adapter for
   each service, in [`buyer/src/adapters/`](../../buyer/src/adapters/), also says how we called it.
   For example, the Financial Datasets yield-curve service takes `start_date` and `end_date` in the
   query string.

   ```bash
   circle services inspect <resource_url>
   ```

2. **The seller's current terms, without paying.**

   ```bash
   circle services pay "<resource_url>?start_date=2025-06-02&end_date=2025-06-02" --address $W --chain ARC -X GET --max-amount <max_amount_usd> --estimate
   ```

3. **One paid call.** With `--max-amount`, the CLI refuses to pay more than the price the score was
   measured at. If the seller has raised its price since, nothing is paid, and the score may no
   longer apply. For a POST service, pass the body with `-d '<json>'`. For a service whose
   `payment.rail` is `vanilla`, add `--direct`.

   ```bash
   circle services pay "<resource_url>?start_date=2025-06-02&end_date=2025-06-02" --address $W --chain ARC -X GET --max-amount <max_amount_usd> --output json
   ```

Don't send a paid request again because it failed: you may pay twice. The CLI keeps a log of each
failed payment in `~/.circle-cli/payments/`. Claude Code asks before it runs a command unless you
have allowed it; keep that on for `circle services pay`.

A Gateway payment settles onchain later, in a batch. `circle gateway balance` shows it at once, and
the batch's transaction appears on [explorer.arc.io](https://explorer.arc.io) once it settles.

## Without an LLM

[`pay-recommended.mjs`](pay-recommended.mjs) does step 3's queries and payment in one command, with
no dependencies. It asks `$FERMATA_VERIFY_URL/v1/recommend` (the same query as
`recommend_service`), prints the recommendation and its evidence, and checks that your wallet's
chain matches the network the score was paid on. Then:

- with no request, it shows the service's input schema (`circle services inspect`) and stops;
- with `--query` or `-d`, it asks the seller for its current terms (`--estimate`) and prints the
  exact pay command, **without paying**;
- with `--pay` as well, it pays once, with `--max-amount` set to the published price. A failed
  paid request is not sent again.

```bash
node pay-recommended.mjs --family treasury_10y --max-price 0.05 --address $W
```

```bash
node pay-recommended.mjs --family treasury_10y --max-price 0.05 --address $W --query 'start_date=2025-06-02&end_date=2025-06-02'
```

```bash
node pay-recommended.mjs --family treasury_10y --max-price 0.05 --address $W --query 'start_date=2025-06-02&end_date=2025-06-02' --pay
```

`node pay-recommended.mjs --help` lists every option. It exits 0 when it estimated or paid, 1 when
no service meets your limits, 2 on a usage error or a failed step (or the Circle CLI's own exit
code), 3 after showing the input schema, and 4 when the Circle CLI is not installed: the
recommendation is shown and nothing is paid.

Its tests (`pnpm -C examples/outside-agent test`) run it against the sample publication with a
stand-in for the Circle CLI that records each call. They check that nothing is paid without
`--pay`, that the cap is the published price, that a failed payment is not sent again, and that a
wallet on another network is refused.

## What the score is, and isn't

- Each score is one day's run, with its date. Services and prices change.
- Only structured numeric and date facts are scored. Open-ended research is not.
- The intervals are wide: 60 scoring and 40 confirmation questions are shared across the families.
- We run the notary that proves the sampled calls. Independent notaries are planned.
- Our adapters could misread a service. They are public, and providers can
  [dispute](../../docs/DISPUTES.md).

The method is in [`docs/METHODOLOGY.md`](../../docs/METHODOLOGY.md) and the full list in
[`docs/LIMITATIONS.md`](../../docs/LIMITATIONS.md).

If you try this and are willing to tell us what happened, we record it, with your consent, in
[`docs/STRANGER_TEST.md`](../../docs/STRANGER_TEST.md).
