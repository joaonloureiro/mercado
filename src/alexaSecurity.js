import {
  SkillRequestSignatureVerifier,
  TimestampVerifier,
} from "ask-sdk-express-adapter";

const signatureVerifier = new SkillRequestSignatureVerifier();
const timestampVerifier = new TimestampVerifier();
const verifiedRequestIds = new Map();
const REQUEST_ID_TTL_MS = 150_000;
const MAX_CACHED_REQUEST_IDS = 10_000;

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
    throw new Error("ALEXA_SKILL_ID must be configured");
  }
  if (typeof rawBody !== "string" || rawBody.length === 0) {
    throw new Error("Missing raw Alexa request body");
  }

  await signature.verify(rawBody, headers);
  await timestamp.verify(rawBody);

  let envelope;
  try {
    envelope = JSON.parse(rawBody);
  } catch {
    throw new Error("Invalid Alexa request JSON");
  }

  const incomingSkillId =
    envelope.session?.application?.applicationId ||
    envelope.context?.System?.application?.applicationId;
  if (incomingSkillId !== skillId) {
    throw new Error("Invalid Alexa Skill ID");
  }
  if (!envelope.request?.type) {
    throw new Error("Invalid Alexa request envelope");
  }

  const requestId = envelope.request.requestId;
  if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 256) {
    throw new Error("Invalid Alexa request ID");
  }
  const now = Date.now();
  while (verifiedRequestIds.size > 0) {
    const [oldestKey, expiresAt] = verifiedRequestIds.entries().next().value;
    if (expiresAt > now) break;
    verifiedRequestIds.delete(oldestKey);
  }
  const cacheKey = `${skillId}:${requestId}`;
  if (verifiedRequestIds.has(cacheKey)) {
    throw new Error("Duplicate Alexa request ID");
  }
  verifiedRequestIds.set(cacheKey, now + REQUEST_ID_TTL_MS);
  while (verifiedRequestIds.size > MAX_CACHED_REQUEST_IDS) {
    verifiedRequestIds.delete(verifiedRequestIds.keys().next().value);
  }

  return envelope;
}
