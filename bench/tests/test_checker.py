"""Tests for the checker.

The first three tests are harness-lab's studies/2026-11-28-aisa-cost-per-verified-answer/
test_verify.py at commit cf1c7da5ce55c88a5df3c8b0bab355512d55e8d9 (MIT, see
bench/LICENSE-harness-lab), unchanged except for the import. The rest cover what M2 added.
"""

import pytest

from fermata_bench.checker import (
    check,
    normalize_accession,
    normalize_date,
    parse,
    parse_match,
    within,
)

MILLIONS = "USD millions"
PERCENT = "percent"


@pytest.mark.parametrize(
    ("text", "unit", "expected"),
    [
        ("Revenue was large.\nANSWER: 391035", MILLIONS, 391035.0),
        ("ANSWER: 391,035", MILLIONS, 391035.0),
        ("ANSWER: $391.035 billion", MILLIONS, 391035.0),
        ("ANSWER: 391035 million", MILLIONS, 391035.0),
        ("ANSWER: 391035000000", MILLIONS, 391035.0),
        ("ANSWER: 2526.7", MILLIONS, 2526.7),
        ("**ANSWER:** 4.29", PERCENT, 4.29),
        ("ANSWER: 6.62%", PERCENT, 6.62),
        ("ANSWER: 3.0 percent", PERCENT, 3.0),
        ("first ANSWER: 1\nthen ANSWER: 2.9", PERCENT, 2.9),
    ],
)
def test_parse_numbers(text, unit, expected):
    status, value, _ = parse(text, unit)
    assert status == "answered"
    assert value == pytest.approx(expected)


@pytest.mark.parametrize(
    ("text", "status"),
    [
        ("ANSWER: unknown", "abstained"),
        ("ANSWER: N/A", "abstained"),
        ("The rate was 6.62%.", "no_answer"),
        ("", "no_answer"),
        (None, "no_answer"),
    ],
)
def test_parse_non_answers(text, status):
    assert parse(text, PERCENT)[0] == status


def test_tolerances():
    revenue = {"value": 391035.0, "tolerance": {"rel": 0.005}}
    assert within(391000.0, revenue)
    assert within(389100.0, revenue)
    assert not within(385000.0, revenue)
    rate = {"value": 6.62, "tolerance": {"abs": 0.005}}
    assert within(6.62, rate)
    assert not within(6.63, rate)
    yield_10y = {"value": 4.24, "tolerance": {"abs": 0.015}}
    assert within(4.236, yield_10y)
    assert not within(4.26, yield_10y)


# --- match: "date" -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("2024-11-01", "2024-11-01"),
        ("2024-11-1", "2024-11-01"),
        ("2024/11/01", "2024-11-01"),
        ("20241101", "2024-11-01"),
        ("November 1, 2024", "2024-11-01"),
        ("Nov. 1st 2024", "2024-11-01"),
        ("nov 1, 2024", "2024-11-01"),
        ("Sept 30, 2019", "2019-09-30"),
        ("1 November 2024", "2024-11-01"),
        ("11/01/2024", "2024-11-01"),
        ("filed on 2024-11-01 (a Friday), accepted November 4, 2024", "2024-11-01"),
        ("**2024-11-01**", "2024-11-01"),
    ],
)
def test_normalize_date(text, expected):
    assert normalize_date(text) == expected


@pytest.mark.parametrize("text", ["unknown", "2024-13-01", "2024-02-30", "Summary 1, 2024", "FY2024", ""])
def test_normalize_date_rejects(text):
    assert normalize_date(text) is None


# --- match: "accession" --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("0000320193-24-000123", "0000320193-24-000123"),
        ("000032019324000123", "0000320193-24-000123"),
        ("320193-24-000123", "0000320193-24-000123"),
        ("0000320193 - 24 - 000123", "0000320193-24-000123"),
        ("0000320193–24–000123", "0000320193-24-000123"),
        ("https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/", "0000320193-24-000123"),
        ("Accession No. 0000320193-24-000123.", "0000320193-24-000123"),
    ],
)
def test_normalize_accession(text, expected):
    assert normalize_accession(text) == expected


@pytest.mark.parametrize(
    "text",
    ["unknown", "0000320193-24-00012", "00003201932400012", "0000320193-2024-000123", "2024-11-01"],
)
def test_normalize_accession_rejects(text):
    assert normalize_accession(text) is None


def test_parse_match_statuses():
    assert parse_match("ANSWER: 2024-11-01", "date") == ("answered", "2024-11-01", "2024-11-01")
    assert parse_match("ANSWER: unknown", "date")[0] == "abstained"
    assert parse_match("It was filed in November.", "date")[0] == "no_answer"
    assert parse_match(None, "accession")[0] == "no_answer"
    assert parse_match("first ANSWER: 2023-11-03\nANSWER: 2024-11-01", "date")[1] == "2024-11-01"


# --- check() and wrong_period --------------------------------------------------------------

FILING_DATE_KEY = {
    "id": "tenk_filing-01",
    "value": "2024-11-01",
    "match": "date",
    "as_of": "2024-09-28",
    "series": {
        "id": "sec:0000320193:10-K:filing_date",
        "values": {"2022-09-24": "2022-10-28", "2023-09-30": "2023-11-03", "2024-09-28": "2024-11-01"},
    },
}
ACCESSION_KEY = {
    "id": "tenk_filing-02",
    "value": "0000320193-24-000123",
    "match": "accession",
    "as_of": "2024-09-28",
    "series": {
        "id": "sec:0000320193:10-K:accession",
        "values": {"2023-09-30": "0000320193-23-000106", "2024-09-28": "0000320193-24-000123"},
    },
}
REVENUE_KEY = {
    "id": "tenk_revenue-01",
    "value": 159514.0,
    "tolerance": {"rel": 0.005},
    "as_of": "2025-02-02",
    "series": {
        "id": "sec:0000354950:revenue",
        "values": {"2023-01-29": 157403.0, "2024-01-28": 152669.0, "2025-02-02": 159514.0},
    },
}
CPI_KEY = {
    "id": "cpi_12m-01",
    "value": 3.0,
    "tolerance": {"abs": 0.05},
    "as_of": "2025-09-01",
    "series": {
        "id": "cpi_12m:CUUR0000SA0",
        "values": {"2023-09-01": 3.7, "2024-09-01": 2.4, "2025-08-01": 2.9, "2025-09-01": 3.0, "2023-03-01": 5.0},
    },
}


def test_check_date_and_accession():
    assert check(FILING_DATE_KEY, "date", "ANSWER: November 1, 2024")["verdict"] == "correct"
    assert check(FILING_DATE_KEY, "date", "ANSWER: 2024-11-04")["verdict"] == "wrong"
    assert check(FILING_DATE_KEY, "date", "ANSWER: unknown")["verdict"] == "abstained"
    assert check(ACCESSION_KEY, "accession", "ANSWER: 000032019324000123")["verdict"] == "correct"
    assert check(ACCESSION_KEY, "accession", "ANSWER: 0000320193-24-000124")["verdict"] == "wrong"


def test_check_numeric_unchanged():
    result = check(REVENUE_KEY, MILLIONS, "ANSWER: $159.5 billion")
    assert result == {
        "verdict": "correct",
        "parsed": pytest.approx(159500.0),
        "answer_line": "$159.5 billion",
        "diagnostic": None,
    }
    assert check(REVENUE_KEY, MILLIONS, "no line")["verdict"] == "no_answer"


def test_wrong_period_company_figure():
    # The AIsa study's case: Home Depot revenue from another fiscal year.
    result = check(REVENUE_KEY, MILLIONS, "ANSWER: 152,669")
    assert result["verdict"] == "wrong"
    assert result["diagnostic"] == {
        "kind": "wrong_period",
        "series": "sec:0000354950:revenue",
        "matches": 1,
        "nearest": ["2024-01-28"],
    }
    # Within the key's relative tolerance of the other year's figure.
    assert check(REVENUE_KEY, MILLIONS, "ANSWER: 157000")["diagnostic"]["nearest"] == ["2023-01-29"]
    assert check(REVENUE_KEY, MILLIONS, "ANSWER: 140000")["diagnostic"] is None


def test_wrong_period_series_value_nearest_first():
    # The AIsa study's case: September 2023's CPI change given for September 2025.
    result = check(CPI_KEY, PERCENT, "ANSWER: 3.7")
    assert result["verdict"] == "wrong"
    assert result["diagnostic"]["nearest"] == ["2023-09-01"]
    # 2.9 is August 2025's value: one month away.
    assert check(CPI_KEY, PERCENT, "ANSWER: 2.9")["diagnostic"]["nearest"] == ["2025-08-01"]
    assert check(CPI_KEY, PERCENT, "ANSWER: 9.1")["diagnostic"] is None


def test_wrong_period_dates_and_accessions():
    result = check(FILING_DATE_KEY, "date", "ANSWER: 2023-11-03")
    assert result["diagnostic"]["nearest"] == ["2023-09-30"]
    result = check(ACCESSION_KEY, "accession", "ANSWER: 0000320193-23-000106")
    assert result["diagnostic"]["nearest"] == ["2023-09-30"]


def test_wrong_period_ignores_the_asked_period_and_keys_without_series():
    key = {**CPI_KEY, "series": {"id": "x", "values": {"2025-09-01": 3.0}}}
    assert check(key, PERCENT, "ANSWER: 3.7")["diagnostic"] is None
    key = {k: v for k, v in CPI_KEY.items() if k != "series"}
    assert check(key, PERCENT, "ANSWER: 3.7")["diagnostic"] is None


def test_wrong_period_counts_all_matches_and_keeps_the_nearest_three():
    values = {f"2024-01-{day:02d}": 4.0 for day in range(1, 11)}
    values["2024-01-15"] = 4.5
    key = {"value": 4.5, "tolerance": {"abs": 0.015}, "as_of": "2024-01-15", "series": {"id": "d", "values": values}}
    diagnostic = check(key, PERCENT, "ANSWER: 4.01")["diagnostic"]
    assert diagnostic["matches"] == 10
    assert diagnostic["nearest"] == ["2024-01-10", "2024-01-09", "2024-01-08"]
