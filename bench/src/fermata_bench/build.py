"""Build the questions and the hidden keys from a source snapshot and the secret seed.

Ported from github.com/bilgin-kocak/harness-lab, file
studies/2026-11-28-aisa-cost-per-verified-answer/build_questions.py at commit
cf1c7da5ce55c88a5df3c8b0bab355512d55e8d9. MIT License, Copyright (c) 2026 Bilgin Kocak: see
bench/LICENSE-harness-lab.

Changes from the original:

* a secret 32-byte seed (committed as its SHA-256 in docs/PROTOCOL.md) instead of a public one;
  the question draw uses ``sha256(QUESTION_DOMAIN || seed)``;
* the window 2019-01-01 to 2026-11-30, and 100 questions: 20 each of ``tenk_revenue``,
  ``tenk_net_income`` and ``tenk_filing``, 10 each of ``cpi_12m``, ``mortgage_30y``,
  ``treasury_10y`` and ``fed_funds``; split A (60, scoring) and B (40, confirmation),
  stratified by family, and in ``tenk_filing`` by what is asked;
* no (series, period) or (company, fiscal year) pair from the AIsa study (``exclusions.py``);
* "as first reported" is taken from one filing: the earliest 10-K that reports the period, and
  in it the largest of the revenue tags. The original took each tag's earliest filing and then
  the largest value, which could pick a later restatement under another tag;
* a figure is used only if that first 10-K is the fiscal year's own 10-K in the EDGAR
  submissions list (same accession and filing date);
* 10-K filing questions (filing date or accession number) from the EDGAR submissions API;
* question records carry ``spec`` for data adapters, and keys carry the series they were built
  from, for the ``wrong_period`` diagnostic;
* ``spread_sample`` lets the last slice include the window's last day, and stops the build if a
  slice has no eligible date instead of drawing fewer questions;
* the build reads a snapshot (``sources.py``) and touches no network, so it is reproducible.
"""

from __future__ import annotations

import csv
import datetime as dt
import hashlib
import io
import json
import platform
import random
from collections import Counter
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

from . import exclusions, seed as seeds
from .sources import COMPANIES, NET_INCOME_TAG, REVENUE_TAGS, Company, Snapshot

BUILDER_VERSION = 1
WINDOW_START = dt.date(2019, 1, 1)
WINDOW_END = dt.date(2026, 11, 30)
FAMILIES = (
    "tenk_revenue",
    "tenk_net_income",
    "tenk_filing",
    "cpi_12m",
    "mortgage_30y",
    "treasury_10y",
    "fed_funds",
)
COUNTS = {
    "tenk_revenue": 20,
    "tenk_net_income": 20,
    "tenk_filing": 20,
    "cpi_12m": 10,
    "mortgage_30y": 10,
    "treasury_10y": 10,
    "fed_funds": 10,
}
SPLIT_A_SHARE = Decimal("0.6")
TOLERANCES = {
    "tenk_revenue": {"rel": 0.005},
    "tenk_net_income": {"rel": 0.005},
    "cpi_12m": {"abs": 0.05},
    "mortgage_30y": {"abs": 0.005},
    "treasury_10y": {"abs": 0.015},
    "fed_funds": {"abs": 0.005},
}
FILING_KINDS = ("filing_date", "accession")
MATCH = {"filing_date": "date", "accession": "accession"}
UNITS = {
    "tenk_revenue": "USD millions",
    "tenk_net_income": "USD millions",
    "filing_date": "ISO date",
    "accession": "accession number",
    "cpi_12m": "percent",
    "mortgage_30y": "percent",
    "treasury_10y": "percent",
    "fed_funds": "percent",
}
MACRO = {
    # family: (FRED series, frequency, source)
    "mortgage_30y": ("MORTGAGE30US", "weekly", "Freddie Mac PMMS via FRED series MORTGAGE30US"),
    "treasury_10y": ("DGS10", "daily", "Federal Reserve H.15 via FRED series DGS10"),
    "fed_funds": ("FEDFUNDS", "monthly", "Federal Reserve H.15 via FRED series FEDFUNDS"),
}


class BuildError(RuntimeError):
    pass


# --- text ------------------------------------------------------------------------------------


def month_name(d: dt.date) -> str:
    return d.strftime("%B %Y")


def long_date(d: dt.date) -> str:
    return f"{d.strftime('%B')} {d.day}, {d.year}"


def question_text(family: str, item: dict) -> str:
    d = item["date"]
    if family == "mortgage_30y":
        return (
            "What was the average 30-year fixed mortgage rate in Freddie Mac's Primary Mortgage "
            f"Market Survey released on {long_date(d)}? Give the rate in percent."
        )
    if family == "treasury_10y":
        return (
            "What was the market yield on US Treasury securities at 10-year constant maturity on "
            f"{long_date(d)}, as published in the Federal Reserve's H.15 release? Give the yield "
            "in percent."
        )
    if family == "fed_funds":
        return (
            "What was the monthly average effective federal funds rate for "
            f"{month_name(d)}, as published by the Federal Reserve? Give the rate in percent."
        )
    if family == "cpi_12m":
        return (
            "By what percentage did the Consumer Price Index for All Urban Consumers (CPI-U, all "
            "items, not seasonally adjusted) increase over the 12 months ending "
            f"{month_name(d)}, as published by the Bureau of Labor Statistics? Give the answer in "
            "percent, to one decimal place."
        )
    company: Company = item["company"]
    who, ended = f"{company.name} ({company.ticker})", long_date(d)
    if family == "tenk_revenue":
        return (
            f"What total revenue did {who} report for its fiscal year ended {ended}, according to "
            "its annual report on Form 10-K? Give the answer in millions of US dollars."
        )
    if family == "tenk_net_income":
        return (
            f"What net income attributable to its shareholders did {who} report for its fiscal "
            f"year ended {ended}, according to its annual report on Form 10-K? Give the answer in "
            "millions of US dollars."
        )
    if item["kind"] == "filing_date":
        return (
            f"On what date did {who} file its annual report on Form 10-K for the fiscal year "
            f"ended {ended} with the SEC? Give the date as YYYY-MM-DD."
        )
    return (
        f"What is the SEC EDGAR accession number of the annual report on Form 10-K that {who} "
        f"filed for its fiscal year ended {ended}? Give it in the form NNNNNNNNNN-YY-NNNNNN."
    )


# --- macro series ----------------------------------------------------------------------------


def read_fred(snapshot: Snapshot, series_id: str) -> dict[dt.date, Decimal]:
    out: dict[dt.date, Decimal] = {}
    for row in csv.DictReader(io.StringIO(snapshot.read_text(f"fred/{series_id}.csv"))):
        date_text = row.get("observation_date") or row.get("DATE")
        value = (row.get(series_id) or "").strip()
        if not date_text or value in ("", "."):
            continue
        out[dt.date.fromisoformat(date_text)] = Decimal(value)
    if not out:
        raise BuildError(f"FRED {series_id}: no observations in the snapshot")
    return out


def read_bls(snapshot: Snapshot) -> tuple[dict[dt.date, Decimal] | None, str]:
    """The BLS CPI-U index, or None and the reason it is unusable."""
    body = snapshot.read_json("bls/CUUR0000SA0.json")
    if body.get("status") != "REQUEST_SUCCEEDED":
        return None, f"{body.get('status')}: {' '.join(body.get('message') or [])}".strip()
    out: dict[dt.date, Decimal] = {}
    for row in body["Results"]["series"][0]["data"]:
        period = row["period"]
        if not period.startswith("M") or period == "M13" or row["value"] in ("-", ""):
            continue
        out[dt.date(int(row["year"]), int(period[1:]), 1)] = Decimal(row["value"])
    return out, "ok"


def cpi_index(snapshot: Snapshot) -> tuple[dict[dt.date, Decimal], str, str, str]:
    """BLS first; FRED's CPIAUCNS mirror of the same index if the BLS API refused."""
    mirror = read_fred(snapshot, "CPIAUCNS")
    index, status = read_bls(snapshot)
    if index is None:
        return (
            mirror,
            "BLS CPI-U all items NSA, via FRED mirror CPIAUCNS (12-month change computed from the index)",
            "https://fred.stlouisfed.org/series/CPIAUCNS",
            f"BLS API unusable ({status}); used FRED's CPIAUCNS mirror",
        )
    for month, value in index.items():
        if month in mirror and mirror[month] != value:
            raise BuildError(f"BLS and FRED disagree on CPI-U for {month}: {value} vs {mirror[month]}")
    return (
        index,
        "BLS CPI-U series CUUR0000SA0 (12-month change computed from the index)",
        "https://data.bls.gov/timeseries/CUUR0000SA0",
        f"BLS API used; agrees with FRED's CPIAUCNS on {sum(m in mirror for m in index)} months",
    )


def cpi_changes(index: dict[dt.date, Decimal]) -> tuple[dict[dt.date, Decimal], set[dt.date]]:
    """Rounded 12-month changes by month, and the months whose change sits on a rounding boundary."""
    changes: dict[dt.date, Decimal] = {}
    boundary: set[dt.date] = set()
    for month in sorted(index):
        prior = dt.date(month.year - 1, month.month, 1)
        if prior not in index:
            continue
        change = (index[month] / index[prior] - 1) * 100
        if abs((change * 10) % 1 - Decimal("0.5")) < Decimal("0.05"):
            boundary.add(month)
        changes[month] = change.quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
    return changes, boundary


def spread_sample(
    rng: random.Random, dates: list[dt.date], k: int, start: dt.date, end: dt.date
) -> list[dt.date]:
    """One random date from each of ``k`` equal slices of the window, so years are covered."""
    span = (end - start).days
    picks: list[dt.date] = []
    for i in range(k):
        lo = start + dt.timedelta(days=span * i // k)
        hi = start + dt.timedelta(days=span * (i + 1) // k)
        pool = [d for d in dates if lo <= d < hi or (i == k - 1 and d == end)]
        if not pool:
            raise BuildError(f"no eligible date between {lo} and {hi}")
        picks.append(rng.choice(pool))
    return picks


def series_values(values: dict[dt.date, Decimal], since: dt.date) -> dict[str, float]:
    return {d.isoformat(): float(v) for d, v in sorted(values.items()) if d >= since}


def macro_items(snapshot: Snapshot, rng: random.Random, pairs: exclusions.StudyPairs) -> tuple[list[dict], dict]:
    items: list[dict] = []
    notes: dict = {}
    for family in ("mortgage_30y", "treasury_10y", "fed_funds"):
        series_id, frequency, source = MACRO[family]
        values = read_fred(snapshot, series_id)
        eligible = sorted(
            d for d in values if WINDOW_START <= d <= WINDOW_END and not pairs.excludes_series(series_id, d)
        )
        for d in spread_sample(rng, eligible, COUNTS[family], WINDOW_START, WINDOW_END):
            items.append(
                {
                    "family": family,
                    "date": d,
                    "spec": {"series": series_id, "date": d.isoformat(), "frequency": frequency},
                    "value": float(values[d]),
                    "tolerance": TOLERANCES[family],
                    "source": source,
                    "source_url": f"https://fred.stlouisfed.org/series/{series_id}",
                    "series": {"id": f"fred:{series_id}", "unit": "percent",
                               "values": series_values(values, WINDOW_START)},
                }
            )
        notes[series_id] = {"observations": len(values), "last": max(values).isoformat(), "eligible": len(eligible)}

    index, source, source_url, note = cpi_index(snapshot)
    changes, boundary = cpi_changes(index)
    eligible = sorted(
        m
        for m in changes
        if WINDOW_START <= m <= WINDOW_END and m not in boundary and not pairs.excludes_series("CUUR0000SA0", m)
    )
    cpi_series = {"id": "cpi_12m:CUUR0000SA0", "unit": "percent",
                  "values": series_values(changes, WINDOW_START)}
    for month in spread_sample(rng, eligible, COUNTS["cpi_12m"], WINDOW_START, WINDOW_END):
        items.append(
            {
                "family": "cpi_12m",
                "date": month,
                "spec": {"series": "CUUR0000SA0", "fred_series": "CPIAUCNS", "date": month.isoformat(),
                         "frequency": "monthly", "measure": "12-month percent change"},
                "value": float(changes[month]),
                "tolerance": TOLERANCES["cpi_12m"],
                "source": source,
                "source_url": source_url,
                "series": cpi_series,
            }
        )
    notes["CPI"] = {"note": note, "months": len(index), "last": max(index).isoformat(),
                    "boundary_months_left_out": sum(WINDOW_START <= m <= WINDOW_END for m in boundary),
                    "eligible": len(eligible)}
    return items, notes


# --- 10-K figures and filings ----------------------------------------------------------------


def first_reported(facts: dict, tags: tuple[str, ...]) -> dict[dt.date, dict]:
    """Annual values by period end, as first reported in a 10-K.

    For each period end, the earliest 10-K (by filing date, then accession) that reports an annual
    value under any of ``tags``; within that filing, the largest value among the tags.
    """
    gaap = facts.get("facts", {}).get("us-gaap", {})
    by_end: dict[dt.date, list[dict]] = {}
    for tag in tags:
        for item in gaap.get(tag, {}).get("units", {}).get("USD", []):
            if item.get("form") != "10-K" or "start" not in item:
                continue
            start, end = dt.date.fromisoformat(item["start"]), dt.date.fromisoformat(item["end"])
            if not 340 <= (end - start).days <= 380:
                continue
            by_end.setdefault(end, []).append({**item, "tag": tag})
    out: dict[dt.date, dict] = {}
    for end, items in by_end.items():
        first = min((i["filed"], i["accn"]) for i in items)
        same = [i for i in items if (i["filed"], i["accn"]) == first]
        out[end] = max(same, key=lambda i: (i["val"], -tags.index(i["tag"])))
    return out


def own_10ks(submissions: dict) -> tuple[dict[dt.date, dict], list[str]]:
    """Original 10-K filings by report date; report dates with more than one are left out."""
    by_date: dict[str, list[dict]] = {}
    for row in submissions.get("annual_reports", []):
        if row.get("form") == "10-K" and row.get("reportDate"):
            by_date.setdefault(row["reportDate"], []).append(row)
    out, ambiguous = {}, []
    for report_date, rows in by_date.items():
        if len(rows) == 1:
            out[dt.date.fromisoformat(report_date)] = rows[0]
        else:
            ambiguous.append(report_date)
    return out, ambiguous


def filing_url(cik: int, accession: str) -> str:
    return f"https://www.sec.gov/Archives/edgar/data/{cik}/{accession.replace('-', '')}/{accession}-index.htm"


def tenk_candidates(snapshot: Snapshot, companies: tuple[Company, ...], pairs: exclusions.StudyPairs) -> tuple[dict[str, list[dict]], Counter]:
    """Eligible (company, fiscal year) items for each 10-K family, and why others were dropped."""
    out: dict[str, list[dict]] = {"tenk_revenue": [], "tenk_net_income": [], "tenk_filing": []}
    dropped: Counter = Counter()
    for company in companies:
        facts = snapshot.read_json(f"sec/facts/CIK{company.cik:010d}.json")
        filings, ambiguous = own_10ks(snapshot.read_json(f"sec/submissions/CIK{company.cik:010d}.json"))
        dropped["10-K report date with several filings"] += len(ambiguous)
        tables = {
            "tenk_revenue": ("revenue", first_reported(facts, REVENUE_TAGS)),
            "tenk_net_income": ("net_income", first_reported(facts, (NET_INCOME_TAG,))),
        }
        consistent: dict[str, dict[dt.date, dict]] = {}
        for family, (metric, table) in tables.items():
            consistent[family] = {}
            for end, item in table.items():
                filing = filings.get(end)
                if filing is None or filing["accessionNumber"] != item["accn"] or filing["filingDate"] != item["filed"]:
                    if WINDOW_START <= end <= WINDOW_END:
                        dropped[f"{metric}: first report is not the fiscal year's own 10-K"] += 1
                    continue
                consistent[family][end] = item
            series = {
                "id": f"sec:{company.cik:010d}:{metric}",
                "unit": "USD millions",
                "values": {e.isoformat(): float(Decimal(i["val"]) / 1_000_000) for e, i in sorted(consistent[family].items())},
            }
            for end, item in consistent[family].items():
                if not WINDOW_START <= end <= WINDOW_END:
                    continue
                if pairs.excludes_company(company.ticker, end):
                    dropped["used by the AIsa study"] += 1
                    continue
                if item["val"] <= 0:
                    dropped[f"{metric}: not positive"] += 1
                    continue
                out[family].append(
                    {
                        "family": family,
                        "company": company,
                        "date": end,
                        "fiscal_year": item.get("fy"),
                        "metric": metric,
                        "value": float(Decimal(item["val"]) / 1_000_000),
                        "tolerance": TOLERANCES[family],
                        "source": f"SEC XBRL company facts, us-gaap:{item['tag']}, 10-K filed {item['filed']}",
                        "source_url": filing_url(company.cik, item["accn"]),
                        "series": series,
                    }
                )
        income = consistent["tenk_net_income"]
        dates = {"id": f"sec:{company.cik:010d}:10-K:filing_date", "unit": "ISO date",
                 "values": {e.isoformat(): f["filingDate"] for e, f in sorted(filings.items())}}
        accessions = {"id": f"sec:{company.cik:010d}:10-K:accession", "unit": "accession number",
                      "values": {e.isoformat(): f["accessionNumber"] for e, f in sorted(filings.items())}}
        for end, filing in filings.items():
            if not WINDOW_START <= end <= WINDOW_END:
                continue
            if pairs.excludes_company(company.ticker, end):
                dropped["used by the AIsa study"] += 1
                continue
            if end not in income:
                dropped["filing: no fiscal year from the 10-K's own facts"] += 1
                continue
            out["tenk_filing"].append(
                {
                    "family": "tenk_filing",
                    "company": company,
                    "date": end,
                    "fiscal_year": income[end].get("fy"),
                    "filing": filing,
                    "series_by_kind": {"filing_date": dates, "accession": accessions},
                    "source_url": filing_url(company.cik, filing["accessionNumber"]),
                }
            )
    return out, dropped


def pick_tenk(rng: random.Random, candidates: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """For each 10-K family, ``COUNTS`` items with distinct companies; no (company, fiscal year)
    pair is used in two families."""
    used_pairs: set[tuple[str, dt.date]] = set()
    picked: dict[str, list[dict]] = {}
    for family in ("tenk_revenue", "tenk_net_income", "tenk_filing"):
        pool = sorted(candidates[family], key=lambda c: (c["company"].ticker, c["date"]))
        rng.shuffle(pool)
        chosen, companies = [], set()
        for item in pool:
            pair = (item["company"].ticker, item["date"])
            if item["company"].ticker in companies or pair in used_pairs:
                continue
            chosen.append(item)
            companies.add(item["company"].ticker)
            used_pairs.add(pair)
            if len(chosen) == COUNTS[family]:
                break
        if len(chosen) < COUNTS[family]:
            raise BuildError(f"{family}: only {len(chosen)} eligible companies, need {COUNTS[family]}")
        picked[family] = chosen
    filings = picked["tenk_filing"]
    rng.shuffle(filings)
    half = len(filings) // 2
    for i, item in enumerate(filings):
        item["kind"] = FILING_KINDS[0] if i < half else FILING_KINDS[1]
    return picked


def finish_filing(item: dict) -> dict:
    kind, filing = item["kind"], item["filing"]
    value = filing["filingDate"] if kind == "filing_date" else filing["accessionNumber"]
    return {
        **item,
        "value": value,
        "match": MATCH[kind],
        "source": f"SEC EDGAR submissions API, Form 10-K, report date {filing['reportDate']}",
        "series": item["series_by_kind"][kind],
    }


# --- assembly --------------------------------------------------------------------------------


def split_a_count(n: int) -> int:
    return int((Decimal(n) * SPLIT_A_SHARE).to_integral_value(rounding=ROUND_HALF_UP))


def spec_of(item: dict) -> dict:
    if "spec" in item:
        return item["spec"]
    company: Company = item["company"]
    spec = {
        "cik": company.cik,
        "ticker": company.ticker,
        "company": company.name,
        "fiscal_year": item["fiscal_year"],
        "period_end": item["date"].isoformat(),
        "metric": item.get("kind", item.get("metric")),
    }
    if item["family"] == "tenk_filing":
        spec["form"] = "10-K"
    return spec


def build(
    snapshot: Snapshot,
    seed: bytes,
    pairs: exclusions.StudyPairs,
    companies: tuple[Company, ...] = COMPANIES,
) -> tuple[list[dict], list[dict], dict]:
    """(questions, keys, report). Deterministic for a given snapshot, seed and Python version."""
    rng = seeds.question_rng(seed)
    macro, macro_notes = macro_items(snapshot, rng, pairs)
    candidates, dropped = tenk_candidates(snapshot, companies, pairs)
    picked = pick_tenk(rng, candidates)
    by_family: dict[str, list[dict]] = {family: [] for family in FAMILIES}
    for item in macro:
        by_family[item["family"]].append(item)
    by_family["tenk_revenue"] = picked["tenk_revenue"]
    by_family["tenk_net_income"] = picked["tenk_net_income"]
    by_family["tenk_filing"] = [finish_filing(item) for item in picked["tenk_filing"]]

    questions, keys = [], []
    for family in FAMILIES:
        group = by_family[family]
        if len(group) != COUNTS[family]:
            raise BuildError(f"{family}: {len(group)} items, expected {COUNTS[family]}")
        group.sort(key=lambda item: (item.get("kind", ""), item.get("company", Company("", 0, "")).ticker, item["date"]))
        rng.shuffle(group)
        strata = Counter(item.get("kind", family) for item in group)
        seen: Counter = Counter()
        for i, item in enumerate(group):
            stratum = item.get("kind", family)
            split = "A" if seen[stratum] < split_a_count(strata[stratum]) else "B"
            seen[stratum] += 1
            qid = f"{family}-{i + 1:02d}"
            unit = UNITS[item.get("kind", family)]
            questions.append(
                {"id": qid, "family": family, "split": split, "question": question_text(family, item),
                 "unit": unit, "spec": spec_of(item)}
            )
            rule = {"match": item["match"]} if "match" in item else {"tolerance": item["tolerance"]}
            keys.append(
                {"id": qid, "value": item["value"], **rule, "source": item["source"],
                 "source_url": item["source_url"], "as_of": item["date"].isoformat(), "series": item["series"]}
            )

    report = {
        "builder_version": BUILDER_VERSION,
        "python": platform.python_version(),
        "seed_sha256": seeds.commitment(seed),
        "window": [WINDOW_START.isoformat(), WINDOW_END.isoformat()],
        "snapshot": snapshot.root.name,
        "snapshot_manifest_sha256": hashlib.sha256(snapshot.manifest_path.read_bytes()).hexdigest(),
        "excluded_study_pairs": {"series_periods": len(pairs.series_periods), "company_years": len(pairs.company_years)},
        "macro": macro_notes,
        "tenk_candidates": {family: len(items) for family, items in candidates.items()},
        "tenk_dropped": dict(sorted(dropped.items())),
        "counts": {
            family: dict(sorted(Counter(q["split"] for q in questions if q["family"] == family).items()))
            for family in FAMILIES
        },
    }
    return questions, keys, report


def jsonl(records: list[dict]) -> str:
    return "".join(json.dumps(record, ensure_ascii=False) + "\n" for record in records)


def write_outputs(out_dir: Path, questions: list[dict], keys: list[dict], report: dict) -> dict[str, str]:
    """Write questions.jsonl, keys.jsonl and build.json; return their SHA-256 by file name."""
    out_dir.mkdir(parents=True, exist_ok=True)
    hashes = {}
    for name, text in (("questions.jsonl", jsonl(questions)), ("keys.jsonl", jsonl(keys))):
        (out_dir / name).write_text(text)
        hashes[name] = hashlib.sha256(text.encode()).hexdigest()
    report = {**report, "built_at": dt.datetime.now(dt.UTC).isoformat(timespec="seconds"), "sha256": hashes}
    (out_dir / "build.json").write_text(json.dumps(report, indent=2) + "\n")
    return hashes
