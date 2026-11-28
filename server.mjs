// Ferrowind Business Portal — a fictional B2B quoting portal used to demo WebMCP.
// Zero dependencies. Run: node server.mjs  (PORT=8080 by default)
//
// The point of this server is the authorization boundary, not the business logic:
//   - every request is tagged with an actor ("human" or "agent") and written to an audit log
//   - agents get their own rate limit
//   - submitting a quote needs an approval token that only a human click in the page can mint

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = join(import.meta.dirname, "public");
const AGENT_CALLS_PER_MINUTE = Number(process.env.AGENT_RPM || 30);

// ---------- demo data (all fictional) ----------
const CATALOG = [
  { sku: "DIA-1G",  name: "Dedicated Internet Access 1 Gbps", family: "connectivity", unit: "per site / month", list: 1450 },
  { sku: "DIA-10G", name: "Dedicated Internet Access 10 Gbps", family: "connectivity", unit: "per site / month", list: 4900 },
  { sku: "SDW-EDGE", name: "SD-WAN Edge (managed)", family: "network", unit: "per site / month", list: 620 },
  { sku: "FW-MGD",  name: "Managed Firewall", family: "security", unit: "per site / month", list: 540 },
  { sku: "FWA-5G",  name: "5G Fixed Wireless Backup", family: "connectivity", unit: "per site / month", list: 180 },
  { sku: "CC-10G",  name: "Cloud Connect 10 Gbps", family: "cloud", unit: "per port / month", list: 2100 },
];

// Contract pricing lives on the server and depends on WHO is asking.
const ACCOUNTS = {
  "acme-mfg": { name: "Acme Manufacturing", tier: "gold", discount: 0.18 },
};
const TERM_DISCOUNT = { 12: 0, 24: 0.05, 36: 0.1 };
const SLA_UPLIFT = { standard: 0, premium: 0.12 };

const sessions = new Map();   // sid -> { account }
const quotes = new Map();     // id  -> quote
const approvals = new Map();  // token -> quoteId (single use, minted only by a human click)
const audit = [];             // append-only, newest last
const agentWindow = new Map(); // sid -> [timestamps]

// ---------- helpers ----------
const json = (res, code, body) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
const cookie = (req, key) =>
  (req.headers.cookie || "").split(";").map((s) => s.trim().split("=")).find(([k]) => k === key)?.[1];

function actorOf(req) {
  // Tool calls made through WebMCP set this header in public/webmcp-tools.js.
  // A real deployment would not trust a header alone; see docs/ARCHITECTURE.md.
  return req.headers["x-actor"] === "agent" ? "agent" : "human";
}

function log(req, action, detail = {}) {
  const sid = cookie(req, "sid");
  const entry = {
    at: new Date().toISOString(),
    actor: actorOf(req),
    account: sessions.get(sid)?.account || null,
    action,
    ...detail,
  };
  audit.push(entry);
  return entry;
}

function agentRateLimited(req) {
  if (actorOf(req) !== "agent") return false;
  const sid = cookie(req, "sid") || "anon";
  const now = Date.now();
  const hits = (agentWindow.get(sid) || []).filter((t) => now - t < 60_000);
  hits.push(now);
  agentWindow.set(sid, hits);
  return hits.length > AGENT_CALLS_PER_MINUTE;
}

function priceFor(accountId, sku, { qty = 1, termMonths = 36, sla = "standard" } = {}) {
  const item = CATALOG.find((c) => c.sku === sku);
  if (!item) return null;
  const acct = ACCOUNTS[accountId];
  const unit =
    item.list *
    (1 - (acct?.discount || 0)) *
    (1 - (TERM_DISCOUNT[termMonths] ?? 0)) *
    (1 + (SLA_UPLIFT[sla] ?? 0));
  const monthly = Math.round(unit * qty);
  return { sku, name: item.name, qty, termMonths, sla, unitMonthly: Math.round(unit), monthly, total: monthly * termMonths };
}

// ---------- API ----------
async function api(req, res, url) {
  const sid = cookie(req, "sid");
  const session = sessions.get(sid);

  if (agentRateLimited(req)) {
    log(req, "rate_limited");
    return json(res, 429, { error: "agent rate limit reached" });
  }

  // Sign-in is always a human action. There is deliberately no tool for it.
  if (url.pathname === "/api/login" && req.method === "POST") {
    if (actorOf(req) === "agent") return json(res, 403, { error: "agents cannot sign in" });
    const { account } = await readBody(req);
    if (!ACCOUNTS[account]) return json(res, 401, { error: "unknown account" });
    const id = randomUUID();
    sessions.set(id, { account });
    res.setHeader("set-cookie", `sid=${id}; Path=/; HttpOnly; SameSite=Strict`);
    log({ ...req, headers: { ...req.headers, cookie: `sid=${id}` } }, "login");
    return json(res, 200, { account: ACCOUNTS[account].name });
  }

  if (url.pathname === "/api/me") {
    return json(res, 200, session ? { account: ACCOUNTS[session.account].name } : { account: null });
  }

  // Public: anyone (human or agent) may browse the catalog.
  if (url.pathname === "/api/catalog") {
    const q = (url.searchParams.get("q") || "").toLowerCase();
    const words = q.split(/[\s-]+/).filter(Boolean);
    const items = CATALOG.filter((c) => {
      const hay = `${c.name} ${c.family} ${c.sku}`.toLowerCase().replace(/-/g, " ");
      return words.every((w) => hay.includes(w));
    })
      .map(({ sku, name, family, unit }) => ({ sku, name, family, unit })); // no prices in public view
    log(req, "search_catalog", { q });
    return json(res, 200, { items });
  }

  // Everything below needs a signed-in buyer. The agent inherits the human's session, nothing more.
  if (!session) return json(res, 401, { error: "sign in required" });

  if (url.pathname === "/api/price" && req.method === "POST") {
    const body = await readBody(req);
    const p = priceFor(session.account, body.sku, body);
    log(req, "get_price", { sku: body.sku });
    return p ? json(res, 200, p) : json(res, 404, { error: "unknown sku" });
  }

  if (url.pathname === "/api/quotes" && req.method === "POST") {
    const { lines = [], note = "" } = await readBody(req);
    const priced = lines.map((l) => priceFor(session.account, l.sku, l)).filter(Boolean);
    if (!priced.length) return json(res, 400, { error: "no valid lines" });
    const q = {
      id: `Q-${String(quotes.size + 1001)}`,
      account: session.account,
      status: "draft",
      lines: priced,
      note: String(note).slice(0, 500),
      monthly: priced.reduce((s, l) => s + l.monthly, 0),
      createdBy: actorOf(req),
    };
    quotes.set(q.id, q);
    log(req, "create_quote_draft", { quote: q.id });
    return json(res, 200, q);
  }

  const m = url.pathname.match(/^\/api\/quotes\/(Q-\d+)(\/approve|\/submit)?$/);
  if (m) {
    const q = quotes.get(m[1]);
    if (!q || q.account !== session.account) return json(res, 404, { error: "not found" });

    if (!m[2]) {
      log(req, "get_quote_status", { quote: q.id });
      return json(res, 200, q);
    }

    // The approve endpoint is called by the approval card's button: a human click.
    if (m[2] === "/approve" && req.method === "POST") {
      if (actorOf(req) === "agent") {
        log(req, "approve_denied", { quote: q.id });
        return json(res, 403, { error: "only a person can approve" });
      }
      const token = randomUUID();
      approvals.set(token, q.id);
      log(req, "approve", { quote: q.id });
      return json(res, 200, { token });
    }

    if (m[2] === "/submit" && req.method === "POST") {
      const { approvalToken } = await readBody(req);
      if (approvals.get(approvalToken) !== q.id) {
        log(req, "submit_denied", { quote: q.id });
        return json(res, 403, { error: "approval required" });
      }
      approvals.delete(approvalToken); // single use
      q.status = "submitted";
      log(req, "submit_quote_request", { quote: q.id });
      return json(res, 200, q);
    }
  }

  if (url.pathname === "/api/audit") return json(res, 200, { entries: audit.slice(-50) });

  return json(res, 404, { error: "no route" });
}

// ---------- static ----------
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
async function serveStatic(res, pathname) {
  const file = normalize(join(PUBLIC_DIR, pathname === "/" ? "index.html" : pathname));
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "forbidden" });
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch {
    json(res, 404, { error: "not found" });
  }
}

export function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === "/api/reset" && req.method === "POST") {
      sessions.clear(); quotes.clear(); approvals.clear(); audit.length = 0; agentWindow.clear();
      return json(res, 200, { ok: true });
    }
    return url.pathname.startsWith("/api/") ? api(req, res, url) : serveStatic(res, url.pathname);
  });
}

if (process.argv[1] === import.meta.filename) {
  createServer().listen(PORT, () => console.log(`Ferrowind portal on http://localhost:${PORT}`));
}
