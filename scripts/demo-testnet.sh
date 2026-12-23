#!/usr/bin/env bash
# The grant demo on Arc testnet, in one command: our HTTPS test sellers behind Circle's Gateway
# seller middleware, the buyer paying each call with Gateway nanopayments, a sample of calls
# proved with TLSNotary through our notary, every payment followed to its Arc settlement
# transaction, the ledger reconciled with the Gateway balance, the answers scored, and the run
# file anchored on Arc testnet.
#
#   scripts/demo-testnet.sh [--pause] [--reps N] [--k K]
#
# --pause waits for Enter between parts, for recording. Testnet only: the script sets
# FERMATA_CHAIN=arcTestnet and clears FERMATA_ALLOW_MAINNET and BUYER_PRIVATE_KEY for every
# command, so the buyer uses the testnet key in data/private/testnet/ and nothing can reach
# mainnet. It needs data/private/testnet/ (buyer and seller keys, the buyer funded on Arc
# testnet), data/private/mock-tls/ (from attest/scripts/gen-test-ca.sh), data/private/notary.key
# and the attestor built (cd attest && cargo build --release --locked). Works with macOS's bash 3.2.
set -euo pipefail

cd "$(dirname "$0")/.."
PAUSE=0 REPS=1 K=3
while [ $# -gt 0 ]; do
  case "$1" in
    --pause) PAUSE=1 ;;
    --reps) REPS=$2; shift ;;
    --k) K=$2; shift ;;
    *) echo "usage: $0 [--pause] [--reps N] [--k K]" >&2; exit 2 ;;
  esac
  shift
done

export FERMATA_CHAIN=arcTestnet FERMATA_ALLOW_MAINNET= BUYER_PRIVATE_KEY=
TLS=data/private/mock-tls
BIN=attest/target/release/fermata-attest
EXPLORER=https://explorer.testnet.arc.io
RUN_ID=${RUN_ID:-testnet-demo-$(date -u +%Y%m%d-%H%M%S)}
LOGS=$(mktemp -d)
PIDS=""

die() { echo "demo: $*" >&2; exit 1; }
part() {
  if [ "$PAUSE" = 1 ]; then printf '\n(press Enter) '; read -r _; fi
  printf '\n\033[1m== %s\033[0m\n' "$*"
}
cleanup() {
  for pid in $PIDS; do kill "$pid" 2>/dev/null || true; done
  rm -rf "$LOGS"
}
trap cleanup EXIT

for f in data/private/testnet/buyer.key data/private/testnet/seller.key data/private/notary.key \
  "$TLS/ca.pem" "$TLS/server.pem" "$TLS/server-key.pem"; do
  [ -f "$f" ] || die "missing $f (see docs/RUN_WITH_CLAUDE.md)"
done
[ -x "$BIN" ] || die "build the attestor first: (cd attest && cargo build --release --locked)"
[ ! -e "data/runs/$RUN_ID" ] || die "data/runs/$RUN_ID exists; set RUN_ID to another name"

wait_for() { # url, name
  for _ in $(seq 1 60); do
    if curl -sk -o /dev/null "$1"; then return 0; fi
    sleep 0.5
  done
  die "$2 did not start; its log: $(cat "$LOGS"/*.log 2>/dev/null | tail -n 20)"
}

part "1. The buyer on Arc testnet ($FERMATA_CHAIN)"
pnpm -s -C buyer wallet balances buyer

part "2. Our notary and our HTTPS test sellers (Circle's createGatewayMiddleware)"
"$BIN" notary --key-file data/private/notary.key --ca "$TLS/ca.pem" >"$LOGS/notary.log" 2>&1 &
PIDS="$PIDS $!"
pnpm -s -C buyer mock-sellers --port 4443 --tls-dir "../$TLS" --tls13-port 4444 >"$LOGS/sellers.log" 2>&1 &
PIDS="$PIDS $!"
wait_for https://localhost:4443/ "the sellers"
sleep 1
echo "notary public key: $("$BIN" pubkey --key-file data/private/notary.key)"
sed -n '1,12p' "$LOGS/sellers.log"

part "3. Paid calls: price read from each 402, caps checked, one signed Gateway payment, a sample proved"
pnpm -s -C buyer run run --mocks https://localhost:4443 --mocks-tls13 https://localhost:4444 \
  --mocks-ca "../$TLS/ca.pem" --run-id "$RUN_ID" --reps "$REPS" --k "$K" --prove --poll-rounds 6

part "4. Every payment followed to its Arc settlement transaction"
open_count() {
  node -e '
    const fs = require("fs"); const last = new Map();
    for (const l of fs.readFileSync(process.argv[1], "utf8").split("\n")) if (l) { const r = JSON.parse(l); last.set(r.transfer_id, r); }
    console.log([...last.values()].filter(r => r.settlement_status !== "completed" && r.settlement_status !== "failed").length);
  ' "data/runs/$RUN_ID/settlements.jsonl"
}
for _ in $(seq 1 12); do
  [ "$(open_count)" = 0 ] && break
  echo "$(open_count) transfer(s) still waiting for their batch; polling again"
  pnpm -s -C buyer run run poll --run-id "$RUN_ID" --poll-rounds 6 --poll-interval 10
done
node -e '
  const fs = require("fs"); const last = new Map();
  for (const l of fs.readFileSync(process.argv[1], "utf8").split("\n")) if (l) { const r = JSON.parse(l); last.set(r.transfer_id, r); }
  const by = {}; const txs = new Set();
  for (const r of last.values()) { by[r.settlement_status] = (by[r.settlement_status] || 0) + 1; if (r.settlement_tx) txs.add(r.settlement_tx); }
  console.log("transfers by status:", JSON.stringify(by));
  for (const tx of txs) console.log("settlement tx:", process.argv[2] + "/tx/" + tx);
' "data/runs/$RUN_ID/settlements.jsonl" "$EXPLORER"

part "5. The ledger reconciled with the Gateway balance"
pnpm -s -C buyer run run reconcile --run-id "$RUN_ID"

part "6. Every answer checked against the key, and every proof's status"
uv run -q fermata-bench score --run "data/runs/$RUN_ID" --keys buyer/fixtures/mock/keys.jsonl \
  --questions buyer/fixtures/mock/questions.jsonl
node -e '
  const fs = require("fs"); const by = {};
  for (const l of fs.readFileSync(process.argv[1], "utf8").split("\n")) if (l) { const s = JSON.parse(l).prove_status || "not sampled"; by[s] = (by[s] || 0) + 1; }
  console.log("calls by proof status:", JSON.stringify(by));
' "data/runs/$RUN_ID/calls.jsonl"

part "7. The run file anchored on Arc testnet"
uv run -q fermata-bench run-file --run "data/runs/$RUN_ID" --keys buyer/fixtures/mock/keys.jsonl
pnpm -s -C buyer anchor anchor --file "../data/runs/$RUN_ID/run.json" --uri "urn:fermata-verify:run:$RUN_ID"
pnpm -s -C buyer anchor verify --file "../data/runs/$RUN_ID/run.json"

part "Done"
echo "run: data/runs/$RUN_ID"
node -e 'const a = require(process.argv[1]); console.log("anchor tx:", a.explorer)' "$PWD/data/runs/$RUN_ID/anchor.json"
