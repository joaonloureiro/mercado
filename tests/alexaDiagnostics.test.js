import test from "node:test";
import assert from "node:assert/strict";
import * as diagnostics from "../src/alexaDiagnostics.js";

test("supports request lifecycle events without arbitrary event labels", () => {
  const previous = process.env.ALEXA_DIAGNOSTICS;
  process.env.ALEXA_DIAGNOSTICS = "true";
  try {
    const events = ["request_received", "request_completed", "request_rejected", "request_verified", "response_sent", "handler_failed"];
    const lines = [];
    for (const event of events) diagnostics.logAlexaDiagnostic({ event }, line => lines.push(JSON.parse(line).event));
    assert.deepEqual(lines, events);
  } finally {
    if (previous === undefined) delete process.env.ALEXA_DIAGNOSTICS;
    else process.env.ALEXA_DIAGNOSTICS = previous;
  }
});

test("logs only allowlisted fields and rejects secret-bearing label values", () => {
  const previous = process.env.ALEXA_DIAGNOSTICS;
  process.env.ALEXA_DIAGNOSTICS = "true";
  const lines = [];
  const logger = line => lines.push(JSON.parse(line));
  try {
    diagnostics.logAlexaDiagnostic({
      event: "rejected", stage: "signature", code: "ALEXA_SIGNATURE_INVALID",
      elapsedMs: 12.5, status: 400, requestType: "LaunchRequest",
      body: "SECRET", headers: { token: "SECRET" }, message: "SECRET",
      requestId: "SECRET", skillId: "SECRET", certificateUrl: "https://SECRET",
    }, logger);
    assert.deepEqual(lines.shift(), {
      event: "rejected", stage: "signature", code: "ALEXA_SIGNATURE_INVALID",
      elapsedMs: 12.5, status: 400, requestType: "LaunchRequest",
    });
    diagnostics.logAlexaDiagnostic({
      event: "received", stage: "SECRET", code: "ALEXA_SECRET",
      requestType: "IntentRequest\nSECRET", elapsedMs: "SECRET", status: "SECRET",
    }, logger);
    assert.deepEqual(lines.shift(), { event: "received" });
    for (const event of ["SECRET", null, {}, "received\nSECRET"]) {
      diagnostics.logAlexaDiagnostic({ event, stage: "signature" }, logger);
    }
    assert.deepEqual(lines, []);
    for (const value of [NaN, Infinity, -1, {}, "200", null]) {
      diagnostics.logAlexaDiagnostic({ event: "completed", elapsedMs: value, status: value }, logger);
    }
    assert.ok(lines.every(line => Object.keys(line).length === 1));
  } finally {
    if (previous === undefined) delete process.env.ALEXA_DIAGNOSTICS;
    else process.env.ALEXA_DIAGNOSTICS = previous;
  }
});

test("diagnostics are disabled by default and opt in dynamically with exact true", () => {
  const previous = process.env.ALEXA_DIAGNOSTICS;
  const lines = [];
  try {
    assert.equal(typeof diagnostics.logAlexaDiagnostic, "function");
    for (const value of [undefined, "false", "TRUE", "1", "true", "false"]) {
      if (value === undefined) delete process.env.ALEXA_DIAGNOSTICS;
      else process.env.ALEXA_DIAGNOSTICS = value;
      diagnostics.logAlexaDiagnostic({ event: "received" }, line => lines.push(line));
    }
    assert.deepEqual(lines.map(JSON.parse), [{ event: "received" }]);
  } finally {
    if (previous === undefined) delete process.env.ALEXA_DIAGNOSTICS;
    else process.env.ALEXA_DIAGNOSTICS = previous;
  }
});
