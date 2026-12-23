"""freeze.json: the SHA-256 of everything that fixes the run, committed before any paid call.

The questions and keys stay in ``data/private/`` until publication; their hashes are public from
the freeze on, so they cannot change unseen. A change after the freeze is an amendment: it is
appended with the reason and the old and new hashes, and the original entries stay.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
from pathlib import Path

from . import paths

FREEZE_VERSION = 1
FROZEN: tuple[tuple[str, str], ...] = (
    ("questions", "data/private/questions.jsonl"),
    ("keys", "data/private/keys.jsonl"),
    ("build report", "data/private/build.json"),
    ("protocol", "docs/PROTOCOL.md"),
    ("protocol parameters", "config/protocol.json"),
    ("services", "config/services.yaml"),
    ("checker", "bench/src/fermata_bench/checker.py"),
    ("question builder", "bench/src/fermata_bench/build.py"),
    ("source fetcher", "bench/src/fermata_bench/sources.py"),
    ("seed and sampling rules", "bench/src/fermata_bench/seed.py"),
    ("study pairs excluded", "bench/src/fermata_bench/study_pairs.json"),
)
PRIVATE = "data/private/"


class FreezeError(RuntimeError):
    pass


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def current_hashes(freeze: dict) -> dict[str, str]:
    """Each frozen path's hash after the amendments, in order."""
    hashes = {entry["path"]: entry["sha256"] for entry in freeze["files"]}
    for amendment in freeze.get("amendments", []):
        for change in amendment["files"]:
            hashes[change["path"]] = change["new_sha256"]
    return hashes


def consistency(repo: Path) -> dict:
    """Cross-checks between the files, before freezing. Returns the facts freeze.json repeats."""
    build = json.loads((repo / "data/private/build.json").read_text())
    protocol = json.loads((repo / "config/protocol.json").read_text())
    protocol_md = (repo / "docs/PROTOCOL.md").read_text()
    seed = build["seed_sha256"]
    if protocol.get("seed_sha256") != seed:
        raise FreezeError("config/protocol.json seed_sha256 differs from the build's seed")
    if not re.search(rf"\b{seed}\b", protocol_md):
        raise FreezeError("docs/PROTOCOL.md does not state the seed commitment")
    for name in ("questions.jsonl", "keys.jsonl"):
        if sha256_file(repo / "data/private" / name) != build["sha256"][name]:
            raise FreezeError(f"data/private/{name} changed since the build")
    questions = [json.loads(line) for line in (repo / "data/private/questions.jsonl").read_text().splitlines()]
    by_family: dict[str, dict[str, int]] = {}
    for q in questions:
        by_family.setdefault(q["family"], {"A": 0, "B": 0})[q["split"]] += 1
    for family, spec in protocol["families"].items():
        if by_family.get(family) != {"A": spec["split_a"], "B": spec["split_b"]}:
            raise FreezeError(f"{family}: questions {by_family.get(family)} differ from config/protocol.json")
    return {"seed_sha256": seed, "questions": {"total": len(questions), "by_family": by_family}}


def freeze(repo: Path = paths.REPO, now: str | None = None) -> dict:
    target = repo / "data" / "freeze.json"
    if target.exists():
        raise FreezeError(f"{target} exists; record a change with amend() instead")
    facts = consistency(repo)
    document = {
        "version": FREEZE_VERSION,
        "frozen_at": now or dt.datetime.now(dt.UTC).isoformat(timespec="seconds"),
        **facts,
        "files": [
            {"role": role, "path": path, "sha256": sha256_file(repo / path), "private": path.startswith(PRIVATE)}
            for role, path in FROZEN
        ],
        "amendments": [],
    }
    target.write_text(json.dumps(document, indent=2) + "\n")
    return document


def amend(reason: str, repo: Path = paths.REPO, now: str | None = None) -> dict:
    """Record every frozen file whose hash changed, with the reason. Refuses if nothing changed."""
    target = repo / "data" / "freeze.json"
    document = json.loads(target.read_text())
    hashes = current_hashes(document)
    changes = [
        {"path": path, "old_sha256": hashes[path], "new_sha256": sha256_file(repo / path)}
        for path in hashes
        if (repo / path).exists() and sha256_file(repo / path) != hashes[path]
    ]
    if not changes:
        raise FreezeError("no frozen file changed")
    if not reason.strip():
        raise FreezeError("an amendment needs a reason")
    document["amendments"].append(
        {"at": now or dt.datetime.now(dt.UTC).isoformat(timespec="seconds"), "reason": reason, "files": changes}
    )
    target.write_text(json.dumps(document, indent=2) + "\n")
    return document


def verify(repo: Path = paths.REPO, *, public_only: bool = False) -> list[str]:
    """Problems with the frozen files as they are now.

    A missing private file is a problem too, unless `public_only` (CI, which has no private files):
    a checkout without `data/private/` cannot run, so it must not pass as frozen. Private files that
    are present are checked either way.
    """
    document = json.loads((repo / "data" / "freeze.json").read_text())
    problems = []
    for path, expected in current_hashes(document).items():
        file = repo / path
        if not file.exists():
            if not path.startswith(PRIVATE):
                problems.append(f"{path}: missing")
            elif not public_only:
                problems.append(f"{path}: missing (data/private/ is not in this checkout: docs/RUNNING.md step 2)")
            continue
        if sha256_file(file) != expected:
            problems.append(f"{path}: changed since the freeze (record an amendment)")
    return problems
