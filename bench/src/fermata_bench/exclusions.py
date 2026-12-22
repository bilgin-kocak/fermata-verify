"""Pairs the AIsa study already used. Its answer key is public, so no new question may reuse them.

The study is github.com/bilgin-kocak/harness-lab, studies/2026-11-28-aisa-cost-per-verified-answer,
at commit cf1c7da5ce55c88a5df3c8b0bab355512d55e8d9. Its question files carry no structured fields,
so the pairs are read from the question text:

* (series, period) for the macro questions, with FRED or BLS series ids and ISO dates (the first
  of the month for monthly series);
* (ticker, fiscal year end) for the 10-K questions. A pair is excluded from every 10-K family:
  the study's key names the filing too, so the filing date and accession number are public.

``questions.json`` is what the build prompt names. ``practice.json`` is excluded as well, because
its key is public in the same repository. The pairs are vendored in ``study_pairs.json`` so the
build and CI need no clone; ``tests/test_exclusions.py`` re-derives them when the clone is there.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path

STUDY_REPO = "github.com/bilgin-kocak/harness-lab"
STUDY_COMMIT = "cf1c7da5ce55c88a5df3c8b0bab355512d55e8d9"
STUDY_DIR = "studies/2026-11-28-aisa-cost-per-verified-answer"
STUDY_FILES = ("questions.json", "practice.json")
VENDORED = Path(__file__).with_name("study_pairs.json")

_LONG_DATE = r"(?P<date>[A-Z][a-z]+ \d{1,2}, \d{4})"
_MONTH = r"(?P<month>[A-Z][a-z]+ \d{4})"
# (pattern, series or None for 10-K questions). Each study question matches exactly one.
PATTERNS: tuple[tuple[re.Pattern[str], str | None], ...] = (
    (re.compile(r"Primary Mortgage Market Survey released on " + _LONG_DATE), "MORTGAGE30US"),
    (re.compile(r"10-year constant maturity on " + _LONG_DATE), "DGS10"),
    (re.compile(r"effective federal funds rate for " + _MONTH), "FEDFUNDS"),
    (re.compile(r"over the 12 months ending " + _MONTH), "CUUR0000SA0"),
    (re.compile(r"\((?P<ticker>[A-Z][A-Z.]*)\) report for its fiscal year ended " + _LONG_DATE), None),
)


@dataclass(frozen=True)
class StudyPairs:
    series_periods: frozenset[tuple[str, str]]
    company_years: frozenset[tuple[str, str]]

    def excludes_series(self, series: str, period: dt.date) -> bool:
        return (series, period.isoformat()) in self.series_periods

    def excludes_company(self, ticker: str, period_end: dt.date) -> bool:
        return (ticker, period_end.isoformat()) in self.company_years


def _long_date(text: str) -> str:
    return dt.datetime.strptime(text, "%B %d, %Y").date().isoformat()


def _month(text: str) -> str:
    return dt.datetime.strptime(text, "%B %Y").date().isoformat()


def pair_of(question: str) -> tuple[str, str, str]:
    """("series" | "company", series id or ticker, ISO period) for one study question."""
    found = []
    for pattern, series in PATTERNS:
        match = pattern.search(question)
        if match is None:
            continue
        parts = match.groupdict()
        period = _long_date(parts["date"]) if parts.get("date") else _month(parts["month"])
        found.append(("series", series, period) if series else ("company", parts["ticker"], period))
    if len(found) != 1:
        raise ValueError(f"expected one pair in a study question, found {len(found)}: {question!r}")
    return found[0]


def derive(question_files: dict[str, bytes]) -> dict:
    """The vendored document, from the study's question files (name -> file bytes)."""
    series: set[tuple[str, str]] = set()
    companies: set[tuple[str, str]] = set()
    sources = []
    for name, raw in question_files.items():
        questions = json.loads(raw)
        for question in questions:
            kind, ident, period = pair_of(question["question"])
            (series if kind == "series" else companies).add((ident, period))
        sources.append(
            {
                "file": f"{STUDY_DIR}/{name}",
                "sha256": hashlib.sha256(raw).hexdigest(),
                "questions": len(questions),
            }
        )
    return {
        "source": {"repo": STUDY_REPO, "commit": STUDY_COMMIT, "files": sources},
        "series_periods": sorted([list(p) for p in series]),
        "company_years": sorted([list(p) for p in companies]),
    }


def render(document: dict) -> str:
    """The vendored file's text: one pair per line, so diffs stay readable."""
    lines = ["{", f'  "source": {json.dumps(document["source"])},']
    for field in ("series_periods", "company_years"):
        pairs = ",\n".join(f"    {json.dumps(pair)}" for pair in document[field])
        lines.append(f'  "{field}": [\n{pairs}\n  ]' + ("," if field == "series_periods" else ""))
    lines.append("}")
    return "\n".join(lines) + "\n"


def load(path: Path = VENDORED) -> StudyPairs:
    document = json.loads(path.read_text())
    return StudyPairs(
        series_periods=frozenset(tuple(p) for p in document["series_periods"]),
        company_years=frozenset(tuple(p) for p in document["company_years"]),
    )
