// The portal as a person uses it. webmcp-tools.js reuses these same functions,
// so whatever an agent does shows up on screen for the person watching.

const $ = (id) => document.getElementById(id);
const state = { account: null, current: null, priced: null, lines: [], quote: null };

const api = async (path, { body, actor = "human", method } = {}) => {
  const res = await fetch(path, {
    method: method || (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(actor === "agent" ? { "x-actor": "agent" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
};

const money = (n) => `$${n.toLocaleString("en-US")}`;
function show(view) {
  for (const v of document.querySelectorAll(".view")) v.classList.add("hidden");
  $(`view-${view}`).classList.remove("hidden");
}

// ---------- demo HUD ----------
const hud = {
  on: new URLSearchParams(location.search).has("hud"),
  n: 0,
  init() {
    if (!this.on) return;
    $("hud").classList.remove("hidden");
    document.body.classList.add("hud-on");
    const z = Number(new URLSearchParams(location.search).get("zoom"));
    if (z) document.body.style.zoom = String(z);
    const t = new URLSearchParams(location.search).get("hud");
    if (t && t !== "1") $("hud-title").textContent = decodeURIComponent(t);
  },
  log(kind, text, { count = true } = {}) {
    if (!this.on) return;
    if (count) $("hud-count").textContent = String(++this.n);
    const li = document.createElement("li");
    li.className = kind;
    li.textContent = count ? `${String(this.n).padStart(2, " ")}  ${text}` : `    ${text}`;
    $("hud-log").appendChild(li);
    const box = $("hud-log");
    while (box.scrollHeight > window.innerHeight * 0.6 && box.children.length > 1) box.firstChild.remove();
  },
};

// ---------- shared actions (used by the UI and by WebMCP tools) ----------
const portal = {
  api, state, hud, money, show,

  async search(q, actor) {
    const { items } = await api(`/api/catalog?q=${encodeURIComponent(q || "")}`, { actor });
    $("search").value = q || "";
    renderResults(items);
    show("catalog");
    return items;
  },

  async price(line, actor) {
    const p = await api("/api/price", { body: line, actor });
    state.priced = p;
    $("cfg-price").textContent = `${money(p.monthly)} / month · ${money(p.total)} over ${p.termMonths} mo`;
    $("btn-add").disabled = false;
    return p;
  },

  addLine(p) {
    state.lines.push(p);
    $("line-count").textContent = String(state.lines.length);
    renderQuote();
  },

  async createDraft(lines, note, actor) {
    const q = await api("/api/quotes", { body: { lines, note }, actor });
    state.quote = q;
    state.lines = q.lines;
    $("line-count").textContent = String(q.lines.length);
    $("quote-note").value = note || "";
    renderQuote();
    $("quote-status").textContent = `Draft ${q.id} saved · ${money(q.monthly)} / month`;
    $("btn-submit").disabled = false;
    show("quote");
    return q;
  },

  // The approval card. Only a click on "Approve" mints the token the server needs.
  requestApproval(q, { requestedBy }) {
    $("approval-tag").textContent = requestedBy === "agent" ? "An agent is asking" : "Confirm";
    $("approval-title").textContent = `Submit ${q.id} for pricing review?`;
    $("approval-body").textContent =
      `${q.lines.length} line(s) · ${money(q.monthly)} / month for ${state.account}. ` +
      `This sends the quote to the Ferrowind account team.`;
    $("approval").classList.remove("hidden");
    return new Promise((resolve) => {
      const done = async (ok) => {
        $("approval").classList.add("hidden");
        $("btn-approve").onclick = $("btn-decline").onclick = null;
        if (!ok) return resolve(null);
        const { token } = await api(`/api/quotes/${q.id}/approve`, { method: "POST", body: {} }); // human actor
        hud.log("human", `portal recorded: a person approved ${q.id}`, { count: false });
        resolve(token);
      };
      $("btn-approve").onclick = () => done(true);
      $("btn-decline").onclick = () => done(false);
    });
  },

  async submit(q, token, actor) {
    const s = await api(`/api/quotes/${q.id}/submit`, { body: { approvalToken: token }, actor });
    state.quote = s;
    $("quote-status").textContent = `${s.id} submitted · the account team will confirm pricing`;
    $("btn-submit").disabled = true;
    show("quote");
    return s;
  },
};
window.portal = portal;

// ---------- rendering ----------
function renderResults(items) {
  $("results").innerHTML = "";
  for (const it of items) {
    const li = document.createElement("li");
    li.innerHTML = `<div><strong></strong><div class="muted"></div></div><button data-sku="${it.sku}">Configure</button>`;
    li.querySelector("strong").textContent = it.name;
    li.querySelector(".muted").textContent = `${it.sku} · ${it.unit}`;
    li.querySelector("button").onclick = () => openConfig(it);
    $("results").appendChild(li);
  }
}

function openConfig(item) {
  state.current = item;
  state.priced = null;
  $("cfg-title").textContent = item.name;
  $("cfg-qty").value = 1;
  $("cfg-term").value = "36";
  document.querySelector("input[name=sla][value=standard]").checked = true;
  $("cfg-price").textContent = "—";
  $("btn-add").disabled = true;
  show("config");
}

function renderQuote() {
  const body = $("quote-lines").querySelector("tbody");
  body.innerHTML = "";
  for (const l of state.lines) {
    const tr = document.createElement("tr");
    for (const v of [l.name, l.qty, `${l.termMonths} mo`, l.sla, money(l.monthly)]) {
      const td = document.createElement("td");
      td.textContent = String(v);
      tr.appendChild(td);
    }
    body.appendChild(tr);
  }
}

// ---------- the human UI wiring ----------
async function refreshWho() {
  const { account } = await api("/api/me");
  state.account = account;
  $("who").textContent = account ? `Signed in · ${account}` : "Not signed in";
  if (account) portal.search("");
}

window.addEventListener("DOMContentLoaded", () => {
  hud.init();
  $("btn-login").onclick = async () => {
    await api("/api/login", { body: { account: $("account").value } });
    await refreshWho();
  };
  $("btn-search").onclick = () => portal.search($("search").value);
  $("search").onkeydown = (e) => e.key === "Enter" && portal.search($("search").value);
  $("btn-back").onclick = () => show("catalog");
  $("btn-more").onclick = () => show("catalog");
  $("btn-go-quote").onclick = () => show("quote");
  $("btn-price").onclick = () =>
    portal.price({
      sku: state.current.sku,
      qty: Number($("cfg-qty").value),
      termMonths: Number($("cfg-term").value),
      sla: document.querySelector("input[name=sla]:checked").value,
    });
  $("btn-add").onclick = () => { portal.addLine(state.priced); show("quote"); };
  $("btn-draft").onclick = () =>
    portal.createDraft(
      state.lines.map(({ sku, qty, termMonths, sla }) => ({ sku, qty, termMonths, sla })),
      $("quote-note").value,
    );
  $("btn-submit").onclick = async () => {
    const token = await portal.requestApproval(state.quote, { requestedBy: "human" });
    if (token) await portal.submit(state.quote, token);
  };
  refreshWho();
});
