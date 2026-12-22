"""The publication of an anchored run: everything from the anchored file, checked, no bodies."""

import hashlib
import json
import shutil
from pathlib import Path

import pytest

from fermata_bench import cli, paths, publish

RUN = paths.RUNS / "testnet-m4-2"


def lines(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines()]


@pytest.fixture()
def published(tmp_path: Path) -> Path:
    return publish.publish(RUN, tmp_path / "root")


def test_the_publication_is_the_anchored_run_file_split_into_parts(published: Path) -> None:
    assert (published / "run.json").read_bytes() == (RUN / "run.json").read_bytes()
    anchor = json.loads((published / "anchor.json").read_text())
    assert anchor["root"] == "0x" + hashlib.sha256((published / "run.json").read_bytes()).hexdigest()
    document = json.loads((published / "run.json").read_text())
    for name in ("questions", "keys", "calls", "settlements"):
        assert lines(published / f"{name}.jsonl") == document[name]
    assert json.loads((published / "analysis.json").read_text()) == document["analysis"]
    assert (published / "tables.md").read_text() == (RUN / "analysis" / "tables.md").read_text()
    assert sorted(p.name for p in (published / "charts").iterdir()) == sorted(p.name for p in (RUN / "analysis" / "charts").iterdir())


def test_no_call_carries_a_body_or_an_answer_line(published: Path) -> None:
    text = (published / "calls.jsonl").read_text()
    assert "answer_line" not in text and '"body"' not in text and "presentation_file" not in text


def test_services_say_how_each_was_called_and_paid(published: Path) -> None:
    services = {s["id"]: s for s in json.loads((published / "services.json").read_text())["services"]}
    answer = services["mock-answer"]
    assert (answer["method"], answer["resource_url"], answer["class"]) == ("POST", "https://localhost:4443/answer", "answer")
    payment = answer["payment"]
    assert payment["network"] == "eip155:5042002" and payment["asset"] == publish.USDC
    assert payment["quoted_usd"] == ["0.001000"] and len(payment["pay_to"]) == 1


def test_the_index_records_the_run_its_anchor_and_every_file_hash(published: Path) -> None:
    index = json.loads((published.parent / "index.json").read_text())
    assert index["scoring"] == "testnet-m4-2" and index["confirmation"] is None
    [entry] = index["runs"]
    assert entry["anchor"]["tx"] == json.loads((RUN / "anchor.json").read_text())["tx"]
    assert entry["run_date"] == "2026-12-22" and entry["explorer"] == "https://explorer.testnet.arc.io"
    for name, digest in entry["files"].items():
        assert hashlib.sha256((published / name).read_bytes()).hexdigest() == digest


def test_a_run_file_that_is_not_the_anchored_one_is_refused(tmp_path: Path) -> None:
    run = tmp_path / "run"
    shutil.copytree(RUN, run)
    document = json.loads((run / "run.json").read_text())
    document["calls"][0]["latency_s"] = 999.0
    from fermata_bench import runfile
    runfile.write(document, run / "run.json")
    with pytest.raises(publish.PublishError, match="anchors"):
        publish.publish(run, tmp_path / "root")


def test_stale_tables_and_a_second_publication_are_refused(tmp_path: Path, published: Path) -> None:
    with pytest.raises(publish.PublishError, match="not overwritten"):
        publish.publish(RUN, published.parent)
    run = tmp_path / "run"
    shutil.copytree(RUN, run)
    analysis = json.loads((run / "analysis" / "analysis.json").read_text())
    analysis["totals"]["correct"] += 1
    (run / "analysis" / "analysis.json").write_text(json.dumps(analysis))
    with pytest.raises(publish.PublishError, match="not the analysis in run.json"):
        publish.publish(run, tmp_path / "other")


def test_mock_and_real_runs_go_to_separate_roots(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(publish.PublishError, match="sample root"):
        publish.publish(RUN, paths.PUBLISHED)
    document, anchor = publish._anchored(RUN)
    real = {**document, "manifest": {**document["manifest"], "kind": "benchmark"}}
    monkeypatch.setattr(publish, "_anchored", lambda _run_dir: (real, anchor))
    with pytest.raises(publish.PublishError, match="real run"):
        publish.publish(RUN, publish.SAMPLE_ROOT)


def test_a_split_b_run_needs_the_run_it_confirms(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    document, anchor = publish._anchored(RUN)
    split_b = {**document, "manifest": {**document["manifest"], "split": "B"}}
    monkeypatch.setattr(publish, "_anchored", lambda _run_dir: (split_b, anchor))
    with pytest.raises(publish.PublishError, match="--confirms"):
        publish.publish(RUN, tmp_path / "root")


def test_the_committed_sample_is_what_the_code_builds(tmp_path: Path) -> None:
    built = publish.publish(RUN, tmp_path / "root")
    committed = publish.SAMPLE_ROOT / "testnet-m4-2"
    files = sorted(str(p.relative_to(built)) for p in built.rglob("*") if p.is_file())
    assert files == sorted(str(p.relative_to(committed)) for p in committed.rglob("*") if p.is_file())
    for name in files:
        assert (built / name).read_bytes() == (committed / name).read_bytes(), f"{name}: rebuild data/sample with `fermata-bench publish --run data/runs/testnet-m4-2 --root data/sample --replace`"
    assert (tmp_path / "root" / "index.json").read_text() == (publish.SAMPLE_ROOT / "index.json").read_text()
    assert (tmp_path / "root" / "notary.json").read_bytes() == (publish.SAMPLE_ROOT / "notary.json").read_bytes() == (paths.DATA / "notary.json").read_bytes()


def test_the_command(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["publish", "--run", str(RUN), "--root", str(tmp_path)]) == 0
    assert "published" in capsys.readouterr().out
    assert cli.main(["publish", "--run", str(RUN), "--root", str(tmp_path)]) == 2  # the CLI's exit code for a refusal
