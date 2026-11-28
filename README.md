# webmcp-agent-ready-portal

**When your customer's procurement agent shows up at your sales portal, can it do business with you?**

A small, working demo of a B2B quoting portal that exposes [WebMCP](https://webmachinelearning.github.io/webmcp/) tools to a buyer's agent, with the authorization boundary made explicit. The portal ("Ferrowind") and the buyer ("Acme Manufacturing") are fictional.

![demo](docs/demo.gif)

## What it shows

The same buyer request goes through the portal two ways: 3 products × 12 sites, 36-month terms, submitted for review.

| | Agent clicking the UI | Agent calling WebMCP tools |
| --- | --- | --- |
| Agent actions | 30 | 4 |
| Portal API calls it could tie to an agent | 0 of 8 | 4 of 4 |
| Who approved the submission | the agent clicked Approve itself | a person, on an approval card |
| Quote produced | $22,126 / month | $22,126 / month |

From `bench/run_bench.py`, 10 scripted runs each (no LLM). See [bench/results.md](bench/results.md).

The action count is the obvious win. The audit row is the important one: when an agent drives your UI, every click looks like your customer clicked. Your logs, your rate limits, and your "are you sure?" dialogs all assume a person is there.

## The boundary

| The agent can | The agent cannot |
| --- | --- |
| Browse the catalog (no prices) | Sign in, or switch accounts |
| Price products at the signed-in buyer's contract rate | See another account's prices |
| Save draft quotes | Approve or submit a quote |
| Ask the person to approve a submission | Override discounts or change contract terms |
| Read quote status | Exceed 30 calls a minute |

Submitting is a two-step handshake. The `submit_quote_request` tool (marked `consequentialHint`) opens an approval card in the page. Only a click on that card mints the single-use token the server needs. The tests in `tests/boundary.test.mjs` cover each rule.

## Run it

```bash
node server.mjs                       # http://localhost:8080, no dependencies
node --test tests/*.test.mjs          # authorization boundary tests

pip install playwright && playwright install chromium
python agent/buyer_agent.py --mode tools --headed --slow 400   # watch the tool path
python agent/buyer_agent.py --mode ui --headed --slow 150      # watch the clicking path
python bench/run_bench.py --runs 10                            # writes bench/results.md

# Optional: let Claude pick the tools
pip install anthropic && export ANTHROPIC_API_KEY=...
python agent/buyer_agent.py --mode llm --headed --manual       # you click Approve
```

Set `CHROME_PATH` to use an installed Chrome instead of Playwright's browser.

## Files

```
server.mjs                 API + static server: sessions, pricing, quotes, approvals, audit, agent rate limit
public/app.js              the portal as people use it
public/webmcp-tools.js     the 5 WebMCP tools (reuse the UI's functions, so the person sees every step)
public/webmcp-polyfill.js  dev-only document.modelContext for browsers without WebMCP
agent/buyer_agent.py       buyer agent: ui | tools | llm
bench/run_bench.py         same request through both paths
tests/boundary.test.mjs    the authorization rules, tested at the API
docs/ARCHITECTURE.md       design notes and what changes in production
```

## Honest limits

- **WebMCP is a draft.** As of November 2026 it runs as an origin trial in Chrome and Edge and is off by default. The API already moved once (`navigator.modelContext` → `document.modelContext`). The polyfill follows the current CG draft; expect changes.
- **The agent header is trusted here.** The server tags agent calls by an `x-actor` header the tool layer sets. That is fine for a demo, not for production. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- **The approval card is still a button.** A UI-driving agent could click it, as the demo shows. In production, make approval a step-up check only a person can pass (a passkey prompt, for example).
- **Scripted runs.** The benchmark measures the interface, not a model. `--mode llm` is there to try with your own key; it is not part of the published numbers.

MIT licensed.
