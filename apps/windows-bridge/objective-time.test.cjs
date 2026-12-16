"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { summarize, forecast, formatDuration } = require("./objective-time.cjs");

const second = 1000;
const minute = second * 60;
const day = minute * 1440;
const phase = (at, value, step) => ({ type: "phase", at, phase: value, step });
const start = (at = 0, kind = "build") => ({ type: "created", at, kind });
const beat = (at) => ({ type: "heartbeat", at });
const end = (at, state = "done") => ({ type: "end", at, phase: state });

function checkTotals(row) {
  assert.equal(
    row.elapsedMs,
    row.activeMs +
      row.approvalMs +
      row.queuedMs +
      row.blockedMs +
      row.pausedMs +
      row.unknownMs,
  );
  assert.equal(
    row.activeMs,
    row.workingMs + row.planningMs + row.testingMs + row.reviewingMs,
  );
  assert.ok(row.agentMs >= row.activeMs);
  for (const [name, value] of Object.entries(row)) {
    if (name.endsWith("Ms") && value !== null) {
      assert.ok(Number.isSafeInteger(value) && value >= 0);
    }
  }
}

test("counts approval, pause and blocked intervals across days without attributing them to labor", () => {
  const events = [
    start(),
    phase(2000, "planning"),
    phase(5000, "approval"),
    phase(day + 5000, "working", "edit"),
    phase(day + 7000, "paused"),
    phase(2 * day + 7000, "testing"),
    phase(2 * day + 12000, "blocked"),
    phase(3 * day + 12000, "reviewing"),
    end(3 * day + 13000),
    beat(5 * day),
  ];
  const row = summarize(events, 6 * day);
  assert.equal(row.phase, "done");
  assert.equal(row.elapsedMs, 3 * day + 13000);
  assert.equal(row.endedAt, 3 * day + 13000);
  assert.equal(row.lastActivityAt, row.endedAt);
  assert.equal(row.lastProgressAt, 3 * day + 12000);
  assert.equal(row.approvalMs, day);
  assert.equal(row.pausedMs, day);
  assert.equal(row.blockedMs, day);
  assert.equal(row.queuedMs, 2000);
  assert.equal(row.planningMs, 3000);
  assert.equal(row.workingMs, 2000);
  assert.equal(row.testingMs, 5000);
  assert.equal(row.reviewingMs, 1000);
  assert.equal(row.activeMs, 11000);
  assert.equal(row.agentMs, row.activeMs);
  checkTotals(row);
});

test("overlapping workers increase agent effort once per worker, never elapsed time", () => {
  const events = [
    start(),
    phase(0, "working"),
    { at: second, type: "worker-start", worker: "A" },
    { at: 2 * second, type: "worker-start", worker: "A" },
    { at: 2 * second, type: "worker-start", worker: "B" },
    { at: 4 * second, type: "worker-end", worker: "A" },
    { at: 4 * second, type: "worker-end", worker: "A" },
    phase(5 * second, "blocked"),
    phase(7 * second, "working"),
    end(8 * second),
  ];
  const r = summarize(events, day);
  assert.equal(r.elapsedMs, 8000);
  assert.equal(r.activeMs, 6000);
  assert.equal(r.agentMs, 12000);
  checkTotals(r);
});

test("unobserved time is separate, including clock jumps, recovery and disconnected workers", () => {
  const events = [
    start(10000),
    phase(10000, "working"),
    { at: 11000, type: "worker-start", worker: "A" },
    beat(101000),
  ];
  const stale = summarize(events, day);
  assert.equal(stale.activeMs, 91000);
  assert.equal(stale.agentMs, 181000);
  assert.equal(stale.unknownMs, day - 101000);
  assert.equal(stale.lastActivityAt, 11000);
  assert.equal(stale.lastProgressAt, 10000);
  events.push(
    beat(day),
    phase(day + 5000, "testing"),
    beat(day + 1000),
    end(day + 8000),
  );
  const row = summarize(events, day + 8000);
  assert.equal(row.unknownMs, stale.unknownMs);
  assert.equal(row.activeMs, 99000);
  assert.equal(row.agentMs, 189000);
  assert.equal(row.testingMs, 3000);
  assert.equal(row.sinceProgressMs, 3000);
  checkTotals(row);
  checkTotals(
    summarize([start(day), phase(day, "testing"), beat(day + 5000)], day - 1),
  );
});

test("a terminal event freezes durations; unknown phases never grant active time", () => {
  const events = [
    start(0),
    phase(500, "unsupported"),
    phase(1500, "working"),
    end(2000, "failed"),
    phase(4000, "planning"),
  ];
  const row = summarize(events, 5000);
  assert.equal(row.phase, "failed");
  assert.equal(row.unknownMs, 1000);
  assert.equal(row.workingMs, 500);
  assert.equal(row.planningMs, 0);
  assert.equal(row.elapsedMs, 2000);
  checkTotals(row);
  const missing = summarize(
    [null, { at: Infinity }, phase(-1, "working")],
    day,
  );
  assert.equal(missing.startedAt, null);
  assert.equal(missing.elapsedMs, 0);
  assert.equal(missing.sinceProgressMs, null);
});

function build(minutes, kind = "build", step = "Compile") {
  const events = [
    start(0, kind),
    phase(0, "planning"),
    phase(10000, "approval"),
    phase(day, "working", step),
  ];
  for (let t = 1; t < minutes; t++) {
    events.push(beat(day + t * minute));
  }
  return events;
}
const finished = (n, kind, step) => [
  ...build(n, kind, step),
  end(day + n * minute),
];

test("learns robust active and step estimates only from comparable, successful, well-observed runs", () => {
  const clockJump = [start(5), phase(4, "working", "compile"), end(5000)];
  const history = [
    finished(4),
    finished(4, "build", "COMPILE "),
    finished(3),
    finished(40),
    finished(2, "build", "Translate"),
    finished(1, "other"),
    [start(), phase(0, "working", "compile"), end(2 * minute)],
    [...build(2), end(day + 2 * minute, "failed")],
    [...build(2), end(day + 2 * minute, "cancelled")],
    build(2),
    clockJump,
  ];
  const stats = forecast({ events: build(1), now: day + minute, history });
  assert.equal(stats.samples, 5);
  assert.equal(stats.stepSamples, 4);
  assert.equal(stats.expectedMs, 4 * minute + 10000);
  assert.equal(stats.expectedStepMs, 4 * minute);
  assert.equal(stats.remainingMs, 3 * minute);
  assert.equal(stats.stallAfterMs, 8 * minute);
  assert.equal(stats.stalled, false);
  assert.equal(stats.overdue, false);
  const cold = forecast({
    events: build(1),
    now: day + minute,
    history: history.slice(0, 2),
  });
  assert.equal(cold.expectedMs, null);
  assert.equal(cold.remainingMs, null);
  assert.equal(cold.expectedStepMs, null);
});

test("recognizes a 17 minute build that used to take four minutes and separates progress from heartbeat", () => {
  const history = Array.from({ length: 12 }, () => finished(4));
  const events = build(17);
  const now = day + 17 * minute;
  const stalled = forecast({ events, now, history });
  assert.ok(stalled.overdue && stalled.stalled);
  assert.equal(stalled.remainingMs, null);
  assert.equal(summarize(events, now).sinceProgressMs, 17 * minute);
  events.push({ type: "progress", at: now - 1000 });
  const progressing = forecast({ events, now, history });
  assert.equal(progressing.overdue, true);
  assert.equal(progressing.stalled, false);
  assert.equal(summarize(events, now).stepMs, 17 * minute);
  events.push(phase(now, "approval"));
  const waiting = forecast({ events, now: day * 2, history });
  assert.equal(waiting.overdue, false);
  assert.equal(waiting.stalled, false);
  assert.equal(waiting.stallAfterMs, null);
  assert.equal(summarize(events, day * 2).lastProgressAt, now - 1000);
});

test("no-progress watchdog works independently of baseline and suppresses a suspension", () => {
  const events = build(12);
  assert.ok(forecast({ events, now: day + 12 * minute }).stalled);
  assert.equal(forecast({ events, now: day * 2 }).stalled, false);
  events.push(beat(day * 2));
  assert.equal(forecast({ events, now: day * 2 + minute }).stalled, false);
  events.push(end(day * 2 + minute));
  assert.equal(forecast({ events, now: day * 3 }).remainingMs, 0);
});

test("duration rendering is compact and distinguishes missing data from real zeros", () => {
  for (const [ms, value] of [
    [null, "Unknown"],
    [-1, "Unknown"],
    [0, "0s"],
    [1, "<1s"],
    [90000, "1m 30s"],
    [7500000, "2h 5m"],
    [day * 3 + 4 * 3600000 + 12000, "3d 4h"],
  ]) {
    assert.equal(formatDuration(ms), value);
  }
});
