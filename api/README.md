# api

A read-only HTTP API and an MCP server over published Fermata Verify results. Both are free and
need no key, and both answer from the same queries (`src/core.ts`). They read a publication root
written by `fermata-bench publish`, once at start, and never write to it.

| Setting | Default | |
|---|---|---|
| `FERMATA_DATA` | `data/published` | the publication root; `data/sample` serves the sample |
| `FERMATA_SITE` | `site/dist`, if built | a site built by `pnpm -C site build`, served at `/` |
| `PORT` | `8787` | |

Answers from the sample (a testnet run against our own mock sellers) carry a `notice` that says
so.

## HTTP

| Route | |
|---|---|
| `GET /v1/tasks` | the question families of the scoring run: unit, tolerance, key source, questions, services scored, pick |
| `GET /v1/scores?family=&split=` | every scored service per family: accuracy and its 95% interval, cost per correct answer, price, latency, rank, run date, settlement transactions. `split` is `A` (default, the scoring run) or `B` (the confirmation run) |
| `GET /v1/recommend?family=&max_price_usd=&min_accuracy=` | the service to pay, below |
| `GET /v1/runs`, `GET /v1/runs/:id` | the published runs; one run's anchor, reconciliation and files with their SHA-256 |
| `GET /data/<path>` | the published files themselves, e.g. `/data/index.json`, `/data/<run_id>/run.json` |
| `GET /v1` | what is here |
| `/mcp` | the MCP server over streamable HTTP |

Errors are JSON with an `error` and, where it helps, a `detail`: 400 for a bad query, 404 for an
unknown family or run.

### recommend

`recommend` does not rank anything. It walks the ranking the frozen rule produced for the family
(`analysis.json`, `recommendation`) and returns the first service that meets your limits:

- `max_price_usd`: the most you pay per call. A service's price is the highest it was paid in the
  run, else the highest it quoted, else its listed price. Compared exactly, in USDC atomic units.
- `min_accuracy`: from 0 to 1. Default: the rule's threshold (0.95). Lower it to accept a service
  that does not qualify.

`considered` lists every service in ranking order with the reasons it was or was not chosen.
`recommendation` (or `null`) carries:
- `service`: its id, name, provider, method and `resource_url`;
- `payment`: scheme, network, asset, pay-to, x402 version, rail, `price_usd`, `amount` in atomic
  units, and `max_amount_usd`;
- `score` and `confirmation`: its split-A numbers, and whether split B confirmed it;
- `evidence`: the run, its root and anchor transaction, the run file, its calls and settlement
  transactions.

The seller's live 402 is what an agent signs. Pay with a cap of `max_amount_usd`, for example
`circle services pay <resource_url> --max-amount <max_amount_usd>`, so that a price raised since
the run is refused rather than paid.

## MCP

The tools are `list_tasks`, `get_scores` (`family`, `split`) and `recommend_service` (`family`,
`max_price_usd`, `min_accuracy`). They are read-only and return what the HTTP routes return, as
text and as structured content. A bad query comes back as a tool error.

Over streamable HTTP, stateless, from a running server:

```bash
claude mcp add --transport http fermata-verify https://<host>/mcp
```

Over stdio, from a checkout:

```bash
claude mcp add fermata-verify --env FERMATA_DATA=/path/to/fermata-verify/data/published -- node /path/to/fermata-verify/api/src/stdio.ts
```

## Run it

```bash
pnpm -C site build -- --data ../data/sample
```

```bash
FERMATA_DATA=../data/sample pnpm -C api start
```

The image at the repository root builds the site and serves it with the API, over the publication
it is given. It holds no secret and needs none:

```bash
docker build -t fermata-verify-sample --build-arg PUBLICATION=data/sample .
```

```bash
docker run -p 8787:8787 fermata-verify-sample
```

Only `.dockerignore`'s allow-list enters the build context, so `.env`, `data/private/` and
unpublished runs never reach the image.

## Tests

`pnpm -C api test`: the queries against the sample, every route over HTTP, path traversal, the
MCP tools in memory, over streamable HTTP and over stdio, and serving a built site.
