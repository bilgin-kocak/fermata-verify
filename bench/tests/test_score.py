"""Tests for scoring a run's ledger, with the buyer's mock fixtures (made-up figures)."""

import json
from pathlib import Path

from fermata_bench import cli, score

REPO = Path(__file__).resolve().parents[2]
FIXTURES = REPO / "buyer" / "fixtures" / "mock"


def call(
    service: str, qid: str, rep: int, n: int, stage: str = "sent", **extra
) -> dict:
    record = {
        "run_id": "t",
        "service_id": service,
        "question_id": qid,
        "rep": rep,
        "n": n,
        "verdict": None,
        "parsed": None,
        "answer_line": None,
        "diagnostic": None,
        "payment": {"stage": stage},
        "error": None,
    }
    return {**record, **extra}


def write(path: Path, rows: list[dict]) -> None:
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")


def test_scores_paid_replies_and_marks_the_rest_no_answer(tmp_path: Path) -> None:
    run = tmp_path / "runs" / "t"
    run.mkdir(parents=True)
    calls = [
        call("answer", "mock-tenk_revenue-01", 1, 1),
        call("data", "mock-treasury_10y-01", 1, 2),
        call("wrong", "mock-treasury_10y-01", 1, 3),
        call("wrong", "mock-tenk_filing-01", 1, 4),
        call("fails", "mock-fed_funds-01", 1, 5, http_status=500),
        call("capped", "mock-fed_funds-01", 1, 6, stage="refused"),
        call("free", "mock-fed_funds-01", 1, 7, stage="unpaid_failed"),
        call("abstains", "mock-tenk_filing-02", 1, 8),
    ]
    replies = [
        {
            "service_id": "answer",
            "question_id": "mock-tenk_revenue-01",
            "rep": 1,
            "n": 1,
            "reply": "It was 1,234.5.\nANSWER: 1234.5",
        },
        {
            "service_id": "data",
            "question_id": "mock-treasury_10y-01",
            "rep": 1,
            "n": 2,
            "reply": "ANSWER: 4.31",
        },
        {
            "service_id": "wrong",
            "question_id": "mock-treasury_10y-01",
            "rep": 1,
            "n": 3,
            "reply": "ANSWER: 4.29",
        },
        {
            "service_id": "wrong",
            "question_id": "mock-tenk_filing-01",
            "rep": 1,
            "n": 4,
            "reply": "ANSWER: 2022-02-16",
        },
        {
            "service_id": "fails",
            "question_id": "mock-fed_funds-01",
            "rep": 1,
            "n": 5,
            "reply": None,
        },
        # An answer from a service that never asked to be paid is not scored.
        {
            "service_id": "free",
            "question_id": "mock-fed_funds-01",
            "rep": 1,
            "n": 7,
            "reply": "ANSWER: 5.08",
        },
        {
            "service_id": "abstains",
            "question_id": "mock-tenk_filing-02",
            "rep": 1,
            "n": 8,
            "reply": "ANSWER: unknown",
        },
    ]
    write(run / "calls.jsonl", calls)
    write(tmp_path / "replies.jsonl", replies)
    out = score.score_run(
        run,
        tmp_path / "replies.jsonl",
        FIXTURES / "keys.jsonl",
        FIXTURES / "questions.jsonl",
    )
    scored = {(r["service_id"], r["question_id"]): r for r in score.read_jsonl(out)}
    assert scored[("answer", "mock-tenk_revenue-01")]["verdict"] == "correct"
    assert scored[("answer", "mock-tenk_revenue-01")]["parsed"] == 1234.5
    assert scored[("data", "mock-treasury_10y-01")]["verdict"] == "correct"
    wrong = scored[("wrong", "mock-treasury_10y-01")]
    assert wrong["verdict"] == "wrong"
    assert wrong["diagnostic"]["kind"] == "wrong_period"
    assert wrong["diagnostic"]["nearest"] == ["2024-03-14"]
    filing = scored[("wrong", "mock-tenk_filing-01")]
    assert (filing["verdict"], filing["diagnostic"]["nearest"]) == (
        "wrong",
        ["2021-12-31"],
    )
    for service in ("fails", "capped", "free"):
        assert scored[(service, "mock-fed_funds-01")]["verdict"] == "no_answer"
    assert scored[("abstains", "mock-tenk_filing-02")]["verdict"] == "abstained"
    assert "reply" not in out.read_text(encoding="utf-8").replace('"reply_', "")
    assert score.tally(out)["wrong"] == {"wrong": 2, "wrong_period": 2}


def test_uses_the_latest_record_for_a_retried_call(tmp_path: Path) -> None:
    run = tmp_path / "r"
    run.mkdir()
    write(
        run / "calls.jsonl",
        [
            call("data", "mock-fed_funds-01", 1, 1, stage="unpaid_failed"),
            call("data", "mock-fed_funds-01", 1, 1),
        ],
    )
    write(
        tmp_path / "replies.jsonl",
        [
            {
                "service_id": "data",
                "question_id": "mock-fed_funds-01",
                "rep": 1,
                "n": 1,
                "reply": "ANSWER: 5.08",
            }
        ],
    )
    assert (
        cli.main(
            [
                "score",
                "--run",
                str(run),
                "--replies",
                str(tmp_path / "replies.jsonl"),
                "--keys",
                str(FIXTURES / "keys.jsonl"),
                "--questions",
                str(FIXTURES / "questions.jsonl"),
            ]
        )
        == 0
    )
    rows = list(score.read_jsonl(run / "scored.jsonl"))
    assert [r["verdict"] for r in rows] == ["correct"]
