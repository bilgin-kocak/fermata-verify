"""Guards against committing secrets or private evidence. These run in CI with no secrets."""

from __future__ import annotations

import re
import subprocess

import pytest

from fermata_bench import paths

# Values that must stay empty in the committed template.
SECRET_VARIABLES = ("BUYER_PRIVATE_KEY",)
PRIVATE_KEY = re.compile(r"0x[0-9a-fA-F]{64}")


def git(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args], cwd=paths.REPO, capture_output=True, text=True, check=False
    )


def ignored(path: str) -> bool:
    # --no-index: judge the path by the ignore rules alone, even if it does not exist.
    return git("check-ignore", "-q", "--no-index", path).returncode == 0


@pytest.mark.parametrize(
    "path",
    [
        ".env",
        ".env.local",
        ".env.mainnet",
        "data/private/keys.json",
        "data/private/bodies/abc.json",
        "data/private/presentations/call-1.presentation",
        "data/private/discovery/2026-12-22T00-00-00.000Z.json",
        "data/private/seed.hex",
        "data/private/questions.jsonl",
        "data/private/keys.jsonl",
        "data/private/build.json",
        "data/private/sources/2026-12-22T08-44-52Z/manifest.json",
        "buyer.key",
        "notary.pem",
        "keys/buyer.json",
    ],
)
def test_secret_and_private_paths_are_ignored(path: str) -> None:
    assert ignored(path), f"{path} would be committable"


@pytest.mark.parametrize(
    "path",
    [
        ".env.example",
        "data/runs/run-1.jsonl",
        "data/published/run-1/results.json",
        "data/candidates.csv",
        "data/candidates.md",
        "config/services.yaml",
        "config/protocol.json",
        "data/freeze.json",
        "bench/src/fermata_bench/study_pairs.json",
    ],
)
def test_public_paths_are_not_ignored(path: str) -> None:
    assert not ignored(path), f"{path} is ignored but should be committable"


def test_no_tracked_env_or_private_files() -> None:
    tracked = git("ls-files").stdout.splitlines()
    assert tracked, "git ls-files returned nothing; run the tests from a git checkout"
    offending = [
        f
        for f in tracked
        if f.startswith("data/private/") or f == ".env" or (f.startswith(".env.") and f != ".env.example")
    ]
    assert offending == []


def test_env_example_holds_no_secret_values() -> None:
    text = (paths.REPO / ".env.example").read_text()
    assert PRIVATE_KEY.search(text) is None
    values = dict(
        line.split("=", 1) for line in text.splitlines() if re.match(r"^[A-Z0-9_]+=", line)
    )
    for name in SECRET_VARIABLES:
        assert name in values, f"{name} missing from .env.example"
        assert values[name].strip() == "", f"{name} must be empty in .env.example"
