"use strict";

const { randomUUID } = require("node:crypto");
const { allowedSession } = require("./requests.cjs");
const MODEL = "gpt-live-1.1-codex";
const VOICES = Object.freeze([
  "arbor",
  "breeze",
  "cove",
  "ember",
  "juniper",
  "maple",
  "sol",
  "spruce",
  "vale",
]);
const route = {
  provider: "openai",
  model: MODEL,
  mode: "realtime",
  transport: "gateway-relay",
  brain: "agent-consult",
};
const format = {
  inputEncoding: "pcm16",
  inputSampleRateHz: 24000,
  outputEncoding: "pcm16",
  outputSampleRateHz: 24000,
};
const unavailable =
  "Live voice couldn't connect. Check your ChatGPT sign-in and voice access, then try again.";
const disconnected =
  "The voice connection stopped. Start a new call to reconnect.";
const validId = (id) =>
  typeof id === "string" &&
  id.length > 0 &&
  id.length <= 256 &&
  !/[\s\p{Cc}]/u.test(id);

function isPcm(text, maxBytes) {
  if (
    typeof text !== "string" ||
    !text.length ||
    text.length > 4 * Math.ceil(maxBytes / 3) ||
    text.length % 4 !== 0
  ) {
    return false;
  }
  const decoded = Buffer.from(text, "base64");
  return (
    decoded.length > 0 &&
    decoded.length % 2 === 0 &&
    decoded.length <= maxBytes &&
    decoded.toString("base64") === text
  );
}

function accept(result, voice) {
  return (
    validId(result?.relaySessionId) &&
    result.sessionId === result.relaySessionId &&
    (result.voiceSessionId === undefined ||
      result.voiceSessionId === result.sessionId) &&
    Object.entries(route).every(([k, v]) => result[k] === v) &&
    Object.entries(format).every(([k, v]) => result.audio?.[k] === v) &&
    (result.voice === undefined || result.voice === voice)
  );
}

function project(raw) {
  const id = raw.talkEvent?.turnId;
  const turn = validId(id) ? { turnId: id } : {};
  switch (raw.type) {
    case "ready":
    case "error":
      return { type: raw.type };
    case "close":
      return { type: raw.reason === "error" ? "error" : "close" };
    case "audio":
      return turn.turnId && isPcm(raw.audioBase64, 960)
        ? { type: "audio", audioBase64: raw.audioBase64, ...turn }
        : { type: "error" };
    case "mark":
      return validId(raw.markName)
        ? { type: "mark", name: raw.markName }
        : { type: "error" };
    case "clear":
      return { type: "clear", ...turn };
    case "transcript":
      if (
        !["user", "assistant"].includes(raw.role) ||
        typeof raw.text !== "string" ||
        raw.text.length > 32000 ||
        typeof raw.final !== "boolean"
      ) {
        return null;
      }
      return {
        type: "transcript",
        role: raw.role,
        text: raw.text,
        final: raw.final,
        ...turn,
        ...(raw.textMode === "snapshot" ? { textMode: "snapshot" } : {}),
        ...(validId(raw.transcriptId)
          ? { transcriptId: raw.transcriptId }
          : {}),
      };
    default:
      return null;
  }
}

async function command(call, method, args, timeout = 10000) {
  let timer;
  try {
    return await Promise.race([
      call.gateway.request("talk.session." + method, {
        sessionId: call.id,
        ...args,
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(disconnected)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createVoiceRelay({ getGateway, emit }) {
  let active;
  function current(call) {
    return active === call && call.gateway === getGateway();
  }
  function deliver(call, entry) {
    emit({ callId: call.callId, ...entry });
  }
  async function detach(call) {
    if (!call.id || call.detached) {
      return;
    }
    call.detached = true;
    await command(call, "close", { disposition: "detach" }, 5000).catch(() => {
      // The original socket may already be closed. Never retry on a new connection.
    });
  }
  function close() {
    const call = active;
    if (!call) {
      return Promise.resolve();
    }
    active = undefined;
    clearTimeout(call.timer);
    call.pending.length = 0;
    if (call.accepted) {
      deliver(call, { type: "close" });
    }
    return detach(call);
  }
  function fail(call) {
    if (active !== call) {
      return;
    }
    if (call.accepted) {
      deliver(call, {
        type: "error",
        message: call.ready ? disconnected : unavailable,
      });
    }
    void close();
  }
  async function start({ sessionKey, voice = "juniper" }) {
    if (active) {
      throw new Error("End the current voice chat before starting another.");
    }
    if (!allowedSession(sessionKey) || !VOICES.includes(voice)) {
      throw new Error("Choose a Bridge objective and an available voice.");
    }
    const gateway = getGateway();
    if (!gateway) {
      throw new Error(unavailable);
    }
    const call = {
      callId: randomUUID(),
      gateway,
      pending: [],
      size: 0,
      marks: new Set(),
      sending: 0,
    };
    active = call;
    let result;
    try {
      result = await gateway.request("talk.session.create", {
        sessionKey,
        ...route,
        voice,
      });
    } catch {
      if (active === call) {
        void close();
      }
      throw new Error(unavailable);
    }
    if (
      validId(result?.relaySessionId) &&
      result.relaySessionId === result.sessionId
    ) {
      call.id = result.relaySessionId;
    }
    if (!current(call) || !accept(result, voice)) {
      if (active === call) {
        void close();
      } else {
        void detach(call);
      }
      throw new Error(unavailable);
    }
    call.accepted = true;
    call.timer = setTimeout(() => fail(call), 35000);
    call.timer.unref?.();
    return { callId: call.callId, model: MODEL, voice, audio: { ...format } };
  }

  function handle(call, entry) {
    switch (entry.type) {
      case "error":
        fail(call);
        return;
      case "close":
        call.detached = true;
        void close();
        return;
      case "ready":
        if (call.ready) {
          return;
        }
        call.ready = true;
        clearTimeout(call.timer);
        break;
      case "audio":
        call.output = entry.turnId;
        break;
      case "clear":
        if (entry.turnId && call.output && entry.turnId !== call.output) {
          return;
        }
        call.output = undefined;
        call.marks.clear();
        break;
      case "mark":
        if (call.marks.has(entry.name)) {
          return;
        }
        if (call.marks.size >= 128) {
          fail(call);
          return;
        }
        call.marks.add(entry.name);
        break;
    }
    deliver(call, entry);
  }
  function event(payload) {
    const call = active;
    if (!call || !current(call) || !validId(payload?.relaySessionId)) {
      return;
    }
    const id = payload.relaySessionId;
    if (
      (call.id && call.id !== id) ||
      (payload.talkEvent?.sessionId !== undefined &&
        payload.talkEvent.sessionId !== id)
    ) {
      return;
    }
    const entry = project(payload);
    if (!entry) {
      return;
    }
    if (call.activated) {
      handle(call, entry);
      return;
    }
    // The gateway can emit ready before create resolves. Flush only after
    // the renderer holds the new callId and has installed its audio handlers.
    call.size += 2 * JSON.stringify(entry).length;
    if (call.pending.length >= 96 || call.size > 512 * 1024) {
      fail(call);
      return;
    }
    call.pending.push({ id, entry });
  }
  async function remote(call, method, params) {
    try {
      return await command(call, method, params);
    } catch {
      if (active !== call) {
        return;
      }
      fail(call);
      throw new Error(disconnected);
    }
  }
  async function request(op, args = {}) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw new Error("Invalid voice request.");
    }
    if (op === "start") {
      return start(args);
    }
    const call = active;
    if (op === "stop") {
      if (call && (args.callId === undefined || args.callId === call.callId)) {
        await close();
      }
      return;
    }
    if (
      !call ||
      !call.accepted ||
      call.callId !== args.callId ||
      !current(call)
    ) {
      throw new Error("Voice call is no longer active.");
    }
    if (op === "activate") {
      call.activated = true;
      for (const item of call.pending) {
        if (item.id === call.id && current(call)) {
          handle(call, item.entry);
        }
      }
      call.pending.length = 0;
      return;
    }
    if (!call.activated || !call.ready) {
      throw new Error("Wait for the voice call to connect.");
    }
    if (op === "audio") {
      const { audioBase64, timestamp } = args;
      if (
        !isPcm(audioBase64, 4800) ||
        !Number.isSafeInteger(timestamp) ||
        timestamp < 0
      ) {
        throw new Error("Invalid microphone frame.");
      }
      if (call.sending >= 60) {
        fail(call);
        throw new Error(disconnected);
      }
      call.sending++;
      try {
        await remote(call, "appendAudio", { audioBase64, timestamp });
      } finally {
        call.sending--;
      }
      return;
    }
    if (op === "mark") {
      if (call.marks.delete(args.name)) {
        await remote(call, "acknowledgeMark", { markName: args.name });
      }
      return;
    }
    if (op === "interrupt") {
      const turnId = call.output;
      if (
        !turnId ||
        (args.turnId !== undefined && args.turnId !== turnId) ||
        call.interrupting
      ) {
        return;
      }
      call.interrupting = true;
      // Other cancellation reasons abort active work on this provider.
      const result = await remote(call, "cancelOutput", {
        turnId,
        reason: "barge-in",
      });
      call.interrupting = false;
      if (!current(call)) {
        return;
      }
      if (
        !result?.ok ||
        !["applied", "stale", "idle"].includes(result.status) ||
        (result.status === "applied" &&
          result.turnId &&
          result.turnId !== turnId)
      ) {
        fail(call);
        throw new Error(disconnected);
      }
      return;
    }
    throw new Error("Unknown voice request.");
  }
  return { request, event, close, busy: () => Boolean(active) };
}
module.exports = { createVoiceRelay, VOICES, MODEL };
