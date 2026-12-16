"use strict";

const running = new Set(["planning", "working", "testing", "reviewing"]);
const waiting = new Set(["queued", "approval", "paused", "blocked"]);
const terminal = new Set(["done", "cancelled", "failed"]);
const heartbeatLimit = 90000;
const defaultStall = 600000;
const timestamp = (n) => Number.isSafeInteger(n) && n >= 0;
const label = (text) => (typeof text === "string" ? text.trim() : "");
const key = (text) => label(text).toLowerCase().replace(/\s+/g, " ");

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) {
    return "Unknown";
  }
  if (ms > 0 && ms < 1000) {
    return "<1s";
  }
  const seconds = Math.floor(ms / 1000);
  const units = [
    [Math.floor(seconds / 86400), "d"],
    [Math.floor(seconds / 3600) % 24, "h"],
    [Math.floor(seconds / 60) % 60, "m"],
    [seconds % 60, "s"],
  ];
  return (
    units
      .filter(([value]) => value)
      .slice(0, 2)
      .map(([value, unit]) => value + unit)
      .join(" ") || "0s"
  );
}

function measure(events, now) {
  const result = {
    phase: "queued",
    step: null,
    startedAt: null,
    endedAt: null,
    lastActivityAt: null,
    lastProgressAt: null,
    sinceProgressMs: null,
    elapsedMs: 0,
    activeMs: 0,
    agentMs: 0,
    stepMs: 0,
    planningMs: 0,
    workingMs: 0,
    testingMs: 0,
    reviewingMs: 0,
    queuedMs: 0,
    approvalMs: 0,
    pausedMs: 0,
    blockedMs: 0,
    unknownMs: 0,
  };
  const workers = new Set();
  const steps = new Map();
  let cursor = null;
  let kind = "";
  let current = "";
  let idle = 0;
  let reliable = true;

  function advance(at) {
    if (cursor === null) {
      result.startedAt = cursor = at;
      return;
    }
    if (at < cursor) {
      reliable = false;
      idle = 0;
      return;
    }
    const delta = at - cursor;
    cursor = at;
    const phase = result.phase;
    if (waiting.has(phase)) {
      result[phase + "Ms"] += delta;
    } else if (!running.has(phase) || delta > heartbeatLimit) {
      result.unknownMs += delta;
      idle = 0;
      workers.clear();
    } else {
      result[phase + "Ms"] += delta;
      result.activeMs += delta;
      result.agentMs += delta * (workers.size + 1);
      steps.set(current, (steps.get(current) ?? 0) + delta);
      idle += delta;
    }
  }

  for (const event of Array.isArray(events) ? events : []) {
    if (!timestamp(event?.at)) {
      reliable = false;
      continue;
    }
    advance(event.at);
    const { type, phase } = event;
    if (type === "heartbeat") {
      continue;
    }
    result.lastActivityAt = cursor;
    if (type === "created") {
      kind = key(event.kind);
    }
    if (type === "end" || terminal.has(phase)) {
      result.phase = terminal.has(phase) ? phase : "done";
      result.endedAt = cursor;
      result.step = null;
      current = "";
      break;
    }
    const worker = label(event.worker);
    if (type === "worker-start" || type === "worker-end") {
      if (type === "worker-start" && worker && running.has(result.phase)) {
        workers.add(worker);
      } else {
        workers.delete(worker);
      }
      continue;
    }
    const previous = result.phase;
    if (phase !== undefined) {
      result.phase =
        running.has(phase) || waiting.has(phase) ? phase : "unknown";
    }
    const step = label(event.step);
    if (step || result.phase !== previous) {
      result.step = step || null;
    }
    if (!running.has(result.phase)) {
      current = "";
      workers.clear();
      idle = 0;
      continue;
    }
    const next = result.phase + "/" + key(result.step);
    if (next !== current || type === "progress") {
      result.lastProgressAt = cursor;
      idle = 0;
    }
    current = next;
  }
  const asOf = timestamp(now) ? now : cursor;
  if (cursor !== null && result.endedAt === null) {
    advance(asOf);
  }
  result.elapsedMs = cursor - result.startedAt;
  result.stepMs = steps.get(current) ?? 0;
  if (result.lastProgressAt !== null) {
    result.sinceProgressMs = Math.max(0, asOf - result.lastProgressAt);
  }
  return { result, kind, current, steps, idle, reliable };
}

function summarize(events, now) {
  return measure(events, now).result;
}

function median(list) {
  list.sort((a, b) => a - b);
  const mid = Math.floor(list.length / 2);
  return list.length % 2
    ? list[mid]
    : Math.round((list[mid - 1] + list[mid]) / 2);
}

function baseline(times) {
  if (times.length < 3) {
    return { expected: null, limit: null };
  }
  const expected = median(times);
  const spread = median(times.map((ms) => Math.abs(ms - expected)));
  return {
    expected,
    limit: Math.max(60000, expected * 2, expected + 4 * spread),
  };
}

function forecast({ events, now, history = [] }) {
  const { result, steps, kind, current, idle } = measure(events, now);
  const totals = [];
  const matches = [];
  for (const prior of history) {
    if (prior === events) {
      continue;
    }
    const record = measure(prior, now);
    const old = record.result;
    if (
      record.kind !== kind ||
      !record.reliable ||
      old.phase !== "done" ||
      old.unknownMs ||
      !old.activeMs
    ) {
      continue;
    }
    if (
      !kind &&
      !Array.from(steps.keys()).some((step) => record.steps.has(step))
    ) {
      continue;
    }
    totals.push(old.activeMs);
    const duration = record.steps.get(current);
    if (duration) {
      matches.push(duration);
    }
  }
  const job = baseline(totals);
  const step = baseline(matches);
  const active = running.has(result.phase);
  const stallAfterMs = active ? (step.limit ?? defaultStall) : null;
  return {
    samples: totals.length,
    expectedMs: job.expected,
    remainingMs:
      result.endedAt !== null
        ? 0
        : job.expected > result.activeMs
          ? job.expected - result.activeMs
          : null,
    stepSamples: matches.length,
    expectedStepMs: step.expected,
    stallAfterMs,
    stalled: active && idle >= stallAfterMs,
    overdue:
      active &&
      ((step.limit !== null && result.stepMs >= step.limit) ||
        (job.limit !== null && result.activeMs >= job.limit)),
  };
}

module.exports = { summarize, forecast, formatDuration };
