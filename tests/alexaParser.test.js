import test from "node:test";
import assert from "node:assert/strict";
import { parseShoppingItems } from "../src/alexaParser.js";

test("separates recognized grocery names without spoken punctuation", () => {
  assert.deepEqual(parseShoppingItems("miojo pera e ovo"), [
    { name: "Miojo", quantity: 1, unit: "un" },
    { name: "Pera", quantity: 1, unit: "un" },
    { name: "Ovo", quantity: 1, unit: "un" },
  ]);
  assert.deepEqual(parseShoppingItems("arroz feijão e café").map(i => i.name), ["Arroz", "Feijão", "Café"]);
});

test("splits multiple comma-separated items", () => {
  const items = parseShoppingItems("arroz, farinha, feijão, mandioca");
  assert.deepEqual(items, [
    { name: "Arroz", quantity: 1, unit: "un" },
    { name: "Farinha", quantity: 1, unit: "un" },
    { name: "Feijão", quantity: 1, unit: "un" },
    { name: "Mandioca", quantity: 1, unit: "un" },
  ]);
});

test("preserves compound products while separating adjacent recognized groceries", () => {
  assert.deepEqual(parseShoppingItems("leite condensado sabão em pó e pão de queijo").map(i => i.name),
    ["Leite condensado", "Sabão em pó", "Pão de queijo"]);
});

test("retains quantities and units in a punctuation-free list", () => {
  assert.deepEqual(parseShoppingItems("2 miojo 3 peras e 1 kg de arroz"), [
    { name: "Miojo", quantity: 2, unit: "un" },
    { name: "Peras", quantity: 3, unit: "un" },
    { name: "Arroz", quantity: 1, unit: "kg" },
  ]);
});

test("does not split unknown descriptions or branded products into individual words", () => {
  assert.deepEqual(parseShoppingItems("miojo sabor galinha caipira e leite marca especial").map(i => i.name),
    ["Miojo sabor galinha caipira", "Leite marca especial"]);
  assert.equal(parseShoppingItems("pão de queijo").length, 1);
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
