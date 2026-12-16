"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { createVoiceRelay, VOICES } = require("./voice-relay.cjs");
const sessionKey = "agent:main:bridge-" + randomUUID();
const route = {
  provider: "openai",
  model: "gpt-live-1.1-codex",
  mode: "realtime",
  transport: "gateway-relay",
  brain: "agent-consult",
  voice: "juniper",
};
const audio = {
  inputEncoding: "pcm16",
  inputSampleRateHz: 24000,
  outputEncoding: "pcm16",
  outputSampleRateHz: 24000,
};
const frame = {
  audioBase64: Buffer.alloc(960).toString("base64"),
  timestamp: 20,
};
const sessionId = randomUUID();
const turnId = randomUUID();
const response = {
  ...route,
  audio,
  sessionId,
  relaySessionId: sessionId,
  voiceSessionId: sessionId,
};
function setup(t, handler = () => undefined) {
  const calls = [];
  const events = [];
  const gateway = {
    async request(method, args) {
      calls.push([method, args]);
      return (
        handler(method, args) ??
        (method === "talk.session.create"
          ? response
          : { ok: true, status: "idle" })
      );
    },
  };
  const connection = { gateway };
  const relay = createVoiceRelay({
    getGateway: () => connection.gateway,
    emit: (entry) => events.push(entry),
  });
  t.after(() => relay.close());
  const incoming = (type, params = {}) =>
    relay.event({
      type,
      relaySessionId: sessionId,
      talkEvent: { sessionId, turnId },
      ...params,
    });
  const connect = async () => {
    const { callId } = await relay.request("start", { sessionKey });
    await relay.request("activate", { callId });
    incoming("ready");
    return (op, args = {}) => relay.request(op, { callId, ...args });
  };
  return { ...relay, calls, events, connection, incoming, connect };
}

test("pins the subscription route, projects captions, and handles ready before the create reply", async (t) => {
  const { request, incoming, calls, events } = setup(t);
  assert.ok(VOICES.includes("juniper"));
  await assert.rejects(request("start", { sessionKey: "agent:main:main" }));
  await assert.rejects(request("start", { sessionKey, voice: "alloy" }));
  const start = request("start", {
    sessionKey,
    model: "paid",
    provider: "other",
    instructions: "override",
  });
  incoming("error", { relaySessionId: "different", talkEvent: undefined });
  incoming("ready");
  const { callId, ...result } = await start;
  assert.notEqual(callId, sessionId);
  assert.deepEqual(result, { model: route.model, voice: "juniper", audio });
  assert.deepEqual(calls, [["talk.session.create", { ...route, sessionKey }]]);
  await assert.rejects(request("start", { sessionKey }));
  await assert.rejects(request("audio", { callId, ...frame }));
  assert.deepEqual(events, []);
  await request("activate", { callId });
  incoming("ready");
  incoming("error", { talkEvent: { sessionId: "mismatch" } });
  incoming("error", { relaySessionId: "other", talkEvent: undefined });
  incoming("inputAudio", frame);
  incoming("toolCall", { params: { secret: "secret" } });
  incoming("transcript", { role: "tool", text: "secret", final: true });
  const caption = {
    role: "assistant",
    text: "hello",
    final: true,
    textMode: "snapshot",
    transcriptId: "done",
  };
  incoming("transcript", { ...caption, secret: "secret" });
  assert.deepEqual(events, [
    { callId, type: "ready" },
    { callId, type: "transcript", turnId, ...caption },
  ]);
  await assert.rejects(request("steer", { callId, text: "do something" }));
  await assert.rejects(request("audio", { callId: sessionId, ...frame }));
  await request("audio", { callId, ...frame, sessionId: "other" });
  assert.deepEqual(calls[1], [
    "talk.session.appendAudio",
    { sessionId, ...frame },
  ]);
  await request("stop", { callId });
  assert.deepEqual(calls[2], [
    "talk.session.close",
    { sessionId, disposition: "detach" },
  ]);
  assert.deepEqual(events.at(-1), { callId, type: "close" });
  await assert.rejects(request("audio", { callId, ...frame }));
});

test("does not switch provider, model, transport, brain or audio format", async (t) => {
  for (const mismatch of [
    { provider: "other" },
    { model: "gpt-live-1" },
    { model: undefined },
    { transport: "webrtc" },
    { brain: "none" },
    { audio: { ...audio, outputSampleRateHz: 16000 } },
    { voice: "cove" },
  ]) {
    const { request, calls, events } = setup(t, () => ({
      ...response,
      ...mismatch,
    }));
    await assert.rejects(request("start", { sessionKey }), /sign-in/);
    assert.deepEqual(
      calls.map(([method]) => method),
      ["talk.session.create", "talk.session.close"],
    );
    assert.deepEqual(events, []);
  }
});

test("accepts acknowledgments only for pending marks and barge-in only for current playback", async (t) => {
  const { connect, calls, incoming, events } = setup(t);
  const send = await connect();
  incoming("audio", frame);
  incoming("mark", { markName: "mark1" });
  await send("mark", { name: "foreign" });
  await send("mark", { name: "mark1" });
  await send("mark", { name: "mark1" });
  await send("interrupt", { turnId: "foreign" });
  await send("interrupt", { turnId, reason: "stop" });
  incoming("audio", frame);
  incoming("clear", { talkEvent: { sessionId, turnId: "stale" } });
  incoming("mark", { markName: "mark2" });
  incoming("clear");
  await send("mark", { name: "mark2" });
  await send("interrupt");
  assert.deepEqual(calls.slice(1), [
    ["talk.session.acknowledgeMark", { sessionId, markName: "mark1" }],
    ["talk.session.cancelOutput", { sessionId, turnId, reason: "barge-in" }],
  ]);
  assert.deepEqual(
    events.map((e) => e.type),
    ["ready", "audio", "mark", "audio", "mark", "clear"],
  );
});

test("late create detaches on the original connection without ending a new call", async (t) => {
  const pending = Promise.withResolvers();
  const { request, calls, connection } = setup(t, (method) =>
    method === "talk.session.create" ? pending.promise : undefined,
  );
  const starting = request("start", { sessionKey });
  await request("stop");
  const newCalls = [];
  connection.gateway = {
    request(method, args) {
      newCalls.push([method, args]);
      return {
        ...response,
        sessionId: "new",
        relaySessionId: "new",
        voiceSessionId: "new",
      };
    },
  };
  const { callId } = await request("start", { sessionKey });
  pending.resolve(response);
  await assert.rejects(starting);
  assert.deepEqual(calls[1], [
    "talk.session.close",
    { sessionId, disposition: "detach" },
  ]);
  await request("stop", { callId: "stale" });
  assert.equal(newCalls.length, 1);
  await request("stop", { callId });
  assert.deepEqual(newCalls[1], [
    "talk.session.close",
    { sessionId: "new", disposition: "detach" },
  ]);
});

test("malformed PCM and unbounded buffering cannot reach the audio stream", async (t) => {
  const { connect, incoming, calls, events } = setup(t);
  const send = await connect();
  for (const invalid of [
    { timestamp: -1 },
    { timestamp: 1.5 },
    { audioBase64: "????" },
    { audioBase64: "AA==" },
    { audioBase64: Buffer.alloc(4802).toString("base64") },
  ]) {
    await assert.rejects(send("audio", { ...frame, ...invalid }), /Invalid/);
  }
  assert.equal(calls.length, 1);
  incoming("audio", { audioBase64: Buffer.alloc(962).toString("base64") });
  assert.deepEqual(
    events.map((e) => e.type),
    ["ready", "error", "close"],
  );
});

test("shuts down a congested stream with bounded outstanding requests", async (t) => {
  const pending = Promise.withResolvers();
  const { connect, events } = setup(t, (method) =>
    method === "talk.session.appendAudio" ? pending.promise : undefined,
  );
  const send = await connect();
  const batch = Array.from({ length: 60 }, () => send("audio", frame));
  await assert.rejects(send("audio", frame), /stopped/);
  pending.resolve();
  await Promise.all(batch);
  assert.deepEqual(
    events.map((e) => e.type),
    ["ready", "error", "close"],
  );
});

test("redacts failures and closes only the disconnected call", async (t) => {
  const { connect, events, incoming } = setup(t, (method) => {
    if (method === "talk.session.appendAudio") {
      throw new Error("secret");
    }
  });
  const send = await connect();
  await assert.rejects(send("audio", frame), {
    message: /^(?!.*secret).*stopped/,
  });
  incoming("error", { message: "other secret" });
  assert.deepEqual(
    events.map((e) => e.type),
    ["ready", "error", "close"],
  );
  assert.doesNotMatch(JSON.stringify(events), /secret/);
  await connect();
  incoming("error", { message: "secret" });
  assert.doesNotMatch(JSON.stringify(events), /secret/);
  assert.equal(events.at(-1).type, "close");
});

test("a call that never becomes ready times out and detaches only once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { request, calls, events, incoming } = setup(t);
  const call = await request("start", { sessionKey });
  await request("activate", call);
  await assert.rejects(request("audio", { ...call, ...frame }), /connect/);
  t.mock.timers.tick(35000);
  incoming("ready");
  await request("stop", call);
  assert.deepEqual(
    events.map((e) => e.type),
    ["error", "close"],
  );
  assert.deepEqual(calls.slice(1), [
    ["talk.session.close", { sessionId, disposition: "detach" }],
  ]);
});

test("bounds early events and ignores mismatched session identities", async (t) => {
  const { request, calls, events, incoming } = setup(t);
  const create = request("start", { sessionKey });
  for (let i = 0; i < 97; i++) {
    incoming("audio", frame);
  }
  await assert.rejects(create, /connect/);
  assert.deepEqual(events, []);
  assert.deepEqual(calls[1], [
    "talk.session.close",
    { sessionId, disposition: "detach" },
  ]);
  const mismatch = setup(t, () => ({
    ...response,
    relaySessionId: "unrelated",
  }));
  await assert.rejects(mismatch.request("start", { sessionKey }));
  assert.equal(mismatch.calls.length, 1);
});

test("cannot route stale input, old gateway errors or late close events to a new call", async (t) => {
  const pending = Promise.withResolvers();
  const { request, connect, events, incoming, connection, close } = setup(
    t,
    (method) =>
      method === "talk.session.appendAudio" ? pending.promise : undefined,
  );
  const send = await connect();
  const old = send("audio", frame);
  connection.gateway = {
    request: async () => ({
      ...response,
      sessionId: "new",
      relaySessionId: "new",
      voiceSessionId: "new",
    }),
  };
  await assert.rejects(send("audio", frame));
  await close();
  const call = await request("start", { sessionKey });
  await request("activate", call);
  incoming("close");
  pending.reject(new Error("old"));
  await old;
  incoming("ready", { relaySessionId: "new", talkEvent: { sessionId: "new" } });
  assert.deepEqual(
    events.map((e) => e.type),
    ["ready", "close", "ready"],
  );
  assert.equal(events.at(-1).callId, call.callId);
});
