import test from "node:test";
import assert from "node:assert/strict";
import { parseShoppingItems } from "../src/alexaParser.js";

test("splits multiple comma-separated items", () => {
  const items = parseShoppingItems("arroz, farinha, feijão, mandioca");
  assert.deepEqual(items, [
    { name: "Arroz", quantity: 1, unit: "un" },
    { name: "Farinha", quantity: 1, unit: "un" },
    { name: "Feijão", quantity: 1, unit: "un" },
    { name: "Mandioca", quantity: 1, unit: "un" },
  ]);
});

test("extracts quantities and units with conjunctions", () => {
  const items = parseShoppingItems("adiciona 2 leites, 3 kg de batata e um pacote de café");
  assert.deepEqual(items, [
    { name: "Leites", quantity: 2, unit: "un" },
    { name: "Batata", quantity: 3, unit: "kg" },
    { name: "Café", quantity: 1, unit: "pct" },
  ]);
});

test("handles compact units and deduplicates", () => {
  const items = parseShoppingItems("500g de queijo e queijo");
  assert.deepEqual(items, [
    { name: "Queijo", quantity: 500, unit: "g" },
  ]);
});
