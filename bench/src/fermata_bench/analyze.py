"""Analyse a scored run: the protocol's measures, the recommendation rule and its confirmation.

Ported in part from github.com/bilgin-kocak/harness-lab at commit
cf1c7da5ce55c88a5df3c8b0bab355512d55e8d9: ``src/harnesslab/experiments/stats.py`` (the
percentile bootstrap ``bootstrap_mean_diff`` and ``exact_sign_test``) and
``studies/2026-11-28-aisa-cost-per-verified-answer/analyze.py`` (the per-configuration table, the
paired comparison by question, cost per correct answer and the chart style). MIT License,
Copyright (c) 2026 Bilgin Kocak: see bench/LICENSE-harness-lab.

Changes from the original:

* the unit is a (service, family) cell of a run's ledger, not a study configuration, and only the
  families a service declares in its run manifest are planned for it;
* ``n`` is the calls planned, not the calls recorded. A run with planned calls missing from its
  ledger is refused unless asked for a partial analysis, where they count as ``no_answer``;
* ``no_answer`` is broken down by cause: refused by a cap, failed before payment, signed but never
  sent, paid but not delivered (a non-2xx response after payment), and paid replies with no
  ANSWER line or that the adapter could not read;
* the accuracy interval is a percentile bootstrap over questions (repetitions averaged within a
  question first), with 10,000 resamples and seed 0, the same in every cell;
* cost is the USDC actually charged, in exact decimals: paid calls, less transfers whose settlement
  failed, plus signed calls whose transfer the poller found anyway;
* the selection rule is PROTOCOL.md's, read from ``config/protocol.json``, not the study's;
* the pick is confirmed on split B by applying the same ranking to the split-B cells of the pick
  and the runner-up; the paired comparison of the two (bootstrap of the mean difference by
  question, and the exact sign test) is reported alongside and decides nothing;
* proofs and the latency of sampled against unsampled calls are reported per service;
* no third-party statistics package, and no pydantic.
"""

from __future__ import annotations

import hashlib
import json
import math
import random
import statistics
from collections import Counter
from dataclasses import dataclass
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

import yaml

from . import paths
from .score import read_jsonl, triple

RESAMPLES = 10_000
BOOTSTRAP_SEED = 0
LEVEL = 0.95
# Gateway transfer states in which the buyer has been charged; vanilla transfers are `completed`.
CHARGED = {"received", "batched", "confirmed", "completed"}
VERDICTS = ("correct", "wrong", "abstained", "no_answer")
RANK_FIELDS = {"cost_per_correct_usd", "accuracy", "median_latency_s", "service_id"}
# BUILD_PROMPT §6: the ledger reconciles within $0.001 of the Gateway balance change.
RECONCILE_TOLERANCE_USD = Decimal("0.001")


class AnalysisError(RuntimeError):
    pass


# --- statistics (from harness-lab) ---------------------------------------------------------------


def bootstrap_mean(
    values: list[float], *, resamples: int = RESAMPLES, seed: int = BOOTSTRAP_SEED, level: float = LEVEL
) -> dict | None:
    """Percentile bootstrap interval of the mean of ``values`` (one value per question)."""
    n = len(values)
    if n == 0:
        return None
    rng = random.Random(seed)
    means = sorted(statistics.fmean(rng.choices(values, k=n)) for _ in range(max(1, resamples)))
    alpha = (1.0 - level) / 2.0
    low = means[max(0, math.floor(alpha * len(means)))]
    high = means[min(len(means) - 1, math.ceil((1.0 - alpha) * len(means)) - 1)]
    return {"estimate": statistics.fmean(values), "low": low, "high": high, "level": level,
            "resamples": resamples, "seed": seed, "questions": n}


def exact_sign_test(wins: int, losses: int) -> float | None:
    """Two-sided exact binomial test of wins against losses under p = 0.5 (ties left out)."""
    n = wins + losses
    if n == 0:
        return None
    tail = sum(math.comb(n, i) for i in range(min(wins, losses) + 1)) / 2**n
    return min(1.0, 2.0 * tail)


# --- loading a run -------------------------------------------------------------------------------


@dataclass(frozen=True)
class Run:
    run_dir: Path
    manifest: dict
    questions: dict[str, dict]  # the run's questions, by id
    scored: dict[tuple[str, str, int], dict]
    settlements: dict[tuple[str, str, int], dict]
    names: dict[str, str]
    listed: dict[str, str]

    @property
    def split(self) -> str | None:
        return self.manifest.get("split")

    @property
    def repetitions(self) -> int:
        return int(self.manifest["repetitions"])


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_run(run_dir: Path, questions_path: Path | None = None, services_yaml: Path | None = None) -> Run:
    manifest_path = run_dir / "manifest.json"
    scored_path = run_dir / "scored.jsonl"
    if not manifest_path.exists():
        raise AnalysisError(f"no manifest at {manifest_path}")
    if not scored_path.exists():
        raise AnalysisError(f"no {scored_path}: run `fermata-bench score --run {run_dir}` first")
    manifest = json.loads(manifest_path.read_text())
    path = questions_path or paths.REPO / manifest["questions_file"]
    if not path.exists():
        raise AnalysisError(f"no questions file at {path}")
    if sha256_file(path) != manifest["questions_sha256"]:
        raise AnalysisError(f"{path} is not the questions file this run used (sha256 differs from its manifest)")
    split = manifest.get("split")
    questions = {q["id"]: q for q in read_jsonl(path) if split is None or q.get("split") == split}
    scored = {triple(r): r for r in read_jsonl(scored_path)}
    settlements_path = run_dir / "settlements.jsonl"
    settlements = {triple(r): r for r in read_jsonl(settlements_path)} if settlements_path.exists() else {}
    names, listed = {}, {}
    config = services_yaml or paths.CONFIG / "services.yaml"
    if config.exists():
        for service in (yaml.safe_load(config.read_text()) or {}).get("services", []):
            names[service["id"]] = service["name"]
            listed[service["id"]] = str(service["listed_price_usd"])
    return Run(run_dir, manifest, questions, scored, settlements, names, listed)


def planned(run: Run) -> dict[tuple[str, str], list[tuple[str, str, int]]]:
    """Every planned call, grouped by (service, family): each question of a declared family, × reps."""
    cells: dict[tuple[str, str], list[tuple[str, str, int]]] = {}
    for service in run.manifest["services"]:
        for qid in sorted(run.questions):
            family = run.questions[qid]["family"]
            if family in service["families"]:
                cells.setdefault((service["id"], family), []).extend(
                    (service["id"], qid, rep) for rep in range(1, run.repetitions + 1)
                )
    return cells


# --- one (service, family) cell ------------------------------------------------------------------


def _usd(value: str | None) -> Decimal:
    return Decimal(value) if value not in (None, "") else Decimal(0)


def _money(value: Decimal | None) -> str | None:
    return None if value is None else f"{value:.6f}"


def charged(record: dict, settlement: dict | None) -> Decimal:
    """USDC this call actually cost the buyer."""
    stage = (record.get("payment") or {}).get("stage")
    status = (settlement or {}).get("settlement_status")
    if stage == "sent":
        return Decimal(0) if status == "failed" else _usd(record.get("paid_usd") or record.get("quoted_usd"))
    if stage == "signed_not_sent" and status in CHARGED:
        return _usd(record.get("paid_usd") or record.get("quoted_usd"))
    return Decimal(0)


def no_answer_cause(record: dict | None) -> str:
    if record is None:
        return "missing"
    stage = (record.get("payment") or {}).get("stage")
    if stage == "refused":
        return "refused_by_cap"
    if stage == "unpaid_failed":
        return "failed_before_payment"
    if stage == "signed_not_sent":
        return "signed_not_sent"
    status = record.get("http_status")
    if status is None or not 200 <= int(status) < 300:
        return "paid_not_delivered"
    return "paid_no_answer"


def cell(run: Run, service_id: str, family: str, calls: list[tuple[str, str, int]]) -> dict:
    verdicts: Counter = Counter()
    causes: Counter = Counter()
    settlement_status: Counter = Counter()
    wrong_period = 0
    cost = Decimal(0)
    latencies: list[float] = []
    quoted: set[str] = set()
    paid: set[str] = set()
    paid_differs = 0
    per_question: dict[str, list[int]] = {}
    for key in calls:
        record = run.scored.get(key)
        verdict = (record or {}).get("verdict") or "no_answer"
        verdicts[verdict] += 1
        per_question.setdefault(key[1], []).append(1 if verdict == "correct" else 0)
        if verdict == "no_answer":
            causes[no_answer_cause(record)] += 1
        if record is None:
            continue
        if verdict == "wrong" and (record.get("diagnostic") or {}).get("kind") == "wrong_period":
            wrong_period += 1
        settlement = run.settlements.get(key)
        cost += charged(record, settlement)
        is_paid = (record.get("payment") or {}).get("stage") == "sent"
        if is_paid:
            settlement_status[(settlement or {}).get("settlement_status") or record.get("settlement_status") or "unknown"] += 1
            if record.get("latency_s") is not None:
                latencies.append(float(record["latency_s"]))
            if record.get("paid_usd") is not None:
                paid.add(record["paid_usd"])
                if record.get("quoted_usd") is not None and _usd(record["paid_usd"]) != _usd(record["quoted_usd"]):
                    paid_differs += 1
        if record.get("quoted_usd") is not None:
            quoted.add(record["quoted_usd"])
    n = len(calls)
    correct = verdicts["correct"]
    rates = [statistics.fmean(hits) for _, hits in sorted(per_question.items())]
    return {
        "service_id": service_id,
        "name": run.names.get(service_id, service_id),
        "family": family,
        "n": n,
        "questions": len(per_question),
        **{v: verdicts[v] for v in VERDICTS},
        "wrong_period": wrong_period,
        "no_answer_by_cause": dict(sorted(causes.items())),
        "paid_not_delivered": causes["paid_not_delivered"],
        "refused_by_cap": causes["refused_by_cap"],
        "missing": causes["missing"],
        "accuracy": correct / n if n else None,
        "accuracy_fraction": f"{correct}/{n}",
        "accuracy_interval": bootstrap_mean(rates),
        "cost_usd": _money(cost),
        "cost_per_correct_usd": _money(cost / correct) if correct else None,
        "median_latency_s": statistics.median(latencies) if latencies else None,
        "price_usd": {
            "listed": run.listed.get(service_id),
            "quoted": sorted(quoted, key=Decimal),
            "paid": sorted(paid, key=Decimal),
            "paid_differs_from_quoted": paid_differs,
        },
        "settlement_status": dict(sorted(settlement_status.items())),
        "_rates": rates,
        "_cost": cost,
    }


# --- the recommendation rule ---------------------------------------------------------------------


def _parse_order(spec: list[str]) -> list[tuple[str, bool]]:
    out = []
    for item in spec:
        field, _, direction = item.partition(" ")
        if field not in RANK_FIELDS or direction not in ("asc", "desc"):
            raise AnalysisError(f"config/protocol.json: unknown ranking key {item!r}")
        out.append((field, direction == "desc"))
    return out


def _key(c: dict, order: list[tuple[str, bool]]) -> tuple:
    """Sort key: each field in order, missing values last whatever the direction."""
    parts = []
    for field, descending in order:
        if field == "service_id":
            parts.append((0, c["service_id"]))
            continue
        if field == "accuracy":
            value: Fraction | Decimal | float | None = Fraction(c["correct"], c["n"]) if c["n"] else None
        elif field == "cost_per_correct_usd":
            # Exact: the rounded figure in the report could tie two services that differ.
            value = Fraction(c["_cost"]) / c["correct"] if c["correct"] else None
        else:
            value = c["median_latency_s"]
        if value is None:
            parts.append((1, 0))
        else:
            parts.append((0, -value if descending else value))
    return tuple(parts)


def qualifies(c: dict, min_accuracy: str) -> bool:
    return c["n"] > 0 and Fraction(c["correct"], c["n"]) >= Fraction(min_accuracy) and c["correct"] > 0


def rank(cells: list[dict], rule: dict) -> list[dict]:
    """PROTOCOL.md's ranking: qualifying services by the first order, then the rest by the second."""
    minimum = str(rule["min_accuracy"])
    first = _parse_order(rule["rank_qualifying_by"])
    second = _parse_order(rule["rank_others_by"])
    good = sorted((c for c in cells if qualifies(c, minimum)), key=lambda c: _key(c, first))
    rest = sorted((c for c in cells if not qualifies(c, minimum)), key=lambda c: _key(c, second))
    return [{"service_id": c["service_id"], "qualifies": c in good} for c in good + rest]


def paired(a: dict, b: dict) -> dict:
    """``a`` against ``b`` question by question: the mean difference of accuracies with a bootstrap
    interval, wins, losses and ties, and the exact sign test. Descriptive only."""
    if len(a["_rates"]) != len(b["_rates"]):
        raise AnalysisError(f"{a['service_id']} and {b['service_id']} were asked different questions in {a['family']}")
    diffs = [x - y for x, y in zip(a["_rates"], b["_rates"], strict=True)]
    wins = sum(1 for d in diffs if d > 1e-9)
    losses = sum(1 for d in diffs if d < -1e-9)
    return {"a": a["service_id"], "b": b["service_id"], "accuracy_diff": bootstrap_mean(diffs),
            "wins": wins, "losses": losses, "ties": len(diffs) - wins - losses,
            "sign_test_p": exact_sign_test(wins, losses)}


def recommend(cells: list[dict], rule: dict) -> dict[str, dict]:
    out = {}
    for family in sorted({c["family"] for c in cells}):
        family_cells = [c for c in cells if c["family"] == family]
        ranking = rank(family_cells, rule)
        by_id = {c["service_id"]: c for c in family_cells}
        pick = ranking[0]["service_id"] if ranking else None
        runner_up = ranking[1]["service_id"] if len(ranking) > 1 else None
        out[family] = {
            "ranking": ranking,
            "qualifying": sum(1 for r in ranking if r["qualifies"]),
            "pick": pick,
            "pick_qualifies": bool(ranking and ranking[0]["qualifies"]),
            "runner_up": runner_up,
            "pick_vs_runner_up": paired(by_id[pick], by_id[runner_up]) if pick and runner_up else None,
        }
    return out


def confirm(recommendation: dict[str, dict], cells_b: list[dict], rule: dict) -> dict[str, dict]:
    """Apply the same ranking to the split-B cells of each family's pick and runner-up."""
    out = {}
    by = {(c["service_id"], c["family"]): c for c in cells_b}
    for family, rec in recommendation.items():
        pair = [s for s in (rec["pick"], rec["runner_up"]) if s]
        present = [by[(s, family)] for s in pair if (s, family) in by]
        if len(present) < len(pair) or not pair:
            out[family] = {"status": "not run", "pick": rec["pick"], "runner_up": rec["runner_up"]}
            continue
        ranking = rank(present, rule)
        confirmed = ranking[0]["service_id"] == rec["pick"]
        out[family] = {
            "status": "confirmed" if confirmed else "not confirmed",
            "pick": rec["pick"],
            "runner_up": rec["runner_up"],
            # With no runner-up the ranking compares nothing: the pick is confirmed by the rule's
            # letter, and its split-B results are what to read.
            "compared": len(present) > 1,
            "ranking_b": ranking,
            "cells_b": [{k: v for k, v in c.items() if not k.startswith("_")} for c in present],
            "pick_vs_runner_up_b": paired(present[0], present[1]) if len(present) == 2 else None,
        }
    return out


# --- per service: totals, proofs and timing ------------------------------------------------------


def latency_split(records: list[dict]) -> dict:
    """Paid calls sampled for a proof against the rest: median latency, and the share correct.

    PROTOCOL.md asks for the latency; the correct share is shown alongside, since a provider that
    could tell sampled calls apart might also answer them differently. Descriptive only.
    """
    paid = [r for r in records if (r.get("payment") or {}).get("stage") == "sent"]

    def side(rows: list[dict]) -> tuple[float | None, int, int]:
        times = [float(r["latency_s"]) for r in rows if r.get("latency_s") is not None]
        return (statistics.median(times) if times else None, len(rows), sum(1 for r in rows if r.get("verdict") == "correct"))

    (ms, ns, cs), (mu, nu, cu) = side([r for r in paid if r.get("sampled")]), side([r for r in paid if not r.get("sampled")])
    return {
        "median_sampled": ms,
        "median_unsampled": mu,
        "sampled_calls": ns,
        "unsampled_calls": nu,
        "correct_sampled": cs,
        "correct_unsampled": cu,
    }


def reconciliation(run: Run) -> dict | None:
    """The run's reconciliation.json, summed up: each rail's ledger against its balance change."""
    path = run.run_dir / "reconciliation.json"
    if not path.exists():
        return None
    raw = json.loads(path.read_text())
    out: dict = {"by_settlement": raw.get("by_settlement", {})}
    for rail in ("gateway", "vanilla"):
        r = raw.get(rail)
        if not r:
            continue
        diff = Decimal(r["difference_usd"])
        out[rail] = {
            "ledger_paid_usd": r["ledger_paid_usd"],
            "balance_change_usd": r["balance_change_usd"],
            "open_usd": r["open_usd"],
            "difference_usd": r["difference_usd"],
            "within_tolerance": abs(diff) <= RECONCILE_TOLERANCE_USD and Decimal(r["open_usd"]) == 0,
        }
    out["tolerance_usd"] = _money(RECONCILE_TOLERANCE_USD)
    return out


def service_summary(run: Run, service_id: str, cells: list[dict]) -> dict:
    records = [r for (s, _, _), r in run.scored.items() if s == service_id]
    sampled = [r for r in records if r.get("sampled")]
    cost = sum((Decimal(c["cost_usd"]) for c in cells), Decimal(0))
    correct = sum(c["correct"] for c in cells)
    return {
        "service_id": service_id,
        "name": run.names.get(service_id, service_id),
        "families": [c["family"] for c in cells],
        "n": sum(c["n"] for c in cells),
        **{v: sum(c[v] for c in cells) for v in VERDICTS},
        "paid_not_delivered": sum(c["paid_not_delivered"] for c in cells),
        "cost_usd": _money(cost),
        "cost_per_correct_usd": _money(cost / correct) if correct else None,
        "proofs": {
            "sampled": len(sampled),
            "prove_status": dict(sorted(Counter(r.get("prove_status") or "none" for r in sampled).items())),
            "presentations": sum(1 for r in sampled if r.get("presentation_sha256")),
        },
        "latency_s": latency_split(records),
    }


# --- the whole run -------------------------------------------------------------------------------


def analyse(run: Run, rule: dict, *, partial: bool = False) -> dict:
    groups = planned(run)
    cells = [cell(run, s, f, calls) for (s, f), calls in sorted(groups.items())]
    missing = sum(c["missing"] for c in cells)
    if missing and not partial:
        raise AnalysisError(f"{missing} planned calls are not in the ledger; finish the run, or analyse it as partial")
    services = [
        service_summary(run, s["id"], [c for c in cells if c["service_id"] == s["id"]]) for s in run.manifest["services"]
    ]
    # The rule applies to the scoring split. A mock run has no split and exercises it on testnet;
    # a pilot or the confirmation split gets no picks of its own.
    scoring = run.split == rule["split"] or (run.split is None and run.manifest.get("kind") == "mock")
    recommendation = recommend(cells, rule) if scoring else None
    total = sum((Decimal(c["cost_usd"]) for c in cells), Decimal(0))
    return {
        "run_id": run.manifest["run_id"],
        "kind": run.manifest.get("kind"),
        "network": run.manifest["network"],
        "split": run.split,
        "plan": run.manifest.get("plan"),
        "repetitions": run.repetitions,
        "questions": len(run.questions),
        "questions_sha256": run.manifest["questions_sha256"],
        "complete": missing == 0,
        "missing_calls": missing,
        "method": {
            "accuracy_interval": {"kind": "percentile bootstrap over questions", "level": LEVEL,
                                  "resamples": RESAMPLES, "seed": BOOTSTRAP_SEED},
            "cost": "USDC charged: paid calls less failed settlements, plus signed calls the poller found charged",
            "recommendation": rule,
        },
        "totals": {
            "planned_calls": sum(c["n"] for c in cells),
            "paid_calls": sum(sum(c["settlement_status"].values()) for c in cells),
            "cost_usd": _money(total),
            **{v: sum(c[v] for c in cells) for v in VERDICTS},
            "paid_not_delivered": sum(c["paid_not_delivered"] for c in cells),
            "latency_s": latency_split(list(run.scored.values())),
        },
        "reconciliation": reconciliation(run),
        "cells": [{k: v for k, v in c.items() if not k.startswith("_")} for c in cells],
        "services": services,
        "recommendation": recommendation,
        "_cells": cells,
    }


def with_confirmation(result: dict, result_b: dict, rule: dict) -> dict:
    if result["recommendation"] is None:
        raise AnalysisError("confirmation needs the analysis of the scoring split")
    if result_b["split"] != rule["confirm_on"]:
        raise AnalysisError(f"the confirmation run is split {result_b['split']}, not {rule['confirm_on']}")
    source = (result_b.get("plan") or {}).get("source_run_id")
    if source is not None and source != result["run_id"]:
        raise AnalysisError(f"{result_b['run_id']} ran the plan from {source}, not from {result['run_id']}")
    return {**result, "confirmation": {"run_id": result_b["run_id"],
                                        **confirm(result["recommendation"], result_b["_cells"], rule)}}


def confirmation_plan(result: dict, protocol: dict) -> dict | None:
    """The (service, family) cells to run on the confirmation split, with an estimate of the spend.

    Each family's pick and runner-up, with that family's split-B questions × the repetitions. The
    estimate prices each call at the highest price paid for that cell on split A (else quoted,
    else listed); the dry run of the plan gives the figure to approve.
    """
    rule = protocol["recommendation"]
    if not result.get("recommendation"):
        return None
    cells = {(c["service_id"], c["family"]): c for c in result["_cells"]}
    split_key = f"split_{rule['confirm_on'].lower()}"
    reps = int(protocol["repetitions"])
    out, total, calls = [], Decimal(0), 0
    for family, rec in sorted(result["recommendation"].items()):
        for role, service_id in (("pick", rec["pick"]), ("runner_up", rec["runner_up"])):
            if service_id is None:
                continue
            c = cells[(service_id, family)]
            prices = c["price_usd"]["paid"] or c["price_usd"]["quoted"] or ([c["price_usd"]["listed"]] if c["price_usd"]["listed"] else [])
            price = max((Decimal(x) for x in prices), default=None)
            questions = int(protocol["families"][family][split_key])
            estimate = price * questions * reps if price is not None else None
            out.append({"service_id": service_id, "family": family, "role": role, "questions": questions,
                        "calls": questions * reps, "price_usd": _money(price), "estimated_usd": _money(estimate)})
            calls += questions * reps
            total += estimate or Decimal(0)
    return {
        "split": rule["confirm_on"],
        "source_run_id": result["run_id"],
        "repetitions": reps,
        "cells": out,
        "calls": calls,
        "estimated_usd": _money(total),
        "note": "An estimate. Dry-run this plan (run.ts --dry-run --split B --plan PATH) for the figure to approve.",
    }


def public(result: dict) -> dict:
    """The analysis without its private working fields."""
    return {k: v for k, v in result.items() if not k.startswith("_")}
