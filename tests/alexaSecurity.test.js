import test from "node:test";
import assert from "node:assert/strict";
import { TimestampVerifier } from "ask-sdk-express-adapter";
import { verifyAlexaRequest } from "../src/alexaSecurity.js";

let requestCounter = 0;
const validEnvelope = (applicationId = "amzn1.ask.skill.test", requestId = `request-${++requestCounter}`) =>
  JSON.stringify({
    session: { application: { applicationId } },
    request: { type: "LaunchRequest", requestId, timestamp: new Date().toISOString() },
  });

const acceptingVerifiers = {
  signatureVerifier: { verify: async () => {} },
  timestampVerifier: { verify: async () => {} },
};

test("requires the configured Alexa Skill ID", async () => {
  await assert.rejects(
    verifyAlexaRequest(validEnvelope(), {}, { skillId: "" }),
    /ALEXA_SKILL_ID must be configured/
  );
});

test("rejects requests with an invalid signing-certificate URL", async () => {
  await assert.rejects(
    verifyAlexaRequest(validEnvelope(), {
      "signaturecertchainurl": "https://attacker.example/echo.api/cert.pem",
      "signature-256": "ZmFrZQ==",
    }, { skillId: "amzn1.ask.skill.test" }),
    /invalid host name/i
  );
});

test("rejects unsigned Alexa requests", async () => {
  await assert.rejects(
    verifyAlexaRequest(validEnvelope(), {}, { skillId: "amzn1.ask.skill.test" }),
    /Missing Certificate/i
  );
});

test("rejects Alexa requests with stale timestamps", async () => {
  const body = JSON.stringify({ request: { timestamp: "2000-01-01T00:00:00Z" } });
  await assert.rejects(new TimestampVerifier().verify(body), /timestamp/i);
});

test("rejects a correctly signed request for another Skill ID", async () => {
  await assert.rejects(
    verifyAlexaRequest(validEnvelope("amzn1.ask.skill.other"), {}, {
      skillId: "amzn1.ask.skill.test",
      ...acceptingVerifiers,
    }),
    /Invalid Alexa Skill ID/
  );
});

test("accepts a fresh request for the configured Skill ID after verification", async () => {
  const body = validEnvelope();
  const result = await verifyAlexaRequest(body, {}, {
    skillId: "amzn1.ask.skill.test",
    ...acceptingVerifiers,
  });
  assert.equal(result.request.type, "LaunchRequest");
});

test("rejects a duplicate request ID to prevent Alexa request replay", async () => {
  const body = validEnvelope("amzn1.ask.skill.test", "duplicate-request-id");
  await verifyAlexaRequest(body, {}, {
    skillId: "amzn1.ask.skill.test",
    ...acceptingVerifiers,
  });
  await assert.rejects(
    verifyAlexaRequest(body, {}, {
      skillId: "amzn1.ask.skill.test",
      ...acceptingVerifiers,
    }),
    /Duplicate Alexa request ID/
  );
});
