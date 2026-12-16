"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { runModel } = require("./model-run.cjs");

function success(text) {
  return { status: "ok", result: { payloads: [{ text }] } };
}

test("model mode runs with no tools, workspace overrides, or shared chat session", async () => {
  const calls = [];
  const gateway = {
    async request(method, params, options) {
      calls.push({ method, params, options });
      return {
        runId: params.idempotencyKey,
        status: "ok",
        result: {
          payloads: [
            { text: "ignore", isReasoning: true },
            { text: "ignore", isStatusNotice: true },
            { text: "ignore", isCommentary: true },
            { text: '  {"done":true}  ' },
          ],
        },
      };
    },
  };
  const signal = new AbortController().signal;
  const input = {
    gateway,
    signal,
    prompt: "Inspect only",
    model: "ignored",
    toolsAllow: ["exec"],
    sessionKey: "ignored",
    deliver: true,
  };
  assert.equal(await runModel(input), '{"done":true}');
  await runModel(input);
  const { method, params, options } = calls[0];
  assert.equal(method, "agent");
  const { sessionId, idempotencyKey } = params;
  assert.match(sessionId, /^model-run-[a-f0-9-]{36}$/);
  assert.match(idempotencyKey, /^[a-f0-9-]{36}$/);
  assert.deepEqual(params, {
    agentId: "main",
    sessionId,
    idempotencyKey,
    sessionKey: "agent:main:explicit:" + sessionId,
    message: "Inspect only",
    modelRun: true,
    promptMode: "none",
    deliver: false,
    timeout: 120,
    cleanupBundleMcpOnRunEnd: true,
  });
  assert.deepEqual(options, { signal, timeoutMs: 120000 });
  assert.notEqual(sessionId, calls[1].params.sessionId);
  assert.notEqual(idempotencyKey, calls[1].params.idempotencyKey);
  assert.equal(calls.length, 2);
});

test("malformed inputs and a pre-aborted request never leave Bridge", async () => {
  let called = 0;
  const gateway = {
    async request() {
      called++;
    },
  };
  for (const prompt of ["  ", {}, undefined, "é".repeat(524289)]) {
    await assert.rejects(runModel({ gateway, prompt }), /prompt/);
  }
  for (const timeoutMs of [0, -1, Number.NaN, 1.5, 3600001]) {
    await assert.rejects(
      runModel({ gateway, prompt: "OK", timeoutMs }),
      /timeout/,
    );
  }
  await assert.rejects(
    runModel({ gateway, prompt: "OK", signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  assert.equal(called, 0);
});

test("rejects incomplete output, stale responses and provider errors without leaking their text", async () => {
  for (const response of [
    null,
    { status: "accepted" },
    success(" "),
    { ...success("draft"), status: "error" },
    { ...success("stale"), runId: "other" },
    ...[
      { isError: true },
      { failure: {} },
      { isReasoning: true },
      { isCommentary: true },
    ].map((flags) => ({
      status: "ok",
      result: { payloads: [{ text: "private", ...flags }] },
    })),
    ...[
      { aborted: true },
      { timedOut: true },
      { error: { message: "private" } },
      { yielded: true },
      { stopReason: "length" },
    ].map((meta) => ({
      status: "ok",
      result: { payloads: [{ text: "private" }], meta },
    })),
  ]) {
    await assert.rejects(
      runModel({ gateway: { request: async () => response }, prompt: "ok" }),
      (e) =>
        e.message.includes("no complete") && !e.message.includes("private"),
    );
  }
  let attempts = 0;
  const gateway = {
    async request() {
      attempts++;
      throw new Error("private");
    },
  };
  await assert.rejects(
    runModel({ gateway, prompt: "ok" }),
    (e) => e.message.includes("ChatGPT") && !e.message.includes("private"),
  );
  assert.equal(attempts, 1);
});

test("cancelling a completed transport discards an otherwise valid reply", async () => {
  const controller = new AbortController();
  const gateway = {
    async request() {
      controller.abort();
      return success("do not act");
    },
  };
  await assert.rejects(
    runModel({ gateway, prompt: "ok", signal: controller.signal }),
    { name: "AbortError" },
  );
});
