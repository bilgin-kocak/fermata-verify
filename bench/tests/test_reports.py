"""Private provider reports: numbers per family, every call not correct with key and evidence."""

import json
from pathlib import Path

import pytest

from fermata_bench import cli, paths, reports

RUN = paths.RUNS / "testnet-m4-2"


@pytest.fixture(scope="module")
def built() -> dict[str, dict]:
    return {r["service"]["id"]: r for r in reports.build(RUN)}


def test_one_report_per_service_with_every_call_that_was_not_correct(built: dict[str, dict]) -> None:
    assert set(built) == {"mock-answer", "mock-answer-tls13", "mock-data", "mock-fails-after-payment", "mock-wrong-period"}
    scored = [json.loads(line) for line in (RUN / "scored.jsonl").read_text().splitlines()]
    for sid, report in built.items():
        expected = sorted((r["question_id"], r["rep"]) for r in scored if r["service_id"] == sid and r["verdict"] != "correct")
        assert sorted((c["question_id"], c["rep"]) for c in report["not_correct"]) == expected
        assert report["schema"] == "fermata-verify/provider-report/1" and report["run_date"] == "2026-12-22"


def test_a_wrong_answer_comes_with_our_key_its_source_and_the_evidence_hashes(built: dict[str, dict]) -> None:
    call = next(c for c in built["mock-wrong-period"]["not_correct"] if c["question_id"] == "mock-fed_funds-01" and c["rep"] == 1)
    assert call["verdict"] == "wrong" and call["parsed"] == 5.06 and call["key"]["value"] == 5.08
    assert call["key"]["source_url"] == "https://example.invalid/fixture"
    assert call["diagnostic"]["kind"] == "wrong_period"
    evidence = call["evidence"]
    assert len(evidence["response_sha256"]) == 64 and evidence["settlement_status"] == "completed"
    assert evidence["settlement_tx_url"] == f"https://explorer.testnet.arc.io/tx/{evidence['settlement_tx']}"


def test_a_paid_call_that_failed_carries_its_full_error(built: dict[str, dict]) -> None:
    calls = built["mock-fails-after-payment"]["not_correct"]
    assert calls and all(c["verdict"] == "no_answer" for c in calls)
    assert all(c["error"] == "HTTP 500 after payment; not retried" for c in calls)
    sampled = [c for c in calls if c["evidence"]["sampled"]]
    assert sampled and all(len(c["evidence"]["presentation_sha256"] or "") == 64 for c in sampled)


def test_the_numbers_match_the_analysis_and_carry_the_rank(built: dict[str, dict]) -> None:
    analysis = json.loads((RUN / "analysis" / "analysis.json").read_text())
    cell = next(c for c in analysis["cells"] if c["service_id"] == "mock-data" and c["family"] == "tenk_revenue")
    family = next(f for f in built["mock-data"]["families"] if f["family"] == "tenk_revenue")
    assert (family["correct"], family["n"], family["cost_per_correct_usd"]) == (cell["correct"], cell["n"], cell["cost_per_correct_usd"])
    assert family["rank"] == {"position": 1, "of": 5, "qualifies": True}


def test_markdown_lists_each_call_and_how_to_dispute(built: dict[str, dict]) -> None:
    text = reports.markdown(built["mock-wrong-period"], reply_by="2027-01-15")
    assert "(by 2027-01-15)" in text and "## How to dispute" in text
    assert text.count("\n### ") == len(built["mock-wrong-period"]["not_correct"])
    assert "exact match" in text  # a date key has no numeric tolerance
    assert "$n/a" not in text


def test_reports_are_only_written_under_data_private(tmp_path: Path, built: dict[str, dict]) -> None:
    with pytest.raises(reports.ReportError, match="data/private"):
        reports.write(list(built.values()), tmp_path / "reports")


def test_the_command_writes_one_markdown_and_one_json_per_service(capsys: pytest.CaptureFixture[str]) -> None:
    out = paths.PRIVATE / "reports" / "test-provider-reports"
    try:
        assert cli.main(["provider-reports", "--run", str(RUN), "--out", str(out)]) == 0
        assert sorted(p.name for p in out.iterdir()) == sorted(
            f"{sid}.{ext}" for sid in ("mock-answer", "mock-answer-tls13", "mock-data", "mock-fails-after-payment", "mock-wrong-period")
            for ext in ("json", "md")
        )
        assert "5 private reports" in capsys.readouterr().out
    finally:
        for p in out.glob("*"):
            p.unlink()
        out.rmdir()
