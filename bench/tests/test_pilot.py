"""Pilot questions: real questions in the benchmark's form that no frozen question asks."""

from __future__ import annotations

import datetime as dt
import json

import pytest
from fixtures import COMPANIES, SEED, dumps, write_snapshot

from fermata_bench import build as b, pilot
from fermata_bench.checker import check
from fermata_bench.exclusions import StudyPairs

NO_PAIRS = StudyPairs(frozenset(), frozenset())


@pytest.fixture(scope="module")
def snapshot(tmp_path_factory):
    return write_snapshot(tmp_path_factory.mktemp("snap"))


@pytest.fixture(scope="module")
def frozen(snapshot):
    questions, _, _ = b.build(snapshot, SEED, NO_PAIRS, COMPANIES)
    return questions


@pytest.fixture(scope="module")
def built(snapshot, frozen, tmp_path_factory):
    out = tmp_path_factory.mktemp("pilot")
    frozen_file = out / "frozen.jsonl"
    frozen_file.write_text(dumps(frozen))
    counts = pilot.build_pilot(snapshot, frozen_file, out / "pilot", NO_PAIRS, COMPANIES)
    def read(name):
        return [json.loads(line) for line in (out / "pilot" / name).read_text().splitlines()]

    return counts, read("answer.jsonl"), read("data.jsonl"), read("keys.jsonl")


def test_one_question_per_pilot_family_and_one_for_the_answer_services(built):
    counts, answer, data, keys = built
    assert counts == {"answer.jsonl": 1, "data.jsonl": 4, "keys.jsonl": 4}
    assert [q["family"] for q in data] == list(pilot.PILOT_FAMILIES)
    assert answer == [data[0]] and answer[0]["id"] == "pilot-tenk_revenue"
    assert [k["id"] for k in keys] == [q["id"] for q in data]
    assert {q["split"] for q in data} == {"pilot"}
    assert data[1]["spec"]["metric"] == "filing_date" and data[1]["spec"]["form"] == "10-K"


def test_no_pilot_question_asks_what_a_frozen_one_asks(built, frozen):
    _, _, data, _ = built
    pairs, dates = pilot.frozen_taken(frozen)
    for q in data:
        spec = q["spec"]
        if q["family"].startswith("tenk"):
            assert (spec["ticker"], spec["period_end"]) not in pairs
        else:
            assert spec["date"] not in dates[q["family"]]
    assert data[0]["spec"]["ticker"] != data[1]["spec"]["ticker"]


def test_keys_score_their_own_value_correct(built):
    _, _, data, keys = built
    for q, k in zip(data, keys, strict=True):
        assert check(k, q["unit"], f"ANSWER: {k['value']}")["verdict"] == "correct", q["id"]


def test_picks_the_latest_free_item_and_refuses_when_none_is_free():
    d = dt.date
    items = [{"date": d(2024, 1, 1)}, {"date": d(2025, 1, 1)}, {"date": d(2023, 1, 1)}, {"date": d(2026, 6, 1)}]
    assert pilot.latest(items, lambda i: i["date"] != d(2025, 1, 1))["date"] == d(2024, 1, 1)
    assert pilot.latest(items, lambda i: True)["date"] == d(2025, 1, 1)  # 2026-06-01 is past the cutoff
    assert pilot.latest(items, lambda i: True, cutoff=None)["date"] == d(2026, 6, 1)
    with pytest.raises(pilot.PilotError, match="no eligible"):
        pilot.latest(items, lambda i: False)


def test_every_pick_is_at_least_a_year_old(built):
    _, _, data, _ = built
    for q in data:
        assert dt.date.fromisoformat(q["spec"].get("period_end") or q["spec"]["date"]) <= pilot.CUTOFF, q["id"]
