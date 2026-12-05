export function alexaResponse(speech, shouldEndSession = true) {
  return {
    version: "1.0",
    response: {
      outputSpeech: { type: "PlainText", text: speech },
      shouldEndSession,
      ...(!shouldEndSession ? { reprompt: { outputSpeech: { type: "PlainText", text: speech } } } : {}),
    },
  };
}

export function unrecognizedAlexaResponse() {
  return alexaResponse("Não entendi esse pedido e não adicionei nenhum item. Diga, por exemplo: adicionar farinha e leite. Ou pergunte o que tem na lista.", false);
}
