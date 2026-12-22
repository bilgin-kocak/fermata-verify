"""Score a run: fill each call's verdict, parsed value, ANSWER line and diagnostic.

The buyer leaves those fields null. This reads the public ledger (``calls.jsonl``), the private
replies the buyer kept (``replies.jsonl``) and the answer keys, runs the frozen checker on every
paid reply, and writes ``scored.jsonl`` next to the ledger: one line per (service, question, rep),
the latest record for each.

- Only a paid reply is scored. A call with no reply (refused by a cap, failed before payment,
  failed after payment, interrupted, or a reply the adapter could not read) is ``no_answer``.
- ``scored.jsonl`` holds hashes, extracted values and verdicts, never reply text.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

from . import checker


class ScoreError(Exception):
    pass


def read_jsonl(path: Path) -> Iterator[dict]:
    with path.open(encoding="utf-8") as handle:
        lines = handle.read().split("\n")
    for number, line in enumerate(lines, 1):
        if not line.strip():
            continue
        try:
            yield json.loads(line)
        except json.JSONDecodeError as error:
            # A torn last line from a stopped process is skipped, as the buyer does.
            if number == len(lines) or (number == len(lines) - 1 and not lines[-1]):
                continue
            raise ScoreError(f"{path}:{number}: {error}") from error


def triple(record: dict) -> tuple[str, str, int]:
    return (record["service_id"], record["question_id"], int(record["rep"]))


def latest(records: Iterator[dict]) -> dict[tuple[str, str, int], dict]:
    out: dict[tuple[str, str, int], dict] = {}
    for record in records:
        out[triple(record)] = record
    return out


def score_records(
    calls: list[dict],
    replies: dict[tuple[str, str, int], dict],
    keys: dict[str, dict],
    units: dict[str, str],
) -> list[dict]:
    scored = []
    for record in calls:
        qid = record["question_id"]
        if qid not in keys or qid not in units:
            raise ScoreError(f"no key or question for {qid}")
        paid = (record.get("payment") or {}).get("stage") == "sent"
        reply = replies.get(triple(record))
        text = (
            reply.get("reply")
            if paid and reply and reply.get("n") == record.get("n")
            else None
        )
        result = checker.check(keys[qid], units[qid], text)
        scored.append({**record, **result})
    return scored


def score_run(
    run_dir: Path, replies_path: Path, keys_path: Path, questions_path: Path
) -> Path:
    calls_path = run_dir / "calls.jsonl"
    if not calls_path.exists():
        raise ScoreError(f"no ledger at {calls_path}")
    calls = list(latest(read_jsonl(calls_path)).values())
    replies = latest(read_jsonl(replies_path)) if replies_path.exists() else {}
    keys = {key["id"]: key for key in read_jsonl(keys_path)}
    units = {
        question["id"]: question["unit"] for question in read_jsonl(questions_path)
    }
    scored = score_records(calls, replies, keys, units)
    out = run_dir / "scored.jsonl"
    with out.open("w", encoding="utf-8") as handle:
        for record in scored:
            handle.write(json.dumps(record, sort_keys=False) + "\n")
    return out


def tally(scored_path: Path) -> dict[str, dict[str, int]]:
    """Verdict counts per service, with wrong_period counted inside wrong."""
    counts: dict[str, dict[str, int]] = {}
    for record in read_jsonl(scored_path):
        row = counts.setdefault(record["service_id"], {})
        row[record["verdict"]] = row.get(record["verdict"], 0) + 1
        if (record.get("diagnostic") or {}).get("kind") == "wrong_period":
            row["wrong_period"] = row.get("wrong_period", 0) + 1
    return counts
