"""config/protocol.json, docs/PROTOCOL.md and the code must say the same thing."""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path

import pytest

from fermata_bench import build as b, checker, paths, seed as seeds

PROTOCOL = json.loads(paths.PROTOCOL_PARAMETERS.read_text())
PROTOCOL_MD = (paths.REPO / "docs" / "PROTOCOL.md").read_text()
STUDY_AGENT = Path(__file__).resolve().parents[3] / "bilgin-kocak/harness-lab/studies/2026-11-28-aisa-cost-per-verified-answer/agent.py"
STUDY_FORMAT = (
    "End your reply with one final line in exactly this form:\n"
    "ANSWER: <number>\n"
    "Write the number in the unit the question asks for, without commas, currency symbols or "
    "percent signs. If you cannot determine the answer, end with: ANSWER: unknown"
)


def test_families_counts_and_tolerances_match_the_builder():
    families = PROTOCOL["families"]
    assert tuple(families) == b.FAMILIES
    for family, spec in families.items():
        assert spec["questions"] == b.COUNTS[family]
        assert spec["split_a"] == b.split_a_count(b.COUNTS[family])
        assert spec["split_a"] + spec["split_b"] == spec["questions"]
        if family in b.TOLERANCES:
            assert spec["tolerance"] == b.TOLERANCES[family]
            assert spec["unit"] == b.UNITS[family]
    for kind, spec in families["tenk_filing"]["asks"].items():
        assert spec["match"] == b.MATCH[kind] and spec["unit"] == b.UNITS[kind]
        assert spec["split_a"] == b.split_a_count(spec["questions"])
    assert sum(f["split_a"] for f in families.values()) == PROTOCOL["splits"]["A"]["questions"] == 60
    assert sum(f["split_b"] for f in families.values()) == PROTOCOL["splits"]["B"]["questions"] == 40
    assert PROTOCOL["window"] == [b.WINDOW_START.isoformat(), b.WINDOW_END.isoformat()]


def test_run_parameters():
    assert PROTOCOL["repetitions"] == 2
    assert PROTOCOL["caps_usd"] == {"per_call": "0.10", "per_run": "60"}
    assert PROTOCOL["sampling"]["k"] == 10
    assert PROTOCOL["max_concurrent_per_service"] == 2
    assert PROTOCOL["recommendation"]["min_accuracy"] == 0.95


def test_seed_commitment_is_stated_everywhere():
    commitment = PROTOCOL["seed_sha256"]
    assert re.fullmatch(r"[0-9a-f]{64}", commitment)
    assert f"sha256(seed) = {commitment}" in PROTOCOL_MD
    if paths.SEED_FILE.exists():
        assert seeds.commitment(seeds.read_seed(paths.SEED_FILE)) == commitment


def test_every_unit_has_an_answer_kind_and_a_format_the_checker_reads():
    kinds = PROTOCOL["answer_kinds"]
    assert set(kinds) == set(b.UNITS.values())
    assert set(PROTOCOL["format_instructions"]) == set(kinds.values())
    examples = {"number": "ANSWER: 391035", "date": "ANSWER: 2024-11-01", "accession": "ANSWER: 0000320193-24-000123"}
    for kind, text in PROTOCOL["format_instructions"].items():
        assert "ANSWER: unknown" in text
        if kind == "number":
            assert checker.parse(examples[kind], "USD millions")[0] == "answered"
        else:
            assert checker.parse_match(examples[kind], kind)[0] == "answered"


def test_number_format_is_the_studys_verbatim():
    assert PROTOCOL["format_instructions"]["number"] == STUDY_FORMAT


@pytest.mark.skipif(not STUDY_AGENT.exists(), reason="harness-lab clone not present (CI)")
def test_study_format_constant_matches_the_clone():
    tree = ast.parse(STUDY_AGENT.read_text())
    node = next(n for n in tree.body if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "FORMAT")
    assert ast.literal_eval(node.value) == STUDY_FORMAT


def test_protocol_md_states_the_rules():
    for phrase in (
        "1 January 2019 to 30 November 2026",
        "**2\n  repetitions**",
        "**$0.10 per call**",
        "**$60 per run**",
        "k = 10",
        "at least **95%**",
        "**Split A, scoring: 60 questions.**",
        "**Split B, confirmation: 40 questions.**",
        "A service is scored only on\nthe families it declares there.",
    ):
        assert phrase in PROTOCOL_MD, phrase
