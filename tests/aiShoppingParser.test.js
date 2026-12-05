import test from 'node:test';
import assert from 'node:assert/strict';

import { parseShoppingItemsWithAI, parseShoppingItemsWithGemini, resolveAlexaShoppingItems } from '../src/aiShoppingParser.js';

const safeError = code => error => {
  assert.equal(error.code, code);
  assert.equal(error.message, code);
  assert.equal(error.cause, undefined);
  return true;
};

test('rejects invalid input and configuration before any network call', async () => {
  const fetchImpl = () => assert.fail('must not fetch');
  for (const text of ['', '   ', null, undefined, 12, {}, 'a'.repeat(1001), 'arroz\u0000']) {
    await assert.rejects(parseShoppingItemsWithAI(text, { apiKey: 'key', fetchImpl }), safeError('AI_INVALID_INPUT'));
  }
  for (const apiKey of ['', '  ', null, 7, 'key\r\nsecret']) {
    await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey, fetchImpl }), safeError('AI_NOT_CONFIGURED'));
  }
  for (const model of ['paid-model', 'x:free/paid', '', null, 1, 'x\n:free']) {
    await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey: 'key', model, fetchImpl }), safeError('AI_NOT_CONFIGURED'));
  }
  for (const timeoutMs of [0, -1, NaN, Infinity, '20', 2147483648]) {
    await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey: 'key', timeoutMs, fetchImpl }), safeError('AI_INVALID_INPUT'));
  }
});
test('rejects malformed, harmful and ambiguous model outputs atomically', async () => {
  const invalid = [null, [], {}, { items: [] }, { items: null }, { items: [null] },
    { items: [item], extra: true }, { items: Array(31).fill(item) },
    ...[0, -1, 10001, '2', null, Infinity].map(quantity => ({ items: [{ ...item, quantity }] })),
    ...['', '   ', 'x'.repeat(121), 'rice\nsecret', 'rice\u0000', 'rice\u202e'].map(name => ({ items: [{ ...item, name }] })),
    ...['KG', 'http://evil', '__proto__', null].map(unit => ({ items: [{ ...item, unit }] })),
    { items: [{ ...item, command: 'delete all' }] }, { items: [{ name: 'arroz', unit: 'kg' }] },
    { items: [item, { ...item, name: ' ARROZ ', unit: 'un' }] },
    { items: [{ ...item, name: 'café' }, { ...item, name: 'CAFE\u0301' }] },
    { items: [{ ...item, name: 'arroz branco' }, { ...item, name: 'Arroz  branco' }] },
    { items: [{ ...item, name: 'ａｒｒｏｚ' }, item] },
  ];
  const contents = [...invalid.map(value => JSON.stringify(value)), '```json\n{"items":[]}\n```', 'secret-not-json'];
  for (const content of contents) {
    await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey: 'key', fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content } }] })) }), safeError('AI_INVALID_RESPONSE'));
  }
  for (const envelope of [null, {}, { choices: [] }, { choices: [{ message: { content: null } }] }]) {
    await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey: 'key', fetchImpl: async () => new Response(JSON.stringify(envelope)) }), safeError('AI_INVALID_RESPONSE'));
  }
});

test('accepts boundary values, allowed units and trimmed names without merging products', async () => {
  const units = ['un', 'kg', 'g', 'L', 'ml', 'pct', 'cx', 'lata', 'garrafa', 'dz', 'bandeja', 'pote'];
  const items = Array.from({ length: 30 }, (_, index) => ({ name: ` produto ${index} `, quantity: index ? 0.5 : 10000, unit: units[index % units.length] }));
  items[1].name = 'x'.repeat(120);
  assert.deepEqual(await parseShoppingItemsWithAI('x'.repeat(1000), { apiKey: 'key', model: 'other/model:free', fetchImpl: async () => reply(items) }), items.map(value => ({ ...value, name: value.name.trim() })));
});

test('sanitizes transport errors and HTTP errors without retries or reading error bodies', async () => {
  let calls = 0;
  await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey: 'secret-key', fetchImpl: async () => { calls++; throw new Error('secret-key provider details'); } }), safeError('AI_UNAVAILABLE'));
  assert.equal(calls, 1);
  for (const status of [400, 401, 429, 500]) {
    let read = false;
    const response = new Response('secret-provider-body', { status });
    Object.defineProperty(response, 'body', { get() { read = true; throw new Error('must not read'); } });
    await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey: 'secret-key', fetchImpl: async () => response }), safeError('AI_UNAVAILABLE'));
    assert.equal(read, false);
  }
});

test('hard deadline covers uncooperative fetch and body reads and aborts the signal', { timeout: 2000 }, async () => {
  for (const phase of ['fetch', 'body']) {
    let signal;
    let canceled = false;
    const pending = parseShoppingItemsWithAI('arroz', { apiKey: 'key', timeoutMs: 20, fetchImpl: async (_url, options) => {
      signal = options.signal;
      if (phase === 'fetch') return new Promise(() => {});
      return new Response(new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { canceled = true; } }));
    } });
    const outcome = await Promise.race([
      pending.then(() => 'resolved', error => error),
      new Promise(resolve => setTimeout(() => resolve('deadline missed'), 150)),
    ]);
    assert.equal(typeof outcome, 'object', phase);
    safeError('AI_UNAVAILABLE')(outcome);
    assert.equal(signal.aborted, true);
    if (phase === 'body') assert.equal(canceled, true);
  }
});

test('bounds the streamed response to 32 KiB regardless of Content-Length', async () => {
  const base = JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: [item] }) } }] });
  const atLimit = base + ' '.repeat(32768 - Buffer.byteLength(base));
  assert.deepEqual(await parseShoppingItemsWithAI('arroz', { apiKey: 'key', fetchImpl: async () => new Response(atLimit) }), [item]);
  for (const chunks of [[atLimit + ' '], [' '.repeat(16000), ' '.repeat(16000), ' '.repeat(769)]]) {
    let canceled = false;
    const response = new Response(new ReadableStream({
      start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); },
      cancel() { canceled = true; },
    }), { headers: { 'Content-Length': '1' } });
    await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey: 'key', timeoutMs: 50, fetchImpl: async () => response }), safeError('AI_INVALID_RESPONSE'));
    assert.equal(canceled, true);
  }
  await assert.rejects(parseShoppingItemsWithAI('arroz', { apiKey: 'key', fetchImpl: async () => new Response('é'.repeat(17000)) }), safeError('AI_INVALID_RESPONSE'));
});

test('refuses redirects to keep the request on the fixed endpoint', async () => {
  await parseShoppingItemsWithAI('arroz', { apiKey: 'key', fetchImpl: async (_url, options) => {
    assert.equal(options.redirect, 'error');
    return reply();
  } });
});

const item = { name: 'arroz', quantity: 2, unit: 'kg' };
const reply = (items = [item]) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }] }));

test('extracts only items with a minimal free-only OpenRouter request', async () => {
  assert.equal(typeof parseShoppingItemsWithAI, 'function');
  const text = 'dois quilos de arroz';
  let calls = 0;
  const result = await parseShoppingItemsWithAI(text, { apiKey: 'test-key', fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'google/gemma-4-26b-a4b-it:free');
    assert.deepEqual(body.provider, { max_price: { prompt: 0, completion: 0 }, allow_fallbacks: false });
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.deepEqual(Object.keys(body).sort(), ['messages', 'model', 'provider', 'response_format']);
    assert.equal(body.messages.length, 2);
    assert.equal(body.messages[0].role, 'system');
    assert.ok(body.messages[0].content.length < 1000);
    assert.deepEqual(body.messages[1], { role: 'user', content: text });
    return reply();
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, [item]);
});

const geminiReply = text => new Response(JSON.stringify({
  candidates: [{ content: { parts: [{ text }] } }],
}));

test('parseShoppingItemsWithGemini sends header auth without query key for gemma and gemini models', async () => {
  let calls = 0;
  const gemmaResult = await parseShoppingItemsWithGemini('2 kg de arroz', {
    apiKey: 'gem-secret',
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemma-3-27b-it:generateContent');
      assert.equal(options.headers['x-goog-api-key'], 'gem-secret');
      assert.equal(options.redirect, 'error');
      const body = JSON.parse(options.body);
      assert.equal(body.systemInstruction, undefined);
      assert.equal(body.generationConfig, undefined);
      assert.equal(body.contents[0].role, 'user');
      assert.match(body.contents[0].parts[0].text, /2 kg de arroz/);
      return geminiReply('```json\n{"items":[{"name":"arroz","quantity":2,"unit":"kg"}]}\n```');
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(gemmaResult, [item]);

  const flashResult = await parseShoppingItemsWithGemini('2 kg de arroz', {
    apiKey: 'gem-secret',
    model: 'gemini-2.5-flash-lite',
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent');
      const body = JSON.parse(options.body);
      assert.ok(body.systemInstruction?.parts?.[0]?.text);
      assert.equal(body.generationConfig?.responseMimeType, 'application/json');
      return geminiReply(JSON.stringify({ items: [item] }));
    },
  });
  assert.equal(calls, 2);
  assert.deepEqual(flashResult, [item]);

  await assert.rejects(
    parseShoppingItemsWithGemini('arroz', {
      apiKey: 'gem-secret',
      model: 'gemini-2.5-flash-lite',
      fetchImpl: async () => geminiReply('```json\n{"items":[{"name":"arroz","quantity":2,"unit":"kg"}]}\n```'),
    }),
    safeError('AI_INVALID_RESPONSE'),
  );
});

test('parseShoppingItemsWithGemini validates model and sanitizes HTTP and timeout errors', async () => {
  const fetchImpl = () => assert.fail('must not fetch');
  for (const model of ['gpt-4o', '', null, 'gemma-3\n27b', '../bad']) {
    await assert.rejects(parseShoppingItemsWithGemini('arroz', { apiKey: 'k', model, fetchImpl }), safeError('AI_NOT_CONFIGURED'));
  }
  await assert.rejects(
    parseShoppingItemsWithGemini('arroz', {
      apiKey: 'secret-key',
      fetchImpl: async () => new Response('sensitive', { status: 429 }),
    }),
    safeError('AI_UNAVAILABLE'),
  );
  await assert.rejects(
    parseShoppingItemsWithGemini('arroz', {
      apiKey: 'secret-key',
      timeoutMs: 20,
      fetchImpl: async () => new Promise(() => {}),
    }),
    safeError('AI_UNAVAILABLE'),
  );
});

test('resolveAlexaShoppingItems cascades Gemini -> OpenRouter -> local parser within deadline', async () => {
  // 1. Gemini success skips OpenRouter and capitalizes names
  let calls = [];
  let res = await resolveAlexaShoppingItems('2 kg de arroz', {
    openRouterApiKey: 'or-key',
    geminiApiKey: 'gem-key',
    fetchImpl: async url => {
      calls.push(url);
      return geminiReply(JSON.stringify({ items: [{ name: 'arroz integral', quantity: 2, unit: 'kg' }] }));
    },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /generativelanguage\.googleapis\.com/);
  assert.equal(res.source, 'gemini');
  assert.deepEqual(res.items, [{ name: 'Arroz integral', quantity: 2, unit: 'kg' }]);

  // 2. Gemini failure falls back to OpenRouter
  calls = [];
  res = await resolveAlexaShoppingItems('2 kg de arroz', {
    openRouterApiKey: 'or-key',
    geminiApiKey: 'gem-key',
    fetchImpl: async url => {
      calls.push(url);
      if (url.includes('googleapis.com')) return new Response('err', { status: 400 });
      return reply([{ name: 'feijão preto', quantity: 1, unit: 'kg' }]);
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(res.source, 'openrouter');
  assert.deepEqual(res.items, [{ name: 'Feijão preto', quantity: 1, unit: 'kg' }]);

  // 3. Both AI providers fail -> local parser fallback
  res = await resolveAlexaShoppingItems('arroz e feijão', {
    openRouterApiKey: 'or-key',
    geminiApiKey: 'gem-key',
    fetchImpl: async () => new Response('err', { status: 503 }),
  });
  assert.equal(res.source, 'local');
  assert.equal(res.items.length, 2);

  // 4. Missing openRouterApiKey skips OpenRouter directly to local
  calls = [];
  res = await resolveAlexaShoppingItems('arroz e feijão', {
    openRouterApiKey: '',
    geminiApiKey: 'gem-key',
    fetchImpl: async url => {
      calls.push(url);
      return new Response('err', { status: 500 });
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(res.source, 'local');

  // 5. Global deadline skips OpenRouter when remaining < minFallbackMs
  let clock = 0;
  calls = [];
  res = await resolveAlexaShoppingItems('arroz e feijão', {
    openRouterApiKey: 'or-key',
    geminiApiKey: 'gem-key',
    totalTimeoutMs: 5500,
    minFallbackMs: 900,
    now: () => clock,
    fetchImpl: async url => {
      calls.push(url);
      clock = 4800; // only 700ms left (< 900ms)
      return new Response('err', { status: 500 });
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(res.source, 'local');
});
