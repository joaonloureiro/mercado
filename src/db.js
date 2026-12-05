import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { normalizeName } from "./alexaParser.js";
import { buildShoppingSuggestions } from "./shoppingSuggestions.js";

const DATA_DIR = process.env.DATA_DIR || "/data";
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, "mercado.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS lists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 1,
    unit TEXT NOT NULL DEFAULT 'un',
    category TEXT NOT NULL DEFAULT 'Geral',
    checked INTEGER NOT NULL DEFAULT 0,
    unit_price REAL,
    added_by TEXT NOT NULL DEFAULT 'Sistema',
    checked_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS price_history (
    name_norm TEXT PRIMARY KEY,
    last_price REAL NOT NULL,
    unit TEXT NOT NULL DEFAULT 'un',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS shopping_trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    total REAL NOT NULL,
    items_count INTEGER NOT NULL,
    items_json TEXT NOT NULL,
    finished_by TEXT NOT NULL,
    finished_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Ensure default shared list exists
// Additive migration also supports databases created before budgets existed.
if (!db.pragma("table_info(lists)").some((column) => column.name === "budget")) {
  db.exec("ALTER TABLE lists ADD COLUMN budget REAL");
}
db.prepare("INSERT OR IGNORE INTO lists (id, name) VALUES (1, 'Mercado')").run();

export function setListBudget(listId, budget) {
  if (budget !== null && (typeof budget !== "number" || !Number.isFinite(budget) || budget < 0 || budget > 1e9)) {
    throw new TypeError("Budget must be null or a finite number between 0 and 1000000000");
  }
  const rounded = budget === null ? null : Math.round(budget * 100) / 100;
  db.prepare("UPDATE lists SET budget = ? WHERE id = ?").run(rounded, listId);
  return getListState(listId);
}

export function getListState(listId = 1) {
  const list = db.prepare("SELECT * FROM lists WHERE id = ?").get(listId);
  const items = db
    .prepare(
      `SELECT i.*, ph.last_price AS suggested_price
       FROM items i
       LEFT JOIN price_history ph ON ph.name_norm = i.name_norm
       WHERE i.list_id = ?
       ORDER BY i.checked ASC, i.updated_at DESC, i.id DESC`
    )
    .all(listId);

  let cartTotal = 0;
  let checkedCount = 0;
  let unpricedCount = 0;
  for (const item of items) {
    if (item.checked) {
      checkedCount += 1;
      if (typeof item.unit_price === "number" && !Number.isNaN(item.unit_price)) {
        cartTotal += item.unit_price * item.quantity;
      } else {
        unpricedCount += 1;
      }
    }
  }

  return {
    list,
    items,
    summary: {
      totalItems: items.length,
      checkedCount,
      unpricedCount,
      pendingCount: items.length - checkedCount,
      cartTotal: Math.round(cartTotal * 100) / 100,
      budget: list?.budget ?? null,
      remainingBudget: list?.budget == null ? null : Math.round((list.budget - cartTotal) * 100) / 100,
    },
  };
}

export function addItems(listId, entries, actor = "Sistema") {
  const findExisting = db.prepare(
    "SELECT id, quantity FROM items WHERE list_id = ? AND name_norm = ? AND checked = 0"
  );
  const insertStmt = db.prepare(
    `INSERT INTO items (list_id, name, name_norm, quantity, unit, category, added_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const updateQtyStmt = db.prepare(
    `UPDATE items SET quantity = quantity + ?, updated_at = datetime('now') WHERE id = ?`
  );

  const added = [];
  const tx = db.transaction((list) => {
    for (const entry of list) {
      const name = String(entry.name || "").trim();
      if (!name) continue;
      const nameNorm = normalizeName(name);
      const qty = Number(entry.quantity) > 0 ? Number(entry.quantity) : 1;
      const unit = String(entry.unit || "un").trim() || "un";
      const category = String(entry.category || "Geral").trim() || "Geral";

      const existing = findExisting.get(listId, nameNorm);
      if (existing) {
        updateQtyStmt.run(qty, existing.id);
        added.push({ id: existing.id, name, quantity: existing.quantity + qty, unit, merged: true });
      } else {
        const res = insertStmt.run(listId, name, nameNorm, qty, unit, category, actor);
        added.push({ id: Number(res.lastInsertRowid), name, quantity: qty, unit, merged: false });
      }
    }
  });
  tx(entries);
  return added;
}

export function updateItem(id, patch, actor = "Sistema") {
  const existing = db.prepare("SELECT * FROM items WHERE id = ?").get(id);
  if (!existing) return null;

  const name = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  const nameNorm = normalizeName(name);
  const quantity = patch.quantity !== undefined && Number(patch.quantity) > 0 ? Number(patch.quantity) : existing.quantity;
  const unit = patch.unit !== undefined ? String(patch.unit).trim() || "un" : existing.unit;
  const category = patch.category !== undefined ? String(patch.category).trim() || "Geral" : existing.category;
  const checked = patch.checked !== undefined ? (patch.checked ? 1 : 0) : existing.checked;
  const unitPrice =
    patch.unit_price === null
      ? null
      : patch.unit_price !== undefined && patch.unit_price !== ""
      ? Number(patch.unit_price)
      : existing.unit_price;
  const checkedBy = checked ? (patch.checked !== undefined ? actor : existing.checked_by || actor) : null;

  db.prepare(
    `UPDATE items
     SET name = ?, name_norm = ?, quantity = ?, unit = ?, category = ?,
         checked = ?, unit_price = ?, checked_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(name, nameNorm, quantity, unit, category, checked, unitPrice, checkedBy, id);

  if (checked && typeof unitPrice === "number" && !Number.isNaN(unitPrice) && unitPrice > 0) {
    db.prepare(
      `INSERT INTO price_history (name_norm, last_price, unit, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(name_norm) DO UPDATE SET last_price = excluded.last_price, unit = excluded.unit, updated_at = datetime('now')`
    ).run(nameNorm, unitPrice, unit);
  }

  return db.prepare("SELECT * FROM items WHERE id = ?").get(id);
}

export function deleteItem(id) {
  const existing = db.prepare("SELECT * FROM items WHERE id = ?").get(id);
  if (!existing) return null;
  db.prepare("DELETE FROM items WHERE id = ?").run(id);
  return existing;
}

export function finishTrip(listId, actor = "Sistema") {
  const checked = db
    .prepare("SELECT * FROM items WHERE list_id = ? AND checked = 1")
    .all(listId);
  if (checked.length === 0) return null;

  let total = 0;
  for (const item of checked) {
    if (typeof item.unit_price === "number" && !Number.isNaN(item.unit_price)) {
      total += item.unit_price * item.quantity;
    }
  }
  total = Math.round(total * 100) / 100;

  const tx = db.transaction(() => {
    const res = db
      .prepare(
        `INSERT INTO shopping_trips (list_id, total, items_count, items_json, finished_by)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(listId, total, checked.length, JSON.stringify(checked), actor);
    db.prepare("DELETE FROM items WHERE list_id = ? AND checked = 1").run(listId);
    db.prepare("UPDATE lists SET budget = NULL WHERE id = ?").run(listId);
    return Number(res.lastInsertRowid);
  });

  const tripId = tx();
  return db.prepare("SELECT * FROM shopping_trips WHERE id = ?").get(tripId);
}

export function getRecentTrips(listId = 1, limit = 15) {
  return db
    .prepare("SELECT * FROM shopping_trips WHERE list_id = ? ORDER BY id DESC LIMIT ?")
    .all(listId, limit)
    .map((t) => ({ ...t, items: JSON.parse(t.items_json) }));
}

export function getShoppingSuggestions(listId = 1) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - 180 * 86_400_000).toISOString();
  const trips = db.prepare(
    `SELECT finished_at, items_json FROM shopping_trips
     WHERE list_id = ? AND julianday(finished_at) >= julianday(?)
       AND julianday(finished_at) <= julianday(?) ORDER BY finished_at, id`
  ).all(listId, cutoff, now.toISOString())
    .map((trip) => ({ ...trip, items: JSON.parse(trip.items_json) }));
  const currentItems = db.prepare("SELECT name FROM items WHERE list_id = ?").all(listId);
  return buildShoppingSuggestions(trips, currentItems, now);
}
