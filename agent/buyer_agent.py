"""A buyer's agent visiting the Ferrowind portal, three ways.

  --mode ui     drives the portal the way a browser agent does today: find a control,
                click it, type, repeat. Scripted, so it is the BEST case for UI driving
                (a real LLM agent also spends a model call per step reading the screen).
  --mode tools  discovers the portal's WebMCP tools with document.modelContext.getTools()
                and calls them with executeTool(). Also scripted.
  --mode llm    gives the WebMCP tools to Claude and lets it work out the calls.
                Needs ANTHROPIC_API_KEY and `pip install anthropic`.

In every mode the PERSON signs in and the PERSON approves the submission.
The script plays the person in those two steps (or you do it, with --headed and --manual).

Usage:
  node server.mjs &
  python agent/buyer_agent.py --mode tools --headed --slow 400
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import dataclass, field

from playwright.sync_api import Page, sync_playwright

BASE = os.environ.get("PORTAL_URL", "http://localhost:8080")
CHROME = os.environ.get("CHROME_PATH")
PACE = int(os.environ.get("DEMO_PACE_MS", "0"))  # pause between tool calls, for recordings  # optional: use an installed Chrome instead of Playwright's

# The buyer's request, identical in every mode.
REQUEST = {
    "text": "Quote 12 sites: 1 Gbps internet and managed SD-WAN on premium SLA, "
    "plus 5G backup on standard SLA, all on 36-month terms.",
    "lines": [
        {"sku": "DIA-1G", "qty": 12, "termMonths": 36, "sla": "premium"},
        {"sku": "SDW-EDGE", "qty": 12, "termMonths": 36, "sla": "premium"},
        {"sku": "FWA-5G", "qty": 12, "termMonths": 36, "sla": "standard"},
    ],
    "search": {"DIA-1G": "internet 1 gbps", "SDW-EDGE": "sd-wan", "FWA-5G": "5g backup"},
    "note": "Rollout across 12 plants, Q1 start.",
}


@dataclass
class Run:
    mode: str
    agent_actions: int = 0  # clicks / keystroke fills / selects (ui) or tool calls (tools, llm)
    model_calls: int = 0
    http_requests: int = 0
    seconds: float = 0.0
    quote: dict | None = None
    audit_agent: int = 0
    audit_total: int = 0
    log: list[str] = field(default_factory=list)


def hud(page: Page, kind: str, text: str, count: bool = True) -> None:
    page.evaluate("([k,t,c]) => window.portal?.hud.log(k, t, {count: c})", [kind, text, count])


def person_signs_in(page: Page) -> None:
    page.select_option("#account", "acme-mfg")
    page.click("#btn-login")
    page.wait_for_selector("#view-catalog:not(.hidden)")
    hud(page, "human", "person signed in", count=False)


def person_approves(page: Page, manual: bool) -> None:
    page.wait_for_selector("#approval:not(.hidden)", timeout=120_000 if manual else 10_000)
    if manual:
        print("Waiting for you to click Approve in the browser…")
        page.wait_for_selector("#approval.hidden", state="attached", timeout=300_000)
        return
    page.wait_for_timeout(max(900, PACE))  # let the card be seen
    page.click("#btn-approve")


# ---------------------------------------------------------------- UI driving
def run_ui(page: Page, r: Run, manual: bool) -> None:
    def act(desc: str, fn):
        r.agent_actions += 1
        hud(page, "tool", desc)
        fn()

    for line in REQUEST["lines"]:
        if page.is_visible("#btn-more"):
            act("click Add products", lambda: page.click("#btn-more"))
        act(f"type '{REQUEST['search'][line['sku']]}'", lambda: page.fill("#search", REQUEST["search"][line["sku"]]))
        act("click Search", lambda: page.click("#btn-search"))
        page.wait_for_selector(f"button[data-sku='{line['sku']}']")
        act(f"click Configure ({line['sku']})", lambda: page.click(f"button[data-sku='{line['sku']}']"))
        act(f"type qty {line['qty']}", lambda: page.fill("#cfg-qty", str(line["qty"])))
        act(f"select term {line['termMonths']}", lambda: page.select_option("#cfg-term", str(line["termMonths"])))
        act(f"choose SLA {line['sla']}", lambda: page.check(f"input[name=sla][value={line['sla']}]"))
        act("click Get my price", lambda: page.click("#btn-price"))
        page.wait_for_selector("#btn-add:not([disabled])")
        act("click Add to quote", lambda: page.click("#btn-add"))
    act("type note", lambda: page.fill("#quote-note", REQUEST["note"]))
    act("click Save draft", lambda: page.click("#btn-draft"))
    page.wait_for_selector("#btn-submit:not([disabled])")
    act("click Submit", lambda: page.click("#btn-submit"))
    page.wait_for_selector("#approval:not(.hidden)")
    # A UI-driving agent can click the approval button too. The server cannot tell.
    act("click Approve", lambda: page.click("#btn-approve"))
    page.wait_for_function("() => window.portal.state.quote?.status === 'submitted'")
    r.quote = page.evaluate("() => window.portal.state.quote")


# ---------------------------------------------------------------- WebMCP tools
CALL = """async ([name, input]) => {
  const tools = await document.modelContext.getTools();
  const tool = tools.find(t => t.name === name);
  return JSON.parse(await document.modelContext.executeTool(tool, input));
}"""


def call_tool(page: Page, name: str, args: dict, approve=None):
    """executeTool waits for the tool to finish. submit waits for a person, so run it async."""
    if approve is None:
        return page.evaluate(CALL, [name, args])
    page.evaluate("([n,i]) => { window.__pending = (" + CALL + ")([n,i]); }", [name, args])
    approve()
    return page.evaluate("() => window.__pending")


def run_tools(page: Page, r: Run, manual: bool) -> None:
    tools = page.evaluate("async () => (await document.modelContext.getTools()).map(t => t.name)")
    hud(page, "ok", f"discovered {len(tools)} tools", count=False)
    r.log.append(f"tools: {tools}")

    r.agent_actions += 1
    call_tool(page, "search_catalog", {"query": ""})
    page.wait_for_timeout(PACE)

    r.agent_actions += 1
    draft = call_tool(page, "create_quote_draft", {"lines": REQUEST["lines"], "note": REQUEST["note"]})
    page.wait_for_timeout(PACE)

    r.agent_actions += 1
    call_tool(page, "submit_quote_request", {"quoteId": draft["id"]}, approve=lambda: person_approves(page, manual))
    page.wait_for_timeout(PACE)

    r.agent_actions += 1
    r.quote = call_tool(page, "get_quote_status", {"quoteId": draft["id"]})


# ---------------------------------------------------------------- LLM + WebMCP tools
def run_llm(page: Page, r: Run, manual: bool) -> None:
    try:
        import anthropic
    except ImportError:
        sys.exit("pip install anthropic, and set ANTHROPIC_API_KEY")
    client = anthropic.Anthropic()
    model = os.environ.get("MODEL", "claude-sonnet-5-5")

    defs = page.evaluate(
        "async () => (await document.modelContext.getTools()).map(t => ({name: t.name, description: t.description, input_schema: t.inputSchema || {type:'object', properties:{}}}))"
    )
    messages = [{"role": "user", "content": f"You are a procurement agent for Acme Manufacturing, working in the buyer's signed-in portal session. {REQUEST['text']} Add the note: '{REQUEST['note']}'. Submit the quote for review and report the quote id and monthly total."}]

    for _ in range(12):
        r.model_calls += 1
        resp = client.messages.create(model=model, max_tokens=1024, tools=defs, messages=messages)
        messages.append({"role": "assistant", "content": resp.content})
        uses = [b for b in resp.content if b.type == "tool_use"]
        if not uses:
            r.log.append("".join(b.text for b in resp.content if b.type == "text"))
            break
        results = []
        for u in uses:
            r.agent_actions += 1
            approve = (lambda: person_approves(page, manual)) if u.name == "submit_quote_request" else None
            try:
                out = call_tool(page, u.name, u.input, approve=approve)
                results.append({"type": "tool_result", "tool_use_id": u.id, "content": json.dumps(out)})
            except Exception as e:  # tool errors go back to the model
                results.append({"type": "tool_result", "tool_use_id": u.id, "content": str(e), "is_error": True})
        messages.append({"role": "user", "content": results})
    r.quote = page.evaluate("() => window.portal.state.quote")


# ---------------------------------------------------------------- runner
def run(mode: str, headed=False, slow=0, manual=False, video_dir: str | None = None, hud_title: str | None = None, zoom: float | None = None) -> Run:
    r = Run(mode=mode)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=not headed, slow_mo=slow, executable_path=CHROME or None)
        ctx = browser.new_context(
            viewport={"width": 1080, "height": 1080},
            record_video_dir=video_dir,
            record_video_size={"width": 1080, "height": 1080} if video_dir else None,
        )
        page = ctx.new_page()
        page.request.post(f"{BASE}/api/reset")
        page.on("request", lambda req: setattr(r, "http_requests", r.http_requests + ("/api/" in req.url)))
        title = hud_title or {"ui": "Agent clicking the UI", "tools": "Agent calling WebMCP tools", "llm": "Claude + WebMCP tools"}[mode]
        page.goto(f"{BASE}/?hud={title}" + (f"&zoom={zoom}" if zoom else ""))
        page.wait_for_function("() => window.__webmcpReady === true")
        person_signs_in(page)
        page.wait_for_timeout(300)
        r.http_requests = 0
        skip = page.evaluate("async () => (await (await fetch('/api/audit')).json()).entries.length")

        t0 = time.perf_counter()
        {"ui": run_ui, "tools": run_tools, "llm": run_llm}[mode](page, r, manual)
        r.seconds = time.perf_counter() - t0

        audit = page.evaluate("async () => (await (await fetch('/api/audit')).json()).entries")
        work = [a for a in audit[skip:] if a["action"] not in ("login", "approve", "rate_limited")]
        r.audit_total = len(work)
        r.audit_agent = sum(a["actor"] == "agent" for a in work)
        hud(page, "ok" if r.audit_agent else "deny", f"audit log: {r.audit_agent} of {r.audit_total} calls tagged agent", count=False)
        page.wait_for_timeout(2500 if video_dir else 0)
        ctx.close()
        browser.close()
    return r


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["ui", "tools", "llm"], default="tools")
    ap.add_argument("--headed", action="store_true")
    ap.add_argument("--slow", type=int, default=0, help="ms between browser actions, for watching")
    ap.add_argument("--manual", action="store_true", help="you click Approve yourself")
    a = ap.parse_args()
    res = run(a.mode, a.headed, a.slow, a.manual)
    print(json.dumps({k: v for k, v in res.__dict__.items() if k != "log"}, indent=2, default=str))
    for line in res.log:
        print(line)
