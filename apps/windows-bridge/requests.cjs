const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const prefix = "agent:main:bridge-";

function allowedSession(key) {
  return (
    typeof key === "string" &&
    key.startsWith(prefix) &&
    uuid.test(key.slice(prefix.length))
  );
}

function buildRequest(action, sessionKey, input, id) {
  if (!allowedSession(sessionKey)) {
    throw new Error("Invalid objective.");
  }
  switch (action) {
    case "history":
      return ["chat.history", { sessionKey, limit: 50 }];
    case "plan":
      return ["progressCard.get", { sessionKey }];
    case "subscribe":
      return ["sessions.messages.subscribe", { key: sessionKey }];
    case "send":
      if (
        typeof input !== "string" ||
        !input.trim() ||
        input.length > 32000 ||
        typeof id !== "string" ||
        !uuid.test(id)
      ) {
        throw new Error("Invalid message.");
      }
      return [
        "chat.send",
        { sessionKey, message: input, idempotencyKey: id, deliver: false },
      ];
    case "stop":
      if (typeof input !== "string" || !input.trim() || input.length > 256) {
        throw new Error("Invalid run.");
      }
      return ["chat.abort", { sessionKey, runId: input, userInitiated: true }];
    default:
      throw new Error("Unknown action.");
  }
}

module.exports = { buildRequest, allowedSession };
