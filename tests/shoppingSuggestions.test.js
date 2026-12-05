import test from "node:test";
import assert from "node:assert/strict";

const now = new Date("2026-12-05T12:00:00Z");
const trip = (date, items) => ({ finished_at: `${date} 12:00:00`, items });

test("recurring names are normalized and use the latest purchase details", async () => {
  const { buildShoppingSuggestions } = await import("../src/shoppingSuggestions.js");
  const result = buildShoppingSuggestions([
    trip("2026-11-05", [{ name: "  CAFÉ ", quantity: 1, unit: "pct", unit_price: 10 }]),
    trip("2026-11-20", [{ name: "Café", quantity: 2, unit: "pct", unit_price: 12 }]),
  ], [], now);
  assert.deepEqual(result, {
    windowDays: 180, historyTrips: 2,
    suggestions: [{ name: "Café", quantity: 2, unit: "pct", purchaseCount: 2,
      lastPurchasedAt: "2026-11-20T12:00:00.000Z", intervalDays: 15,
      dueAt: "2026-12-05T12:00:00.000Z", due: true, estimatedUnitPrice: 12 }],
  });
});

test("only recurring purchases due within 14 days survive current-list and window filters", async () => {
  const { buildShoppingSuggestions } = await import("../src/shoppingSuggestions.js");
  const items = ["Café", "Arroz", "Leite", "Sal"].map((name) => ({ name, quantity: 1, unit: "un" }));
  const result = buildShoppingSuggestions([
    trip("2026-05-01", items), trip("2026-10-01", items), trip("2026-12-01", items),
    trip("2026-12-06", items),
    trip("2026-11-21", [{ name: "Ovos", quantity: 1, unit: "dz" }]),
    trip("2026-12-05", [{ name: "Ovos", quantity: 1, unit: "dz" }]),
    trip("2026-11-30", [{ name: "Uma vez", quantity: 1, unit: "un" }]),
  ], [{ name: " CAFÉ ", checked: 0 }, { name: "Arroz", checked: 1 }], now);
  assert.equal(result.historyTrips, 5);
  assert.deepEqual(result.suggestions.map((s) => s.name), ["Ovos"]);
  assert.equal(result.suggestions[0].due, false);
  assert.equal(result.suggestions[0].estimatedUnitPrice, null);
});

test("median distinct-day intervals resist same-day repeats and rank overdue then frequency", async () => {
  const { buildShoppingSuggestions } = await import("../src/shoppingSuggestions.js");
  const item = (name) => ({ name, quantity: 1, unit: "un", unit_price: 5 });
  const result = buildShoppingSuggestions([
    trip("2026-12-01", [item("Futuro")]), trip("2026-11-21", [item("Futuro")]),
    trip("2026-11-05", [item("Raro")]), trip("2026-11-20", [item("Raro")]),
    trip("2026-11-01", [item("Comum")]), trip("2026-11-08", [item("Comum")]),
    trip("2026-11-15", [item("Comum")]), trip("2026-11-29", [item("Comum")]),
    trip("2026-11-29", [item("COMUM"), item("Comum")]),
    trip("2026-11-29", [item("Só hoje"), item("Só hoje")]),
  ], [], now);
  assert.deepEqual(result.suggestions.map((s) => s.name), ["Raro", "Comum", "Futuro"]);
  // Raro is due exactly now; Comum is still in the upcoming bucket.
  const common = result.suggestions.find((s) => s.name === "Comum");
  assert.equal(common.intervalDays, 7);
  assert.equal(common.purchaseCount, 4);
  assert.equal(common.dueAt, "2026-12-06T12:00:00.000Z");
});

test("empty history never fabricates purchases", async () => {
  const { buildShoppingSuggestions } = await import("../src/shoppingSuggestions.js");
  assert.deepEqual(buildShoppingSuggestions([], [], now), { windowDays: 180, historyTrips: 0, suggestions: [] });
});

test("bimonthly replenishment retains its older observation when the next purchase is due", async () => {
  const { buildShoppingSuggestions } = await import("../src/shoppingSuggestions.js");
  const result = buildShoppingSuggestions([
    trip("2026-08-07", [{ name: "Sabão", quantity: 2, unit: "pct", unit_price: 15 }]),
    trip("2026-10-06", [{ name: "Sabão", quantity: 2, unit: "pct", unit_price: 16 }]),
  ], [], now);
  assert.equal(result.suggestions.length, 1);
  assert.equal(result.suggestions[0].intervalDays, 60);
  assert.equal(result.suggestions[0].due, true);
});

test("even-sized interval samples use their median and do not mutate snapshots", async () => {
  const { buildShoppingSuggestions } = await import("../src/shoppingSuggestions.js");
  const item = Object.freeze({ name: "Feijão", quantity: 3, unit: "kg", unit_price: 8 });
  const trips = Object.freeze([
    Object.freeze(trip("2026-11-30", Object.freeze([item]))),
    Object.freeze(trip("2026-11-10", Object.freeze([item]))),
    Object.freeze(trip("2026-10-31", Object.freeze([item]))),
  ]);
  const [suggestion] = buildShoppingSuggestions(trips, [], now).suggestions;
  assert.equal(suggestion.intervalDays, 15);
  assert.equal(suggestion.dueAt, "2026-12-15T12:00:00.000Z");
  assert.equal(trips[0].finished_at, "2026-11-30 12:00:00");
});
