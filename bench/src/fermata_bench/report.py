"""Write an analysis: ``analysis.json``, ``tables.md`` and one chart per family as SVG and PNG.

The chart style (two panels, accuracy and cost per correct answer, the pick in orange) follows
the AIsa study's ``analyze.py`` in github.com/bilgin-kocak/harness-lab at commit
cf1c7da5ce55c88a5df3c8b0bab355512d55e8d9 (MIT License, Copyright (c) 2026 Bilgin Kocak: see
bench/LICENSE-harness-lab). Here each family gets its own chart, the accuracy bars carry their
95% bootstrap interval, and the files are written without dates so a rerun gives the same bytes.
"""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

from .analyze import public

INK, GRAPHITE, RULE = "#11161d", "#465161", "#dde2e8"
HEAT, OTHER = "#f2661f", "#aab3bf"


def _pct(x: float | None) -> str:
    return "—" if x is None else f"{x:.0%}"


def _usd(x: str | None, digits: int = 4) -> str:
    return "—" if x is None else f"${Decimal(x):.{digits}f}"


def _secs(x: float | None) -> str:
    return "—" if x is None else f"{x:.1f} s"


def _interval(c: dict) -> str:
    i = c["accuracy_interval"]
    return _pct(c["accuracy"]) if i is None else f"{_pct(c['accuracy'])} [{_pct(i['low'])}, {_pct(i['high'])}]"


def _label(c: dict) -> str:
    return f"`{c['service_id']}`" if c["name"] == c["service_id"] else f"{c['name']} (`{c['service_id']}`)"


def _plural(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def _cell_rows(cells: list[dict]) -> list[str]:
    lines = [
        ("| Service | n | Correct | Wrong (other period) | Abstained | No answer | Paid, not delivered | "
         "Accuracy [95% interval] | USDC | Cost per correct | Median latency |"),
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for c in cells:
        lines.append(
            f"| {_label(c)} | {c['n']} | {c['correct']} | {c['wrong']} ({c['wrong_period']}) | "
            f"{c['abstained']} | {c['no_answer']} | {c['paid_not_delivered']} | {_interval(c)} | "
            f"{_usd(c['cost_usd'])} | {_usd(c['cost_per_correct_usd'])} | {_secs(c['median_latency_s'])} |"
        )
    return lines


def _paired(p: dict | None) -> str:
    if not p or not p["accuracy_diff"]:
        return ""
    d = p["accuracy_diff"]
    sign = "—" if p["sign_test_p"] is None else f"{p['sign_test_p']:.3g}"
    return (f"{p['a']} − {p['b']}, accuracy by question: {d['estimate']:+.1%} "
            f"[{d['low']:+.1%}, {d['high']:+.1%}]; wins/losses/ties {p['wins']}/{p['losses']}/{p['ties']}; "
            f"sign test p = {sign}. Descriptive; the rule above decides.")


def markdown(result: dict) -> str:
    t = result["totals"]
    lines = [
        f"# Analysis of run `{result['run_id']}`",
        "",
        f"{result['kind'].capitalize()} run on `{result['network']}`, "
        f"{'split ' + result['split'] if result['split'] else 'no split'}, {_plural(result['repetitions'], 'repetition')}, "
        f"{_plural(result['questions'], 'question')}. {t['planned_calls']} calls planned, "
        f"{t['paid_calls']} paid, {_usd(t['cost_usd'], 6)} USDC charged, "
        f"{t['paid_not_delivered']} paid but not delivered."
        + ("" if result["complete"] else f" **Partial: {result['missing_calls']} planned calls are missing.**"),
        "",
        ("Accuracy is correct ÷ calls planned, with a 95% percentile bootstrap interval over questions "
         f"({result['method']['accuracy_interval']['resamples']:,} resamples, seed "
         f"{result['method']['accuracy_interval']['seed']}). Cost is the USDC charged for the family's calls."),
    ]
    families = sorted({c["family"] for c in result["cells"]})
    rec = result.get("recommendation") or {}
    for family in families:
        cells = [c for c in result["cells"] if c["family"] == family]
        order = [r["service_id"] for r in rec.get(family, {}).get("ranking", [])] or [c["service_id"] for c in cells]
        cells.sort(key=lambda c: order.index(c["service_id"]))
        lines += ["", f"## {family}", "", *_cell_rows(cells)]
        if family in rec:
            r = rec[family]
            if r["pick"]:
                why = "qualifies (accuracy at least 95%)" if r["pick_qualifies"] else "the most accurate: no service reached 95%"
                lines += ["", f"**Pick:** `{r['pick']}`, {why}. **Runner-up:** `{r['runner_up'] or '—'}`."]
                if r["pick_vs_runner_up"]:
                    lines += ["", _paired(r["pick_vs_runner_up"])]
        conf = (result.get("confirmation") or {}).get(family)
        if conf:
            run_b = result["confirmation"]["run_id"]
            if conf["status"] == "not run":
                lines += ["", f"**Split B ({run_b}):** not run for this family."]
            else:
                alone = "" if conf["compared"] else " There is no runner-up, so the ranking compares nothing; read the pick's split-B results."
                lines += ["", f"**Split B ({run_b}): {conf['status']}.**{alone}", "", *_cell_rows(conf["cells_b"])]
                if conf.get("pick_vs_runner_up_b"):
                    lines += ["", _paired(conf["pick_vs_runner_up_b"])]
    rec_ = result.get("reconciliation")
    if rec_:
        lines += ["", "## Reconciliation", "", "| Rail | Ledger | Balance change | Still open | Difference | Within $0.001 |",
                  "| --- | ---: | ---: | ---: | ---: | --- |"]
        for rail in ("gateway", "vanilla"):
            if rail in rec_:
                r = rec_[rail]
                lines.append(f"| {rail} | {_usd(r['ledger_paid_usd'], 6)} | {_usd(r['balance_change_usd'], 6)} | "
                             f"{_usd(r['open_usd'], 6)} | {_usd(r['difference_usd'], 6)} | {'yes' if r['within_tolerance'] else '**no**'} |")
    lat = t["latency_s"]
    lines += [
        "",
        "## Proofs and timing",
        "",
        (f"Paid calls sampled for a proof: {lat['sampled_calls']}, median latency {_secs(lat['median_sampled'])}, "
         f"{lat['correct_sampled']} correct. Not sampled: {lat['unsampled_calls']}, {_secs(lat['median_unsampled'])}, "
         f"{lat['correct_unsampled']} correct. A sampled call runs over the prover's MPC-TLS connection, which can be "
         "slower; latency counts from sending the request to the end of the body either way. The comparison is "
         "reported because a provider might tell sampled calls apart."),
        "",
        "| Service | Sampled | Proof status | Median latency, sampled (calls) | Median latency, unsampled (calls) | Correct, sampled / unsampled |",
        "| --- | ---: | --- | ---: | ---: | ---: |",
    ]
    for s in result["services"]:
        status = ", ".join(f"{k} {v}" for k, v in s["proofs"]["prove_status"].items()) or "—"
        lines.append(
            f"| `{s['service_id']}` | {s['proofs']['sampled']} | {status} | "
            f"{_secs(s['latency_s']['median_sampled'])} ({s['latency_s']['sampled_calls']}) | "
            f"{_secs(s['latency_s']['median_unsampled'])} ({s['latency_s']['unsampled_calls']}) | "
            f"{s['latency_s']['correct_sampled']} / {s['latency_s']['correct_unsampled']} |"
        )
    lines += ["", "## Prices (USDC a call)", "", "| Service | Listed | Quoted | Paid | Paid ≠ quoted |",
              "| --- | ---: | --- | --- | ---: |"]
    for s in result["services"]:
        cells = [c for c in result["cells"] if c["service_id"] == s["service_id"]]
        quoted = sorted({q for c in cells for q in c["price_usd"]["quoted"]}, key=Decimal)
        paid = sorted({q for c in cells for q in c["price_usd"]["paid"]}, key=Decimal)
        listed = cells[0]["price_usd"]["listed"] if cells else None
        lines.append(
            f"| `{s['service_id']}` | {listed or '—'} | {', '.join(quoted) or '—'} | {', '.join(paid) or '—'} | "
            f"{sum(c['price_usd']['paid_differs_from_quoted'] for c in cells)} |"
        )
    return "\n".join(lines) + "\n"


def charts(result: dict, out_dir: Path) -> list[Path]:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "svg.hashsalt": "fermata-verify"})
    out_dir.mkdir(parents=True, exist_ok=True)
    rec = result.get("recommendation") or {}
    written = []
    for family in sorted({c["family"] for c in result["cells"]}):
        cells = [c for c in result["cells"] if c["family"] == family]
        order = [r["service_id"] for r in rec.get(family, {}).get("ranking", [])] or sorted(c["service_id"] for c in cells)
        cells.sort(key=lambda c: order.index(c["service_id"]), reverse=True)  # rank 1 on top
        pick, runner = rec.get(family, {}).get("pick"), rec.get(family, {}).get("runner_up")
        names = [c["name"] + ("  (pick)" if c["service_id"] == pick else "  (runner-up)" if c["service_id"] == runner else "")
                 for c in cells]
        colors = [HEAT if c["service_id"] == pick else GRAPHITE if c["service_id"] == runner else OTHER for c in cells]
        acc = [100 * (c["accuracy"] or 0) for c in cells]
        low = [100 * (c["accuracy"] or 0) - 100 * (c["accuracy_interval"] or {"low": c["accuracy"] or 0})["low"] for c in cells]
        high = [100 * (c["accuracy_interval"] or {"high": c["accuracy"] or 0})["high"] - 100 * (c["accuracy"] or 0) for c in cells]
        cpc = [float(Decimal(c["cost_per_correct_usd"])) * 1000 if c["cost_per_correct_usd"] else 0.0 for c in cells]
        fig, axes = plt.subplots(1, 2, figsize=(10.5, 0.55 * len(cells) + 1.4), dpi=150, sharey=True)
        axes[0].barh(names, acc, color=colors, height=0.6, xerr=[low, high], error_kw={"ecolor": INK, "elinewidth": 0.8, "capsize": 2})
        axes[1].barh(names, cpc, color=colors, height=0.6)
        for y, c in enumerate(cells):
            axes[0].annotate(f"{_pct(c['accuracy'])} ({c['correct']}/{c['n']})", (100 * (c['accuracy'] or 0) + high[y], y),
                             textcoords="offset points", xytext=(4, -3), fontsize=8, color=INK)
            axes[1].annotate("no correct answer" if not c["cost_per_correct_usd"] else f"${cpc[y]:.2f}", (cpc[y], y),
                             textcoords="offset points", xytext=(4, -3), fontsize=8, color=INK)
        axes[0].set_xlim(0, 135)
        axes[0].set_xticks(range(0, 101, 20))
        axes[1].set_xlim(0, max(cpc + [1.0]) * 1.35)
        axes[0].set_title("Accuracy, with its 95% interval", loc="left", fontsize=9.5, color=INK)
        axes[1].set_title("Cost per correct answer (US$ per 1,000)", loc="left", fontsize=9.5, color=INK)
        for ax in axes:
            ax.grid(True, axis="x", color=RULE, linewidth=0.8)
            ax.set_axisbelow(True)
            ax.tick_params(axis="y", labelsize=8.5, colors=INK, length=0)
            ax.tick_params(axis="x", labelsize=8, colors=GRAPHITE)
            for side in ("top", "right", "left"):
                ax.spines[side].set_visible(False)
            ax.spines["bottom"].set_color(RULE)
        fig.suptitle(f"{family}: run {result['run_id']}, {'split ' + result['split'] if result['split'] else 'no split'}, "
                     f"{_plural(cells[0]['questions'] if cells else 0, 'question')} × {result['repetitions']}",
                     x=0.01, ha="left", fontsize=10.5, color=INK)
        fig.tight_layout()
        for suffix, metadata in (("svg", {"Date": None}), ("png", {"Software": None})):
            path = out_dir / f"{family}.{suffix}"
            fig.savefig(path, facecolor="white", metadata=metadata)
            written.append(path)
        plt.close(fig)
    return written


def write(result: dict, out_dir: Path, *, plan: dict | None = None, with_charts: bool = True) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "analysis.json").write_text(json.dumps(public(result), indent=2) + "\n")
    (out_dir / "tables.md").write_text(markdown(result))
    written = [out_dir / "analysis.json", out_dir / "tables.md"]
    if plan is not None:
        (out_dir / "confirmation-plan.json").write_text(json.dumps(plan, indent=2) + "\n")
        written.append(out_dir / "confirmation-plan.json")
    if with_charts:
        written += charts(result, out_dir / "charts")
    return written
