import { parseShoppingItems } from './alexaParser.js';

const DEFAULT_MODEL = 'google/gemma-4-26b-a4b-it:free';
const DEFAULT_GEMINI_MODEL = 'gemma-3-27b-it';
const INSTRUCTION = 'Extract shopping items only. Return JSON {"items":[{"name":"product","quantity":1,"unit":"un"}]}. Units: un,kg,g,L,ml,pct,cx,lata,garrafa,dz,bandeja,pote. No other keys or prose.';

const CONTROLS = /[\p{Cc}\p{Cf}]/u;
const fail = code => Object.assign(new Error(code), { code });

function validateTextAndTimeout(text, timeoutMs) {
  if (typeof text !== 'string' || !text.trim() || text.length > 1000 || CONTROLS.test(text)
      || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) {
    throw fail('AI_INVALID_INPUT');
  }
}

async function postJsonBounded({ url, headers, body, fetchImpl, timeoutMs, parseContent }) {
  const controller = new AbortController();
  let reader;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      if (reader) void reader.cancel().catch(() => {});
      reject(fail('AI_UNAVAILABLE'));
    }, timeoutMs);
  });
  const operation = async () => {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers,
        body: JSON.stringify(body),
      });
      if (!response.ok || controller.signal.aborted) throw fail('AI_UNAVAILABLE');
    } catch {
      throw fail('AI_UNAVAILABLE');
    }
    try {
      reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let rawBody = '';
      let bytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) throw fail('AI_UNAVAILABLE');
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 32768) {
          void reader.cancel().catch(() => {});
          throw fail('AI_INVALID_RESPONSE');
        }
        rawBody += decoder.decode(value, { stream: true });
      }
      rawBody += decoder.decode();
      return parseContent(JSON.parse(rawBody));
    } catch {
      throw fail(controller.signal.aborted ? 'AI_UNAVAILABLE' : 'AI_INVALID_RESPONSE');
    }
  };
  try {
    return await Promise.race([operation(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function parseShoppingItemsWithAI(text, {
  apiKey = process.env.OPENROUTER_API_KEY,
  model = process.env.OPENROUTER_MODEL || DEFAULT_MODEL,
  fetchImpl = fetch,
  timeoutMs = 5000,
} = {}) {
  validateTextAndTimeout(text, timeoutMs);
  if (typeof apiKey !== 'string' || !apiKey.trim() || CONTROLS.test(apiKey)
      || typeof model !== 'string' || !/^[\w./-]+:free$/.test(model)) {
    throw fail('AI_NOT_CONFIGURED');
  }
  return postJsonBounded({
    url: 'https://openrouter.ai/api/v1/chat/completions',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: {
      model,
      messages: [{ role: 'system', content: INSTRUCTION }, { role: 'user', content: text }],
      response_format: { type: 'json_object' },
      provider: { max_price: { prompt: 0, completion: 0 }, allow_fallbacks: false },
    },
    fetchImpl,
    timeoutMs,
    parseContent: data => validateItems(JSON.parse(data.choices[0].message.content)),
  });
}

export async function parseShoppingItemsWithGemini(text, {
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
  fetchImpl = fetch,
  timeoutMs = 2800,
} = {}) {
  validateTextAndTimeout(text, timeoutMs);
  if (typeof apiKey !== 'string' || !apiKey.trim() || CONTROLS.test(apiKey)
      || typeof model !== 'string' || !/^(?:gemini|gemma)-[\w.-]+$/.test(model)) {
    throw fail('AI_NOT_CONFIGURED');
  }
  const isGemma = model.startsWith('gemma-');
  const body = isGemma
    ? { contents: [{ role: 'user', parts: [{ text: `${INSTRUCTION}\n\nRequest: ${text}` }] }] }
    : {
        systemInstruction: { parts: [{ text: INSTRUCTION }] },
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: { responseMimeType: 'application/json' },
      };
  return postJsonBounded({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
    body,
    fetchImpl,
    timeoutMs,
    parseContent: data => {
      let content = data.candidates[0].content.parts[0].text;
      if (typeof content !== 'string') throw fail('AI_INVALID_RESPONSE');
      if (isGemma) {
        const trimmed = content.trim();
        if (trimmed.startsWith('```') && trimmed.endsWith('```')) {
          const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
          if (match) content = match[1];
        }
      }
      return validateItems(JSON.parse(content));
    },
  });
}

function capitalizeItems(items) {
  return items.map(item => ({
    ...item,
    name: item.name.charAt(0).toUpperCase() + item.name.slice(1),
  }));
}

export async function resolveAlexaShoppingItems(rawText, {
  openRouterApiKey = process.env.OPENROUTER_API_KEY,
  openRouterModel = process.env.OPENROUTER_MODEL || DEFAULT_MODEL,
  geminiApiKey = process.env.GEMINI_API_KEY,
  geminiModel = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
  fetchImpl = fetch,
  totalTimeoutMs = 5500,
  providerTimeoutMs = 2800,
  minFallbackMs = 900,
  localParser = parseShoppingItems,
  now = () => performance.now(),
} = {}) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { items: [], source: 'local' };
  }
  const deadline = now() + totalTimeoutMs;

  const openRouterRemaining = deadline - now();
  if (typeof openRouterApiKey === 'string' && openRouterApiKey.trim() && openRouterRemaining >= minFallbackMs) {
    try {
      const items = await parseShoppingItemsWithAI(rawText, {
        apiKey: openRouterApiKey,
        model: openRouterModel,
        fetchImpl,
        timeoutMs: Math.min(providerTimeoutMs, openRouterRemaining),
      });
      return { items: capitalizeItems(items), source: 'openrouter' };
    } catch {
      // Fall through to secondary provider or local parser.
    }
  }

  const geminiRemaining = deadline - now();
  if (typeof geminiApiKey === 'string' && geminiApiKey.trim() && geminiRemaining >= minFallbackMs) {
    try {
      const items = await parseShoppingItemsWithGemini(rawText, {
        apiKey: geminiApiKey,
        model: geminiModel,
        fetchImpl,
        timeoutMs: Math.min(providerTimeoutMs, geminiRemaining),
      });
      return { items: capitalizeItems(items), source: 'gemini' };
    } catch {
      // Fall through to local parser.
    }
  }

  return { items: localParser(rawText), source: 'local' };
}

const UNITS = new Set(['un', 'kg', 'g', 'L', 'ml', 'pct', 'cx', 'lata', 'garrafa', 'dz', 'bandeja', 'pote']);
const exactKeys = (value, keys) => value !== null && typeof value === 'object'
  && !Array.isArray(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));

function validateItems(data) {
  if (!exactKeys(data, ['items']) || !Array.isArray(data.items)
      || data.items.length < 1 || data.items.length > 30) throw fail('AI_INVALID_RESPONSE');
  const seen = new Set();
  return data.items.map(item => {
    if (!exactKeys(item, ['name', 'quantity', 'unit']) || typeof item.name !== 'string'
        || CONTROLS.test(item.name) || !item.name.trim() || item.name.trim().length > 120
        || !Number.isFinite(item.quantity) || item.quantity <= 0 || item.quantity > 10000
        || !UNITS.has(item.unit)) throw fail('AI_INVALID_RESPONSE');
    const name = item.name.trim();
    const normalized = name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ');
    if (seen.has(normalized)) throw fail('AI_INVALID_RESPONSE');
    seen.add(normalized);
    return { name, quantity: item.quantity, unit: item.unit };
  });
}
