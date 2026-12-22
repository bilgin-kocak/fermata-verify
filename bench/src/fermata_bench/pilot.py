"""Pilot questions: a few real, checkable questions outside the frozen set (M5).

They try each shortlisted service's adapter against a paid response before the benchmark run:
the response's shape, its size against the prover's limit, and whether the seller can be
proved. The pilot is not part of the protocol, and its results are never scored with a run's.

The questions are built from the same snapshot with the builder's own functions, so their specs
and keys have the benchmark's form. Each pick is the latest eligible one dated on or before
``CUTOFF``, a year before the window's end, so that every provider has had the figure for a year,
and that no frozen question asks: no 10-K (company, fiscal year) of any 10-K family, and no macro
family's date.

Two question files, so that each service is called once:

* ``answer.jsonl``: one 10-K revenue question, for the answer services;
* ``data.jsonl``: one question for each family a shortlisted data service declares
  (``tenk_revenue``, ``tenk_filing``, ``cpi_12m``, ``treasury_10y``), with the same revenue
  question. SqueezeOS declares ``cpi_12m`` and ``treasury_10y``, so it gets two.

``keys.jsonl`` holds the keys of all four. The files go to ``data/private/pilot/``.
"""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

from . import build as builder, exclusions
from .sources import COMPANIES, Company, Snapshot

PILOT_FAMILIES = ("tenk_revenue", "tenk_filing", "cpi_12m", "treasury_10y")
TENK = ("tenk_revenue", "tenk_net_income", "tenk_filing")
CUTOFF = dt.date(2025, 11, 30)


class PilotError(RuntimeError):
    pass


def frozen_taken(questions: list[dict]) -> tuple[set[tuple[str, str]], dict[str, set[str]]]:
    """(ticker, period_end) pairs of every frozen 10-K question, and each macro family's dates."""
    pairs: set[tuple[str, str]] = set()
    dates: dict[str, set[str]] = {}
    for q in questions:
        spec = q["spec"]
        if q["family"] in TENK:
            pairs.add((spec["ticker"], spec["period_end"]))
        else:
            dates.setdefault(q["family"], set()).add(spec["date"])
    return pairs, dates


def latest(items: list[dict], usable, cutoff: dt.date | None = CUTOFF) -> dict:
    """The item dated on or before ``cutoff`` with the latest date (then the last ticker) that
    ``usable`` accepts."""
    ordered = sorted(items, key=lambda i: (i["date"], _ticker(i)), reverse=True)
    for item in ordered:
        if (cutoff is None or item["date"] <= cutoff) and usable(item):
            return item
    raise PilotError("no eligible item outside the frozen questions")


def _ticker(item: dict) -> str:
    company: Company | None = item.get("company")
    return company.ticker if company else ""


def pilot_items(
    snapshot: Snapshot, frozen: list[dict], pairs: exclusions.StudyPairs, companies: tuple[Company, ...] = COMPANIES
) -> list[dict]:
    taken_pairs, taken_dates = frozen_taken(frozen)
    candidates, _ = builder.tenk_candidates(snapshot, companies, pairs)

    def free_tenk(item: dict) -> bool:
        return (item["company"].ticker, item["date"].isoformat()) not in taken_pairs

    revenue = latest(candidates["tenk_revenue"], free_tenk)
    filing = latest(
        candidates["tenk_filing"],
        lambda i: free_tenk(i) and i["company"].ticker != revenue["company"].ticker,
    )
    filing = builder.finish_filing({**filing, "kind": "filing_date"})

    macro = {item["family"]: item for item in _macro_candidates(snapshot, pairs, taken_dates)}
    return [revenue, filing, macro["cpi_12m"], macro["treasury_10y"]]


def _macro_candidates(snapshot: Snapshot, pairs: exclusions.StudyPairs, taken: dict[str, set[str]]) -> list[dict]:
    """The latest eligible date of each pilot macro family, as the builder would make it."""
    out = []
    series_id, frequency, source = builder.MACRO["treasury_10y"]
    values = builder.read_fred(snapshot, series_id)
    eligible = [
        {"family": "treasury_10y", "date": d}
        for d in values
        if builder.WINDOW_START <= d <= builder.WINDOW_END and not pairs.excludes_series(series_id, d)
    ]
    d = latest(eligible, lambda i: i["date"].isoformat() not in taken.get("treasury_10y", set()))["date"]
    out.append(
        {
            "family": "treasury_10y",
            "date": d,
            "spec": {"series": series_id, "date": d.isoformat(), "frequency": frequency},
            "value": float(values[d]),
            "tolerance": builder.TOLERANCES["treasury_10y"],
            "source": source,
            "source_url": f"https://fred.stlouisfed.org/series/{series_id}",
            "series": {"id": f"fred:{series_id}", "unit": "percent", "values": builder.series_values(values, builder.WINDOW_START)},
        }
    )

    index, source, source_url, _ = builder.cpi_index(snapshot)
    changes, boundary = builder.cpi_changes(index)
    eligible = [
        {"family": "cpi_12m", "date": m}
        for m in changes
        if builder.WINDOW_START <= m <= builder.WINDOW_END and m not in boundary and not pairs.excludes_series("CUUR0000SA0", m)
    ]
    month = latest(eligible, lambda i: i["date"].isoformat() not in taken.get("cpi_12m", set()))["date"]
    out.append(
        {
            "family": "cpi_12m",
            "date": month,
            "spec": {"series": "CUUR0000SA0", "fred_series": "CPIAUCNS", "date": month.isoformat(),
                     "frequency": "monthly", "measure": "12-month percent change"},
            "value": float(changes[month]),
            "tolerance": builder.TOLERANCES["cpi_12m"],
            "source": source,
            "source_url": source_url,
            "series": {"id": "cpi_12m:CUUR0000SA0", "unit": "percent", "values": builder.series_values(changes, builder.WINDOW_START)},
        }
    )
    return out


def records(items: list[dict]) -> tuple[list[dict], list[dict]]:
    """Question and key records in the builder's form, with ids ``pilot-<family>``."""
    questions, keys = [], []
    for item in items:
        family = item["family"]
        qid = f"pilot-{family}"
        questions.append(
            {"id": qid, "family": family, "split": "pilot", "question": builder.question_text(family, item),
             "unit": builder.UNITS[item.get("kind", family)], "spec": builder.spec_of(item)}
        )
        rule = {"match": item["match"]} if "match" in item else {"tolerance": item["tolerance"]}
        keys.append(
            {"id": qid, "value": item["value"], **rule, "source": item["source"], "source_url": item["source_url"],
             "as_of": item["date"].isoformat(), "series": item["series"]}
        )
    return questions, keys


def write(out_dir: Path, questions: list[dict], keys: list[dict]) -> dict[str, int]:
    out_dir.mkdir(parents=True, exist_ok=True)
    answer = [q for q in questions if q["family"] == "tenk_revenue"]
    files = {"answer.jsonl": answer, "data.jsonl": questions, "keys.jsonl": keys}
    for name, rows in files.items():
        (out_dir / name).write_text(builder.jsonl(rows))
    return {name: len(rows) for name, rows in files.items()}


def build_pilot(
    snapshot: Snapshot,
    frozen_questions: Path,
    out_dir: Path,
    pairs: exclusions.StudyPairs | None = None,
    companies: tuple[Company, ...] = COMPANIES,
) -> dict[str, int]:
    frozen = [json.loads(line) for line in frozen_questions.read_text().splitlines() if line.strip()]
    questions, keys = records(pilot_items(snapshot, frozen, pairs if pairs is not None else exclusions.load(), companies))
    taken_pairs, taken_dates = frozen_taken(frozen)
    for q in questions:  # the guarantee, checked again on the records themselves
        spec = q["spec"]
        if q["family"] in TENK:
            if (spec["ticker"], spec["period_end"]) in taken_pairs:
                raise PilotError(f"{q['id']} asks a frozen (company, fiscal year)")
        elif spec["date"] in taken_dates.get(q["family"], set()):
            raise PilotError(f"{q['id']} asks a frozen date")
    return write(out_dir, questions, keys)

