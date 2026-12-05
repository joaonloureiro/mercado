import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const directory = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "mercado-db-test-"));
process.env.DATA_DIR = directory;
const databasePath = path.join(directory, "mercado.db");
// Exercise the migration from the pre-budget schema, not just a fresh database.
const original = new Database(databasePath);
original.exec("CREATE TABLE lists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now'))); INSERT INTO lists (id,name) VALUES (1,'Mercado')");
original.close();
const api = await import("../src/db.js");
const sql = new Database(databasePath);
test.after(() => { sql.close(); fs.rmSync(directory, { recursive: true, force: true }); });
test.beforeEach(() => {
  sql.exec("DROP TRIGGER IF EXISTS prevent_budget_reset; DELETE FROM items; DELETE FROM shopping_trips; DELETE FROM price_history;");
  if (sql.pragma("table_info(lists)").some((column) => column.name === "budget")) sql.exec("UPDATE lists SET budget = NULL");
});

test("migrates the existing shared list and persists a rounded budget in summary", async () => {
  assert.equal(api.getListState().summary.budget, null);
  assert.equal(api.getListState().summary.remainingBudget, null);
  api.setListBudget(1, 123.456);
  assert.equal(api.getListState().summary.budget, 123.46);
  assert.equal(api.getListState().summary.remainingBudget, 123.46);
  await import("../src/db.js?migration-again");
  assert.equal(api.getListState().summary.budget, 123.46);
  api.setListBudget(1, null);
  assert.equal(api.getListState().summary.budget, null);
});

test("budget rejects nonnumeric, negative, nonfinite and oversized values without mutation", () => {
  api.setListBudget(1, 50);
  for (const invalid of [-1, 1e9 + 0.01, NaN, Infinity, -Infinity, "10", "", undefined, {}, true]) {
    assert.throws(() => api.setListBudget(1, invalid), /budget/i);
    assert.equal(api.getListState().summary.budget, 50);
  }
  api.setListBudget(1, 0);
  assert.equal(api.getListState().summary.budget, 0);
  api.setListBudget(1, 1e9);
  assert.equal(api.getListState().summary.budget, 1e9);
});

test("budget remaining uses checked priced totals and exposes unpriced checked items", () => {
  const added = api.addItems(1, [{ name: "Café", quantity: 2 }, { name: "Ovos" }, { name: "Sal" }, { name: "Leite" }]);
  api.updateItem(added[0].id, { checked: true, unit_price: 4.2 });
  api.updateItem(added[1].id, { checked: true });
  api.updateItem(added[2].id, { checked: true, unit_price: 0 });
  api.updateItem(added[3].id, { unit_price: 999 });
  api.setListBudget(1, 5);
  const { summary } = api.getListState();
  assert.equal(summary.cartTotal, 8.4);
  assert.equal(summary.remainingBudget, -3.4);
  assert.equal(summary.unpricedCount, 1);
  assert.equal(summary.checkedCount, 3);
});

test("finishing resets budget with the snapshot and checked items in one transaction", () => {
  const [checked, pending] = api.addItems(1, [{ name: "Café", quantity: 2 }, { name: "Arroz" }]);
  api.updateItem(checked.id, { checked: true, unit_price: 10 });
  api.setListBudget(1, 30);
  sql.exec("CREATE TRIGGER prevent_budget_reset BEFORE UPDATE OF budget ON lists WHEN NEW.budget IS NULL BEGIN SELECT RAISE(ABORT, 'reset blocked'); END");
  assert.throws(() => api.finishTrip(1, "João"), /reset blocked/);
  assert.equal(api.getRecentTrips().length, 0);
  assert.equal(api.getListState().items.length, 2);
  assert.equal(api.getListState().summary.budget, 30);
  sql.exec("DROP TRIGGER prevent_budget_reset");
  const finished = api.finishTrip(1, "João");
  assert.equal(finished.total, 20);
  assert.equal(api.getListState().summary.budget, null);
  assert.deepEqual(api.getListState().items.map((item) => item.id), [pending.id]);
  assert.equal(api.getRecentTrips()[0].items[0].quantity, 2);
  api.setListBudget(1, 10);
  assert.equal(api.finishTrip(1), null);
  assert.equal(api.getListState().summary.budget, 10);
});

test("suggestions read all last-180-day snapshots independently of recent-trip limits", () => {
  const insert = sql.prepare("INSERT INTO shopping_trips (list_id,total,items_count,items_json,finished_by,finished_at) VALUES (1,0,?,?,'Teste',?)");
  const snapshot = [{ name: "Café", quantity: 2, unit: "pct", unit_price: 12 }];
  const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
  insert.run(1, JSON.stringify(snapshot), ago(60));
  insert.run(1, JSON.stringify(snapshot), ago(30));
  insert.run(1, JSON.stringify([{ name: "Antigo" }]), ago(190));
  for (let i = 0; i < 16; i++) insert.run(0, "[]", ago(i));
  assert.equal(api.getRecentTrips().length, 15);
  const suggestions = api.getShoppingSuggestions();
  assert.equal(suggestions.historyTrips, 18);
  assert.equal(suggestions.suggestions.length, 1);
  assert.equal(suggestions.suggestions[0].name, "Café");
  assert.equal(suggestions.suggestions[0].intervalDays, 30);
  api.addItems(1, [{ name: "CAFÉ" }]);
  assert.equal(api.getShoppingSuggestions().suggestions.length, 0);
});
