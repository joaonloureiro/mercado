import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function app(respond = () => ({ trips: [] })) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', innerHTML: '', style: {}, dataset: {}, disabled: false,
      classList: { add() {}, remove() {}, toggle() {} },
      listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; },
    });
    return elements.get(id);
  };
  const calls = [];
  const tabs = ['list', 'history', 'suggestions'].map((name) => {
    const tab = element('tab-' + name);
    tab.dataset.tab = name;
    return tab;
  });
  const context = vm.createContext({
    document: { getElementById: element, querySelectorAll: () => tabs, activeElement: null },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url === '/api/me') return { ok: false };
      const result = await respond(url, options);
      if (result?.httpStatus) return { ok: false, status: result.httpStatus };
      return { ok: true, status: 200, json: async () => result };
    },
    setTimeout: () => 0, clearTimeout() {},
    EventSource: class { constructor() { element('events').stream = this; } addEventListener(name, fn) { this[name] = fn; } },
    confirm: () => true,
  });
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  return { element, calls, context, run: (code) => vm.runInContext(code, context) };
}

test('history expands saved items and escapes every snapshot text including quantity', async () => {
  const ui = app(() => ({ trips: [{ finished_at: '2026-01-01 12:00:00', items_count: 1,
    finished_by: '<owner>', total: 12, items: [{ name: '<milk>', quantity: '<img>', unit: '<unit>',
      unit_price: 6, subtotal: 12, checked_by: '<buyer>' }] }] }));
  await ui.run('loadHistory()');
  const html = ui.element('tripsList').innerHTML;
  assert.match(html, /<details/);
  for (const value of ['milk', 'img', 'unit', 'buyer', 'owner']) assert.ok(html.includes(`&lt;${value}&gt;`));
  assert.match(html, /R\$ 6,00/);
  assert.match(html, /R\$ 12,00/);
  assert.ok(!html.includes('<img>'));
});

test('shared budget renders negative remaining and unpriced warning without replacing focused edits', async () => {
  const ui = app(() => ({ state: { items: [], summary: { budget: null, remainingBudget: null } } }));
  ui.run('render({items:[],summary:{cartTotal:25,checkedCount:1,pendingCount:0,budget:20,remainingBudget:-5,unpricedCount:1}})');
  assert.equal(ui.element('budgetInput').value, '20,00');
  assert.match(ui.element('budgetRemaining').textContent, /-5,00/);
  assert.match(ui.element('unpricedWarning').textContent, /1.*sem preço/);
  ui.element('budgetInput').value = '35,50';
  ui.context.document.activeElement = ui.element('budgetInput');
  ui.run('render({items:[],summary:{cartTotal:25,budget:30,remainingBudget:5,unpricedCount:0}})');
  assert.equal(ui.element('budgetInput').value, '35,50');
  ui.element('budgetInput').value = '';
  await ui.element('budgetForm').listeners.submit({ preventDefault() {} });
  assert.equal(ui.calls.at(-1).url, '/api/budget');
  assert.deepEqual(JSON.parse(ui.calls.at(-1).options.body), { budget: null });
});

test('suggestions only add on explicit action and reject duplicate in-flight clicks', async () => {
  let release;
  const ui = app((url) => url === '/api/items' ? new Promise((resolve) => { release = resolve; }) :
    { windowDays: 90, historyTrips: 3, suggestions: [{ name: '<milk>', quantity: 2, unit: 'un', purchaseCount: 2,
      lastPurchasedAt: '2026-01-01', intervalDays: 7, dueAt: '2026-01-08', due: true, estimatedUnitPrice: 6 }] });
  await ui.run('loadSuggestions()');
  assert.match(ui.element('suggestionsList').innerHTML, /&lt;milk&gt;/);
  assert.equal(ui.calls.filter((c) => c.url === '/api/items').length, 0);
  const adding = ui.run('addSuggestion(0)');
  await ui.run('addSuggestion(0)');
  assert.equal(ui.calls.filter((c) => c.url === '/api/items').length, 1);
  assert.deepEqual(JSON.parse(ui.calls.at(-1).options.body), { items: [{ name: '<milk>', quantity: 2, unit: 'un' }] });
  release({});
  await adding;
  assert.equal(ui.calls.at(-1).url, '/api/suggestions');
});

test('budget validates input and sends decimal values, exposing failed saves and expired auth', async () => {
  let response = {};
  const ui = app(() => response);
  const submit = () => ui.element('budgetForm').listeners.submit({ preventDefault() {} });
  for (const value of ['abc', '-1']) {
    ui.element('budgetInput').value = value;
    await submit();
    assert.match(ui.element('budgetError').textContent, /válido/);
  }
  assert.equal(ui.calls.filter((c) => c.url === '/api/budget').length, 0);
  ui.element('budgetInput').value = '25,50';
  response = { httpStatus: 500 };
  await submit();
  assert.deepEqual(JSON.parse(ui.calls.at(-1).options.body), { budget: 25.5 });
  assert.match(ui.element('budgetError').textContent, /Tente novamente/);
  assert.equal(ui.element('budgetSave').disabled, false);
  response = { httpStatus: 401 };
  await submit();
  assert.equal(ui.element('appView').style.display, 'none');
  assert.equal(ui.element('loginView').style.display, 'flex');
  assert.match(ui.element('budgetError').textContent, /Sessão expirada/);
});

test('budget uses the endpoint state response without waiting for SSE', async () => {
  const ui = app(() => ({ items: [], summary: { budget: 42, remainingBudget: 40, cartTotal: 2, unpricedCount: 0 } }));
  ui.element('budgetInput').value = '42';
  await ui.element('budgetForm').listeners.submit({ preventDefault() {} });
  assert.match(ui.element('budgetRemaining').textContent, /40,00/);
});

test('suggestions distinguish insufficient history, empty history, and loading failure', async () => {
  let response = { historyTrips: 1, suggestions: [] };
  const ui = app(() => response);
  await ui.run('loadSuggestions()');
  assert.match(ui.element('suggestionsStatus').textContent, /insuficiente/);
  response = { historyTrips: 3, suggestions: [] };
  await ui.run('loadSuggestions()');
  assert.match(ui.element('suggestionsStatus').textContent, /Nenhuma sugestão/);
  response = { httpStatus: 503 };
  await ui.run('loadSuggestions()');
  assert.match(ui.element('suggestionsError').textContent, /Tente novamente/);
  assert.equal(ui.element('suggestionsList').innerHTML, '');
});

test('tabs generalize to suggestions and SSE refreshes only the active secondary tab', async () => {
  const ui = app((url) => url === '/api/trips' ? { trips: [] } : { historyTrips: 0, suggestions: [] });
  ui.run('connectSSE()');
  ui.element('tab-suggestions').listeners.click();
  assert.equal(ui.element('listTab').style.display, 'none');
  assert.equal(ui.element('historyTab').style.display, 'none');
  assert.equal(ui.element('suggestionsTab').style.display, 'block');
  const update = () => ui.element('events').stream.update({ data: JSON.stringify({ state: { items: [], summary: {} } }) });
  update();
  assert.equal(ui.calls.filter((c) => c.url === '/api/suggestions').length, 2);
  ui.element('tab-history').listeners.click();
  update();
  assert.equal(ui.calls.filter((c) => c.url === '/api/trips').length, 2);
  assert.equal(ui.calls.filter((c) => c.url === '/api/suggestions').length, 2);
});

test('out-of-order suggestion responses cannot restore a stale add button', async () => {
  const releases = [];
  const ui = app(() => new Promise((resolve) => releases.push(resolve)));
  const old = ui.run('loadSuggestions()');
  const latest = ui.run('loadSuggestions()');
  releases[1]({ historyTrips: 3, suggestions: [] });
  await latest;
  releases[0]({ historyTrips: 3, suggestions: [{ name: 'stale', quantity: 1, unit: 'un' }] });
  await old;
  assert.equal(ui.element('suggestionsList').innerHTML, '');
  await ui.run('addSuggestion(0)');
  assert.equal(ui.calls.filter((c) => c.url === '/api/items').length, 0);
});

test('history ignores a stale request after an SSE refresh has finished', async () => {
  const releases = [];
  const ui = app(() => new Promise((resolve) => releases.push(resolve)));
  const old = ui.run('loadHistory()');
  const latest = ui.run('loadHistory()');
  releases[1]({ trips: [] });
  await latest;
  releases[0]({ trips: [{ finished_by: 'stale', items: [] }] });
  await old;
  assert.ok(!ui.element('tripsList').innerHTML.includes('stale'));
});

test('postponed items render separately and clearCartBtn toggles with checked items', () => {
  const ui = app();
  ui.run('render({items:[{id:1,name:"Arroz",quantity:1,unit:"kg",checked:0,postponed:0,added_by:"João"},{id:2,name:"Café",quantity:1,unit:"pct",checked:1,postponed:0,unit_price:12,added_by:"João",checked_by:"João"},{id:3,name:"Azeite",quantity:1,unit:"un",checked:0,postponed:1,added_by:"Maria"}],summary:{cartTotal:12,checkedCount:1,pendingCount:1,postponedCount:1,budget:null,remainingBudget:null,unpricedCount:0}})');
  assert.match(ui.element('pendingList').innerHTML, /Arroz/);
  assert.doesNotMatch(ui.element('pendingList').innerHTML, /Azeite/);
  assert.match(ui.element('postponedList').innerHTML, /Azeite/);
  assert.equal(ui.element('postponedSection').style.display, 'block');
  assert.equal(ui.element('postponedCount').textContent, '1');
  assert.equal(ui.element('clearCartBtn').style.display, 'inline-flex');
});

test('history renders delete trip button and toggles clearHistoryBtn', async () => {
  const ui = app(() => ({ trips: [{ id: 7, finished_at: '2026-01-01 12:00:00', items_count: 1, finished_by: 'João', total: 10, items: [] }] }));
  await ui.run('loadHistory()');
  assert.equal(ui.element('clearHistoryBtn').style.display, 'inline-flex');
  assert.match(ui.element('tripsList').innerHTML, /data-del-trip="7"/);
});

test('direct cart add submits name, price, and quantity to the dedicated endpoint', async () => {
  const ui = app();
  ui.element('addInput').value = 'Leite';
  ui.element('directPrice').value = '5,50';
  ui.element('directQty').value = '2';
  await ui.element('addToCartBtn').listeners.click();
  assert.equal(ui.calls.at(-1).url, '/api/cart/items');
  assert.deepEqual(JSON.parse(ui.calls.at(-1).options.body), { name: 'Leite', unit_price: 5.5, quantity: 2 });
});

test('direct cart add rejects invalid prices and nonpositive quantities without mutating', async () => {
  const ui = app();
  ui.element('addInput').value = 'Leite';
  ui.element('directPrice').value = 'abc';
  await ui.element('addToCartBtn').listeners.click();
  ui.element('directPrice').value = '';
  ui.element('directQty').value = '-2';
  await ui.element('addToCartBtn').listeners.click();
  assert.equal(ui.calls.filter((call) => call.options?.method === 'POST').length, 0);
  assert.match(ui.element('directCartError').textContent, /quantidade maior que zero/);
  ui.element('directPrice').value = '1e2';
  ui.element('directQty').value = '1';
  await ui.element('addToCartBtn').listeners.click();
  assert.equal(ui.calls.filter((call) => call.options?.method === 'POST').length, 0);
  assert.match(ui.element('directCartError').textContent, /preço válido/);
});

test('declining single-item delete or postpone confirmation sends no mutation', async () => {
  const ui = app();
  ui.context.confirm = () => false;
  const click = (attribute, id) => ui.element('listTab').listeners.click({
    target: { closest: (selector) => selector === `[${attribute}]` ? { dataset: { [attribute.replace('data-', '')]: id } } : null },
    stopPropagation() {},
  });
  await click('data-del', '7');
  await click('data-postpone', '7');
  assert.equal(ui.calls.filter(call => call.url.includes('/api/items/')).length, 0);
});

test('single-item action shows request failure instead of silently succeeding', async () => {
  const ui = app(() => ({ httpStatus: 500 }));
  const del = { dataset: { del: '7' } };
  ui.element('listTab').listeners.click({
    target: { closest: (selector) => selector === '[data-del]' ? del : null }, stopPropagation() {},
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(ui.element('itemActionError').textContent, /Tente novamente/);
});

test('checkout triage finishes trip then batch-postpones and batch-deletes missing items', async () => {
  const ui = app(() => ({ state: { items: [], summary: { cartTotal: 0, checkedCount: 0, pendingCount: 0, budget: null, remainingBudget: null, unpricedCount: 0 } } }));
  ui.run('render({items:[{id:1,name:"Arroz",quantity:1,unit:"kg",checked:0,postponed:0,added_by:"João"},{id:2,name:"Café",quantity:1,unit:"pct",checked:0,postponed:0,added_by:"Maria"},{id:3,name:"Leite",quantity:2,unit:"L",checked:1,postponed:0,unit_price:5,added_by:"João",checked_by:"João"}],summary:{cartTotal:10,checkedCount:1,pendingCount:2,postponedCount:0,budget:50,remainingBudget:40,unpricedCount:0}})');
  ui.element('finishBtn').listeners.click();
  ui.element('checkoutModal').listeners.click({
    target: { closest: (selector) => selector === '[data-triage-item]' ? { dataset: { triageItem: '1', triageVal: 'postpone' } } : null },
  });
  ui.element('checkoutModal').listeners.click({
    target: { closest: (selector) => selector === '[data-triage-item]' ? { dataset: { triageItem: '2', triageVal: 'delete' } } : null },
  });
  await ui.element('checkoutConfirmBtn').listeners.click();
  const mutations = ui.calls.filter((c) => c.options?.method === 'POST');
  assert.deepEqual(mutations.map((m) => m.url), ['/api/trips/finish', '/api/items/batch-postpone', '/api/items/batch-delete']);
  assert.deepEqual(JSON.parse(mutations[1].options.body), { ids: [1], postponed: true });
  assert.deepEqual(JSON.parse(mutations[2].options.body), { ids: [2] });
});

test('1-tap quick-check toggles pending item using suggested_price without modal', async () => {
  const ui = app(() => ({ state: { items: [], summary: { cartTotal: 11, checkedCount: 1, pendingCount: 0, budget: null, remainingBudget: null, unpricedCount: 0 } } }));
  ui.run('render({items:[{id:4,name:"Leite",quantity:2,unit:"L",checked:0,postponed:0,suggested_price:5.5,added_by:"Alexa"}],summary:{cartTotal:0,checkedCount:0,pendingCount:1,postponedCount:0,budget:null,remainingBudget:null,unpricedCount:0}})');
  ui.element('listTab').listeners.click({
    target: { closest: (selector) => selector === '[data-quick-check]' ? { dataset: { quickCheck: '4' } } : null },
    stopPropagation() {},
  });
  await new Promise(resolve => setImmediate(resolve));
  const patch = ui.calls.find((c) => c.url === '/api/items/4');
  assert.ok(patch);
  assert.equal(patch.options.method, 'PATCH');
  assert.deepEqual(JSON.parse(patch.options.body), { checked: true, unit_price: 5.5, quantity: 2 });
});

test('dock renders clean cart total without X/Y counter and preserves unpriced warning', () => {
  const ui = app();
  ui.run('render({items:[{id:1,name:"Arroz",quantity:1,unit:"kg",checked:0,postponed:0,added_by:"João"},{id:2,name:"Detergente",quantity:1,unit:"un",checked:1,postponed:0,unit_price:null,added_by:"João"}],summary:{cartTotal:51.9,checkedCount:1,pendingCount:1,postponedCount:0,budget:300,remainingBudget:248.1,unpricedCount:1}})');
  assert.equal(ui.element('cartTotal').textContent, 'R$ 51,90');
  assert.doesNotMatch(ui.element('cartTotal').textContent, /\d+\/\d+/);
  assert.match(ui.element('unpricedWarning').textContent, /1.*sem preço/);
});