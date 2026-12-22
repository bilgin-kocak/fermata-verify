"""The run file an anchor commits to: allow-listed public fields, RFC 8785 bytes, its root."""

import hashlib
import json
import math
from pathlib import Path

import pytest

from fermata_bench import cli, paths, runfile

RUN = paths.RUNS / "testnet-m4-2"
MOCK_KEYS = paths.REPO / "buyer" / "fixtures" / "mock" / "keys.jsonl"


def test_canonical_form_follows_rfc_8785() -> None:
    # Numbers as ECMAScript writes them, -0 as 0, keys by UTF-16 code units, no whitespace.
    doc = {"b": [1e21, 1e-7, 0.000001, -0.0, 1.0, 4.31], "a": "\u20ac\n", "\ue000": 1, "\U0001f600": 2}
    assert runfile.canonical(doc) == (
        '{"a":"\u20ac\\n","b":[1e+21,1e-7,0.000001,0,1,4.31],"\U0001f600":2,"\ue000":1}'.encode()
    )
    with pytest.raises(runfile.RunFileError):
        runfile.canonical({"x": math.nan})


def test_the_root_is_the_sha256_of_the_written_file(tmp_path: Path) -> None:
    doc = {"z": 1, "a": [True, None, "x"]}
    out = tmp_path / "run.json"
    root = runfile.write(doc, out)
    assert root == hashlib.sha256(out.read_bytes()).hexdigest() == runfile.root(doc)
    assert not out.read_bytes().endswith(b"\n")
    assert runfile.root_of_file(out) == (root, True)
    pretty = tmp_path / "pretty.json"
    pretty.write_text(json.dumps(doc, indent=2))
    assert runfile.root_of_file(pretty) == (root, False)


def test_the_run_file_holds_only_allow_listed_fields() -> None:
    doc = runfile.build(RUN)
    assert doc["schema"] == "fermata-verify/run-file/1" and doc["run_id"] == "testnet-m4-2"
    assert doc["keys"] is None and doc["freeze"] is None  # a mock run: no keys asked for, no freeze
    assert len(doc["calls"]) == 60 and len(doc["questions"]) == 6
    for call in doc["calls"]:
        assert set(call) <= set(runfile.CALL_FIELDS) | {"payment", "proof"}
        assert set(call["payment"] or {}) <= set(runfile.PAYMENT_FIELDS)
        assert set(call["proof"] or {}) <= set(runfile.PROOF_FIELDS)
    text = runfile.canonical(doc).decode()
    for private in ("answer_line", "presentation_file", "questions_file", "gateway_raw", '"raw"', "127.0.0.1:7047"):
        assert private not in text, private
    assert doc["analysis"]["run_id"] == "testnet-m4-2" and "_cells" not in doc["analysis"]


def test_an_extract_error_is_published_without_the_reply_it_quotes() -> None:
    quoted = 'extract failed: Unexpected token \'<\', "<html>secr"... is not valid JSON'
    assert runfile.public_error(quoted) == "extract failed"
    record = {"service_id": "s", "error": quoted, "payment": None, "proof": None}
    assert runfile.public_call(record)["error"] == "extract failed"
    for ours in (None, "HTTP 500 after payment; not retried", "refused by cap: over MAX_PRICE_USD"):
        assert runfile.public_error(ours) == ours


def test_keys_come_in_only_when_asked_and_must_cover_every_question(tmp_path: Path) -> None:
    doc = runfile.build(RUN, keys_path=MOCK_KEYS)
    assert [k["id"] for k in doc["keys"]] == [q["id"] for q in doc["questions"]]
    partial = tmp_path / "keys.jsonl"
    partial.write_text(MOCK_KEYS.read_text().splitlines()[0] + "\n")
    with pytest.raises(runfile.RunFileError, match="every question"):
        runfile.build(RUN, keys_path=partial)


def test_building_twice_gives_the_same_root() -> None:
    assert runfile.root(runfile.build(RUN, keys_path=MOCK_KEYS)) == runfile.root(runfile.build(RUN, keys_path=MOCK_KEYS))


def test_the_committed_sample_is_canonical_and_matches_its_anchor() -> None:
    sample = RUN / "run.json"
    root, is_canonical = runfile.root_of_file(sample)
    assert is_canonical
    anchor = RUN / "anchor.json"
    if anchor.exists():  # written by `pnpm -C buyer anchor anchor` on Arc testnet
        assert json.loads(anchor.read_text())["root"] == "0x" + root


def test_the_commands(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "run.json"
    assert cli.main(["run-file", "--run", str(RUN), "--keys", str(MOCK_KEYS), "--out", str(out)]) == 0
    root = hashlib.sha256(out.read_bytes()).hexdigest()
    assert f"root {root}" in capsys.readouterr().out
    assert cli.main(["root", str(out)]) == 0
    assert capsys.readouterr().out.startswith(f"root {root}")
