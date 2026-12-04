import crypto from "node:crypto";

const COOKIE_NAME = "mercado_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const pendingAuth = new Map(); // state -> { verifier, createdAt }
const OIDC_STATE_TTL_SECONDS = 10 * 60;
const MAX_PENDING_AUTH = 100;

function appendSetCookie(res, value) {
  const current = res.getHeader("Set-Cookie");
  const existing = current ? (Array.isArray(current) ? current : [current]) : [];
  res.setHeader("Set-Cookie", [...existing, value]);
}

function getOidcStateCookieName(state) {
  return typeof state === "string" && /^[A-Za-z0-9_-]{32}$/.test(state)
    ? `mercado_oidc_${state}`
    : null;
}

function getSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET must be at least 16 characters");
  }
  return secret;
}

function sign(payloadB64) {
  return crypto.createHmac("sha256", getSecret()).update(payloadB64).digest("base64url");
}

export function createSessionCookie(user) {
  const payload = {
    sub: user.sub,
    name: user.name,
    email: user.email || "",
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = sign(payloadB64);
  return `${payloadB64}.${sig}`;
}

export function readSessionFromRequest(req) {
  if (process.env.LOCAL_DEV_USER) {
    return { sub: "dev", name: process.env.LOCAL_DEV_USER, email: "dev@local" };
  }
  const cookieHeader = req.headers.cookie || "";
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`));
  if (!match) return null;
  const [payloadB64, sig] = match[1].split(".");
  if (!payloadB64 || !sig) return null;
  const expected = sign(payloadB64);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function setSessionCookie(res, token) {
  const secure = (process.env.APP_URL || "").startsWith("https://");
  const attrs = [
    `${COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) attrs.push("Secure");
  appendSetCookie(res, attrs.join("; "));
}

export function clearSessionCookie(res) {
  appendSetCookie(res, `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export function setOidcStateCookie(res, state, nonce) {
  const name = getOidcStateCookieName(state);
  if (!name) throw new Error("Invalid OIDC state");
  const attrs = [
    `${name}=${nonce}`,
    "Path=/auth/callback",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${OIDC_STATE_TTL_SECONDS}`,
  ];
  if ((process.env.APP_URL || "").startsWith("https://")) attrs.push("Secure");
  appendSetCookie(res, attrs.join("; "));
}

export function readOidcStateCookie(req, state) {
  const name = getOidcStateCookieName(state);
  if (!name) return null;
  const match = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? match[1] : null;
}

export function clearOidcStateCookie(res, state) {
  const name = getOidcStateCookieName(state);
  if (name) appendSetCookie(res, `${name}=; Path=/auth/callback; HttpOnly; SameSite=Lax; Max-Age=0`);
}

let cachedDiscovery = null;
async function getOidcDiscovery() {
  if (cachedDiscovery) return cachedDiscovery;
  const issuer = (process.env.OIDC_ISSUER || "").replace(/\/+$/, "");
  if (!issuer) throw new Error("OIDC_ISSUER not configured");
  const res = await fetch(`${issuer}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OIDC discovery failed: HTTP ${res.status}`);
  cachedDiscovery = await res.json();
  return cachedDiscovery;
}

export async function buildLoginUrl() {
  const disc = await getOidcDiscovery();
  const state = crypto.randomBytes(24).toString("base64url");
  const nonce = crypto.randomBytes(32).toString("base64url");
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");

  // Prune old pending states (>10 min)
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [k, v] of pendingAuth) {
    if (v.createdAt < cutoff) pendingAuth.delete(k);
  }
  pendingAuth.set(state, { verifier, nonce, createdAt: Date.now() });
  while (pendingAuth.size > MAX_PENDING_AUTH) {
    pendingAuth.delete(pendingAuth.keys().next().value);
  }

  const redirectUri = `${process.env.APP_URL.replace(/\/+$/, "")}/auth/callback`;
  const params = new URLSearchParams({
    client_id: process.env.OIDC_CLIENT_ID,
    response_type: "code",
    scope: "openid profile email",
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return { url: `${disc.authorization_endpoint}?${params.toString()}`, state, nonce };
}

export async function handleCallback(code, state, nonce) {
  const entry = pendingAuth.get(state);
  if (!entry || entry.createdAt < Date.now() - OIDC_STATE_TTL_SECONDS * 1000) {
    pendingAuth.delete(state);
    throw new Error("Invalid or expired OIDC state");
  }
  if (typeof nonce !== "string" || nonce.length !== entry.nonce.length ||
      !crypto.timingSafeEqual(Buffer.from(nonce), Buffer.from(entry.nonce))) {
    throw new Error("OIDC state is not bound to this browser");
  }
  pendingAuth.delete(state);

  const disc = await getOidcDiscovery();
  const redirectUri = `${process.env.APP_URL.replace(/\/+$/, "")}/auth/callback`;

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: process.env.OIDC_CLIENT_ID,
    client_secret: process.env.OIDC_CLIENT_SECRET,
    code_verifier: entry.verifier,
  });

  const tokenRes = await fetch(disc.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!tokenRes.ok) {
    throw new Error(`OIDC token exchange failed: HTTP ${tokenRes.status}`);
  }
  const tokens = await tokenRes.json();
  const userRes = await fetch(disc.userinfo_endpoint, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!userRes.ok) {
    throw new Error(`OIDC userinfo failed: HTTP ${userRes.status}`);
  }
  const info = await userRes.json();
  return {
    sub: info.sub,
    name: info.given_name || info.name || info.preferred_username || "Usuário",
    email: info.email || "",
  };
}

export function requireAuth(req, res, next) {
  // Allow Bearer API token for Hermes / automation
  const apiToken = process.env.MERCADO_API_TOKEN;
  const authHeader = req.headers.authorization || "";
  if (apiToken && authHeader.startsWith("Bearer ")) {
    const provided = authHeader.slice(7);
    if (
      provided.length === apiToken.length &&
      crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(apiToken))
    ) {
      req.user = { sub: "api", name: req.headers["x-actor-name"] || "Hermes", email: "" };
      return next();
    }
  }

  const session = readSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: "Authentication required" });
  }
  req.user = session;
  return next();
}
