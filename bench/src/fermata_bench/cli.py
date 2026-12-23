"""fermata-bench: make the seed, fetch sources, build questions and keys, freeze.

    uv run fermata-bench seed
    uv run fermata-bench fetch --part macro            # FRED and BLS, no contact details needed
    uv run fermata-bench fetch --part sec --into DIR    # needs SEC_USER_AGENT, or
        --sec-agent-from-network-secret where a network secret sets the header
    uv run fermata-bench build --sources DIR
    uv run fermata-bench pilot --sources DIR          # pilot questions outside the frozen set
    uv run fermata-bench freeze
    uv run fermata-bench amend --reason "..."
    uv run fermata-bench verify-freeze
    uv run fermata-bench score --run data/runs/<run_id> [--keys PATH --questions PATH]
    uv run fermata-bench analyze --run data/runs/<run_id> [--confirm data/runs/<split-B run>]
    uv run fermata-bench run-file --run data/runs/<run_id> [--keys PATH] [--out PATH]
    uv run fermata-bench root FILE
    uv run fermata-bench provider-reports --run data/runs/<run_id> [--reply-by YYYY-MM-DD]
    uv run fermata-bench publish --run data/runs/<run_id> [--confirms data/runs/<split-A run>]
    uv run fermata-bench application-facts [--root data/published] [--site-url URL]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import analyze as analysis, build as builder, facts as application_facts, publish as publisher, reports as provider_reports, runfile, exclusions, freeze, paths, pilot, report, score as scoring, seed as seeds, sources


def cmd_seed(_: argparse.Namespace) -> int:
    made = seeds.write_new_seed(paths.SEED_FILE)
    print(f"wrote {paths.SEED_FILE.relative_to(paths.REPO)}; sha256(seed) = {seeds.commitment(made)}")
    return 0


def cmd_fetch(args: argparse.Namespace) -> int:
    root = Path(args.into) if args.into else sources.new_snapshot_dir()
    snapshot = sources.Snapshot(root)
    fetcher = sources.Fetcher()
    notes: list[str] = []
    if args.part in ("macro", "all"):
        notes += sources.fetch_macro(snapshot, fetcher)
        snapshot.save()
    if args.part in ("sec", "all"):
        agent = sources.sec_user_agent(from_network_secret=args.sec_agent_from_network_secret)
        notes += sources.fetch_sec(snapshot, fetcher, agent)
        snapshot.save()
    for note in notes:
        print(f"note: {note}")
    print(f"{fetcher.requests} requests; snapshot {root}")
    return 0


def cmd_build(args: argparse.Namespace) -> int:
    snapshot = sources.Snapshot(Path(args.sources))
    questions, keys, report = builder.build(snapshot, seeds.read_seed(paths.SEED_FILE), exclusions.load())
    hashes = builder.write_outputs(paths.PRIVATE, questions, keys, report)
    print(json.dumps({"counts": report["counts"], "tenk_candidates": report["tenk_candidates"],
                      "tenk_dropped": report["tenk_dropped"], "cpi": report["macro"]["CPI"]["note"],
                      "sha256": hashes}, indent=2))
    return 0


def cmd_pilot(args: argparse.Namespace) -> int:
    out = paths.PRIVATE / "pilot"
    counts = pilot.build_pilot(sources.Snapshot(Path(args.sources)), paths.QUESTIONS, out)
    print(f"wrote {out}: " + ", ".join(f"{name} {n}" for name, n in counts.items()))
    return 0


def cmd_freeze(_: argparse.Namespace) -> int:
    document = freeze.freeze()
    print(f"wrote data/freeze.json at {document['frozen_at']}: {len(document['files'])} files")
    return 0


def cmd_amend(args: argparse.Namespace) -> int:
    document = freeze.amend(args.reason)
    latest = document["amendments"][-1]
    print(f"amendment {len(document['amendments'])} at {latest['at']}: " + ", ".join(f["path"] for f in latest["files"]))
    return 0


def cmd_verify(args: argparse.Namespace) -> int:
    problems = freeze.verify(public_only=args.public_only)
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        print(f"{len(problems)} problem(s)")
    else:
        print("freeze ok (public files only: missing private files not checked)" if args.public_only else "freeze ok")
    return 1 if problems else 0


def cmd_score(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    replies = Path(args.replies) if args.replies else paths.PRIVATE / "runs" / run_dir.name / "replies.jsonl"
    out = scoring.score_run(run_dir, replies, Path(args.keys), Path(args.questions))
    for service, counts in sorted(scoring.tally(out).items()):
        print(f"{service}: {json.dumps(counts, sort_keys=True)}")
    print(f"wrote {out}")
    return 0


def cmd_analyze(args: argparse.Namespace) -> int:
    protocol = json.loads(paths.PROTOCOL_PARAMETERS.read_text())
    rule = protocol["recommendation"]
    questions = Path(args.questions) if args.questions else None
    result = analysis.analyse(analysis.load_run(Path(args.run_dir), questions), rule, partial=args.partial)
    if args.confirm:
        confirm_questions = Path(args.confirm_questions) if args.confirm_questions else questions
        result_b = analysis.analyse(analysis.load_run(Path(args.confirm), confirm_questions), rule, partial=args.partial)
        result = analysis.with_confirmation(result, result_b, rule)
    out = Path(args.run_dir) / "analysis"
    plan = analysis.confirmation_plan(result, protocol) if result["split"] == rule["split"] else None
    written = report.write(result, out, plan=plan, with_charts=not args.no_charts)
    if plan:
        print(f"split-B plan: {plan['calls']} calls, about ${plan['estimated_usd']} USDC (needs approval; dry-run it first)")
    for family, rec in sorted((result["recommendation"] or {}).items()):
        print(f"{family}: pick {rec['pick']}{'' if rec['pick_qualifies'] else ' (none qualifies)'}, runner-up {rec['runner_up']}")
    print(f"wrote {len(written)} files to {out}")
    return 0


def cmd_run_file(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    document = runfile.build(
        run_dir,
        questions_path=Path(args.questions) if args.questions else None,
        keys_path=Path(args.keys) if args.keys else None,
    )
    out = Path(args.out) if args.out else run_dir / "run.json"
    print(f"root {runfile.write(document, out)}  {out}")
    return 0


def cmd_root(args: argparse.Namespace) -> int:
    digest, is_canonical = runfile.root_of_file(Path(args.file))
    print(f"root {digest}  {args.file}" + ("" if is_canonical else "  (the file is not in canonical form; the root is of its canonical form)"))
    return 0


def cmd_provider_reports(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    built = provider_reports.build(
        run_dir,
        questions_path=Path(args.questions) if args.questions else None,
        keys_path=Path(args.keys) if args.keys else None,
    )
    out = Path(args.out) if args.out else paths.PRIVATE / "reports" / run_dir.name
    for path in provider_reports.write(built, out, args.reply_by):
        print(path)
    print(f"{len(built)} private reports in {out}. Send each to its provider and wait for replies before publishing.")
    return 0


def cmd_publish(args: argparse.Namespace) -> int:
    out = publisher.publish(
        Path(args.run_dir),
        Path(args.root),
        confirms=Path(args.confirms) if args.confirms else None,
        questions_path=Path(args.questions) if args.questions else None,
        replace=args.replace,
    )
    print(f"published {out}; index {Path(args.root) / 'index.json'}")
    return 0


def cmd_application_facts(args: argparse.Namespace) -> int:
    out = application_facts.write(Path(args.root), Path(args.out), site_url=args.site_url)
    print(f"wrote {out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="fermata-bench", description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("seed", help="make the secret seed (once)").set_defaults(run=cmd_seed)
    fetch = sub.add_parser("fetch", help="fetch sources into a private snapshot")
    fetch.add_argument("--part", choices=("macro", "sec", "all"), default="all")
    fetch.add_argument("--into", help="add to an existing snapshot folder")
    fetch.add_argument(
        "--sec-agent-from-network-secret",
        action="store_true",
        help="the environment's network secret sets User-Agent on sec.gov requests; send a placeholder",
    )
    fetch.set_defaults(run=cmd_fetch)
    build = sub.add_parser("build", help="build questions and keys from a snapshot")
    build.add_argument("--sources", required=True, help="snapshot folder")
    build.set_defaults(run=cmd_build)
    pilot_cmd = sub.add_parser("pilot", help="build pilot questions outside the frozen set")
    pilot_cmd.add_argument("--sources", required=True, help="snapshot folder")
    pilot_cmd.set_defaults(run=cmd_pilot)
    sub.add_parser("freeze", help="write data/freeze.json").set_defaults(run=cmd_freeze)
    amend = sub.add_parser("amend", help="record the frozen files that changed, with the reason")
    amend.add_argument("--reason", required=True, help="why, as stated in docs/PROTOCOL.md")
    amend.set_defaults(run=cmd_amend)
    p = sub.add_parser("verify-freeze", help="check the frozen files, private ones included")
    p.add_argument("--public-only", action="store_true", help="allow data/private/ to be absent (CI)")
    p.set_defaults(run=cmd_verify)
    score = sub.add_parser("score", help="score a run's ledger with the checker")
    score.add_argument("--run", dest="run_dir", required=True, help="run folder, data/runs/<run_id>")
    score.add_argument("--replies", help="private replies (default data/private/runs/<run_id>/replies.jsonl)")
    score.add_argument("--keys", default=str(paths.KEYS), help="answer keys (default the hidden keys)")
    score.add_argument("--questions", default=str(paths.QUESTIONS), help="questions (default the hidden questions)")
    score.set_defaults(run=cmd_score)
    analyze = sub.add_parser("analyze", help="the protocol's measures, the pick of each family, tables and charts")
    analyze.add_argument("--run", dest="run_dir", required=True, help="scored run folder, data/runs/<run_id>")
    analyze.add_argument("--confirm", help="the split-B run folder that confirms the picks")
    analyze.add_argument("--questions", help="questions file (default: the one in the run's manifest)")
    analyze.add_argument("--confirm-questions", help="questions file of the split-B run")
    analyze.add_argument("--partial", action="store_true", help="analyse a run with planned calls missing")
    analyze.add_argument("--no-charts", action="store_true", help="skip the SVG and PNG charts")
    analyze.set_defaults(run=cmd_analyze)
    run_file = sub.add_parser("run-file", help="the public run file an anchor commits to, in RFC 8785 form")
    run_file.add_argument("--run", dest="run_dir", required=True, help="scored run folder, data/runs/<run_id>")
    run_file.add_argument("--questions", help="questions file (default: the one in the run's manifest)")
    run_file.add_argument("--keys", help="answer keys to include (published runs include them)")
    run_file.add_argument("--out", help="where to write it (default: <run>/run.json)")
    run_file.set_defaults(run=cmd_run_file)
    root = sub.add_parser("root", help="the anchor root of a run file: sha256 of its RFC 8785 form")
    root.add_argument("file")
    root.set_defaults(run=cmd_root)
    reps = sub.add_parser("provider-reports", help="a private report per provider, before publishing (written under data/private/)")
    reps.add_argument("--run", dest="run_dir", required=True, help="scored run folder, data/runs/<run_id>")
    reps.add_argument("--questions", help="questions file (default: the one in the run's manifest)")
    reps.add_argument("--keys", help="answer keys (default: data/private/keys.jsonl, or the mock fixtures for a mock run)")
    reps.add_argument("--out", help="output folder under data/private/ (default: data/private/reports/<run_id>)")
    reps.add_argument("--reply-by", help="the date replies are asked for, YYYY-MM-DD, shown in each report")
    reps.set_defaults(run=cmd_provider_reports)
    pub = sub.add_parser("publish", help="build the publication of an anchored run (data/published/<run_id>/)")
    pub.add_argument("--run", dest="run_dir", required=True, help="anchored run folder, data/runs/<run_id>")
    pub.add_argument("--root", default=str(paths.PUBLISHED), help="publication root (default: data/published; data/sample for the mock sample)")
    pub.add_argument("--confirms", help="for a split-B run: the split-A run folder it confirms")
    pub.add_argument("--questions", help="questions file (default: the one in the run's manifest)")
    pub.add_argument("--replace", action="store_true", help="rebuild a publication that exists")
    pub.set_defaults(run=cmd_publish)
    fac = sub.add_parser("application-facts", help="the numbers of a publication, for the grant application (docs/APPLICATION_FACTS.md)")
    fac.add_argument("--root", default=str(paths.PUBLISHED), help="publication root (default: data/published)")
    fac.add_argument("--out", default=str(application_facts.DEFAULT_OUT), help="where to write (default: docs/APPLICATION_FACTS.md; the sample's facts go elsewhere)")
    fac.add_argument("--site-url", help="the deployed site's address, for the links")
    fac.set_defaults(run=cmd_application_facts)
    args = parser.parse_args(argv)
    try:
        return args.run(args)
    except (sources.SourceError, builder.BuildError, freeze.FreezeError, pilot.PilotError, scoring.ScoreError, analysis.AnalysisError, runfile.RunFileError, provider_reports.ReportError, publisher.PublishError, application_facts.FactsError, FileExistsError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
