# contracts

`ScoreAnchor` commits published run files on Arc. See [docs/ANCHOR.md](../docs/ANCHOR.md).

- `src/ScoreAnchor.sol`: `anchor(bytes32 root, string calldata uri)` emits
  `Anchored(address indexed publisher, bytes32 indexed root, string uri, uint256 timestamp)`.
  It has no owner, no upgrade path, no storage, and can't hold value.
- `test/`: Solidity tests, including a fuzz test. `test/Vm.sol` declares the few cheatcodes they
  use, so there is no forge-std dependency.
- `artifacts/ScoreAnchor.json`: the compiled contract that the anchor tool deploys. CI rebuilds
  the source and fails if this file differs.
- `deployments/<chain>.json`: one record per chain, written by the deploy. It holds the address,
  transaction, block, deployer and the artifact's SHA-256.
- `scripts/artifact.py`: writes or checks the artifact from `out/`.

Built and tested with **Arc Foundry** (`arc-forge`), never upstream Foundry, which tests against
Ethereum's rules. Settings: solc 0.8.39, EVM `osaka` (Arc's baseline), optimizer on with 200 runs.

```bash
arc-forge build && arc-forge test -vv && python3 scripts/artifact.py --check
```

Deploying and anchoring use the buyer's Node tool, which needs no Foundry:

```bash
pnpm -C buyer anchor deploy
```

```bash
pnpm -C buyer anchor anchor --file ../data/runs/<run>/run.json --uri <uri>
```

```bash
pnpm -C buyer anchor verify --file ../data/runs/<run>/run.json
```

| Chain | Address | Deploy transaction |
|---|---|---|
| Arc testnet (`eip155:5042002`) | `0xFd82924Cb8652e2F58f4f3E9e3C6673800882990` | `0x2c257264ba8ff2cf7b89eee29d327ff9ea51ed59ca34f536b096015af2344e83` |
| Arc mainnet (`eip155:5042`) | approved, not deployed yet: it follows the paid run | |
