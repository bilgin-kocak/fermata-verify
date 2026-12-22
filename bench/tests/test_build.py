"""The question builder, on a synthetic snapshot."""

from __future__ import annotations

import datetime as dt
from collections import Counter

import pytest
from fixtures import COMPANIES, OTHER_SEED, SEED, dumps, net_income, revenue, tenk_accession, write_snapshot

from fermata_bench import build as b
from fermata_bench.checker import check
from fermata_bench.exclusions import StudyPairs

NO_PAIRS = StudyPairs(frozenset(), frozenset())


@pytest.fixture(scope="module")
def snapshot(tmp_path_factory):
    return write_snapshot(tmp_path_factory.mktemp("snap"))


@pytest.fixture(scope="module")
def built(snapshot):
    return b.build(snapshot, SEED, NO_PAIRS, COMPANIES)


def test_counts_and_splits(built):
    questions, keys, report = built
    assert len(questions) == 100 == len(keys)
    assert Counter(q["family"] for q in questions) == b.COUNTS
    assert Counter(q["split"] for q in questions) == {"A": 60, "B": 40}
    for family, n in b.COUNTS.items():
        splits = Counter(q["split"] for q in questions if q["family"] == family)
        assert splits == {"A": n * 6 // 10, "B": n * 4 // 10}
        assert report["counts"][family] == dict(splits)
    filing = Counter((q["spec"]["metric"], q["split"]) for q in questions if q["family"] == "tenk_filing")
    assert filing == {("filing_date", "A"): 6, ("filing_date", "B"): 4, ("accession", "A"): 6, ("accession", "B"): 4}
    assert [q["id"] for q in questions] == [k["id"] for k in keys]
    assert len({q["id"] for q in questions}) == 100


def test_records_have_the_published_shape(built):
    questions, keys, _ = built
    for q in questions:
        assert list(q) == ["id", "family", "split", "question", "unit", "spec"]
    for k in keys:
        rule = "match" if "match" in k else "tolerance"
        assert list(k) == ["id", "value", rule, "source", "source_url", "as_of", "series"]
        assert set(k["series"]) == {"id", "unit", "values"}


def test_deterministic_for_a_seed_and_different_across_seeds(snapshot, built):
    again = b.build(snapshot, SEED, NO_PAIRS, COMPANIES)
    assert dumps(again[0]) == dumps(built[0]) and dumps(again[1]) == dumps(built[1])
    other = b.build(snapshot, OTHER_SEED, NO_PAIRS, COMPANIES)
    assert dumps(other[0]) != dumps(built[0])


def test_every_key_is_its_series_value_at_as_of_and_scores_correct(built):
    questions, keys, _ = built
    for q, k in zip(questions, keys, strict=True):
        assert k["series"]["values"][k["as_of"]] == k["value"], k["id"]
        result = check(k, q["unit"], f"Reasoning...\nANSWER: {k['value']}")
        assert result["verdict"] == "correct", (k["id"], result)


def test_another_periods_value_is_wrong_period(built):
    questions, keys, _ = built
    flagged = 0
    for q, k in zip(questions, keys, strict=True):
        other = next(
            (p for p, v in sorted(k["series"]["values"].items()) if p != k["as_of"] and check(k, q["unit"], f"ANSWER: {v}")["verdict"] == "wrong"),
            None,
        )
        if other is None:
            continue
        result = check(k, q["unit"], f"ANSWER: {k['series']['values'][other]}")
        assert result["diagnostic"]["kind"] == "wrong_period"
        assert other in result["diagnostic"]["nearest"] or result["diagnostic"]["matches"] > 3
        flagged += 1
    assert flagged >= 90


def test_window_and_macro_specs(built):
    questions, keys, _ = built
    for q, k in zip(questions, keys, strict=True):
        assert "2019-01-01" <= k["as_of"] <= "2026-11-30"
        if q["family"] in ("mortgage_30y", "treasury_10y", "fed_funds", "cpi_12m"):
            assert q["spec"]["date"] == k["as_of"]
            assert q["spec"]["series"] in ("MORTGAGE30US", "DGS10", "FEDFUNDS", "CUUR0000SA0")
        else:
            assert q["spec"]["period_end"] == k["as_of"]
            assert {"cik", "ticker", "company", "fiscal_year", "metric"} <= set(q["spec"])


def test_macro_draw_spreads_over_the_window(built):
    questions, keys, _ = built
    for family in ("mortgage_30y", "treasury_10y", "fed_funds", "cpi_12m"):
        years = {k["as_of"][:4] for q, k in zip(questions, keys, strict=True) if q["family"] == family}
        assert len(years) >= 7, (family, years)


def test_tenk_companies_distinct_within_family_and_pairs_distinct_across(built):
    questions, _, _ = built
    pairs = []
    for family in ("tenk_revenue", "tenk_net_income", "tenk_filing"):
        tickers = [q["spec"]["ticker"] for q in questions if q["family"] == family]
        assert len(set(tickers)) == 20
        pairs += [(q["spec"]["ticker"], q["spec"]["period_end"]) for q in questions if q["family"] == family]
    assert len(set(pairs)) == 60


def test_tenk_values_are_first_reported_and_filings_match_edgar(built):
    questions, keys, _ = built
    by_ticker = {c.ticker: c for c in COMPANIES}
    for q, k in zip(questions, keys, strict=True):
        if not q["family"].startswith("tenk"):
            continue
        company, year = by_ticker[q["spec"]["ticker"]], int(k["as_of"][:4])
        metric = q["spec"]["metric"]
        if metric == "revenue":
            assert k["value"] == revenue(company, year) / 1e6  # not the +1% restatement, not the sub-line
        elif metric == "net_income":
            assert k["value"] == net_income(company, year) / 1e6 > 0
        elif metric == "filing_date":
            assert (k["value"], k["match"], q["unit"]) == (f"{year + 1}-02-15", "date", "ISO date")
        else:
            assert (k["value"], k["match"]) == (tenk_accession(company, year), "accession")
        assert q["spec"]["fiscal_year"] == year


def test_dropped_candidates_are_reported(built):
    _, _, report = built
    dropped = report["tenk_dropped"]
    assert dropped["10-K report date with several filings"] == 1  # C01's 2019
    assert dropped["revenue: first report is not the fiscal year's own 10-K"] == 1
    assert dropped["net_income: not positive"] == 1  # C03's 2021
    assert "used by the AIsa study" not in dropped


def test_study_pairs_are_never_reused(snapshot, built):
    questions, keys, _ = built
    taken = [(q, k) for q, k in zip(questions, keys, strict=True)]
    company_pairs = frozenset((q["spec"]["ticker"], k["as_of"]) for q, k in taken if q["family"].startswith("tenk"))
    series_pairs = frozenset((q["spec"]["series"], k["as_of"]) for q, k in taken if "series" in q["spec"])
    rebuilt, rekeys, report = b.build(snapshot, SEED, StudyPairs(series_pairs, company_pairs), COMPANIES)
    for q, k in zip(rebuilt, rekeys, strict=True):
        if q["family"].startswith("tenk"):
            assert (q["spec"]["ticker"], k["as_of"]) not in company_pairs
        else:
            assert (q["spec"]["series"], k["as_of"]) not in series_pairs
    assert report["tenk_dropped"]["used by the AIsa study"] >= 60


def test_cpi_uses_bls_when_it_answers(built):
    _, keys, report = built
    assert report["macro"]["CPI"]["note"].startswith("BLS API used")
    cpi = [k for k in keys if k["id"].startswith("cpi_12m")]
    assert all(k["source_url"] == "https://data.bls.gov/timeseries/CUUR0000SA0" for k in cpi)


def test_cpi_falls_back_to_the_fred_mirror(tmp_path):
    snapshot = write_snapshot(tmp_path, bls="refused")
    _, keys, report = b.build(snapshot, SEED, NO_PAIRS, COMPANIES)
    assert "CPIAUCNS mirror" in report["macro"]["CPI"]["note"]
    assert all(k["source_url"].endswith("CPIAUCNS") for k in keys if k["id"].startswith("cpi_12m"))


def test_cpi_bls_and_fred_disagreeing_stops_the_build(tmp_path):
    snapshot = write_snapshot(tmp_path, bls="disagrees")
    with pytest.raises(b.BuildError, match="disagree"):
        b.build(snapshot, SEED, NO_PAIRS, COMPANIES)


def test_cpi_change_and_rounding_boundary():
    index = {dt.date(2023, 9, 1): b.Decimal("100"), dt.date(2024, 9, 1): b.Decimal("102.449"),
             dt.date(2023, 10, 1): b.Decimal("100"), dt.date(2024, 10, 1): b.Decimal("103.04")}
    changes, boundary = b.cpi_changes(index)
    assert changes == {dt.date(2024, 9, 1): b.Decimal("2.4"), dt.date(2024, 10, 1): b.Decimal("3.0")}
    assert boundary == {dt.date(2024, 9, 1)}  # 2.449 sits within 0.005 of 2.45


def test_first_reported_takes_one_filing_then_the_largest_tag():
    facts = {"facts": {"us-gaap": {
        "Revenues": {"units": {"USD": [
            {"start": "2023-01-01", "end": "2023-12-31", "val": 90, "accn": "a2", "filed": "2025-02-01", "form": "10-K"},
        ]}},
        "RevenueFromContractWithCustomerExcludingAssessedTax": {"units": {"USD": [
            {"start": "2023-01-01", "end": "2023-12-31", "val": 80, "accn": "a1", "filed": "2024-02-01", "form": "10-K"},
            {"start": "2023-01-01", "end": "2023-12-31", "val": 85, "accn": "a2", "filed": "2025-02-01", "form": "10-K"},
            {"start": "2023-10-01", "end": "2023-12-31", "val": 20, "accn": "a1", "filed": "2024-02-01", "form": "10-K"},
            {"start": "2023-01-01", "end": "2023-12-31", "val": 70, "accn": "q", "filed": "2023-11-01", "form": "10-Q"},
        ]}},
        "SalesRevenueNet": {"units": {"USD": [
            {"start": "2023-01-01", "end": "2023-12-31", "val": 60, "accn": "a1", "filed": "2024-02-01", "form": "10-K"},
        ]}},
    }}}
    got = b.first_reported(facts, b.REVENUE_TAGS)
    # The 2024 filing is first; the 2025 restatement under "Revenues" (90) does not win.
    assert got[dt.date(2023, 12, 31)]["val"] == 80


def test_spread_sample_needs_every_slice():
    import random

    dates = [dt.date(2019, 1, 1) + dt.timedelta(days=i) for i in range(0, 400)]
    with pytest.raises(b.BuildError):
        b.spread_sample(random.Random(0), dates, 10, b.WINDOW_START, b.WINDOW_END)


def test_split_a_counts():
    assert [b.split_a_count(n) for n in (20, 10, 5)] == [12, 6, 3]


def test_write_outputs(tmp_path, built):
    questions, keys, report = built
    hashes = b.write_outputs(tmp_path, questions, keys, report)
    assert set(hashes) == {"questions.jsonl", "keys.jsonl"}
    assert (tmp_path / "questions.jsonl").read_text().count("\n") == 100
    import json

    written = json.loads((tmp_path / "build.json").read_text())
    assert written["sha256"] == hashes and written["seed_sha256"] == report["seed_sha256"]
