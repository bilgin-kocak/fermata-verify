"""freeze.json: written once, cross-checked, amended openly, and verified in CI."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from fermata_bench import freeze as fz, paths

SEED_SHA = "ab" * 32


def make_repo(root: Path) -> Path:
    for _, path in fz.FROZEN:
        (root / path).parent.mkdir(parents=True, exist_ok=True)
    questions = [{"id": f"f-{i}", "family": "fam", "split": "A" if i < 3 else "B"} for i in range(5)]
    q_text = "".join(json.dumps(q) + "\n" for q in questions)
    (root / "data/private/questions.jsonl").write_text(q_text)
    (root / "data/private/keys.jsonl").write_text('{"id": "f-0"}\n')
    import hashlib

    build = {"seed_sha256": SEED_SHA, "sha256": {
        "questions.jsonl": hashlib.sha256(q_text.encode()).hexdigest(),
        "keys.jsonl": hashlib.sha256(b'{"id": "f-0"}\n').hexdigest()}}
    (root / "data/private/build.json").write_text(json.dumps(build))
    (root / "config/protocol.json").write_text(json.dumps(
        {"seed_sha256": SEED_SHA, "families": {"fam": {"split_a": 3, "split_b": 2}}}))
    (root / "docs/PROTOCOL.md").write_text(f"sha256(seed) = {SEED_SHA}\n")
    for _, path in fz.FROZEN:
        if not (root / path).exists():
            (root / path).write_text(f"contents of {path}\n")
    return root


def test_freeze_writes_once(tmp_path):
    repo = make_repo(tmp_path)
    document = fz.freeze(repo, now="2026-12-22T00:00:00+00:00")
    assert document["seed_sha256"] == SEED_SHA
    assert document["questions"] == {"total": 5, "by_family": {"fam": {"A": 3, "B": 2}}}
    assert [f["path"] for f in document["files"]] == [p for _, p in fz.FROZEN]
    assert {f["path"] for f in document["files"] if f["private"]} == {
        "data/private/questions.jsonl", "data/private/keys.jsonl", "data/private/build.json"}
    assert fz.verify(repo) == []
    with pytest.raises(fz.FreezeError, match="exists"):
        fz.freeze(repo)


@pytest.mark.parametrize(
    ("path", "text", "error"),
    [
        ("config/protocol.json", json.dumps({"seed_sha256": "cd" * 32, "families": {}}), "seed_sha256"),
        ("docs/PROTOCOL.md", "no commitment here\n", "seed commitment"),
        ("data/private/keys.jsonl", "changed\n", "changed since the build"),
        ("config/protocol.json", json.dumps({"seed_sha256": SEED_SHA, "families": {"fam": {"split_a": 4, "split_b": 1}}}), "differ"),
    ],
)
def test_freeze_refuses_inconsistent_files(tmp_path, path, text, error):
    repo = make_repo(tmp_path)
    (repo / path).write_text(text)
    with pytest.raises(fz.FreezeError, match=error):
        fz.freeze(repo)


def test_changes_need_an_amendment(tmp_path):
    repo = make_repo(tmp_path)
    fz.freeze(repo)
    checker = repo / "bench/src/fermata_bench/checker.py"
    checker.write_text("changed\n")
    assert fz.verify(repo) == ["bench/src/fermata_bench/checker.py: changed since the freeze (record an amendment)"]
    with pytest.raises(fz.FreezeError, match="reason"):
        fz.amend("  ", repo)
    document = fz.amend("fix a typo in a comment", repo, now="2026-12-23T00:00:00+00:00")
    assert fz.verify(repo) == []
    [amendment] = document["amendments"]
    assert amendment["reason"] == "fix a typo in a comment"
    assert [c["path"] for c in amendment["files"]] == ["bench/src/fermata_bench/checker.py"]
    original = next(f for f in document["files"] if f["path"].endswith("checker.py"))
    assert amendment["files"][0]["old_sha256"] == original["sha256"]  # the original entry stays
    with pytest.raises(fz.FreezeError, match="no frozen file changed"):
        fz.amend("again", repo)


def test_missing_private_files_fail_unless_public_only(tmp_path):
    repo = make_repo(tmp_path)
    fz.freeze(repo)
    shutil.rmtree(repo / "data/private")
    problems = fz.verify(repo)
    assert len(problems) == 3 and all("missing (data/private/ is not in this checkout" in p for p in problems)
    assert fz.verify(repo, public_only=True) == []
    (repo / "docs/PROTOCOL.md").unlink()
    assert fz.verify(repo, public_only=True) == ["docs/PROTOCOL.md: missing"]


def test_public_only_still_checks_private_files_that_are_present(tmp_path):
    repo = make_repo(tmp_path)
    fz.freeze(repo)
    (repo / "data/private/keys.jsonl").write_text('{"id": "f-1"}\n')
    assert fz.verify(repo, public_only=True) == [
        "data/private/keys.jsonl: changed since the freeze (record an amendment)"]


def test_the_command_fails_without_private_files(tmp_path, monkeypatch, capsys):
    from fermata_bench import cli

    repo = make_repo(tmp_path)
    fz.freeze(repo)
    shutil.rmtree(repo / "data/private")
    monkeypatch.setattr(fz, "verify", lambda public_only=False, _v=fz.verify: _v(repo, public_only=public_only))
    assert cli.main(["verify-freeze"]) == 1
    assert "freeze ok" not in capsys.readouterr().out
    assert cli.main(["verify-freeze", "--public-only"]) == 0
    assert "public files only" in capsys.readouterr().out


@pytest.mark.skipif(not paths.FREEZE.exists(), reason="not frozen yet")
def test_the_committed_freeze_holds():
    """CI has no private files, so this checks the public ones: protocol, config, checker, builder."""
    assert fz.verify(public_only=True) == []
    document = json.loads(paths.FREEZE.read_text())
    assert document["seed_sha256"] == json.loads(paths.PROTOCOL_PARAMETERS.read_text())["seed_sha256"]


@pytest.mark.skipif(not paths.FREEZE.exists(), reason="not frozen yet")
def test_every_amendment_is_listed_in_the_protocol():
    document = json.loads(paths.FREEZE.read_text())
    protocol_md = (paths.REPO / "docs/PROTOCOL.md").read_text()
    amendments = protocol_md.split("## Amendments", 1)[1]
    for number, amendment in enumerate(document["amendments"], start=1):
        assert f"{number}. **{amendment['at'][:10]}" in amendments, number
        assert amendment["reason"].startswith(f"Amendment {number} (docs/PROTOCOL.md)"), number


def test_the_amend_command_records_the_reason(monkeypatch, capsys):
    from fermata_bench import cli

    seen = []

    def fake_amend(reason):
        seen.append(reason)
        return {"amendments": [{"at": "2026-12-23T00:00:00+00:00", "files": [{"path": "config/services.yaml"}]}]}

    monkeypatch.setattr(cli.freeze, "amend", fake_amend)
    assert cli.main(["amend", "--reason", "drop a service"]) == 0
    assert seen == ["drop a service"]
    assert "amendment 1 at 2026-12-23T00:00:00+00:00: config/services.yaml" in capsys.readouterr().out
