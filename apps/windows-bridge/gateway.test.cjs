"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createGateway } = require("./gateway.cjs");

const accepted = {
  type: "hello-ok",
  protocol: 4,
  auth: { role: "operator", scopes: ["operator.read", "operator.write"] },
  policy: { tickIntervalMs: 15000 },
};
const challenge = { nonce: "challenge", ts: 123456789 };
const event = (name, payload) => ({ type: "event", event: name, payload });
const reply = (req, payload) => ({
  type: "res",
  id: req.id,
  ok: true,
  payload,
});

function fixture(t) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-client-"));
  const events = [];
  const statuses = [];
  const sockets = [];
  const realSocket = globalThis.WebSocket;
  globalThis.WebSocket = class extends EventTarget {
    sent = [];
    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
    receive(frame) {
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify(frame) }),
      );
    }
    close() {
      this.dispatchEvent(new Event("close"));
    }
  };
  const gateway = createGateway({
    userData,
    onStatus: (state) => statuses.push(state),
    onEvent: (name, payload) => events.push([name, payload]),
  });
  t.after(() => {
    gateway.close();
    globalThis.WebSocket = realSocket;
    fs.rmSync(userData, { recursive: true, force: true });
  });
  function start(...args) {
    const response = gateway.connect(...args);
    const socket = sockets.at(-1);
    socket.receive(event("connect.challenge", challenge));
    const request = socket.sent[0];
    return { response, socket, request };
  }
  return { gateway, events, statuses, sockets, start, userData };
}

test("V3 proof binds the challenge, credential, client and requested scopes to the same device", async (t) => {
  const { start, statuses, gateway, userData } = fixture(t);
  const { response, request, socket } = start("temporary-test-token");
  assert.equal(socket.url, "ws://127.0.0.1:18789");
  assert.equal(request.method, "connect");
  const { device, auth, client, scopes, role, minProtocol, maxProtocol } =
    request.params;
  assert.equal(minProtocol, 4);
  assert.equal(maxProtocol, 4);
  assert.equal(role, "operator");
  assert.deepEqual(scopes, accepted.auth.scopes);
  assert.equal(client.id, "gateway-client");
  assert.deepEqual(auth, { token: "temporary-test-token" });
  assert.equal(device.signedAt, challenge.ts);
  const raw = Buffer.from(device.publicKey, "base64url");
  assert.equal(
    device.id,
    crypto.createHash("sha256").update(raw).digest("hex"),
  );
  const key = crypto.createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: device.publicKey },
    format: "jwk",
  });
  const proof = [
    "v3",
    device.id,
    "gateway-client",
    "ui",
    "operator",
    "operator.read,operator.write",
    challenge.ts,
    auth.token,
    challenge.nonce,
    "win32",
    "",
  ].join("|");
  assert.ok(
    crypto.verify(
      null,
      Buffer.from(proof),
      key,
      Buffer.from(device.signature, "base64url"),
    ),
  );
  socket.receive(reply(request, accepted));
  assert.deepEqual(await response, accepted);
  gateway.close();
  assert.deepEqual(statuses, ["connecting", "connected", "disconnected"]);
  const second = start("", 28867);
  assert.equal(second.request.params.device.id, device.id);
  assert.equal(second.request.params.auth, undefined);
  assert.equal(second.socket.url, "ws://127.0.0.1:28867");
  second.socket.receive(reply(second.request, accepted));
  await second.response;
  for (const file of fs.readdirSync(userData)) {
    assert.doesNotMatch(
      fs.readFileSync(path.join(userData, file), "utf8"),
      /temporary-test-token/,
    );
  }
});

test("RPCs and events wait for admission and support unordered replies", async (t) => {
  const { start, events, gateway } = fixture(t);
  const { request, response, socket } = start();
  const session = { sessionKey: "agent:main:example" };
  socket.receive(event("chat", session));
  await assert.rejects(gateway.request("progressCard.get", session), /Connect/);
  socket.receive(reply(request, accepted));
  await response;
  const history = gateway.request("chat.history", session);
  const progress = gateway.request("progressCard.get", session);
  const card = {
    ...session,
    revision: 9,
    steps: [{ step: "Check", status: "in_progress" }],
  };
  socket.receive(event("progressCard.changed", { ...session, revision: 9 }));
  socket.receive(reply(socket.sent[2], { card }));
  socket.receive(reply(socket.sent[1], { messages: [] }));
  assert.deepEqual(await history, { messages: [] });
  assert.deepEqual(await progress, { card });
  assert.deepEqual(events, [
    ["progressCard.changed", { ...session, revision: 9 }],
  ]);
});

test("reconnect retires pending writes, ignores stale events, and never replays", async (t) => {
  const { start, events, gateway } = fixture(t);
  const first = start();
  first.socket.receive(reply(first.request, accepted));
  await first.response;
  const write = gateway.request("chat.send", { message: "test" });
  const second = start();
  second.socket.receive(reply(second.request, accepted));
  await second.response;
  await assert.rejects(write, /closed/);
  first.socket.receive(event("chat", { state: "final" }));
  first.socket.close();
  assert.deepEqual(events, []);
  assert.equal(second.socket.sent.length, 1);
});

test("invalid host or challenge never sends the credential", async (t) => {
  const { gateway, sockets } = fixture(t);
  await assert.rejects(gateway.connect("secret", "18789@other"), /port/);
  assert.equal(sockets.length, 0);
  const opening = gateway.connect("secret");
  sockets[0].receive(event("connect.challenge", { nonce: "a" }));
  await assert.rejects(opening, /challenge/);
  assert.deepEqual(sockets[0].sent, []);
});

test("pairing and scope rejections leave the desktop disconnected", async (t) => {
  const { start, statuses } = fixture(t);
  const first = start();
  first.socket.receive({
    type: "res",
    id: first.request.id,
    ok: false,
    error: { code: "NOT_PAIRED", details: { requestId: "qa-device" } },
  });
  await assert.rejects(first.response, /Approve.*qa-device/);
  const second = start();
  second.socket.receive(
    reply(second.request, {
      ...accepted,
      auth: { role: "operator", scopes: [] },
    }),
  );
  await assert.rejects(second.response, /access/);
  assert.equal(statuses.at(-1), "disconnected");
});

test("an interrupted handshake settles once and cannot reconnect from a late reply", async (t) => {
  const { gateway, start, statuses } = fixture(t);
  const attempt = start("synthetic");
  gateway.close();
  attempt.socket.receive(reply(attempt.request, accepted));
  await assert.rejects(attempt.response, /closed/);
  assert.deepEqual(statuses, ["connecting", "disconnected"]);
  await assert.rejects(gateway.request("chat.history"), /Connect/);
});

test("an incompatible protocol or duplicate challenge never enables actions", async (t) => {
  const { start, statuses } = fixture(t);
  const first = start();
  first.socket.receive(reply(first.request, { ...accepted, protocol: 3 }));
  await assert.rejects(first.response, /protocol 4/);
  const second = start();
  second.socket.receive(event("connect.challenge", challenge));
  await assert.rejects(second.response, /Repeated/);
  assert.equal(second.socket.sent.length, 1);
  assert.ok(!statuses.includes("connected"));
});

test("objective inference waits for its final response while chat RPCs settle on acceptance", async (t) => {
  const { gateway, start } = fixture(t);
  const { request, response, socket } = start();
  socket.receive(reply(request, accepted));
  await response;
  const model = gateway.request("agent", { modelRun: true });
  const chat = gateway.request("chat.send", {});
  socket.receive(reply(socket.sent[1], { status: "accepted" }));
  socket.receive(reply(socket.sent[2], { status: "accepted" }));
  assert.deepEqual(await chat, { status: "accepted" });
  socket.receive(
    reply(socket.sent[1], {
      status: "ok",
      result: { payloads: [{ text: "complete" }] },
    }),
  );
  assert.equal((await model).result.payloads[0].text, "complete");
});

test("aborting or timing out a pending model request discards late results without ending chat", async (t) => {
  const { gateway, start } = fixture(t);
  const { request, response, socket } = start();
  socket.receive(reply(request, accepted));
  await response;
  const controller = new AbortController();
  const model = gateway.request(
    "agent",
    { modelRun: true },
    { signal: controller.signal },
  );
  socket.receive(reply(socket.sent[1], { status: "accepted" }));
  controller.abort();
  await assert.rejects(model, { name: "AbortError" });
  const late = gateway.request("agent", { modelRun: true }, { timeoutMs: 8 });
  socket.receive(reply(socket.sent[2], { status: "accepted" }));
  await assert.rejects(late, /No reply/);
  const next = gateway.request("agent", { modelRun: true });
  socket.receive(reply(socket.sent[1], { status: "ok", result: "aborted" }));
  socket.receive(reply(socket.sent[2], { status: "ok", result: "old" }));
  socket.receive(reply(socket.sent[3], { status: "ok", result: "new" }));
  assert.equal((await next).result, "new");
  await assert.rejects(
    gateway.request("agent", { modelRun: true }, { signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.equal(socket.sent.length, 4);
});
