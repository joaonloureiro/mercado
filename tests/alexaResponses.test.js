import test from "node:test";
import assert from "node:assert/strict";
import { alexaResponse, unrecognizedAlexaResponse } from "../src/alexaResponses.js";

test("unrecognized requests explain no item was added and keep the conversation open", () => {
  const result = unrecognizedAlexaResponse();
  assert.match(result.response.outputSpeech.text, /não adicionei/i);
  assert.match(result.response.outputSpeech.text, /adicionar/i);
  assert.equal(result.response.shouldEndSession, false);
  assert.ok(result.response.reprompt.outputSpeech.text);
});

test("open responses include a reprompt but final responses do not", () => {
  assert.equal(alexaResponse("Pode dizer os itens", false).response.reprompt.outputSpeech.text, "Pode dizer os itens");
  assert.equal(alexaResponse("Adicionado", true).response.reprompt, undefined);
});
