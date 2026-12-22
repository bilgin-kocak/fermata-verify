"""Private reports to providers, before anything is published (BUILD_PROMPT M8, docs/DISPUTES.md).

One report per scored service: its numbers in each family it claims, and every call of its that was
not correct. Each such call comes with the question, our key and its source, what the service
answered, and the evidence hashes: the response body's SHA-256, the TLSNotary presentation's when
the call was sampled, the payment and the settlement transaction. The bodies and presentations
themselves stay private and go to the provider concerned on request.

Reports hold hidden questions and keys, so they are written under ``data/private/`` only. A report
names no one: whoever sends it adds their own cover note.
"""

from __future__ import annotations

import json
from pathlib import Path

import yaml

from . import analyze, paths
from .score import read_jsonl

SCHEMA = "fermata-verify/provider-report/1"
NOT_CORRECT = ("wrong", "abstained", "no_answer")

DISPUTE_STEPS = (
    "Reply with the question id, the repetition, and what you think is wrong: our key, our "
    "reading of your reply, or the request we sent.",
    "We check the key against its source again, and the call against its response body and, for a "
    "sampled call, its TLSNotary presentation. Ask for the body or the presentation of any call "
    "listed here and we send it to you.",
    "If we were wrong, the correction is published as an amendment with its reason, and the run is "
    "rescored and anchored again. If we were not, we reply with what we checked.",
    "Either way, your reply and our answer are summarised in the published dispute log (the log on "
    "the disputes page), unless you ask us to leave your words out.",
)


class ReportError(RuntimeError):
    pass


def _listing(services_yaml: Path) -> dict[str, dict]:
    if not services_yaml.exists():
        return {}
    return {s["id"]: s for s in (yaml.safe_load(services_yaml.read_text()) or {}).get("services", [])}


def _keys(path: Path, wanted: set[str]) -> dict[str, dict]:
    keys = {k["id"]: k for k in read_jsonl(path) if k["id"] in wanted}
    missing = wanted - set(keys)
    if missing:
        raise ReportError(f"{path} has no key for {len(missing)} of the run's questions, e.g. {sorted(missing)[0]}")
    return keys


def _rank(recommendation: dict, family: str, service_id: str) -> dict | None:
    ranking = (recommendation.get(family) or {}).get("ranking") or []
    for position, entry in enumerate(ranking, start=1):
        if entry["service_id"] == service_id:
            return {"position": position, "of": len(ranking), "qualifies": entry["qualifies"]}
    return None


def build(run_dir: Path, *, questions_path: Path | None = None, keys_path: Path | None = None,
          services_yaml: Path | None = None) -> list[dict]:
    """One report per service of the run, as data."""
    protocol = json.loads(paths.PROTOCOL_PARAMETERS.read_text())
    run = analyze.load_run(run_dir, questions_path, services_yaml)
    result = analyze.public(analyze.analyse(run, protocol["recommendation"]))
    manifest = run.manifest
    if keys_path is None:
        keys_path = paths.REPO / "buyer/fixtures/mock/keys.jsonl" if manifest.get("kind") == "mock" else paths.KEYS
    keys = _keys(keys_path, set(run.questions))
    listing = _listing(services_yaml or paths.listing_for(manifest))
    recommendation = result.get("recommendation") or {}
    explorer = "https://explorer.arc.io" if manifest["network"] == "eip155:5042" else "https://explorer.testnet.arc.io"
    reports = []
    for service in manifest["services"]:
        sid = service["id"]
        info = listing.get(sid, {})
        calls = []
        for triple in sorted(t for t in run.scored if t[0] == sid):
            record = run.scored[triple]
            if record.get("verdict") not in NOT_CORRECT:
                continue
            question = run.questions.get(record["question_id"])
            if question is None:
                continue
            key = keys[record["question_id"]]
            settlement = run.settlements.get(triple) or {}
            settlement_tx = settlement.get("settlement_tx") or record.get("settlement_tx")
            calls.append({
                "question_id": record["question_id"],
                "rep": record["rep"],
                "family": question["family"],
                "verdict": record["verdict"],
                "question": question["question"],
                "spec": question.get("spec"),
                "unit": question.get("unit"),
                "key": {f: key[f] for f in ("value", "tolerance", "as_of", "source", "source_url") if f in key},
                "parsed": record.get("parsed"),
                "answer_line": record.get("answer_line"),
                "diagnostic": record.get("diagnostic"),
                "error": record.get("error"),
                "http_status": record.get("http_status"),
                "evidence": {
                    "response_sha256": record.get("response_sha256"),
                    "sampled": record.get("sampled"),
                    "presentation_sha256": record.get("presentation_sha256"),
                    "prove_status": record.get("prove_status"),
                    "paid_usd": record.get("paid_usd"),
                    "payment_transaction": record.get("transaction"),
                    "settlement_status": settlement.get("settlement_status") or record.get("settlement_status"),
                    "settlement_tx": settlement_tx,
                    "settlement_tx_url": f"{explorer}/tx/{settlement_tx}" if settlement_tx else None,
                },
                "started_at": record.get("started_at"),
            })
        cells = [c for c in result["cells"] if c["service_id"] == sid]
        reports.append({
            "schema": SCHEMA,
            "run_id": manifest["run_id"],
            "kind": manifest.get("kind"),
            "network": manifest["network"],
            "split": manifest.get("split"),
            "run_date": manifest["created_at"][:10],
            "repetitions": manifest.get("repetitions"),
            "service": {
                "id": sid,
                "name": info.get("name", run.names.get(sid, sid)),
                "provider": info.get("provider"),
                "method": info.get("method"),
                "url": info.get("url", service.get("endpoint")),
                "docs": info.get("docs"),
            },
            "families": [
                {**{k: c[k] for k in ("family", "n", "correct", "wrong", "abstained", "no_answer", "wrong_period",
                                      "paid_not_delivered", "refused_by_cap", "accuracy", "accuracy_fraction",
                                      "accuracy_interval", "cost_usd", "cost_per_correct_usd", "median_latency_s",
                                      "price_usd", "settlement_status")},
                 "rank": _rank(recommendation, c["family"], sid)}
                for c in cells
            ],
            "not_correct": calls,
            "min_accuracy": protocol["recommendation"]["min_accuracy"],
            "dispute_steps": list(DISPUTE_STEPS),
        })
    return reports


def _fmt(value: object) -> str:
    return "n/a" if value is None else str(value)


def _usd(value: str | None) -> str:
    return "n/a" if value is None else f"${value}"


def _percent(x: float | None) -> str:
    return "n/a" if x is None else f"{100 * x:.1f}%"


def markdown(report: dict, reply_by: str | None = None) -> str:
    s = report["service"]
    lines = [
        f"# Fermata Verify: private report for {s['name']}",
        "",
        f"Service `{s['id']}`" + (f", by {s['provider']}" if s["provider"] else "")
        + f": `{(s['method'] + ' ') if s['method'] else ''}{s['url']}`" + (f" ({s['docs']})" if s["docs"] else "") + ".",
        "",
        f"Run `{report['run_id']}` on `{report['network']}`, {report['run_date']}"
        + (f", split {report['split']}" if report["split"] else "")
        + f", {report['repetitions']} repetitions of each question.",
        "",
        "This report is private to you. It holds questions and answer keys that are not public yet. "
        "Nothing about your service is published before you have had the chance to reply"
        + (f" (by {reply_by})." if reply_by else "."),
        "",
        "## Your numbers",
        "",
        "Accuracy counts every paid call, so a call that was paid and returned no answer counts as not correct. "
        "Cost is the USDC charged, and cost per correct answer divides it by the correct calls. "
        f"A service qualifies for a family's recommendation at {_percent(float(report['min_accuracy']))} accuracy or more.",
        "",
        "| Family | Calls | Correct | Wrong | Abstained | No answer | Accuracy (95% interval) | Cost | Cost per correct | Median latency | Rank |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for f in report["families"]:
        interval = f["accuracy_interval"] or {}
        acc = f"{_percent(f['accuracy'])} ({_percent(interval.get('low'))} to {_percent(interval.get('high'))})"
        rank = f["rank"]
        rank_text = "n/a" if rank is None else f"{rank['position']} of {rank['of']}" + ("" if rank["qualifies"] else ", does not qualify")
        latency = "n/a" if f["median_latency_s"] is None else f"{f['median_latency_s']:.2f} s"
        lines.append(
            f"| {f['family']} | {f['n']} | {f['correct']} | {f['wrong']} | {f['abstained']} | {f['no_answer']} | {acc} | "
            f"{_usd(f['cost_usd'])} | {_usd(f['cost_per_correct_usd'])} | {latency} | {rank_text} |"
        )
    lines += ["", f"## Calls that were not correct ({len(report['not_correct'])})", ""]
    if not report["not_correct"]:
        lines.append("None: every scored call was correct.")
    for c in report["not_correct"]:
        e = c["evidence"]
        lines += [
            f"### {c['question_id']}, repetition {c['rep']}: {c['verdict'].replace('_', ' ')}",
            "",
            f"- **Question** ({c['family']}, {c['unit']}): {c['question']}",
            f"- **Request details:** `{json.dumps(c['spec'], sort_keys=True)}`",
            f"- **Our key:** `{json.dumps(c['key']['value'])}`, "
            + (f"tolerance `{json.dumps(c['key']['tolerance'], sort_keys=True)}`" if c["key"].get("tolerance") else "exact match")
            + (f", as of {c['key']['as_of']}" if c["key"].get("as_of") else "")
            + f". Source: {c['key'].get('source')} ({c['key'].get('source_url')}).",
            f"- **Your answer, as we read it:** `{json.dumps(c['parsed'])}`"
            + (f", from the line `{c['answer_line']}`" if c["answer_line"] else ""),
        ]
        if c["diagnostic"]:
            lines.append(f"- **Diagnostic:** `{json.dumps(c['diagnostic'], sort_keys=True)}`")
        if c["error"]:
            lines.append(f"- **What happened:** {c['error']}" + (f" (HTTP {c['http_status']})" if c["http_status"] else ""))
        lines += [
            f"- **Evidence:** response body SHA-256 `{_fmt(e['response_sha256'])}`; "
            + (f"sampled for TLSNotary ({_fmt(e['prove_status'])}), presentation SHA-256 `{_fmt(e['presentation_sha256'])}`; "
               if e["sampled"] else "not sampled for TLSNotary; ")
            + f"paid {_fmt(e['paid_usd'])} USDC, payment `{_fmt(e['payment_transaction'])}`, settlement {_fmt(e['settlement_status'])}"
            + (f" in [{e['settlement_tx']}]({e['settlement_tx_url']})" if e["settlement_tx"] else "")
            + f"; called at {_fmt(c['started_at'])}.",
            "",
        ]
    lines += ["## How to dispute", ""]
    lines += [f"{i}. {step}" for i, step in enumerate(report["dispute_steps"], start=1)]
    lines.append("")
    return "\n".join(lines)


def write(reports: list[dict], out_dir: Path, reply_by: str | None = None) -> list[Path]:
    resolved = out_dir.resolve()
    if paths.PRIVATE.resolve() not in (resolved, *resolved.parents):
        raise ReportError(f"provider reports hold hidden questions and keys: write them under {paths.PRIVATE}, not {out_dir}")
    out_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for report in reports:
        sid = report["service"]["id"]
        (out_dir / f"{sid}.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
        (out_dir / f"{sid}.md").write_text(markdown(report, reply_by))
        written.append(out_dir / f"{sid}.md")
    return written
