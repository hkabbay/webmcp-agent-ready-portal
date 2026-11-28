# Architecture

## Where WebMCP sits

```mermaid
flowchart LR
  subgraph Buyer side
    A[Buyer's procurement agent<br/>browser assistant or agentic browser]
  end
  subgraph "Browser tab (buyer's signed-in session)"
    T[WebMCP tools<br/>document.modelContext]
    U[Portal UI<br/>same functions]
    C[Approval card]
  end
  subgraph "Seller side (your portal)"
    S[Portal API]
    P[Pricing / contract terms]
    L[(Audit log)]
  end
  A -- getTools / executeTool --> T
  T --> U
  T -- consequential call --> C
  C -- person clicks Approve --> S
  U -- x-actor: agent --> S
  S --> P
  S --> L
```

Backend MCP and WebMCP solve different problems:

| | Backend MCP / API | WebMCP |
| --- | --- | --- |
| Runs | on your servers | in the buyer's browser tab |
| Identity | a service account or OAuth client you issue | the person's existing session |
| Person present | usually not | yes, they watch the page change |
| Good for | headless integrations, system-to-system | a buyer's assistant acting on their behalf, in your UI |

Most sales portals need both. WebMCP is the front door for a buyer's agent; MCP or APIs are the back door for integrations you contract for.

## Tool design rules

1. **Reuse the UI's functions.** Every tool calls the same code the buttons do, so the page reflects what the agent did. No hidden state.
2. **Inherit, never elevate.** The agent gets the signed-in person's session and nothing more. No sign-in tool, no account switch.
3. **Read freely, write drafts, gate commitments.** Reads are `readOnlyHint`. Writes create drafts. Anything that commits the buyer is `consequentialHint` and needs a person.
4. **Expose less than the UI.** No discount overrides, contract edits, account settings, or price-book export, even though people can reach some of these.
5. **Write descriptions for a model.** Say what a tool returns, when to use it, and what not to do ("If they decline, do not retry without asking").

## What changes in production

| Demo | Production |
| --- | --- |
| Agent calls tagged by an `x-actor` header the page sets | Tag at the tool layer and sign it, or route tool calls through a separate endpoint with its own credentials scope; treat unsigned agent-like traffic as human-rate-limited |
| Approval = a button click | Step-up check a person must pass (WebAuthn user verification, re-auth), bound to the quote id and amount |
| In-memory sessions and audit log | Your session store; append-only audit with actor, tool, inputs hash, outcome |
| One fixed rate limit | Per-account and per-tool budgets, with anomaly alerts |
| Polyfill for `document.modelContext` | Native WebMCP via the Chrome origin trial; keep the UI working without it |
| Tool list hard-coded | Tools registered per page and per role; unregistered (via `AbortSignal`) when the page state no longer allows them |

## Threats worth naming

- **Prompt injection through your own content.** Product descriptions, notes, and anything user-generated that a tool returns can carry instructions. Mark such outputs (`untrustedContentHint` in the draft) and keep consequential tools gated regardless.
- **Over-broad tools.** A `run_query` or `update_record` tool turns the agent into an API client with your UI's permissions. Prefer narrow, task-shaped tools.
- **Price scraping.** Agents make bulk price discovery cheap. Rate limits and "prices only for the signed-in account" are the baseline.
- **Spec churn.** The draft has changed names and dropped methods during 2026. Keep the tool layer thin and isolated.
