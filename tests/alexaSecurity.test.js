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
    { code: "ALEXA_SKILL_ID_MISSING", stage: "skill_id" }
  );
});

test("rejects requests with an invalid signing-certificate URL", async () => {
  await assert.rejects(
    verifyAlexaRequest(validEnvelope(), {
      "signaturecertchainurl": "https://attacker.example/echo.api/cert.pem",
      "signature-256": "ZmFrZQ==",
    }, { skillId: "amzn1.ask.skill.test" }),
    { code: "ALEXA_SIGNATURE_INVALID", stage: "signature" }
  );
});

test("rejects unsigned Alexa requests", async () => {
  await assert.rejects(
    verifyAlexaRequest(validEnvelope(), {}, { skillId: "amzn1.ask.skill.test" }),
    { code: "ALEXA_SIGNATURE_INVALID", stage: "signature" }
  );
});

test("rejects Alexa requests with stale timestamps", async () => {
  const body = JSON.stringify({ request: { timestamp: "2000-01-01T00:00:00Z" } });
  await assert.rejects(new TimestampVerifier().verify(body), /timestamp/i);
  await assert.rejects(verifyAlexaRequest(body, {}, {
    skillId: "amzn1.ask.skill.test",
    signatureVerifier: acceptingVerifiers.signatureVerifier,
  }), { code: "ALEXA_TIMESTAMP_INVALID", stage: "timestamp" });
});

test("rejects a correctly signed request for another Skill ID", async () => {
  await assert.rejects(
    verifyAlexaRequest(validEnvelope("amzn1.ask.skill.other"), {}, {
      skillId: "amzn1.ask.skill.test",
      ...acceptingVerifiers,
    }),
    { code: "ALEXA_SKILL_ID_INVALID", stage: "skill_id" }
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
    { code: "ALEXA_REPLAY_DETECTED", stage: "replay" }
  );
});

test("classifies malformed envelopes without exposing payloads", async () => {
  for (const body of ["", "secret-invalid-json", "null", "[]", "42",
    JSON.stringify({ session: { application: { applicationId: "amzn1.ask.skill.test" } } }),
    JSON.stringify({ session: { application: { applicationId: "amzn1.ask.skill.test" } }, request: { type: "LaunchRequest" } })]) {
    await assert.rejects(verifyAlexaRequest(body, {}, {
      skillId: "amzn1.ask.skill.test", ...acceptingVerifiers,
    }), { code: "ALEXA_ENVELOPE_INVALID", stage: "envelope" });
  }
});

test("verifier errors never expose or inspect the original failure", async () => {
  for (const stage of ["signature", "timestamp"]) {
    const secretError = { get message() { throw new Error("must not inspect message"); } };
    const options = {
      skillId: "amzn1.ask.skill.test", ...acceptingVerifiers,
      [`${stage}Verifier`]: { verify: async () => { throw secretError; } },
    };
    await assert.rejects(verifyAlexaRequest(validEnvelope(), {}, options), error => {
      assert.equal(error.code, `ALEXA_${stage.toUpperCase()}_INVALID`);
      assert.equal(error.stage, stage);
      assert.equal(error.cause, undefined);
      assert.equal(error.message, `Alexa ${stage} verification failed`);
      return true;
    });
  }
});

test("passes unchanged raw body and headers through signature then timestamp verification", async () => {
  const body = ` \n${validEnvelope()}\n `;
  const headers = { "signature-256": "test-placeholder" };
  const calls = [];
  await verifyAlexaRequest(body, headers, {
    skillId: "amzn1.ask.skill.test",
    signatureVerifier: { verify: async (raw, receivedHeaders) => {
      assert.equal(raw, body);
      assert.equal(receivedHeaders, headers);
      calls.push("signature");
    } },
    timestampVerifier: { verify: async raw => {
      assert.equal(raw, body);
      calls.push("timestamp");
    } },
  });
  assert.deepEqual(calls, ["signature", "timestamp"]);
});
