"""Deterministic answer checker. No model grades anything.

Ported from github.com/bilgin-kocak/harness-lab, file
studies/2026-11-28-aisa-cost-per-verified-answer/verify.py at commit
cf1c7da5ce55c88a5df3c8b0bab355512d55e8d9. MIT License, Copyright (c) 2026 Bilgin Kocak: see
bench/LICENSE-harness-lab. Changes from the original: the key is passed in instead of read from
a study folder; keys may use ``match: "date"`` or ``match: "accession"`` instead of a tolerance;
wrong answers get the ``wrong_period`` diagnostic.

Every reply must end with ``ANSWER: <value>`` or ``ANSWER: unknown``. The checker reads the last
such line and compares its value with the hidden key:

* ``correct``: a value within tolerance, or equal after normalization for ``match`` keys;
* ``wrong``: any other value;
* ``abstained``: an ANSWER line with no value the checker can read ("unknown");
* ``no_answer``: no ANSWER line at all, or the call failed before replying.

Numbers. The checker takes the number and an optional magnitude word ("391.0 billion") and
converts it to the unit the question asks for. One lenient rule, stated so it can be audited: for
questions in USD millions, a bare number of 10 million or more is read as whole dollars and divided
by a million (nobody reports $10 trillion of revenue; they wrote dollars).

Dates (``match: "date"``). The first date on the ANSWER line, normalized to ISO 8601
(YYYY-MM-DD), must equal the key. Accepted forms: 2024-11-01, 2024/11/01, 20241101,
"November 1, 2024", "Nov. 1 2024", "1 November 2024", and 11/01/2024, which is read as US
month/day/year because the filings are American.

Accession numbers (``match: "accession"``). The first accession number on the line, normalized
to the dashed form 0000320193-24-000123, must equal the key. The 18 digits may come without
dashes; with dashes, leading zeros of the filer part may be left out.

Wrong period (diagnostic, not a verdict). A wrong answer is flagged ``wrong_period`` when it
matches the key's series at another period: the same series' value for another date or month,
or the same company's figure for another fiscal year, within the key's tolerance or by the same
``match`` rule. The diagnostic lists how many periods match and the ones nearest the asked
period. For dense series (daily yields) a plausible number often matches some other day, so the
nearest periods matter more than the flag.
"""

from __future__ import annotations

import datetime as dt
import re
from typing import Any

VERDICTS = ("correct", "wrong", "abstained", "no_answer")
NEAREST_PERIODS = 3

MAGNITUDE = {
    "thousand": 1e3,
    "k": 1e3,
    "million": 1e6,
    "millions": 1e6,
    "mn": 1e6,
    "mm": 1e6,
    "m": 1e6,
    "billion": 1e9,
    "billions": 1e9,
    "bn": 1e9,
    "b": 1e9,
    "trillion": 1e12,
    "tn": 1e12,
    "t": 1e12,
}
ANSWER_LINE = re.compile(r"ANSWER\s*\**\s*[:：]\s*(?P<rest>[^\n]*)", re.IGNORECASE)
NUMBER = re.compile(
    r"(?P<sign>[-−])?\s*\$?\s*"
    r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    r"\s*(?P<mag>thousand|millions?|billions?|trillion|mn|mm|bn|tn|[kmbt])?(?![a-z])",
    re.IGNORECASE,
)

MONTHS = {
    name: number
    for number, names in enumerate(
        [
            ("january", "jan"),
            ("february", "feb"),
            ("march", "mar"),
            ("april", "apr"),
            ("may",),
            ("june", "jun"),
            ("july", "jul"),
            ("august", "aug"),
            ("september", "sept", "sep"),
            ("october", "oct"),
            ("november", "nov"),
            ("december", "dec"),
        ],
        start=1,
    )
    for name in names
}
_MONTH = r"(?<![a-z])(?P<month>" + "|".join(sorted(MONTHS, key=len, reverse=True)) + r")\.?"
_ORDINAL = r"(?:st|nd|rd|th)?"
DATE_FORMS = (
    # 2024-11-01, 2024/11/01, 2024.11.01
    re.compile(r"(?<!\d)(?P<year>\d{4})[-/.](?P<mon>\d{1,2})[-/.](?P<day>\d{1,2})(?!\d)"),
    # 20241101
    re.compile(r"(?<!\d)(?P<year>\d{4})(?P<mon>\d{2})(?P<day>\d{2})(?!\d)"),
    # November 1, 2024 / Nov. 1st 2024
    re.compile(_MONTH + r"\s+(?P<day>\d{1,2})" + _ORDINAL + r",?\s+(?P<year>\d{4})(?!\d)", re.I),
    # 1 November 2024 / 1st Nov, 2024
    re.compile(r"(?<!\d)(?P<day>\d{1,2})" + _ORDINAL + r"\s+" + _MONTH + r",?\s+(?P<year>\d{4})(?!\d)", re.I),
    # 11/01/2024, read as US month/day/year
    re.compile(r"(?<!\d)(?P<mon>\d{1,2})/(?P<day>\d{1,2})/(?P<year>\d{4})(?!\d)"),
)
ACCESSION_FORMS = (
    re.compile(r"(?<!\d)(?P<filer>\d{1,10})\s*[-‐‑–]\s*(?P<year>\d{2})\s*[-‐‑–]\s*(?P<seq>\d{6})(?!\d)"),
    re.compile(r"(?<!\d)(?P<filer>\d{10})(?P<year>\d{2})(?P<seq>\d{6})(?!\d)"),
)


def answer_rest(text: str | None) -> str | None:
    """The text after the last ``ANSWER:`` in a reply, or None if there is no such line."""
    if not text:
        return None
    matches = list(ANSWER_LINE.finditer(text))
    if not matches:
        return None
    return matches[-1].group("rest").strip().strip("*").strip()


def parse(text: str | None, unit: str) -> tuple[str, float | None, str | None]:
    """Return (status, value in the question's unit, the ANSWER line's text)."""
    rest = answer_rest(text)
    if rest is None:
        return "no_answer", None, None
    number = NUMBER.search(rest)
    if number is None:
        return "abstained", None, rest
    value = float(number.group("num").replace(",", ""))
    if number.group("sign"):
        value = -value
    magnitude = (number.group("mag") or "").lower()
    if unit == "USD millions":
        if magnitude in MAGNITUDE:
            value = value * MAGNITUDE[magnitude] / 1e6
        elif abs(value) >= 1e7:
            value = value / 1e6
    return "answered", value, rest


def normalize_date(text: str) -> str | None:
    """The earliest valid date in ``text`` as YYYY-MM-DD, or None."""
    found: list[tuple[int, str]] = []
    for form in DATE_FORMS:
        for match in form.finditer(text):
            parts = match.groupdict()
            month = int(parts["mon"]) if parts.get("mon") else MONTHS[parts["month"].lower()]
            try:
                day = dt.date(int(parts["year"]), month, int(parts["day"]))
            except ValueError:
                continue
            found.append((match.start(), day.isoformat()))
    return min(found)[1] if found else None


def normalize_accession(text: str) -> str | None:
    """The earliest accession number in ``text`` in the form 0000320193-24-000123, or None."""
    found: list[tuple[int, str]] = []
    for form in ACCESSION_FORMS:
        for match in form.finditer(text):
            filer = match.group("filer").zfill(10)
            found.append((match.start(), f"{filer}-{match.group('year')}-{match.group('seq')}"))
    return min(found)[1] if found else None


NORMALIZERS = {"date": normalize_date, "accession": normalize_accession}


def parse_match(text: str | None, match: str) -> tuple[str, str | None, str | None]:
    """Like ``parse`` for ``match`` keys: (status, normalized value, the ANSWER line's text)."""
    normalize = NORMALIZERS[match]
    rest = answer_rest(text)
    if rest is None:
        return "no_answer", None, None
    value = normalize(rest)
    if value is None:
        return "abstained", None, rest
    return "answered", value, rest


def within(value: float, item: dict) -> bool:
    tolerance, target = item["tolerance"], item["value"]
    if "abs" in tolerance:
        return abs(value - target) <= tolerance["abs"] + 1e-9
    return abs(value - target) <= tolerance["rel"] * abs(target) + 1e-9


def agrees(value: Any, key: dict, target: Any) -> bool:
    """Whether a parsed value agrees with ``target`` under the key's tolerance or match rule."""
    if "match" in key:
        return value == NORMALIZERS[key["match"]](str(target))
    return within(value, {"value": target, "tolerance": key["tolerance"]})


def _distance_days(period: str, as_of: str) -> int:
    return abs((dt.date.fromisoformat(period) - dt.date.fromisoformat(as_of)).days)


def wrong_period(value: Any, key: dict) -> dict | None:
    """The diagnostic for a wrong answer that matches the key's series at another period."""
    series = key.get("series") or {}
    values = series.get("values") or {}
    matches = [
        period
        for period, target in values.items()
        if period != key["as_of"] and target is not None and agrees(value, key, target)
    ]
    if not matches:
        return None
    matches.sort(key=lambda period: (_distance_days(period, key["as_of"]), period))
    return {
        "kind": "wrong_period",
        "series": series.get("id"),
        "matches": len(matches),
        "nearest": matches[:NEAREST_PERIODS],
    }


def check(key: dict, unit: str, text: str | None) -> dict:
    """Score one reply against one key: verdict, parsed value, ANSWER line and diagnostic."""
    if "match" in key:
        status, value, line = parse_match(text, key["match"])
    else:
        status, value, line = parse(text, unit)
    diagnostic = None
    if status != "answered":
        verdict = status
    elif agrees(value, key, key["value"]):
        verdict = "correct"
    else:
        verdict = "wrong"
        diagnostic = wrong_period(value, key)
    return {"verdict": verdict, "parsed": value, "answer_line": line, "diagnostic": diagnostic}
