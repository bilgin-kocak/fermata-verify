"""The application facts: every figure read from a publication, the sample labelled, numbers only."""

import json
import re
import shutil
from pathlib import Path

import pytest

from fermata_bench import cli, facts, paths

SAMPLE = paths.DATA / "sample"


def test_the_sample_facts_are_its_figures_and_say_it_is_a_sample() -> None:
    text = facts.render(SAMPLE, out=paths.REPO / "docs" / "APPLICATION_FACTS.md")
    analysis = json.loads((SAMPLE / "testnet-m4-2" / "analysis.json").read_text())
    index = json.loads((SAMPLE / "index.json").read_text())
    assert "> **Sample.**" in text and "not results of any real service" in text
    assert "| Paid calls (planned) | 60 (60) |" in text
    assert f"- USDC charged: {analysis['totals']['cost_usd']}" in text
    assert "- Services scored: 5" in text and "- Questions: 6" in text
    assert "| Sampled calls by proof status | proved 17, unprovable 2 |" in text
    assert "| Presentations kept (each verifies offline) | 17 |" in text
    assert "difference 0.000000" in text and "(tolerance 0.001000)" in text
    assert "| Distinct Arc settlement transactions | 1 |" in text
    anchor = index["runs"][0]["anchor"]
    assert f"[`{anchor['tx']}`](https://explorer.testnet.arc.io/tx/{anchor['tx']})" in text
    for family, rec in analysis["recommendation"].items():
        assert re.search(rf"^\| `{family}` \| `{rec['pick']}` \| ", text, re.M), family
    assert "no confirmation run published" in text
    assert "Site, API and MCP server: not deployed" in text
    # Links resolve from docs/, where the facts are written.
    assert "(../data/sample/notary.json)" in text and "(METHODOLOGY.md)" in text


def test_numbers_only() -> None:
    text = facts.render(SAMPLE).lower()
    for word in ("best", "excellent", "fast", "cheap", "leading", "robust", "reliable", "trusted", "secure", "great"):
        assert not re.search(rf"\b{word}\b", text), word


def test_the_sample_is_not_written_to_the_application_facts(tmp_path: Path) -> None:
    before = facts.DEFAULT_OUT.read_text()
    with pytest.raises(facts.FactsError, match="mock sellers"):
        facts.write(SAMPLE, facts.DEFAULT_OUT)
    assert facts.DEFAULT_OUT.read_text() == before
    out = facts.write(SAMPLE, tmp_path / "facts.md", site_url="https://verify.example/")
    assert "- API: https://verify.example/v1" in out.read_text()
    assert cli.main(["application-facts", "--root", str(SAMPLE)]) == 2


def test_nothing_published(tmp_path: Path) -> None:
    with pytest.raises(facts.FactsError, match="nothing is published"):
        facts.render(tmp_path)


@pytest.fixture()
def with_confirmation(tmp_path: Path) -> Path:
    """A publication shaped like the real one: a split-A run and a split-B run that confirms it."""
    root = tmp_path / "published"
    shutil.copytree(SAMPLE, root)
    index = json.loads((root / "index.json").read_text())
    a = index["runs"][0]
    a.update(kind="benchmark", split="A", network="eip155:5042", explorer="https://explorer.arc.io")
    b = json.loads(json.dumps(a))
    b.update(run_id="b-run", path="b-run/", split="B", created_at="2026-12-23T00:00:00Z")
    b["anchor"]["tx"] = "0x" + "ab" * 32
    shutil.copytree(root / a["path"], root / "b-run")
    analysis = json.loads((root / "testnet-m4-2" / "analysis.json").read_text())
    picks = analysis["recommendation"]
    statuses = ["confirmed", "not confirmed"]
    confirmation = {"run_id": "b-run", "source_run_id": a["run_id"]}
    confirmation.update({family: {"status": statuses[i % 2], "pick": rec["pick"], "runner_up": rec["runner_up"]}
                         for i, (family, rec) in enumerate(sorted(picks.items()))})
    (root / "b-run" / "confirmation.json").write_text(json.dumps(confirmation))
    index.update(runs=[a, b], scoring=a["run_id"], confirmation="b-run")
    (root / "index.json").write_text(json.dumps(index))
    return root


def test_a_confirmation_run_adds_its_column_and_each_pick_s_status(with_confirmation: Path, tmp_path: Path) -> None:
    text = facts.render(with_confirmation, out=tmp_path / "facts.md")
    assert "**Sample.**" not in text
    assert "|  | Scoring run | Confirmation run |" in text
    assert "| Split | split A | split B |" in text
    assert "| Network | Arc mainnet (`eip155:5042`) | Arc mainnet (`eip155:5042`) |" in text
    assert "- Questions: 6 + 6 = 12" in text and "- Paid calls: 120" in text and "- USDC charged: 0.120000" in text
    assert re.search(r"^\| `fed_funds` \| .* \| confirmed \|$", text, re.M)
    assert re.search(r"^\| `tenk_filing` \| .* \| not confirmed \|$", text, re.M)
    assert f"https://explorer.arc.io/tx/0x{'ab' * 32}" in text
    assert "[`b-run/run.json`](published/b-run/run.json)" in text
