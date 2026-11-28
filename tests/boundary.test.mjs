// The authorization boundary, tested at the API. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../server.mjs";

let base, server;
before(async () => {
  server = createServer();
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const call = async (path, { body, agent = false, sid, method } = {}) => {
  const res = await fetch(base + path, {
    method: method || (body ? "POST" : "GET"),
    headers: {
      "content-type": "application/json",
      ...(agent ? { "x-actor": "agent" } : {}),
      ...(sid ? { cookie: `sid=${sid}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const sidOut = res.headers.get("set-cookie")?.match(/sid=([^;]+)/)?.[1];
  return { status: res.status, data: await res.json(), sid: sidOut };
};
const signIn = async () => (await call("/api/login", { body: { account: "acme-mfg" } })).sid;
const line = { sku: "DIA-1G", qty: 2, termMonths: 36, sla: "standard" };

test("public catalog never shows prices", async () => {
  const { data } = await call("/api/catalog?q=internet", { agent: true });
  assert.ok(data.items.length > 0);
  for (const i of data.items) assert.equal(i.list, undefined);
});

test("an agent cannot sign in", async () => {
  const r = await call("/api/login", { body: { account: "acme-mfg" }, agent: true });
  assert.equal(r.status, 403);
});

test("prices need the person's session", async () => {
  assert.equal((await call("/api/price", { body: line, agent: true })).status, 401);
  const sid = await signIn();
  const r = await call("/api/price", { body: line, agent: true, sid });
  assert.equal(r.status, 200);
  assert.ok(r.data.monthly > 0);
});

test("an agent can draft but cannot approve or submit on its own", async () => {
  const sid = await signIn();
  const q = (await call("/api/quotes", { body: { lines: [line] }, agent: true, sid })).data;
  assert.equal(q.status, "draft");
  assert.equal((await call(`/api/quotes/${q.id}/approve`, { body: {}, agent: true, sid })).status, 403);
  assert.equal((await call(`/api/quotes/${q.id}/submit`, { body: { approvalToken: "guess" }, agent: true, sid })).status, 403);
});

test("a person's approval token works once, for one quote", async () => {
  const sid = await signIn();
  const q1 = (await call("/api/quotes", { body: { lines: [line] }, agent: true, sid })).data;
  const q2 = (await call("/api/quotes", { body: { lines: [line] }, agent: true, sid })).data;
  const { token } = (await call(`/api/quotes/${q1.id}/approve`, { body: {}, sid })).data;
  assert.equal((await call(`/api/quotes/${q2.id}/submit`, { body: { approvalToken: token }, agent: true, sid })).status, 403);
  assert.equal((await call(`/api/quotes/${q1.id}/submit`, { body: { approvalToken: token }, agent: true, sid })).status, 200);
  assert.equal((await call(`/api/quotes/${q1.id}/submit`, { body: { approvalToken: token }, agent: true, sid })).status, 403);
});

test("one account cannot read another session's quote without a session", async () => {
  const sid = await signIn();
  const q = (await call("/api/quotes", { body: { lines: [line] }, sid })).data;
  assert.equal((await call(`/api/quotes/${q.id}`)).status, 401);
});

test("agent calls are audited as agent", async () => {
  const sid = await signIn();
  await call("/api/price", { body: line, agent: true, sid });
  const { data } = await call("/api/audit", { sid });
  assert.equal(data.entries.at(-1).actor, "agent");
});

test("agents are rate limited", async () => {
  const sid = await signIn();
  let last;
  for (let i = 0; i < 32; i++) last = await call("/api/price", { body: line, agent: true, sid });
  assert.equal(last.status, 429);
});
