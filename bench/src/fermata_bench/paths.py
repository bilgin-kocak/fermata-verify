"""Where data lives. Everything under ``data/private`` stays out of git (see .gitignore)."""

from __future__ import annotations

from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
CONFIG = REPO / "config"
DATA = REPO / "data"
# Response bodies, answer keys before publication, TLSNotary presentations, the sampling seed.
PRIVATE = DATA / "private"
# Ledgers and call records of runs in progress. Bodies never go here, only their hashes.
RUNS = DATA / "runs"
# What a published run contains: questions, keys, calls without bodies, results, freeze.json.
PUBLISHED = DATA / "published"
