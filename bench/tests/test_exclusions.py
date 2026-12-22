"""The AIsa study's pairs: parsed from its questions, vendored, and checked against the clone."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import pytest

from fermata_bench import exclusions as ex

CLONE = Path(__file__).resolve().parents[3] / "bilgin-kocak" / "harness-lab" / ex.STUDY_DIR


def test_pair_of_reads_each_study_question_form():
    q = ex.pair_of
    assert q("What was the average 30-year fixed mortgage rate in Freddie Mac's Primary Mortgage "
             "Market Survey released on January 4, 2024? Give the rate in percent.") == ("series", "MORTGAGE30US", "2024-01-04")
    assert q("What was the market yield on US Treasury securities at 10-year constant maturity on "
             "November 1, 2023, as published ...") == ("series", "DGS10", "2023-11-01")
    assert q("What was the monthly average effective federal funds rate for March 2024, as ...") == ("series", "FEDFUNDS", "2024-03-01")
    assert q("By what percentage did ... increase over the 12 months ending September 2025, as ...") == ("series", "CUUR0000SA0", "2025-09-01")
    assert q("What total revenue did The Home Depot, Inc. (HD) report for its fiscal year ended "
             "February 2, 2025, according to ...") == ("company", "HD", "2025-02-02")
    with pytest.raises(ValueError):
        q("What is the capital of France?")


def test_vendored_pairs():
    document = json.loads(ex.VENDORED.read_text())
    assert document["source"]["commit"] == ex.STUDY_COMMIT
    assert [f["questions"] for f in document["source"]["files"]] == [48, 3]
    pairs = ex.load()
    assert len(pairs.series_periods) == 26 and len(pairs.company_years) == 25
    assert pairs.excludes_company("TSLA", dt.date(2023, 12, 31))  # the practice question
    assert pairs.excludes_series("MORTGAGE30US", dt.date(2024, 1, 4))
    assert not pairs.excludes_series("DGS10", dt.date(2024, 1, 4))
    assert ex.render(document) == ex.VENDORED.read_text()


@pytest.mark.skipif(not CLONE.exists(), reason="harness-lab clone not present (CI)")
def test_vendored_pairs_match_the_clone():
    raw = {name: (CLONE / name).read_bytes() for name in ex.STUDY_FILES}
    assert ex.derive(raw) == json.loads(ex.VENDORED.read_text())
    key = {k["id"]: k for k in json.loads((CLONE / "key" / "answer_key.json").read_text())}
    for question in json.loads(raw["questions.json"]):
        assert ex.pair_of(question["question"])[2] == key[question["id"]]["as_of"]
