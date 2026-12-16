const test = require("node:test");
const assert = require("node:assert/strict");
const { buildRequest, allowedSession } = require("./requests.cjs");
const id = require("node:crypto").randomUUID();
const session = "agent:main:bridge-" + id;
test("writes are limited to the desktop's own session namespace", () => {
  assert.ok(allowedSession(session));
  for (const other of [
    "agent:main:main",
    "agent:test:bridge-" + id,
    session + ":extra",
    null,
  ]) {
    assert.throws(() => buildRequest("send", other, "Hello", id));
  }
  assert.throws(() => buildRequest("config.set", session, {}));
  assert.throws(() => buildRequest("send", session, "", id));
  assert.throws(() => buildRequest("stop", session, ""));
  assert.deepEqual(buildRequest("send", session, "Run tests", id), [
    "chat.send",
    {
      sessionKey: session,
      message: "Run tests",
      idempotencyKey: id,
      deliver: false,
    },
  ]);
  assert.deepEqual(buildRequest("stop", session, id), [
    "chat.abort",
    { sessionKey: session, runId: id, userInitiated: true },
  ]);
});
test("checking progress never triggers a model refresh", () => {
  assert.deepEqual(buildRequest("plan", session), [
    "progressCard.get",
    { sessionKey: session },
  ]);
  assert.deepEqual(buildRequest("history", session), [
    "chat.history",
    { sessionKey: session, limit: 50 },
  ]);
  assert.deepEqual(buildRequest("subscribe", session), [
    "sessions.messages.subscribe",
    { key: session },
  ]);
});
