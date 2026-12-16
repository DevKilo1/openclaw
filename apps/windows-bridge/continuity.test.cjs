"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { memoryService } = require("./memory.cjs");
const { store } = require("./memory-store.cjs");
const scope = (project = "Demo") => ({
  project,
  sessionKey: "agent:main:bridge-" + randomUUID(),
});
const on = { enabled: true, interrupt: true, share: false };
const goal = "I need the freedom to step away.";
const conflict = "I will be on call 24/7.";
const turn = (s, text, role = "user") => ({
  ...s,
  turnId: randomUUID(),
  text,
  role,
});
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-continuity-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("continuity is opt-in, matches project and default eligibility, and persists dismissals from a fresh draft", (t) => {
  const file = path.join(fixture(t), "timeline.sqlite");
  let db = store(file);
  const first = scope(),
    second = scope(),
    other = scope("Other");
  const draft = { ...second, fresh: true, query: conflict };
  assert.equal(db.journalWrite(turn(first, "Private")).disabled, true);
  db.configure({ ...first, ...on, defaultNew: true });
  assert.equal(db.continuitySettings(second).enabled, false);
  assert.equal(db.continuitySettings(draft).enabled, true);
  db.journalWrite(turn(first, goal));
  const hit = db.advise(draft);
  assert.equal(hit.text, goal);
  assert.equal(
    db.insights({ project: first.project, id: hit.id })[0].sessionKey,
    first.sessionKey,
  );
  db.configure({ ...other, ...on });
  assert.equal(db.advise({ ...other, query: conflict }), null);
  assert.equal(
    db.advise({
      ...other,
      project: first.project,
      fresh: true,
      query: conflict,
    }),
    null,
  );
  assert.equal(db.snooze({ ...draft, id: hit.id }), true);
  db.close();
  db = store(file);
  assert.equal(db.advise(draft), null);
  assert.throws(
    () => db.configure({ ...first, ...on, project: "Other" }),
    /another project|already belongs/,
  );
  db.configure({ ...first, enabled: false, defaultNew: false });
  assert.equal(db.continuitySettings(draft).enabled, false);
  assert.equal(db.journalWrite(turn(first, "Skipped")).disabled, true);
  assert.equal(db.journalSearch(first).length, 1);
  assert.equal(db.eraseObjective(first), true);
  assert.equal(db.insights(first).length, 0);
  assert.equal(db.healthCheck({ deep: true }).status, "ok");
  db.close();
});

test("a deferred event survives restart, a full snooze interval and many subsequent messages", (t) => {
  let now = Date.UTC(2026, 3, 2);
  t.mock.method(Date, "now", () => now);
  const file = path.join(fixture(t), "timeline.sqlite");
  let db = store(file);
  const s = scope();
  db.configure({ ...s, ...on });
  db.journalWrite(turn(s, "Revisit the artwork after we release Atlas."));
  for (let i = 0; i < 132; i++) {
    db.journalWrite(turn(s, "I prefer review option " + i + "."));
  }
  assert.equal(db.advise({ ...s, query: "We might ship Atlas." }), null);
  db.journalWrite(turn(s, "We shipped Atlas.", "assistant"));
  db.close();
  db = store(file);
  const hit = db.advise(s);
  assert.equal(hit.kind, "intention");
  db.snooze({ ...s, id: hit.id, day: true });
  now += 23 * 3600000;
  assert.equal(db.advise(s), null);
  now += 3600000;
  assert.equal(db.advise(s).id, hit.id);
  db.revise({ ...s, id: hit.id, state: "done" });
  assert.equal(db.advise(s), null);
  assert.equal(db.eraseObjective(s), true);
  assert.equal(db.healthCheck({ deep: true }).status, "ok");
  db.close();
});

test("working memory survives long plans, and local-only mode avoids context disclosure", async (t) => {
  const root = fixture(t);
  let report;
  const create = () =>
    memoryService({
      root,
      files: __dirname,
      exportHealth: async (snapshot) => {
        report = snapshot;
        return true;
      },
    });
  const s = scope(),
    other = scope("Other"),
    next = scope();
  const a = create();
  try {
    await a.dispatch("configure", {
      ...s,
      ...on,
      priority: "I need the freedom to step away.",
      share: false,
    });
    await a.dispatch("configure", { ...other, ...on, share: true });
    await a.dispatch(
      "journalWrite",
      turn(other, "I prefer chartreuse timelines."),
    );
    await a.dispatch(
      "journalWrite",
      turn(s, "Please fix the dashboard resizing issue."),
    );
    for (let i = 0; i < 15; i++) {
      await a.dispatch("journalWrite", {
        ...turn(s, "", "checkpoint"),
        plan: "Step " + i,
      });
    }
    const saved = await a.dispatch("resumeState", s);
    assert.equal(saved.last.role, "user");
    assert.equal(saved.plan, "Step 14");
    await a.dispatch(
      "journalWrite",
      turn(
        s,
        "Verified fix: resizing resolved the preview issue.",
        "assistant",
      ),
    );
    const req = { message: "Where were we?", sessionKey: s.sessionKey };
    assert.equal(await a.recall(req, s.project), req);
  } finally {
    await a.close();
  }
  const b = create();
  try {
    await b.dispatch("configure", { ...next, ...on, share: true });
    const q = turn(next, "Where were we?");
    await b.dispatch("journalWrite", q);
    const request = {
      sessionKey: q.sessionKey,
      message: q.text,
      idempotencyKey: q.turnId,
    };
    const reply = await b.recall(request, next.project);
    assert.match(reply.message, /Step 14/);
    assert.match(reply.message, /preview issue/);
    assert.equal(reply.message.split(q.text).length, 2);
    assert.doesNotMatch(reply.message, /chartreuse|freedom/);
    assert.equal(await b.recall(request, other.project), request);
    const privateReq = {
      ...request,
      message: "Don't share my history. Where were we?",
    };
    assert.equal(await b.recall(privateReq, q.project), privateReq);
    assert.equal(
      await b.recall(request, q.project, { maxPayload: 80 }),
      request,
    );
    await b.dispatch("exportHealth");
    assert.doesNotMatch(
      JSON.stringify(report),
      /chartreuse|dashboard|freedom|bridge-|Demo/,
    );
    assert.equal(report.status, "ok");
    assert.equal(
      (await b.dispatch("advise", { ...next, query: conflict })).id,
      "priority",
    );
    await b.dispatch("eraseObjective", s);
    assert.equal(await b.recall(request, q.project), request);
  } finally {
    await b.close();
  }
});
