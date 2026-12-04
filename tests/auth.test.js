import test from "node:test";
import assert from "node:assert/strict";
import {
  buildLoginUrl,
  clearOidcStateCookie,
  handleCallback,
  readOidcStateCookie,
  setOidcStateCookie,
} from "../src/auth.js";

test("OIDC callback state is bound to the initiating browser cookie", async () => {
  const previous = {
    APP_URL: process.env.APP_URL,
    OIDC_ISSUER: process.env.OIDC_ISSUER,
    OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID,
    OIDC_CLIENT_SECRET: process.env.OIDC_CLIENT_SECRET,
  };
  const originalFetch = globalThis.fetch;
  process.env.APP_URL = "https://mercado.example.test";
  process.env.OIDC_ISSUER = "https://auth.example.test/application/o/mercado/";
  process.env.OIDC_CLIENT_ID = "mercado-test";
  process.env.OIDC_CLIENT_SECRET = "test-client-secret";
  globalThis.fetch = async (url) => {
    if (String(url).includes(".well-known/openid-configuration")) {
      return {
        ok: true,
        json: async () => ({
          authorization_endpoint: "https://auth.example.test/authorize",
          token_endpoint: "https://auth.example.test/token",
          userinfo_endpoint: "https://auth.example.test/userinfo",
        }),
      };
    }
    if (String(url) === "https://auth.example.test/token") {
      return { ok: true, json: async () => ({ access_token: "test-access-token" }) };
    }
    if (String(url) === "https://auth.example.test/userinfo") {
      return { ok: true, json: async () => ({ sub: "user-1", name: "Test User" }) };
    }
    throw new Error("Unexpected test URL");
  };

  try {
    const login = await buildLoginUrl();
    const headers = new Map();
    const response = {
      getHeader: (name) => headers.get(name),
      setHeader: (name, value) => headers.set(name, value),
    };
    setOidcStateCookie(response, login.state, login.nonce);
    const setCookies = headers.get("Set-Cookie");
    assert.match(setCookies[0], /^mercado_oidc_[A-Za-z0-9_-]{32}=/);
    assert.match(setCookies[0], /HttpOnly/);
    assert.match(setCookies[0], /Secure/);
    assert.match(setCookies[0], /SameSite=Lax/);
    assert.match(setCookies[0], /Path=\/auth\/callback/);

    const cookieHeader = setCookies[0].split(";")[0];
    const req = { headers: { cookie: cookieHeader } };
    const nonce = readOidcStateCookie(req, login.state);
    assert.equal(nonce, login.nonce);
    await assert.rejects(
      handleCallback("test-code", login.state, "attacker-nonce"),
      /not bound to this browser/
    );

    const user = await handleCallback("test-code", login.state, nonce);
    assert.deepEqual(user, { sub: "user-1", name: "Test User", email: "" });
    clearOidcStateCookie(response, login.state);
    assert.equal(headers.get("Set-Cookie").length, 2);
    assert.match(headers.get("Set-Cookie")[1], /Max-Age=0/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
