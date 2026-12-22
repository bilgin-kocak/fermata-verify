"""The analysis: PROTOCOL.md's measures, the recommendation rule, its confirmation, the report."""

import hashlib
import json
from decimal import Decimal
from pathlib import Path

import pytest

from fermata_bench import analyze, cli, paths, report

PROTOCOL = json.loads(paths.PROTOCOL_PARAMETERS.read_text())
RULE = PROTOCOL["recommendation"]


# --- a synthetic run ------------------------------------------------------------------------------


def question(qid: str, family: str, split: str = "A") -> dict:
    return {"id": qid, "family": family, "split": split, "unit": "percent", "question": "…"}


def call(service: str, qid: str, rep: int, verdict: str | None, *, price: str = "0.010000", stage: str = "sent",
         status: int | None = 200, latency: float = 1.0, sampled: bool = False, diagnostic: dict | None = None,
         prove_status: str | None = None) -> dict:
    paid = stage == "sent"
    return {
        "run_id": "r", "service_id": service, "question_id": qid, "rep": rep, "n": 0,
        "quoted_usd": price if stage != "refused" else "9.000000",
        "paid_usd": price if paid else ("0.000000" if stage != "signed_not_sent" else None),
        "http_status": status if paid else None, "latency_s": latency if paid else None,
        "sampled": sampled, "prove_status": prove_status if sampled else None, "presentation_sha256": None,
        "settlement_status": "submitted" if paid else None,
        "verdict": verdict or "no_answer", "diagnostic": diagnostic,
        "payment": {"stage": stage},
    }


def write_run(root: Path, name: str, questions: list[dict], services: dict[str, list[str]], calls: list[dict], *,
              split: str | None = "A", kind: str = "benchmark", reps: int = 2,
              settlements: list[dict] | None = None) -> Path:
    run = root / name
    run.mkdir(parents=True)
    qfile = root / f"{name}-questions.jsonl"
    qfile.write_text("".join(json.dumps(q) + "\n" for q in questions))
    manifest = {
        "run_id": name, "kind": kind, "network": "eip155:5042002", "split": split,
        "services": [{"id": s, "endpoint": f"https://{s}.example/", "rail": "gateway", "families": f} for s, f in services.items()],
        "questions_file": str(qfile), "questions_sha256": hashlib.sha256(qfile.read_bytes()).hexdigest(),
        "repetitions": reps,
    }
    (run / "manifest.json").write_text(json.dumps(manifest))
    (run / "scored.jsonl").write_text("".join(json.dumps(c) + "\n" for c in calls))
    if settlements:
        (run / "settlements.jsonl").write_text("".join(json.dumps(s) + "\n" for s in settlements))
    return run


def analysed(run: Path, **kw) -> dict:
    return analyze.analyse(analyze.load_run(run, services_yaml=run / "none.yaml"), RULE, **kw)


def full(service: str, questions: list[dict], verdicts: list[str], **kw) -> list[dict]:
    """One call per (question, rep), verdicts in order (question 1 rep 1, question 1 rep 2, ...)."""
    pairs = [(q["id"], rep) for q in questions for rep in (1, 2)]
    assert len(pairs) == len(verdicts)
    return [call(service, qid, rep, v, **kw) for (qid, rep), v in zip(pairs, verdicts, strict=True)]


MACRO = [question(f"cpi-{i}", "cpi_12m") for i in range(1, 7)]


# --- statistics ----------------------------------------------------------------------------------


def test_the_bootstrap_and_sign_test_match_harness_lab() -> None:
    # Values from harness-lab's bootstrap_mean_diff and exact_sign_test (commit cf1c7da5),
    # with the same inputs, seed 0 and 2,000 resamples.
    one = analyze.bootstrap_mean([1.0, 0.5, 1.0, 0.0, 1.0, 1.0], resamples=2000)
    assert (one["estimate"], one["low"], one["high"]) == (0.75, 0.4166666666666667, 1.0)
    two = analyze.bootstrap_mean([0.0, 0.5, -0.5, 1.0, 0.0, 0.0, 0.5, 1.0], resamples=2000)
    assert (two["estimate"], two["low"], two["high"]) == (0.3125, 0.0, 0.6875)
    assert (analyze.exact_sign_test(5, 0), analyze.exact_sign_test(7, 2), analyze.exact_sign_test(3, 3)) == (0.0625, 0.1796875, 1.0)
    assert analyze.exact_sign_test(0, 0) is None
    assert analyze.bootstrap_mean([]) is None


def test_the_interval_is_fixed_and_over_questions() -> None:
    rates = [1.0, 1.0, 0.5, 1.0, 0.0, 1.0]
    first, again = analyze.bootstrap_mean(rates), analyze.bootstrap_mean(rates)
    assert first == again
    assert (first["resamples"], first["seed"], first["level"], first["questions"]) == (10_000, 0, 0.95, 6)
    assert first["low"] <= first["estimate"] <= first["high"]


# --- measures ------------------------------------------------------------------------------------


def test_counts_cost_and_latency_follow_the_protocol(tmp_path: Path) -> None:
    calls = [
        call("s", "cpi-1", 1, "correct", latency=1.0),
        call("s", "cpi-1", 2, "correct", latency=3.0),
        call("s", "cpi-2", 1, "wrong", diagnostic={"kind": "wrong_period"}),
        call("s", "cpi-2", 2, "wrong"),
        call("s", "cpi-3", 1, "abstained"),
        call("s", "cpi-3", 2, None, status=502),  # paid, not delivered: its cost counts
        call("s", "cpi-4", 1, None),  # paid, delivered, no ANSWER line
        call("s", "cpi-4", 2, None, stage="refused"),
        call("s", "cpi-5", 1, None, stage="unpaid_failed"),
        call("s", "cpi-5", 2, None, stage="signed_not_sent"),  # the poller found its transfer: charged
        call("s", "cpi-6", 1, "correct"),  # settlement failed: not charged
        call("s", "cpi-6", 2, "correct", price="0.020000"),
    ]
    settlements = [
        {"service_id": "s", "question_id": "cpi-5", "rep": 2, "settlement_status": "completed"},
        {"service_id": "s", "question_id": "cpi-6", "rep": 1, "settlement_status": "failed"},
        {"service_id": "s", "question_id": "cpi-6", "rep": 2, "settlement_status": "completed"},
    ]
    run = write_run(tmp_path, "a", MACRO, {"s": ["cpi_12m"]}, calls, settlements=settlements)
    c = analysed(run)["cells"][0]
    assert (c["n"], c["correct"], c["wrong"], c["wrong_period"], c["abstained"], c["no_answer"]) == (12, 4, 2, 1, 1, 5)
    assert c["no_answer_by_cause"] == {"failed_before_payment": 1, "paid_no_answer": 1, "paid_not_delivered": 1,
                                       "refused_by_cap": 1, "signed_not_sent": 1}
    assert c["paid_not_delivered"] == 1
    assert c["accuracy"] == pytest.approx(4 / 12)
    # 8 paid at 0.01 and 1 at 0.02, less the failed settlement (0.01), plus the signed call (0.01).
    assert c["cost_usd"] == "0.100000"
    assert c["cost_per_correct_usd"] == "0.025000"
    assert c["median_latency_s"] == 1.0
    assert c["price_usd"]["quoted"] == ["0.010000", "0.020000", "9.000000"]
    assert c["price_usd"]["paid"] == ["0.010000", "0.020000"]
    assert c["settlement_status"] == {"completed": 1, "failed": 1, "submitted": 7}


def test_a_run_with_planned_calls_missing_is_refused_unless_partial(tmp_path: Path) -> None:
    calls = full("s", MACRO[:5], ["correct"] * 10)
    run = write_run(tmp_path, "a", MACRO, {"s": ["cpi_12m"]}, calls)
    with pytest.raises(analyze.AnalysisError, match="2 planned calls are not in the ledger"):
        analysed(run)
    c = analysed(run, partial=True)["cells"][0]
    assert (c["n"], c["correct"], c["no_answer"], c["missing"]) == (12, 10, 2, 2)


def test_only_declared_families_are_planned(tmp_path: Path) -> None:
    questions = MACRO + [question("t-1", "treasury_10y")]
    calls = full("s", MACRO, ["correct"] * 12) + full("all", questions, ["correct"] * 14)
    run = write_run(tmp_path, "a", questions, {"s": ["cpi_12m"], "all": ["cpi_12m", "treasury_10y"]}, calls)
    cells = {(c["service_id"], c["family"]): c["n"] for c in analysed(run)["cells"]}
    assert cells == {("all", "cpi_12m"): 12, ("all", "treasury_10y"): 2, ("s", "cpi_12m"): 12}


def test_the_questions_file_must_be_the_one_the_run_used(tmp_path: Path) -> None:
    run = write_run(tmp_path, "a", MACRO, {"s": ["cpi_12m"]}, full("s", MACRO, ["correct"] * 12))
    Path(json.loads((run / "manifest.json").read_text())["questions_file"]).write_text("{}\n")
    with pytest.raises(analyze.AnalysisError, match="not the questions file"):
        analyze.load_run(run)


# --- the recommendation rule ---------------------------------------------------------------------


def test_the_rule_is_read_from_the_frozen_protocol() -> None:
    assert RULE["split"] == "A" and RULE["confirm_on"] == "B" and RULE["min_accuracy"] == 0.95
    assert analyze._parse_order(RULE["rank_qualifying_by"])[0] == ("cost_per_correct_usd", False)
    assert analyze._parse_order(RULE["rank_others_by"])[0] == ("accuracy", True)


def macro_run(tmp_path: Path, plans: dict[str, tuple[int, str, float]], **kw) -> dict:
    """Services by id: (correct calls of 12, price, latency)."""
    calls = []
    for service, (correct, price, latency) in plans.items():
        calls += full(service, MACRO, ["correct"] * correct + ["wrong"] * (12 - correct), price=price, latency=latency)
    run = write_run(tmp_path, kw.pop("name", "a"), MACRO, {s: ["cpi_12m"] for s in plans}, calls, **kw)
    return analysed(run)


def test_the_cheapest_qualifying_service_is_picked(tmp_path: Path) -> None:
    result = macro_run(tmp_path, {
        "accurate-dear": (12, "0.050000", 1.0),
        "cheap-sloppy": (10, "0.001000", 1.0),  # 83%: below 95%, so it cannot win on cost
        "cheap-good": (12, "0.010000", 9.0),
    })
    rec = result["recommendation"]["cpi_12m"]
    assert [r["service_id"] for r in rec["ranking"]] == ["cheap-good", "accurate-dear", "cheap-sloppy"]
    assert (rec["pick"], rec["runner_up"], rec["qualifying"], rec["pick_qualifies"]) == ("cheap-good", "accurate-dear", 2, True)


def test_with_none_qualifying_the_most_accurate_is_picked(tmp_path: Path) -> None:
    result = macro_run(tmp_path, {"a": (10, "0.001000", 1.0), "b": (11, "0.050000", 1.0), "c": (11, "0.040000", 1.0)})
    rec = result["recommendation"]["cpi_12m"]
    assert (rec["pick"], rec["runner_up"], rec["pick_qualifies"]) == ("c", "b", False)


def test_ties_go_to_accuracy_then_latency_then_id(tmp_path: Path) -> None:
    # The same cost per correct answer and accuracy: latency decides, then the service id.
    result = macro_run(tmp_path, {"b": (12, "0.010000", 2.0), "a": (12, "0.010000", 2.0), "fast": (12, "0.010000", 1.0)})
    assert [r["service_id"] for r in result["recommendation"]["cpi_12m"]["ranking"]] == ["fast", "a", "b"]


def test_cost_is_ranked_exactly_not_as_rounded() -> None:
    # Two costs per correct answer that round to the same 6 digits: the cheaper one still ranks first.
    cells = [
        {"service_id": "x", "n": 12, "correct": 12, "_cost": Decimal("0.0000130") * 12, "median_latency_s": 1.0},
        {"service_id": "y", "n": 12, "correct": 12, "_cost": Decimal("0.0000130") * 12 - Decimal("0.0000001"), "median_latency_s": 9.0},
    ]
    for c in cells:
        c["cost_per_correct_usd"] = f"{c['_cost'] / c['correct']:.6f}"
    assert cells[0]["cost_per_correct_usd"] == cells[1]["cost_per_correct_usd"]
    assert [r["service_id"] for r in analyze.rank(cells, RULE)] == ["y", "x"]


def test_a_family_with_one_service_has_no_runner_up(tmp_path: Path) -> None:
    rec = macro_run(tmp_path, {"only": (12, "0.010000", 1.0)})["recommendation"]["cpi_12m"]
    assert (rec["pick"], rec["runner_up"], rec["pick_vs_runner_up"]) == ("only", None, None)


def test_picks_are_made_on_the_scoring_split_only(tmp_path: Path) -> None:
    plans = {"x": (12, "0.010000", 1.0)}
    assert macro_run(tmp_path, plans, name="b", split="B")["recommendation"] is None
    assert macro_run(tmp_path, plans, name="p", split=None, kind="pilot")["recommendation"] is None
    assert macro_run(tmp_path, plans, name="m", split=None, kind="mock")["recommendation"] is not None


def test_the_pick_and_runner_up_are_compared_by_question(tmp_path: Path) -> None:
    result = macro_run(tmp_path, {"a": (12, "0.001000", 1.0), "b": (8, "0.001000", 1.0)})
    p = result["recommendation"]["cpi_12m"]["pick_vs_runner_up"]
    # b misses both reps of questions 5 and 6.
    assert (p["a"], p["b"], p["wins"], p["losses"], p["ties"]) == ("a", "b", 2, 0, 4)
    assert p["accuracy_diff"]["estimate"] == pytest.approx(2 / 6)
    assert p["sign_test_p"] == 0.5


# --- split B -------------------------------------------------------------------------------------


def split_b(tmp_path: Path, plans: dict[str, tuple[int, str, float]]) -> dict:
    questions = [question(f"cpi-b{i}", "cpi_12m", "B") for i in range(1, 5)]
    calls = []
    for service, (correct, price, latency) in plans.items():
        calls += full(service, questions, ["correct"] * correct + ["wrong"] * (8 - correct), price=price, latency=latency)
    run = write_run(tmp_path, "b", questions, {s: ["cpi_12m"] for s in plans}, calls, split="B")
    return analysed(run)


def test_the_pick_is_confirmed_by_the_same_ranking_on_split_b(tmp_path: Path) -> None:
    a = macro_run(tmp_path, {"pick": (12, "0.001000", 1.0), "runner": (12, "0.002000", 1.0), "third": (12, "0.003000", 1.0)})
    plan = analyze.confirmation_plan(a, PROTOCOL)
    assert [(c["service_id"], c["role"], c["questions"], c["calls"]) for c in plan["cells"]] == [
        ("pick", "pick", 4, 8), ("runner", "runner_up", 4, 8)]
    assert (plan["split"], plan["source_run_id"], plan["calls"], plan["estimated_usd"]) == ("B", "a", 16, "0.024000")

    ok = analyze.with_confirmation(a, split_b(tmp_path / "1", {"pick": (8, "0.001000", 1.0), "runner": (8, "0.002000", 1.0)}), RULE)
    assert ok["confirmation"]["cpi_12m"]["status"] == "confirmed"
    assert ok["confirmation"]["cpi_12m"]["compared"] is True

    # On split B the pick drops below 95% and the runner-up does not: not confirmed, not swapped.
    no = analyze.with_confirmation(a, split_b(tmp_path / "2", {"pick": (7, "0.001000", 1.0), "runner": (8, "0.002000", 1.0)}), RULE)
    assert no["confirmation"]["cpi_12m"]["status"] == "not confirmed"
    assert no["recommendation"]["cpi_12m"]["pick"] == "pick"

    missing = analyze.with_confirmation(a, split_b(tmp_path / "3", {"pick": (8, "0.001000", 1.0)}), RULE)
    assert missing["confirmation"]["cpi_12m"]["status"] == "not run"


def test_a_lone_pick_is_confirmed_by_the_rule_and_says_so(tmp_path: Path) -> None:
    a = macro_run(tmp_path, {"only": (12, "0.001000", 1.0)})
    result = analyze.with_confirmation(a, split_b(tmp_path / "b", {"only": (0, "0.001000", 1.0)}), RULE)
    conf = result["confirmation"]["cpi_12m"]
    assert (conf["status"], conf["compared"]) == ("confirmed", False)
    assert "ranking compares nothing" in report.markdown(result)


def test_confirmation_needs_the_scoring_split_and_split_b(tmp_path: Path) -> None:
    a = macro_run(tmp_path, {"x": (12, "0.001000", 1.0)})
    with pytest.raises(analyze.AnalysisError, match="not B"):
        analyze.with_confirmation(a, a, RULE)
    b = split_b(tmp_path / "b", {"x": (8, "0.001000", 1.0)})
    with pytest.raises(analyze.AnalysisError, match="ran the plan from mainnet-a-0"):
        analyze.with_confirmation(a, {**b, "plan": {"source_run_id": "mainnet-a-0"}}, RULE)


# --- the report and the command ------------------------------------------------------------------


def test_the_report_holds_the_tables_and_no_private_fields(tmp_path: Path) -> None:
    result = macro_run(tmp_path, {"a": (12, "0.001000", 1.0), "b": (6, "0.001000", 1.0)})
    written = report.write(result, tmp_path / "out", plan=analyze.confirmation_plan(result, PROTOCOL), with_charts=False)
    assert [p.name for p in written] == ["analysis.json", "tables.md", "confirmation-plan.json"]
    data = json.loads((tmp_path / "out" / "analysis.json").read_text())
    assert not any(key.startswith("_") for c in data["cells"] for key in c)
    assert "_cells" not in data
    md = (tmp_path / "out" / "tables.md").read_text()
    assert "## cpi_12m" in md and "**Pick:** `a`, qualifies" in md and "100% [100%, 100%]" in md


def test_charts_are_svg_and_png_and_reproducible(tmp_path: Path) -> None:
    result = macro_run(tmp_path, {"a": (12, "0.001000", 1.0), "b": (6, "0.001000", 1.0)})
    first = report.charts(result, tmp_path / "one")
    second = report.charts(result, tmp_path / "two")
    assert [p.name for p in first] == ["cpi_12m.svg", "cpi_12m.png"]
    for x, y in zip(first, second, strict=True):
        assert x.read_bytes() == y.read_bytes(), x.name
    assert first[1].read_bytes().startswith(b"\x89PNG")


def test_the_analyze_command(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    calls = full("a", MACRO, ["correct"] * 12) + full("b", MACRO, ["correct"] * 12, price="0.020000")
    run = write_run(tmp_path, "a", MACRO, {"a": ["cpi_12m"], "b": ["cpi_12m"]}, calls)
    assert cli.main(["analyze", "--run", str(run), "--no-charts"]) == 0
    out = capsys.readouterr().out
    assert "cpi_12m: pick a, runner-up b" in out and "split-B plan: 16 calls" in out
    plan = json.loads((run / "analysis" / "confirmation-plan.json").read_text())
    assert plan["estimated_usd"] == "0.240000"  # 8 × 0.01 + 8 × 0.02


def test_the_committed_testnet_runs_analyse() -> None:
    for name in ("testnet-m4-1", "testnet-m4-2"):
        result = analyze.analyse(analyze.load_run(paths.RUNS / name), RULE)
        assert result["complete"] and result["totals"]["planned_calls"] == 60
        # mock-fails-after-payment is paid and never delivers: its cost counts, it never wins.
        bad = [c for c in result["cells"] if c["service_id"] == "mock-fails-after-payment"]
        assert all(c["paid_not_delivered"] == c["n"] and c["cost_per_correct_usd"] is None for c in bad)
        assert all(r["pick"] not in ("mock-fails-after-payment", "mock-wrong-period") for r in result["recommendation"].values())
        assert result["reconciliation"]["gateway"]["within_tolerance"]
