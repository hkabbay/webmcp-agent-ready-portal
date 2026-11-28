// The portal's WebMCP surface: five tools a buyer's agent can call.
//
// Design rules (see docs/ARCHITECTURE.md):
//   1. Tools reuse the same functions as the UI, so the person sees every step.
//   2. The agent inherits the signed-in person's session. It cannot sign in, change
//      the account, or see anyone else's prices.
//   3. Reads are free. Writes create drafts. Anything that commits the buyer
//      (submitting a quote) stops at an approval card only a person can click.
//   4. Deliberately NOT exposed: sign-in, discount overrides, contract terms,
//      account settings, bulk export of the price book.

(() => {
  const mc = document.modelContext;
  if (!mc) return; // no WebMCP and no polyfill: the portal still works for people
  const { portal } = window;
  const AGENT = "agent";

  const traced = (name, fn) => async (input, opts) => {
    portal.hud.log("tool", `${name}(${short(input)})`);
    try {
      const out = await fn(input || {}, opts);
      portal.hud.log("ok", `  ↳ ${summary(out)}`, { count: false });
      return out;
    } catch (err) {
      portal.hud.log("deny", `  ↳ ${err.message}`, { count: false });
      throw err;
    }
  };
  const short = (o) => { const s = JSON.stringify(o || {}); return s.length > 60 ? s.slice(0, 57) + "…" : s; };
  const summary = (o) => o?.message || (o?.id ? `${o.id} ${o.status}` : o?.items ? `${o.items.length} products` : o?.monthly ? `${portal.money(o.monthly)}/mo` : "ok");

  const needSession = () => {
    if (!portal.state.account) throw new Error("Not signed in. Ask the person to sign in to the portal first.");
  };

  const lineSchema = {
    type: "object",
    properties: {
      sku: { type: "string", description: "Product SKU from search_catalog, e.g. DIA-1G" },
      qty: { type: "integer", minimum: 1, maximum: 500, description: "Number of sites or ports" },
      termMonths: { type: "integer", enum: [12, 24, 36], description: "Contract term in months" },
      sla: { type: "string", enum: ["standard", "premium"] },
    },
    required: ["sku", "qty", "termMonths"],
  };

  const tools = [
    {
      name: "search_catalog",
      title: "Search products",
      description:
        "Search Ferrowind's business products (connectivity, SD-WAN, security, cloud). " +
        "Returns SKUs and names, not prices. Use before get_price.",
      inputSchema: { type: "object", properties: { query: { type: "string", description: "Keywords, e.g. 'internet 1 gbps' or 'firewall'" } } },
      annotations: { readOnlyHint: true },
      execute: traced("search_catalog", async ({ query }) => ({ items: await portal.search(query || "", AGENT) })),
    },
    {
      name: "get_price",
      title: "Get contract price",
      description:
        "Price one product for the signed-in business account, using its contract discount. " +
        "Prices are per month. Requires the person to be signed in.",
      inputSchema: lineSchema,
      annotations: { readOnlyHint: true },
      execute: traced("get_price", async (line) => { needSession(); return portal.price(line, AGENT); }),
    },
    {
      name: "create_quote_draft",
      title: "Create quote draft",
      description:
        "Save a draft quote with one or more priced lines. A draft commits nothing and the " +
        "person can edit it. Returns the quote id.",
      inputSchema: {
        type: "object",
        properties: {
          lines: { type: "array", minItems: 1, maxItems: 20, items: lineSchema },
          note: { type: "string", maxLength: 500, description: "Optional note for the Ferrowind account team" },
        },
        required: ["lines"],
      },
      execute: traced("create_quote_draft", async ({ lines, note }) => { needSession(); return portal.createDraft(lines, note, AGENT); }),
    },
    {
      name: "submit_quote_request",
      title: "Submit quote for review",
      description:
        "Ask the person to approve sending a draft quote to the Ferrowind account team. " +
        "The person sees an approval card; nothing is sent unless they approve. " +
        "If they decline, do not retry without asking them.",
      inputSchema: { type: "object", properties: { quoteId: { type: "string" } }, required: ["quoteId"] },
      annotations: { consequentialHint: true },
      execute: traced("submit_quote_request", async ({ quoteId }) => {
        needSession();
        const q = portal.state.quote;
        if (!q || q.id !== quoteId) throw new Error(`Unknown draft ${quoteId}`);
        const token = await portal.requestApproval(q, { requestedBy: AGENT }); // waits for a human click
        if (!token) return { id: q.id, status: "declined", message: "The person declined. Do not retry without asking." };
        return portal.submit(q, token, AGENT);
      }),
    },
    {
      name: "get_quote_status",
      title: "Quote status",
      description: "Get the status and totals of a quote for the signed-in account.",
      inputSchema: { type: "object", properties: { quoteId: { type: "string" } }, required: ["quoteId"] },
      annotations: { readOnlyHint: true },
      execute: traced("get_quote_status", async ({ quoteId }) => { needSession(); return portal.api(`/api/quotes/${quoteId}`, { actor: AGENT }); }),
    },
  ];

  for (const t of tools) mc.registerTool(t);
  window.__webmcpReady = true;
})();
