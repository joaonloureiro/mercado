const EVENTS = new Set([
  "request_received", "request_completed", "request_rejected", "handler_failed",
  "request_verified", "response_sent",
  "received", "completed", "rejected", "verified",
]);
const STAGES = new Set(["transport", "request", "signature", "timestamp", "envelope", "skill_id", "replay", "handler", "parser", "response"]);
const CODES = new Set([
  "ALEXA_SIGNATURE_INVALID", "ALEXA_TIMESTAMP_INVALID", "ALEXA_ENVELOPE_INVALID",
  "ALEXA_SKILL_ID_MISSING", "ALEXA_SKILL_ID_INVALID", "ALEXA_REPLAY_DETECTED",
  "ALEXA_HANDLER_FAILED", "ALEXA_INTERNAL_ERROR", "ALEXA_JSON_INVALID",
  "ALEXA_BODY_TOO_LARGE", "PARSER_OPENROUTER_OK", "PARSER_GEMINI_OK", "PARSER_LOCAL_FALLBACK",
]);
const REQUEST_TYPES = new Set(["LaunchRequest", "IntentRequest", "SessionEndedRequest"]);

// Never spread caller data: even diagnostic labels may contain untrusted input.
export function logAlexaDiagnostic({ event, stage, code, elapsedMs, status, requestType }, logger = console.info) {
  if (process.env.ALEXA_DIAGNOSTICS !== "true") return;
  if (!EVENTS.has(event)) return;
  const diagnostic = { event };
  if (STAGES.has(stage)) diagnostic.stage = stage;
  if (CODES.has(code)) diagnostic.code = code;
  if (typeof elapsedMs === "number" && Number.isFinite(elapsedMs) && elapsedMs >= 0) {
    diagnostic.elapsedMs = elapsedMs;
  }
  if (Number.isInteger(status) && status >= 100 && status <= 599) diagnostic.status = status;
  if (REQUEST_TYPES.has(requestType)) diagnostic.requestType = requestType;
  logger(JSON.stringify(diagnostic));
}
