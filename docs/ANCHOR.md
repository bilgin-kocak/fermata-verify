# Anchoring runs on Arc

Each published run is committed on Arc by one transaction to `ScoreAnchor`. The transaction
carries the run file's **root**, the SHA-256 of the file in canonical form. Anyone holding the file
can recompute the root and find the transaction. If one byte of the published numbers changes, the
root no longer matches.

## The contract

[`contracts/src/ScoreAnchor.sol`](../contracts/src/ScoreAnchor.sol):

```solidity
event Anchored(address indexed publisher, bytes32 indexed root, string uri, uint256 timestamp);
function anchor(bytes32 root, string calldata uri) external;
```

- `anchor` emits `Anchored(msg.sender, root, uri, block.timestamp)`. It refuses a zero root and
  checks nothing else: a reader recomputes the root from the file.
- No owner, no upgrade path, no storage. `anchor` is not payable, and the contract has no receive
  or fallback function, so it can't hold USDC.
- Anyone can anchor. The publisher is the address that sent the transaction, so a reader checks
  that it is ours: the buyer wallet that paid for the run's calls.

It is built with Arc Foundry (`arc-forge`), with solc 0.8.39, EVM `osaka` (Arc's baseline) and the
optimizer at 200 runs. Upstream Foundry tests against Ethereum's rules, so it is not used. The
compiled artifact is committed as
[`contracts/artifacts/ScoreAnchor.json`](../contracts/artifacts/ScoreAnchor.json), and CI rebuilds
the source and fails if the artifact differs. The anchor tool deploys that artifact and checks
that the code at the new address is its runtime code.

## The run file

`uv run fermata-bench run-file --run data/runs/<run> [--keys PATH]`
(`bench/src/fermata_bench/runfile.py`) builds one JSON document from a scored run:

| Field | What it holds |
|---|---|
| `schema` | `fermata-verify/run-file/1` |
| `run_id`, `manifest` | the run's parameters: network, split, services and the families each ran, caps, repetitions, sampling rate, the seed's hash, the buyer address, the notary's public key, the starting balances |
| `freeze` | `data/freeze.json`, for a benchmark run: the hashes of the questions, keys, protocol and code the run followed |
| `questions`, `keys` | the run's questions, and their keys when the run is published with them |
| `calls` | one record per call: price quoted and paid, HTTP status, latency, payment and settlement ids, the response's SHA-256, the verdict and the parsed value, the proof's status and the presentation's SHA-256 |
| `settlements` | each payment's last settlement status and transaction |
| `reconciliation` | the ledger against the change in balances |
| `analysis` | every measure, the picks and the method (`fermata-bench analyze`) |

**Private fields are left out.** Each record goes through an allow-list in `runfile.py`, and a
field that is not on the list is dropped. The run file therefore has none of:

- reply text, or the ANSWER line: only the checker's parsed value goes in;
- response bodies or TLSNotary presentations: only their hashes;
- local file paths and the notary's host;
- the Gateway API's raw transfer records;
- the sampling seed: its hash is in the manifest, so the seed can be checked when it is revealed.

Of the fields kept, only a call's `error` can quote a reply. Node's `JSON.parse` errors quote the
start of the text they failed on, and an adapter's extract error passes them on. Such an error is
published as `extract failed` only, and the full message stays in the private call record. Every
other error is the buyer's own words: payment stage, HTTP status or transport.

## The root

```
root = SHA-256( RFC 8785 canonical form of the run file )
```

RFC 8785, the JSON Canonicalization Scheme (JCS), fixes one byte form for a JSON value:

- no whitespace;
- object members sorted by the UTF-16 code units of their names;
- strings written as ECMAScript's `JSON.stringify` writes them;
- numbers written as ECMAScript writes a double: the shortest form that reads back the same, so
  `1e+21`, `1e-7` and `0.000001`, with `-0` as `0`. NaN and the infinities have no form and are
  refused.

The run file is written in exactly that form, with no trailing newline, so `sha256sum run.json`
gives the root. Python writes it with Trail of Bits' `rfc8785` library. The anchor tool checks it
again in TypeScript, with the reference algorithm from the RFC's appendix, and refuses to anchor
a file whose bytes are not already canonical. A test in each language checks the committed sample
against the other's output.

## Anchoring

```bash
uv run fermata-bench run-file --run data/runs/<run> --keys <keys.jsonl>
```

```bash
pnpm -C buyer anchor anchor --file ../data/runs/<run>/run.json --uri <uri>
```

The tool simulates the call, sends it once and waits for the receipt. It then checks the
`Anchored` event and writes `anchor.json` next to the file:

- network and chain id, contract, transaction, block and block time;
- publisher, root and uri;
- the file's name, and the explorer link.

It never overwrites a record. It signs with the buyer key and goes through the same guard as
every paid run: on mainnet it needs `FERMATA_ALLOW_MAINNET=yes`.

`uri` names the run file. It is a name, not a location, because the results have no public host
yet: `urn:fermata-verify:run:<run_id>`, as in `urn:fermata-verify:run:testnet-m4-2`. An anchor
can't be changed, so a name outlives any host. The published site (M8) serves each run file under
its run id. For mainnet anchors this uri was approved on 2026-12-22, and the tool refuses any other.

## Checking an anchor

```bash
pnpm -C buyer anchor verify --file ../data/runs/testnet-m4-2/run.json
```

This signs nothing. It checks four things:

1. The file's root is the record's.
2. The record's contract is the one in `contracts/deployments/<chain>.json`.
3. The code at that address is the committed artifact's.
4. The transaction holds exactly one `Anchored` event from that contract, with that root, uri and
   publisher.

Without our tools: run `sha256sum run.json`, open the transaction on the explorer, and compare the
hash with the event's second indexed topic, the root.

## Split A and split B

Each run has its own file and its own anchor. A split-B run's manifest names the split-A run it
confirms, and the SHA-256 of the plan it followed. The confirmation (`fermata-bench analyze
--confirm`) is recomputed from the two anchored files.

## Where it is deployed

| Chain | Contract | Deployed in | Gas |
|---|---|---|---|
| Arc testnet | `0xFd82924Cb8652e2F58f4f3E9e3C6673800882990` | `0x2c257264ba8ff2cf7b89eee29d327ff9ea51ed59ca34f536b096015af2344e83` (block 78693889) | 139,583 at 25 gwei: 0.0035 USDC |
| Arc mainnet | approved on 2026-12-22, not deployed yet: it follows the paid run | | |

The testnet sample, `data/runs/testnet-m4-2/run.json`, was a run against mock sellers. It is
anchored in `0x97f8bd5f86782ec10eee29faf25853f19f7a11ebdb95320cb1f90d2645d20fbb` (block 78693939,
25,964 gas: 0.00065 USDC), and `anchor.json` next to it records that.
