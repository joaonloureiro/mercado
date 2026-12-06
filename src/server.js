import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  getListState,
  addItems,
  addCartItem,
  updateItem,
  deleteItem,
  deleteItemsBatch,
  postponeItemsBatch,
  clearCart,
  resetList,
  finishTrip,
  getRecentTrips,
  deleteTrip,
  clearTrips,
  setListBudget,
  getShoppingSuggestions,
} from "./db.js";
import { parseShoppingItems } from "./alexaParser.js";
import { resolveAlexaShoppingItems } from "./aiShoppingParser.js";
import { verifyAlexaRequest } from "./alexaSecurity.js";
import { logAlexaDiagnostic } from "./alexaDiagnostics.js";
import { alexaResponse, unrecognizedAlexaResponse } from "./alexaResponses.js";
import {
  buildLoginUrl,
  handleCallback,
  createSessionCookie,
  setSessionCookie,
  clearSessionCookie,
  setOidcStateCookie,
  readOidcStateCookie,
  clearOidcStateCookie,
  readSessionFromRequest,
  requireAuth,
} from "./auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set("trust proxy", true);
app.use("/api/alexa", (req, res, next) => {
  const started = performance.now();
  logAlexaDiagnostic({ event: "request_received", stage: "transport" });
  res.on("finish", () => logAlexaDiagnostic({
    event: "response_sent", stage: "transport", status: res.statusCode,
    elapsedMs: performance.now() - started,
  }));
  next();
});
app.use(express.json({
  limit: "256kb",
  verify: (req, _res, buffer) => {
    if (req.path === "/api/alexa") req.rawBody = buffer.toString("utf8");
  },
}));
app.use((error, req, res, next) => {
  if (req.path !== "/api/alexa") return next(error);
  const tooLarge = error.type === "entity.too.large";
  const status = tooLarge ? 413 : 400;
  logAlexaDiagnostic({ event: "request_rejected", stage: "envelope",
    code: tooLarge ? "ALEXA_BODY_TOO_LARGE" : "ALEXA_JSON_INVALID", status });
  res.status(status).json({ error: "Invalid Alexa request" });
});

// Live SSE subscribers
const clients = new Set();

function broadcast(activity) {
  const state = getListState(1);
  const payload = JSON.stringify({
    state,
    activity: activity ? { ...activity, at: new Date().toISOString() } : null,
  });
  for (const res of clients) {
    res.write(`event: update\ndata: ${payload}\n\n`);
  }
}

// Health check (unauthenticated)
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

// OIDC routes
app.get("/auth/login", async (_req, res) => {
  try {
    if (process.env.LOCAL_DEV_USER) return res.redirect("/");
    const { url, state, nonce } = await buildLoginUrl();
    setOidcStateCookie(res, state, nonce);
    res.redirect(url);
  } catch (err) {
    console.error("OIDC login error:", err);
    res.status(500).send("Erro ao iniciar login no Authentik.");
  }
});

app.get("/auth/callback", async (req, res) => {
  try {
    const { code, state } = req.query;
    if (!code || !state) return res.status(400).send("Parâmetros inválidos.");
    const stateValue = String(state);
    const nonce = readOidcStateCookie(req, stateValue);
    const user = await handleCallback(String(code), stateValue, nonce);
    clearOidcStateCookie(res, stateValue);
    const token = createSessionCookie(user);
    setSessionCookie(res, token);
    res.redirect("/");
  } catch (err) {
    clearOidcStateCookie(res, String(req.query.state || ""));
    console.error("OIDC callback error:", err);
    res.status(401).send("Falha na autenticação. Tente novamente.");
  }
});

app.post("/auth/logout", (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", (req, res) => {
  const user = readSessionFromRequest(req);
  if (!user) return res.status(401).json({ authenticated: false });
  res.json({ authenticated: true, user });
});

// SSE live feed
app.get("/api/events", requireAuth, (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const initial = JSON.stringify({ state: getListState(1), activity: null });
  res.write(`event: update\ndata: ${initial}\n\n`);

  clients.add(res);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    clients.delete(res);
  });
});

// REST API
app.get("/api/state", requireAuth, (_req, res) => {
  res.json(getListState(1));
});

app.patch("/api/budget", requireAuth, (req, res) => {
  try {
    setListBudget(1, req.body?.budget);
  } catch {
    return res.status(400).json({ error: "Informe um orçamento válido ou deixe em branco para remover." });
  }
  broadcast({ actor: req.user.name, type: "budget", message: `${req.user.name} atualizou o orçamento` });
  res.json(getListState(1));
});

app.get("/api/suggestions", requireAuth, (_req, res) => {
  res.json(getShoppingSuggestions(1));
});

app.post("/api/items", requireAuth, (req, res) => {
  const { text, items } = req.body || {};
  let parsed = [];
  if (Array.isArray(items) && items.length > 0) {
    parsed = items;
  } else if (typeof text === "string" && text.trim()) {
    parsed = parseShoppingItems(text);
  }
  if (parsed.length === 0) {
    return res.status(400).json({ error: "Nenhum item válido informado." });
  }
  const added = addItems(1, parsed, req.user.name);
  const names = added.map((i) => i.name).join(", ");
  broadcast({
    actor: req.user.name,
    type: "add",
    message: `${req.user.name} adicionou: ${names}`,
  });
  res.status(201).json({ added, state: getListState(1) });
});

app.post("/api/cart/items", requireAuth, (req, res) => {
  let item;
  try {
    item = addCartItem(1, req.body || {}, req.user.name);
  } catch {
    return res.status(400).json({ error: "Informe um item, quantidade e preço válidos." });
  }
  const priceText = typeof item.unit_price === "number"
    ? ` — R$ ${(item.unit_price * item.quantity).toFixed(2).replace(".", ",")}`
    : "";
  broadcast({ actor: req.user.name, type: "add", message: `${req.user.name} adicionou ${item.name} direto ao carrinho${priceText}` });
  res.status(201).json({ item, state: getListState(1) });
});

app.patch("/api/items/:id", requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const updated = updateItem(id, req.body || {}, req.user.name);
  if (!updated) return res.status(404).json({ error: "Item não encontrado." });

  let message = `${req.user.name} atualizou ${updated.name}`;
  if (req.body.postponed === true) {
    message = `${req.user.name} deixou ${updated.name} para a próxima compra`;
  } else if (req.body.postponed === false) {
    message = `${req.user.name} voltou ${updated.name} para a lista`;
  } else if (req.body.checked === true) {
    const priceStr =
      typeof updated.unit_price === "number"
        ? ` — R$ ${(updated.unit_price * updated.quantity).toFixed(2).replace(".", ",")}`
        : "";
    message = `${req.user.name} pegou ${updated.name}${priceStr}`;
  } else if (req.body.checked === false) {
    message = `${req.user.name} devolveu ${updated.name} para pendentes`;
  }

  broadcast({ actor: req.user.name, type: "update", message });
  res.json({ item: updated, state: getListState(1) });
});

app.delete("/api/items/:id", requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const removed = deleteItem(id);
  if (!removed) return res.status(404).json({ error: "Item não encontrado." });
  broadcast({
    actor: req.user.name,
    type: "delete",
    message: `${req.user.name} removeu ${removed.name}`,
  });
  res.json({ ok: true, state: getListState(1) });
});

app.post("/api/items/batch-delete", requireAuth, (req, res) => {
  try {
    const deleted = deleteItemsBatch(1, req.body?.ids);
    broadcast({
      actor: req.user.name,
      type: "delete",
      message: `${req.user.name} removeu ${deleted} item(ns)`,
    });
    res.json({ deleted, state: getListState(1) });
  } catch {
    res.status(400).json({ error: "Lista de itens inválida." });
  }
});

app.post("/api/items/batch-postpone", requireAuth, (req, res) => {
  try {
    const postponed = req.body?.postponed !== undefined ? Boolean(req.body.postponed) : true;
    const updated = postponeItemsBatch(1, req.body?.ids, postponed);
    broadcast({
      actor: req.user.name,
      type: "update",
      message: postponed
        ? `${req.user.name} adiou ${updated} item(ns) para a próxima compra`
        : `${req.user.name} voltou ${updated} item(ns) para a lista`,
    });
    res.json({ updated, state: getListState(1) });
  } catch {
    res.status(400).json({ error: "Lista de itens inválida." });
  }
});

app.post("/api/cart/clear", requireAuth, (req, res) => {
  const deleted = clearCart(1);
  broadcast({
    actor: req.user.name,
    type: "delete",
    message: `${req.user.name} limpou o carrinho`,
  });
  res.json({ deleted, state: getListState(1) });
});

app.post("/api/list/reset", requireAuth, (req, res) => {
  const deleted = resetList(1);
  broadcast({
    actor: req.user.name,
    type: "delete",
    message: `${req.user.name} reiniciou a lista`,
  });
  res.json({ deleted, state: getListState(1) });
});

app.post("/api/trips/finish", requireAuth, (req, res) => {
  const trip = finishTrip(1, req.user.name);
  if (!trip) return res.status(400).json({ error: "Nenhum item no carrinho para finalizar." });
  broadcast({
    actor: req.user.name,
    type: "finish",
    message: `${req.user.name} finalizou a compra (R$ ${trip.total.toFixed(2).replace(".", ",")})`,
  });
  res.json({ trip, state: getListState(1) });
});

app.get("/api/trips", requireAuth, (_req, res) => {
  res.json({ trips: getRecentTrips(1) });
});

app.delete("/api/trips/:id", requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Compra inválida." });
  }
  const removed = deleteTrip(1, id);
  if (!removed) return res.status(404).json({ error: "Compra não encontrada." });
  broadcast({
    actor: req.user.name,
    type: "history",
    message: `${req.user.name} removeu uma compra do histórico`,
  });
  res.json({ ok: true });
});

app.delete("/api/trips", requireAuth, (req, res) => {
  const deleted = clearTrips(1);
  broadcast({
    actor: req.user.name,
    type: "history",
    message: `${req.user.name} limpou o histórico de compras`,
  });
  res.json({ deleted });
});

// Alexa Custom Skill endpoint (supports multi-item PT-BR utterances)
app.post("/api/alexa", async (req, res) => {
  let envelope;
  try {
    envelope = await verifyAlexaRequest(req.rawBody, req.headers);
  } catch (error) {
    logAlexaDiagnostic({ event: "request_rejected", stage: error.stage, code: error.code,
      status: process.env.ALEXA_SKILL_ID ? 400 : 503 });
    console.warn("Rejected Alexa request: signature, timestamp, or Skill ID validation failed");
    return res.status(process.env.ALEXA_SKILL_ID ? 400 : 503).json({
      error: process.env.ALEXA_SKILL_ID ? "Invalid Alexa request" : "Alexa endpoint is not configured",
    });
  }

  const request = envelope.request;
  logAlexaDiagnostic({ event: "request_verified", stage: "handler", requestType: request.type });

  try {

  if (request.type === "LaunchRequest") {
    return res.json(
      alexaResponse("Despensa aberta. Diga, por exemplo: acabou leite e café, ou anota arroz e feijão.", false)
    );
  }

  if (request.type === "IntentRequest") {
    const intent = request.intent?.name;

    if (intent === "AddItemsIntent") {
      const raw = request.intent?.slots?.items?.value || "";
      const parseStarted = performance.now();
      const { items: parsed, source } = await resolveAlexaShoppingItems(raw);
      const parserCode = source === "openrouter"
        ? "PARSER_OPENROUTER_OK"
        : source === "gemini"
          ? "PARSER_GEMINI_OK"
          : "PARSER_LOCAL_FALLBACK";
      logAlexaDiagnostic({
        event: "request_completed",
        stage: "parser",
        code: parserCode,
        elapsedMs: performance.now() - parseStarted,
      });
      if (parsed.length === 0) {
        return res.json(
          alexaResponse("Não entendi os itens. Diga, por exemplo: acabou arroz, feijão e café.", false)
        );
      }
      const added = addItems(1, parsed, "Alexa");
      const names = added.map((i) => i.name);
      const formatted =
        names.length === 1
          ? names[0]
          : `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`;
      broadcast({
        actor: "Alexa",
        type: "add",
        message: `Alexa adicionou: ${formatted}`,
      });
      const speech =
        names.length === 1
          ? `Adicionei ${formatted} na lista de mercado.`
          : `Adicionei ${names.length} itens na lista: ${formatted}.`;
      return res.json(alexaResponse(speech, true));
    }

    if (intent === "ListItemsIntent") {
      const { items } = getListState(1);
      const pending = items.filter((i) => !i.checked).map((i) => i.name);
      if (pending.length === 0) {
        return res.json(alexaResponse("Sua lista de mercado está vazia.", true));
      }
      const preview = pending.slice(0, 8).join(", ");
      const extra = pending.length > 8 ? ` e mais ${pending.length - 8} itens` : "";
      return res.json(alexaResponse(`Você tem ${pending.length} itens na lista: ${preview}${extra}.`, true));
    }

    if (intent === "AMAZON.HelpIntent") {
      return res.json(
        alexaResponse("Você pode dizer: acabou leite e café, anota arroz e feijão, ou perguntar o que tá faltando.", false)
      );
    }

    if (intent === "AMAZON.StopIntent" || intent === "AMAZON.CancelIntent") {
      return res.json(alexaResponse("Até logo!", true));
    }
  }

  if (request.type === "SessionEndedRequest") return res.json({});
  return res.json(unrecognizedAlexaResponse());
  } catch {
    logAlexaDiagnostic({ event: "handler_failed", stage: "handler", code: "ALEXA_HANDLER_FAILED", status: 500 });
    return res.status(500).json({ error: "Alexa request failed" });
  }
});

// Serve static PWA
app.use(express.static(path.join(__dirname, "..", "public")));

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`Mercado running on :${server.address().port}`);
});
