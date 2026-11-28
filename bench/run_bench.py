"""Run the same buyer request N times through the UI and through WebMCP tools.

Both paths are scripted (no LLM), so this measures the interface, not a model:
  - agent actions: what an agent must decide and do. For an LLM agent driving the UI,
    each one is at least one model call plus a screenshot or DOM read.
  - API requests the portal received during the task
  - audit attribution: how many of the portal's logged actions it can tie to an agent

Usage: node server.mjs &  then  python bench/run_bench.py --runs 10
"""

import argparse
import os
import statistics
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "agent"))
from buyer_agent import run  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=int, default=10)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "results.md"))
    a = ap.parse_args()

    rows = []
    for mode in ("ui", "tools"):
        runs = [run(mode) for _ in range(a.runs)]
        ok = sum(r.quote and r.quote.get("status") == "submitted" for r in runs)
        rows.append(
            {
                "mode": mode,
                "ok": f"{ok}/{a.runs}",
                "actions": statistics.median(r.agent_actions for r in runs),
                "requests": statistics.median(r.http_requests for r in runs),
                "attributed": f"{runs[0].audit_agent}/{runs[0].audit_total}",
                "monthly": runs[0].quote["monthly"] if runs[0].quote else None,
                "approved_by": "the agent itself" if mode == "ui" else "the person (approval card)",
            }
        )

    lines = [
        f"# Benchmark: same buyer request, two interfaces ({a.runs} runs each)",
        "",
        "Scripted runs, no LLM. Request: 3 products x 12 sites, 36-month terms, submitted for review.",
        "",
        "| Interface | Completed | Agent actions (median) | Portal API requests (median) | Actions the audit log ties to an agent | Quote, $/month | Who approved the submission |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    label = {"ui": "Agent clicking the UI", "tools": "Agent calling WebMCP tools"}
    for r in rows:
        lines.append(
            f"| {label[r['mode']]} | {r['ok']} | {r['actions']:.0f} | {r['requests']:.0f} | {r['attributed']} | {r['monthly']:,} | {r['approved_by']} |"
        )
    lines += [
        "",
        "Reading it: the UI path is the best case for UI driving, since a script never misreads a screen.",
        "A real LLM browser agent needs a model call per action on top of this. Wall-clock time is",
        "left out on purpose: both scripted paths finish in about a second, so it says nothing here.",
    ]
    open(a.out, "w").write("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
