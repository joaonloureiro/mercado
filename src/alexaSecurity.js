import {
  SkillRequestSignatureVerifier,
  TimestampVerifier,
} from "ask-sdk-express-adapter";

const signatureVerifier = new SkillRequestSignatureVerifier();
const timestampVerifier = new TimestampVerifier();
const verifiedRequestIds = new Map();
const REQUEST_ID_TTL_MS = 150_000;
const MAX_CACHED_REQUEST_IDS = 10_000;

function securityError(message, stage, code) {
  return Object.assign(new Error(message), { stage, code });
}

export async function verifyAlexaRequest(
  rawBody,
  headers,
  {
    skillId = process.env.ALEXA_SKILL_ID,
    signatureVerifier: signature = signatureVerifier,
    timestampVerifier: timestamp = timestampVerifier,
  } = {}
) {
  if (!skillId) {
    throw securityError("ALEXA_SKILL_ID must be configured", "skill_id", "ALEXA_SKILL_ID_MISSING");
  }
  if (typeof rawBody !== "string" || rawBody.length === 0) {
    throw securityError("Missing raw Alexa request body", "envelope", "ALEXA_ENVELOPE_INVALID");
  }

  try {
    await signature.verify(rawBody, headers);
  } catch {
    throw securityError("Alexa signature verification failed", "signature", "ALEXA_SIGNATURE_INVALID");
  }
  try {
    await timestamp.verify(rawBody);
  } catch {
    throw securityError("Alexa timestamp verification failed", "timestamp", "ALEXA_TIMESTAMP_INVALID");
  }

  let envelope;
  try {
    envelope = JSON.parse(rawBody);
  } catch {
    throw securityError("Invalid Alexa request JSON", "envelope", "ALEXA_ENVELOPE_INVALID");
  }

  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
      typeof envelope.request?.type !== "string" || !envelope.request.type) {
    throw securityError("Invalid Alexa request envelope", "envelope", "ALEXA_ENVELOPE_INVALID");
  }

  const incomingSkillId =
    envelope.session?.application?.applicationId ||
    envelope.context?.System?.application?.applicationId;
  if (incomingSkillId !== skillId) {
    throw securityError("Invalid Alexa Skill ID", "skill_id", "ALEXA_SKILL_ID_INVALID");
  }

  const requestId = envelope.request.requestId;
  if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 256) {
    throw securityError("Invalid Alexa request ID", "envelope", "ALEXA_ENVELOPE_INVALID");
  }
  const now = Date.now();
  while (verifiedRequestIds.size > 0) {
    const [oldestKey, expiresAt] = verifiedRequestIds.entries().next().value;
    if (expiresAt > now) break;
    verifiedRequestIds.delete(oldestKey);
  }
  const cacheKey = `${skillId}:${requestId}`;
  if (verifiedRequestIds.has(cacheKey)) {
    throw securityError("Duplicate Alexa request ID", "replay", "ALEXA_REPLAY_DETECTED");
  }
  verifiedRequestIds.set(cacheKey, now + REQUEST_ID_TTL_MS);
  while (verifiedRequestIds.size > MAX_CACHED_REQUEST_IDS) {
    verifiedRequestIds.delete(verifiedRequestIds.keys().next().value);
  }

  return envelope;
}
