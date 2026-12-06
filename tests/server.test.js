import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";

async function startServer(t, authenticated = true) {
  const dir = await mkdtemp(path.join(tmpdir(), "mercado-http-"));
  const child = spawn(process.execPath, ["src/server.js"], {
    env: { ...process.env, PORT: "0", DATA_DIR: dir,
      LOCAL_DEV_USER: authenticated ? "Teste" : "", SESSION_SECRET: "isolated-test-session-secret",
      ALEXA_SKILL_ID: "amzn1.ask.skill.test", ALEXA_DIAGNOSTICS: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", b => { output += b; });
  child.stderr.on("data", b => { output += b; });
  t.after(async () => { const exited = once(child, "exit"); child.kill(); await exited; await rm(dir, { recursive: true, force: true }); });
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server did not report actual listening port: " + output)), 5000);
    child.stdout.on("data", () => {
      const match = output.match(/Mercado running on :(\d+)/);
      if (match && Number(match[1]) > 0) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
    });
    child.once("exit", () => { clearTimeout(timer); reject(new Error("Server exited: " + output)); });
  });
  return { base, logs: () => output };
}

test("HTTP budget is shared in state, validates input and clears after trip", async t => {
  const { base } = await startServer(t);
  let res = await fetch(base + "/api/budget", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ budget: 100 }) });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).summary.remainingBudget, 100);
  for (const budget of [-1, "100", true]) {
    res = await fetch(base + "/api/budget", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ budget }) });
    assert.equal(res.status, 400);
  }
  res = await fetch(base + "/api/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "arroz" }) });
  const { added } = await res.json();
  await fetch(base + `/api/items/${added[0].id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checked: true, unit_price: 25 }) });
  assert.equal((await (await fetch(base + "/api/state")).json()).summary.remainingBudget, 75);
  await fetch(base + "/api/trips/finish", { method: "POST" });
  assert.equal((await (await fetch(base + "/api/state")).json()).summary.budget, null);
  const history = await (await fetch(base + "/api/trips")).json();
  assert.equal(history.trips[0].items[0].name, "Arroz");
  assert.equal(history.trips[0].items[0].unit_price, 25);
  const suggestions = await (await fetch(base + "/api/suggestions")).json();
  assert.equal(suggestions.windowDays, 180);
  assert.deepEqual(suggestions.suggestions, []);
});

test("budget and suggestion endpoints require authentication", async t => {
  const { base } = await startServer(t, false);
  assert.equal((await fetch(base + "/api/suggestions")).status, 401);
  assert.equal((await fetch(base + "/api/budget", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: '{"budget":100}' })).status, 401);
});

test("unsigned and malformed Alexa requests emit safe receipt and rejection diagnostics", async t => {
  const { base, logs } = await startServer(t);
  const marker = "PRIVATE_PAYLOAD_MARKER";
  let res = await fetch(base + "/api/alexa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ marker }) });
  assert.equal(res.status, 400);
  res = await fetch(base + "/api/alexa", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"marker":"' + marker });
  assert.equal(res.status, 400);
  // A health request ensures both response-finish handlers have run before checking stdout.
  await fetch(base + "/health");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.match(logs(), /request_received/);
  assert.match(logs(), /response_sent/);
  assert.match(logs(), /"stage":"transport"/);
  assert.match(logs(), /ALEXA_SIGNATURE_INVALID/);
  assert.match(logs(), /ALEXA_JSON_INVALID/);
  assert.doesNotMatch(logs(), new RegExp(marker));
});

test("direct cart add creates a separate checked item without changing a pending duplicate", async t => {
  const { base } = await startServer(t);
  const pendingResponse = await fetch(base + "/api/items", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Leite" }),
  });
  const pending = (await pendingResponse.json()).added[0];
  const cartResponse = await fetch(base + "/api/cart/items", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Leite", quantity: 2, unit_price: 5.5 }),
  });
  assert.equal(cartResponse.status, 201);
  const { item } = await cartResponse.json();
  assert.notEqual(item.id, pending.id);
  assert.equal(item.checked, 1);
  assert.equal(item.quantity, 2);
  assert.equal(item.unit_price, 5.5);
  const items = (await (await fetch(base + "/api/state")).json()).items;
  assert.equal(items.find(row => row.id === pending.id).checked, 0);
  assert.equal(items.find(row => row.id === pending.id).quantity, 1);
  for (const entry of [
    { name: "", quantity: 1, unit_price: 1 },
    { name: "Leite", quantity: -1, unit_price: 1 },
    { name: "Leite", quantity: 1, unit_price: "abc" },
  ]) {
    const response = await fetch(base + "/api/cart/items", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(entry),
    });
    assert.equal(response.status, 400);
  }
});
