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

# M2: the secret seed, the source snapshots, and the hidden questions and keys.
SEED_FILE = PRIVATE / "seed.hex"
SOURCES = PRIVATE / "sources"
QUESTIONS = PRIVATE / "questions.jsonl"
KEYS = PRIVATE / "keys.jsonl"
BUILD_REPORT = PRIVATE / "build.json"
# Public from the freeze on: hashes of the questions, keys, protocol, checker and config.
FREEZE = DATA / "freeze.json"
PROTOCOL_PARAMETERS = CONFIG / "protocol.json"
# The mock sellers, described like config/services.yaml, for the sample publication and reports.
MOCK_SERVICES = REPO / "buyer" / "fixtures" / "mock" / "services.yaml"


def listing_for(manifest: dict) -> Path:
    """The services file that describes a run's services: the mock fixture for a mock run."""
    return MOCK_SERVICES if manifest.get("kind") == "mock" else CONFIG / "services.yaml"
