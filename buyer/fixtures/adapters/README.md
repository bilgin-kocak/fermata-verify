# Adapter fixtures

One folder per shortlisted service (`config/services.yaml` id). Each `*.json` file is a
**synthetic** response body, written by hand in the shape the provider documents:

| Service | Shape taken from |
|---|---|
| `c-f7fd7f97` Perplexity via Orthogonal | AnyAPI's published output schema for `perplexity.search` |
| `c-f5855c0d` Exa answer via AIsa | AIsa's OpenAPI, `post_exa_answer` |
| `c-0a40a7a5` Airscale via Orthogonal | Airscale's API reference, `POST /v1/airsearch` (its own examples) |
| `c-80140fc1`, `c-61a74007`, `c-8ed1ecc8`, `c-855c3bfc`, `c-f07da905` | Financial Datasets' API reference pages |
| `c-03cdf0a3` SqueezeOS FRED | none published: FRED's observation shape, which the adapter searches for |

Every figure is made up, for the made-up company and dates the mock fixtures use. None is a
recorded response: the rules forbid publishing provider response bodies, and no paid call has
been made on mainnet. Real responses recorded during a paid run stay in `data/private/`.

`challenges.json` is recorded: the public payment terms each service sent in its 402 challenge to
the mainnet dry run of 2026-12-22 (unpaid), from `data/dry-runs/`. The tests check
`config/services.yaml` against it (rail, price, network, asset). The challenges themselves stay in
`data/private/dry-runs/`, because sellers echo the request URL in them.
