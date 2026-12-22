"""The run file a ScoreAnchor transaction commits to, and its root (docs/ANCHOR.md).

A run file is one JSON document built from a scored, analysed run. Every field in it comes
through an allow-list below. Anything not listed is private and left out, such as reply text,
ANSWER lines, local file paths, the Gateway API's raw records and the notary's address. Of the
fields kept, only ``error`` can quote a reply, and it is cut back (``public_error``).

The root is ``sha256(JCS(run file))``, where JCS is RFC 8785 canonical JSON. The file is written
in that canonical form, with no trailing newline, so ``sha256sum`` of the file is the root.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import rfc8785

from . import analyze, paths
from .score import read_jsonl

SCHEMA = "fermata-verify/run-file/1"

MANIFEST_FIELDS = (
    "run_id", "kind", "network", "split", "plan", "questions_sha256", "repetitions", "k",
    "max_concurrent_per_service", "max_price_usd", "max_total_usd", "seed_sha256", "buyer", "created_at",
)
MANIFEST_SERVICE_FIELDS = ("id", "endpoint", "rail", "families")
PROVER_FIELDS = ("notary_key", "attest", "max_sent", "max_recv")
BALANCE_FIELDS = ("gateway_usd", "pending_batch_usd", "wallet_usd", "read_at")
CALL_FIELDS = (
    "service_id", "endpoint", "question_id", "rep", "n", "scheme", "quoted_usd", "paid_usd",
    "http_status", "latency_s", "transaction", "transfer_id", "settlement_status", "settlement_tx",
    "response_sha256", "sampled", "presentation_sha256", "prove_status", "verdict", "parsed",
    "diagnostic", "error", "started_at", "finished_at",
)
PAYMENT_FIELDS = (
    "stage", "x402_version", "network", "pay_to", "payer", "nonce", "batching_version",
    "payment_response", "pre_payment_attempts",
)
PROOF_FIELDS = (
    "status", "reason", "phase", "attempts", "sent_without_prover", "prove_ms", "presentation_sha256",
    "presentation_bytes", "notary_key", "mpc_bytes", "len_sent", "len_received",
)
SETTLEMENT_FIELDS = ("service_id", "question_id", "rep", "transfer_id", "settlement_status", "settlement_tx", "checked_at")
QUESTION_FIELDS = ("id", "family", "split", "unit", "question", "spec")
RECONCILE_RAIL_FIELDS = (
    "ledger_paid_usd", "completed_usd", "failed_usd", "open_usd", "balance_before_usd", "balance_after_usd",
    "balance_change_usd", "difference_usd", "pending_batch_before_usd", "pending_batch_after_usd",
)


# The runner's prefix for an adapter's extract error (buyer/src/runner.ts).
EXTRACT_FAILED = "extract failed"


class RunFileError(RuntimeError):
    pass


def pick(record: dict | None, fields: tuple[str, ...]) -> dict | None:
    if record is None:
        return None
    return {f: record[f] for f in fields if f in record}


def public_manifest(manifest: dict) -> dict:
    out = pick(manifest, MANIFEST_FIELDS) or {}
    out["services"] = [pick(s, MANIFEST_SERVICE_FIELDS) for s in manifest["services"]]
    out["prover"] = pick(manifest.get("prover"), PROVER_FIELDS)
    out["balances_before"] = pick(manifest.get("balances_before"), BALANCE_FIELDS)
    if out.get("plan"):
        out["plan"] = {k: v for k, v in out["plan"].items() if k in ("sha256", "source_run_id")}
    return out


def public_error(error: str | None) -> str | None:
    """A call's error, as published. Errors are the buyer's own words (payment stage, HTTP status,
    transport), except an adapter's extract error, which can quote the reply: Node's JSON.parse
    errors echo the text they failed on. That one is published as ``extract failed`` only, and
    the full message stays in the private call record."""
    if error is not None and error.startswith(EXTRACT_FAILED):
        return EXTRACT_FAILED
    return error


def public_call(record: dict) -> dict:
    out = pick(record, CALL_FIELDS) or {}
    if "error" in out:
        out["error"] = public_error(out["error"])
    out["payment"] = pick(record.get("payment"), PAYMENT_FIELDS)
    out["proof"] = pick(record.get("proof"), PROOF_FIELDS)
    return out


def public_reconciliation(raw: dict | None) -> dict | None:
    if raw is None:
        return None
    out = pick(raw, ("calls", "by_stage", "by_settlement", "before_read_at", "after_read_at")) or {}
    for rail in ("gateway", "vanilla"):
        if rail in raw:
            out[rail] = pick(raw[rail], RECONCILE_RAIL_FIELDS)
    return out


def build(run_dir: Path, *, questions_path: Path | None = None, keys_path: Path | None = None,
          freeze_path: Path | None = None) -> dict:
    """The run file of a scored run. Keys are included when ``keys_path`` is given, and the freeze
    when the run is a benchmark run (its hashes then commit the protocol the run followed)."""
    protocol = json.loads(paths.PROTOCOL_PARAMETERS.read_text())
    run = analyze.load_run(run_dir, questions_path)
    result = analyze.analyse(run, protocol["recommendation"])
    manifest = run.manifest
    questions = [pick(q, QUESTION_FIELDS) for _, q in sorted(run.questions.items())]
    keys = None
    if keys_path is not None:
        wanted = set(run.questions)
        keys = sorted((k for k in read_jsonl(keys_path) if k["id"] in wanted), key=lambda k: k["id"])
        if {k["id"] for k in keys} != wanted:
            raise RunFileError(f"{keys_path} does not hold a key for every question of the run")
    freeze = None
    if manifest.get("kind") == "benchmark":
        freeze = json.loads((freeze_path or paths.FREEZE).read_text())
    calls = [public_call(r) for _, r in sorted(run.scored.items())]
    settlements = [pick(s, SETTLEMENT_FIELDS) for _, s in sorted(run.settlements.items())]
    recon_path = run_dir / "reconciliation.json"
    reconciliation = public_reconciliation(json.loads(recon_path.read_text()) if recon_path.exists() else None)
    document = {
        "schema": SCHEMA,
        "run_id": manifest["run_id"],
        "manifest": public_manifest(manifest),
        "freeze": freeze,
        "questions": questions,
        "keys": keys,
        "calls": calls,
        "settlements": settlements,
        "reconciliation": reconciliation,
        "analysis": analyze.public(result),
    }
    canonical(document)  # fails now, not at anchor time, on anything JCS cannot represent
    return document


def canonical(document: object) -> bytes:
    """RFC 8785 (JCS) bytes. Floats are written as ECMAScript does; NaN and infinities are refused."""
    try:
        return rfc8785.dumps(document)
    except rfc8785.CanonicalizationError as error:
        raise RunFileError(f"not representable in RFC 8785 JSON: {error}") from error


def root(document: object) -> str:
    return hashlib.sha256(canonical(document)).hexdigest()


def write(document: dict, out: Path) -> str:
    """Write the canonical bytes, and return the root as 64 hex digits."""
    data = canonical(document)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


def root_of_file(path: Path) -> tuple[str, bool]:
    """The root of the JSON in ``path``, and whether the file's bytes are already canonical."""
    data = path.read_bytes()
    document = json.loads(data)
    canon = canonical(document)
    return hashlib.sha256(canon).hexdigest(), canon == data
