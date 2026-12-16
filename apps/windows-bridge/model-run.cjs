"use strict";
const { randomUUID } = require("node:crypto");

class IncompleteReply extends Error {
  constructor() {
    super("OpenClaw returned no complete objective response.");
  }
}
const unavailable =
  "Objective inference failed. Check the connection and ChatGPT sign-in.";

async function runModel({ gateway, prompt, signal, timeoutMs = 120000 }) {
  signal?.throwIfAborted();
  if (
    typeof prompt !== "string" ||
    !prompt.trim() ||
    Buffer.byteLength(prompt) > 1048576
  ) {
    throw new Error("The objective prompt must fit within 1 MiB.");
  }
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 3600000
  ) {
    throw new Error("Invalid objective inference timeout.");
  }
  const sessionId = "model-run-" + randomUUID();
  const idempotencyKey = randomUUID();
  const params = {
    agentId: "main",
    sessionId,
    sessionKey: "agent:main:explicit:" + sessionId,
    message: prompt,
    modelRun: true,
    promptMode: "none",
    cleanupBundleMcpOnRunEnd: true,
    deliver: false,
    timeout: Math.ceil(timeoutMs / 1000),
    idempotencyKey,
  };
  let response;
  try {
    response = await gateway.request("agent", params, { signal, timeoutMs });
  } catch {
    signal?.throwIfAborted();
    throw new Error(unavailable);
  }
  signal?.throwIfAborted();
  const { payloads, meta } = response?.result ?? {};
  if (
    !["ok", "completed"].includes(response?.status) ||
    (response.runId !== undefined && response.runId !== idempotencyKey) ||
    meta?.error ||
    meta?.aborted ||
    meta?.yielded ||
    meta?.timedOut ||
    ["length", "error", "aborted"].includes(meta?.stopReason) ||
    !Array.isArray(payloads) ||
    payloads.some((p) => !p || p.isError || p.failure)
  ) {
    if (
      meta?.stopReason === "length" &&
      !meta.error &&
      !meta.aborted &&
      !meta.timedOut &&
      ["ok", "completed"].includes(response?.status) &&
      (response.runId === undefined || response.runId === idempotencyKey)
    ) {
      throw new IncompleteReply();
    }
    throw new Error("OpenClaw returned no complete objective response.");
  }
  const text = payloads
    .filter(
      (p) =>
        !p.isReasoning &&
        !p.isStatusNotice &&
        !p.isCommentary &&
        typeof p.text === "string",
    )
    .map((p) => p.text)
    .join("\n")
    .trim();
  if (!text || Buffer.byteLength(text) > 1048576) {
    throw new IncompleteReply();
  }
  return text;
}

module.exports = { runModel, IncompleteReply };
