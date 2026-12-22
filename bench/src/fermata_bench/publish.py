"""Build the publication of an anchored run (BUILD_PROMPT M8, docs/ANCHOR.md).

A publication root holds ``index.json`` and one folder per published run::

    <root>/index.json            every published run, and which one is current for scoring and confirmation
    <root>/notary.json           the public key of the TLSNotary notary that signed the sampled calls' proofs
    <root>/<run_id>/run.json     the anchored run file, byte for byte; its SHA-256 is the anchored root
    <root>/<run_id>/anchor.json  the anchor transaction
    questions.jsonl keys.jsonl calls.jsonl settlements.jsonl   taken from run.json, one record a line
    analysis.json tables.md charts/                             the results
    services.json                the services, how they are called and paid, as seen in the run
    protocol.md protocol.json freeze.json                       what the run followed
    confirmation.json            a split-B run only: the confirmation of split A's picks

Everything but ``tables.md``, ``charts/``, ``services.json``, ``confirmation.json`` and the protocol
files is taken from ``run.json``, so the anchor covers it. The others are checked: the tables and
charts must come from the same analysis as the run file, and for a benchmark run the protocol files
must have the hashes ``freeze.json`` records. Nothing here holds a response body.

``data/published/`` takes real runs only. The sample built from a testnet run against mock sellers
goes to its own root (``data/sample/``), so the two can't be mistaken for each other.
"""

from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path

import yaml

from . import analyze, paths, runfile

INDEX_SCHEMA = "fermata-verify/published-index/1"
SERVICES_SCHEMA = "fermata-verify/published-services/1"
SAMPLE_ROOT = paths.DATA / "sample"
USDC = "0x3600000000000000000000000000000000000000"
EXPLORERS = {"eip155:5042": "https://explorer.arc.io", "eip155:5042002": "https://explorer.testnet.arc.io"}
# Files a benchmark publication copies, by their role in freeze.json.
PROTOCOL_FILES = {"protocol": ("docs/PROTOCOL.md", "protocol.md"), "protocol parameters": ("config/protocol.json", "protocol.json")}


class PublishError(RuntimeError):
    pass


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _jsonl(records: list[dict]) -> str:
    return "".join(json.dumps(r, sort_keys=True, ensure_ascii=False) + "\n" for r in records)


def _anchored(run_dir: Path) -> tuple[dict, dict]:
    """The run file and its anchor record, after checking that one commits to the other."""
    run_file, anchor_file = run_dir / "run.json", run_dir / "anchor.json"
    for f in (run_file, anchor_file):
        if not f.exists():
            raise PublishError(f"no {f}: write the run file and anchor it first (docs/ANCHOR.md)")
    root, is_canonical = runfile.root_of_file(run_file)
    if not is_canonical:
        raise PublishError(f"{run_file} is not in RFC 8785 canonical form")
    anchor = json.loads(anchor_file.read_text())
    if anchor["root"] != "0x" + root:
        raise PublishError(f"{anchor_file} anchors {anchor['root']}, but {run_file} has root 0x{root}")
    document = json.loads(run_file.read_bytes())
    if anchor.get("network") != document["manifest"]["network"]:
        raise PublishError(f"run {document['run_id']} ran on {document['manifest']['network']} but is anchored on {anchor.get('network')}")
    return document, anchor


def services(document: dict, services_yaml: Path) -> dict:
    """Each service of the run: its listing, the families it was scored on, and how it was paid.

    The payment terms are those the run saw. A seller's live 402 is what an agent signs, and it
    can differ: read it, and refuse to pay above the price you accept."""
    listing = {s["id"]: s for s in (yaml.safe_load(services_yaml.read_text()) or {}).get("services", [])} if services_yaml.exists() else {}
    network = document["manifest"]["network"]
    out = []
    for service in document["manifest"]["services"]:
        sid = service["id"]
        info = listing.get(sid, {})
        calls = [c for c in document["calls"] if c["service_id"] == sid]
        payments = [c["payment"] for c in calls if c.get("payment")]
        quoted = sorted({c["quoted_usd"] for c in calls if c.get("quoted_usd")}, key=float)
        paid = sorted({c["paid_usd"] for c in calls if c.get("payment") and c["payment"].get("stage") == "sent"}, key=float)
        out.append({
            "id": sid,
            "name": info.get("name", sid),
            "provider": info.get("provider"),
            "source": info.get("source"),
            "class": info.get("class"),
            "method": info.get("method"),
            "resource_url": info.get("url", service.get("endpoint")),
            "docs": info.get("docs"),
            "families": service.get("families") or info.get("families") or [],
            "payment": {
                "rail": service.get("rail") or info.get("rail"),
                "scheme": "exact",
                "x402_version": sorted({p["x402_version"] for p in payments if p.get("x402_version") is not None}),
                "network": network,
                "asset": USDC,
                "asset_name": "USDC",
                "pay_to": sorted({p["pay_to"] for p in payments if p.get("pay_to")}),
                "batching_version": sorted({p["batching_version"] for p in payments if p.get("batching_version")}),
                "quoted_usd": quoted,
                "paid_usd": paid,
                "listed_usd": str(info["listed_price_usd"]) if "listed_price_usd" in info else None,
            },
        })
    return {"schema": SERVICES_SCHEMA, "run_id": document["run_id"], "network": network, "services": out}


def _check_analysis_folder(run_dir: Path, document: dict) -> Path:
    folder = run_dir / "analysis"
    on_disk = folder / "analysis.json"
    if not on_disk.exists():
        raise PublishError(f"no {on_disk}: run `fermata-bench analyze --run {run_dir}` first")
    # Compared as values: RFC 8785 writes 1.0 as 1.
    if json.loads(on_disk.read_text()) != document["analysis"]:
        raise PublishError(f"{folder} is not the analysis in run.json: analyse the run again, then write the run file again")
    return folder


def _protocol_files(document: dict, out: Path) -> None:
    freeze = document.get("freeze")
    if freeze is None:  # a mock run follows the protocol of the code, not a frozen one
        for _, (source, name) in PROTOCOL_FILES.items():
            shutil.copyfile(paths.REPO / source, out / name)
        return
    by_role = {f["role"]: f for f in freeze["files"]}
    for role, (source, name) in PROTOCOL_FILES.items():
        path = paths.REPO / source
        if _sha256(path) != by_role[role]["sha256"]:
            raise PublishError(f"{source} is not the frozen {role} (sha256 differs from freeze.json)")
        shutil.copyfile(path, out / name)
    (out / "freeze.json").write_text(json.dumps(freeze, indent=2, ensure_ascii=False) + "\n")


def _confirmation(run_dir: Path, document: dict, source_dir: Path, questions_path: Path | None) -> dict:
    protocol = json.loads(paths.PROTOCOL_PARAMETERS.read_text())
    rule = protocol["recommendation"]
    result_a = analyze.analyse(analyze.load_run(source_dir), rule)
    result_b = analyze.analyse(analyze.load_run(run_dir, questions_path), rule)
    confirmed = analyze.with_confirmation(result_a, result_b, rule)
    return {"run_id": document["run_id"], "source_run_id": result_a["run_id"], **confirmed["confirmation"]}


def publish(run_dir: Path, root: Path, *, confirms: Path | None = None, questions_path: Path | None = None,
            services_yaml: Path | None = None, replace: bool = False) -> Path:
    document, anchor = _anchored(run_dir)
    manifest = document["manifest"]
    kind = manifest.get("kind")
    if kind == "mock" and root.resolve() == paths.PUBLISHED.resolve():
        raise PublishError(f"{document['run_id']} ran against mock sellers: publish it to the sample root ({SAMPLE_ROOT}), not {paths.PUBLISHED}")
    if kind != "mock" and root.resolve() == SAMPLE_ROOT.resolve():
        raise PublishError(f"{document['run_id']} is a real run: publish it to {paths.PUBLISHED}, not the sample root")
    if manifest.get("split") == "B" and confirms is None:
        raise PublishError("a split-B run is published with the split-A run it confirms: pass --confirms data/runs/<split-A run>")
    if document.get("keys") is None:
        raise PublishError("the run file has no keys: write it with `fermata-bench run-file --keys ...`, anchor it, then publish")
    analysis_folder = _check_analysis_folder(run_dir, document)

    out = root / document["run_id"]
    if out.exists():
        if not replace:
            raise PublishError(f"{out} exists; a publication is not overwritten (pass --replace to rebuild it)")
        shutil.rmtree(out)
    out.mkdir(parents=True)
    shutil.copyfile(run_dir / "run.json", out / "run.json")
    shutil.copyfile(run_dir / "anchor.json", out / "anchor.json")
    (out / "questions.jsonl").write_text(_jsonl(document["questions"]))
    (out / "keys.jsonl").write_text(_jsonl(document["keys"]))
    (out / "calls.jsonl").write_text(_jsonl(document["calls"]))
    (out / "settlements.jsonl").write_text(_jsonl(document["settlements"]))
    (out / "analysis.json").write_text(json.dumps(document["analysis"], indent=2, ensure_ascii=False) + "\n")
    shutil.copyfile(analysis_folder / "tables.md", out / "tables.md")
    if (analysis_folder / "charts").exists():
        shutil.copytree(analysis_folder / "charts", out / "charts")
    (out / "services.json").write_text(json.dumps(services(document, services_yaml or paths.listing_for(manifest)), indent=2, ensure_ascii=False) + "\n")
    _protocol_files(document, out)
    if confirms is not None:
        (out / "confirmation.json").write_text(json.dumps(_confirmation(run_dir, document, confirms, questions_path), indent=2, ensure_ascii=False) + "\n")
    update_index(root, document, anchor, out)
    return out


def update_index(root: Path, document: dict, anchor: dict, out: Path) -> dict:
    index_path = root / "index.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else {"schema": INDEX_SCHEMA, "runs": [], "scoring": None, "confirmation": None}
    manifest = document["manifest"]
    files = {str(p.relative_to(out)): _sha256(p) for p in sorted(out.rglob("*")) if p.is_file()}
    explorer = EXPLORERS.get(manifest["network"])
    entry = {
        "run_id": document["run_id"],
        "kind": manifest.get("kind"),
        "network": manifest["network"],
        "explorer": explorer,
        "split": manifest.get("split"),
        "run_date": manifest["created_at"][:10],
        "created_at": manifest["created_at"],
        "questions": len(document["questions"]),
        "calls": len(document["calls"]),
        "root": anchor["root"],
        "anchor": {k: anchor[k] for k in ("network", "contract", "tx", "block", "block_timestamp", "publisher", "uri", "explorer")},
        "path": f"{document['run_id']}/",
        "files": files,
    }
    index["runs"] = sorted([r for r in index["runs"] if r["run_id"] != document["run_id"]] + [entry], key=lambda r: r["created_at"])
    role = "confirmation" if manifest.get("split") == "B" else "scoring"
    index[role] = document["run_id"]
    notary = root / "notary.json"
    shutil.copyfile(paths.DATA / "notary.json", notary)
    index["notary"] = {"file": "notary.json", "sha256": _sha256(notary)}
    index_path.write_text(json.dumps(index, indent=2, ensure_ascii=False) + "\n")
    return index
