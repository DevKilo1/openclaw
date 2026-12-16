"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");
const { journal } = require("./journal.cjs");

const project = "Design studio";
const scope = () => ({
  project,
  sessionKey: "agent:main:bridge-" + randomUUID(),
});
function turn(s, text, props = {}) {
  return { ...s, text, role: "user", turnId: randomUUID(), ...props };
}
function open(t, file = ":memory:") {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: true });
  db.exec("PRAGMA secure_delete=ON; PRAGMA user_version=1;");
  t.after(() => {
    if (db.isOpen) {
      db.close();
    }
  });
  return { db, j: journal(db) };
}

test("journal resumes the exact objective and latest plan across restarts and out-of-order delivery", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-history-"));
  const file = path.join(dir, "timeline.sqlite");
  const { db, j } = open(t, file);
  t.after(() =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 }),
  );
  const s = scope();
  const text = "  See the tiny pulsing indicator.\nTry the corner.  ";
  const input = turn(s, text, { at: 100, title: "New alerts" });
  assert.equal(j.journalScope(s), "");
  assert.equal(j.record(input).saved, true);
  j.record(
    turn(s, "Checking the colors", {
      role: "checkpoint",
      plan: "Check the contrast",
      at: 200,
    }),
  );
  j.record(
    turn(s, "Agent stopped", {
      role: "checkpoint",
      status: "interrupted",
      at: 300,
    }),
  );
  j.record(
    turn(s, "Starting", {
      at: 130,
      plan: "Find the screenshot",
      role: "checkpoint",
    }),
  );
  assert.equal(j.record({ ...input, at: 400 }).saved, false);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 1);
  db.close();
  db.open();
  const reopened = journal(db);
  const saved = reopened.objectives(s)[0];
  assert.equal(saved.title, "New alerts");
  assert.equal(saved.updatedAt, 300);
  assert.equal(saved.plan, "Check the contrast");
  assert.equal(saved.status, "interrupted");
  assert.equal(reopened.journalScope(s), project);
  assert.equal(
    reopened.journalSearch({ ...s, query: "flashing dot" })[0].text,
    text,
  );
  assert.equal(
    reopened.journalSearch({ ...s, turnId: input.turnId })[0].text,
    text,
  );
  assert.equal(
    reopened.journalSearch({ ...s, offset: 2, limit: 1 })[0].at,
    130,
  );
  reopened.record({
    ...input,
    role: "assistant",
    text: "Recovered the frame",
    at: 500,
  });
  assert.equal(reopened.objectives(s)[0].status, "done");
  assert.equal(
    reopened.journalSearch({ ...s, turnId: input.turnId }).length,
    2,
  );
  assert.equal(reopened.consolidate().consolidated, 1);
  assert.match(reopened.objectives(s)[0].summary, /pulsing[\s\S]*Recovered/);
  reopened.record(turn(s, "What about the keyboard?", { at: 600 }));
  reopened.consolidate();
  assert.doesNotMatch(
    reopened.objectives(s)[0].summary,
    /Recovered|Agent stopped/,
  );
  assert.equal(reopened.consolidate().consolidated, 0);
});

test("learned facts are scoped, explainable, supersedable and dismissible without losing the source", (t) => {
  const { j } = open(t);
  const a = scope(),
    b = scope(),
    other = { ...scope(), project: "Other" };
  const initial = turn(a, "I prefer dark mode.", { at: 10 });
  j.record(initial);
  j.record({ ...initial, ...other });
  j.record(turn(b, "I prefer light mode.", { at: 30 }));
  j.record(turn(a, "I prefer dark mode.", { at: 20 }));
  assert.equal(j.insights({ project }).length, 1);
  assert.equal(j.insights({ project })[0].text, "I prefer light mode.");
  assert.equal(j.insights(other)[0].text, "I prefer dark mode.");
  assert.equal(j.insights({ ...a, includeInactive: true }).length, 2);
  const original = j.insights({
    ...a,
    turnId: initial.turnId,
    includeInactive: true,
  })[0];
  assert.equal(original.state, "superseded");
  assert.throws(() => j.revise({ project, id: original.id, state: "active" }));
  const current = j.insights({ ...b, query: "light" }).at(0);
  assert.equal(current.role, "user");
  assert.throws(() =>
    j.revise({ ...other, id: current.id, state: "dismissed" }),
  );
  j.revise({ project, id: current.id, state: "dismissed" });
  j.record(turn(b, "I prefer light mode.", { at: 50 }));
  assert.equal(j.insights({ project }).length, 0);
  const latest = j.insights({ ...b, includeInactive: true, limit: 1 })[0];
  assert.equal(latest.state, "dismissed");
  j.revise({ ...b, id: latest.id, state: "active" });
  assert.equal(j.insights({ project }).length, 1);
  j.revise({ ...b, id: latest.id, state: "done" });
  assert.equal(j.insights({ project }).length, 0);
  assert.equal(j.journalSearch({ project }).length, 4);
  assert.equal(j.journalProjects().length, 2);
  assert.equal(j.journalSearch({ ...a, project: other.project }).length, 0);
  assert.throws(() =>
    j.record(turn({ ...a, project: other.project }, "Cross-project copy")),
  );
  assert.equal(j.journalScope(a), project);
});

test("consolidation is bounded and keeps future intentions, event triggers and verified lessons after months of activity", (t) => {
  const { j } = open(t);
  const s = scope(),
    at = Date.now() - 366 * 86400000;
  j.record(turn(s, "Remind me to check notes tomorrow.", { at }));
  j.record(
    turn(s, "Revisit the export wizard after we release Atlas.", {
      at: at + 1,
    }),
  );
  j.record(
    turn(s, "Verified fix: rebuild the delivery manifest.", {
      role: "assistant",
      at: at + 2,
    }),
  );
  for (let i = 0; i < 32; i++) {
    j.record(
      turn(scope(), "Check progress " + i, { at: at + (i + 1) * 86400000 }),
    );
  }
  assert.equal(j.consolidate().consolidated, 25);
  assert.equal(j.consolidate().consolidated, 8);
  assert.equal(j.consolidate().consolidated, 0);
  assert.equal(j.objectives({ project }).length, 33);
  const [procedure, trigger, dated] = j.insights({ project });
  assert.equal(procedure.kind, "procedure");
  assert.equal(procedure.role, "assistant");
  assert.equal(trigger.trigger, "we release Atlas");
  assert.equal(dated.kind, "intention");
  assert.ok(dated.dueAt > at && dated.dueAt < Date.now());
  assert.equal(
    j.journalSearch({ project, query: "export wizard" })[0].sessionKey,
    s.sessionKey,
  );
});

test("forgetting one objective clears its turns, extracts and search terms, preserving other projects", (t) => {
  const { j, db } = open(t);
  const a = scope(),
    b = { ...scope(), project: "Other" };
  j.record(turn(a, "I prefer springviolet shading."));
  j.record(turn(b, "I prefer midnight shading."));
  j.consolidate();
  assert.equal(j.eraseObjective({ ...a, project: b.project }), false);
  assert.equal(j.eraseObjective(a), true);
  assert.equal(j.eraseObjective(a), false);
  assert.equal(j.journalSearch(a).length, 0);
  assert.equal(j.insights({ ...a, includeInactive: true }).length, 0);
  assert.equal(j.objectives(a).length, 0);
  assert.equal(j.journalScope(a), "");
  assert.equal(j.insights(b).length, 1);
  db.exec("VACUUM");
  assert.equal(
    j.insights({ ...b, query: "midnight" })[0].sessionKey,
    b.sessionKey,
  );
  for (const table of ["journal_terms", "insight_terms"]) {
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM " + table + " WHERE " + table + " MATCH ?",
        )
        .get("springviolet").n,
      0,
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM " + table).get().n, 1);
  }
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("sensitive payloads are omitted and invalid records fail closed with no partial writes", (t) => {
  const { db, j } = open(t);
  const s = scope();
  for (const edits of [
    { role: "tool" },
    { project: " " },
    { at: -1 },
    { turnId: "" },
    { text: "\0" },
    { status: "unknown" },
    { sessionKey: "unknown" },
  ]) {
    assert.throws(() => j.record(turn(s, "No partial entry", edits)));
  }
  assert.throws(() => j.journalSearch({ ...s, limit: 5000 }));
  assert.throws(() => j.insights({ ...s, offset: -1 }));
  assert.throws(() => j.objectives({}));
  assert.equal(j.journalProjects().length, 0);
  const secret = "token=snowsable";
  j.record(
    turn(s, "I prefer dark mode. " + secret, {
      title: "snowsable",
      plan: secret,
    }),
  );
  j.consolidate();
  assert.doesNotMatch(
    JSON.stringify([j.objectives(s), j.journalSearch(s)]),
    /snowsable/,
  );
  assert.equal(j.journalSearch({ ...s, query: "snowsable" }).length, 0);
  assert.equal(j.insights(s).length, 0);
  db.exec(
    "CREATE TRIGGER fail_write BEFORE INSERT ON journal_insights BEGIN SELECT RAISE(ABORT,'test abort'); END;",
  );
  const b = scope();
  assert.throws(() => j.record(turn(b, "I prefer dark mode.")), /test abort/);
  assert.deepEqual(j.objectives(b), []);
  assert.deepEqual(j.journalSearch(b), []);
  assert.equal(j.journalProjects()[0].count, 1);
});

test("resume skips checkpoints and can look past the current question to the previous conversation", (t) => {
  const { j } = open(t);
  const a = scope(),
    b = scope();
  const earlier = turn(a, "I prefer dark mode.", {
    at: 10,
    title: "Workspace redesign",
  });
  j.record(earlier);
  for (let at = 11; at < 24; at++) {
    j.record(
      turn(a, "", { at, role: "checkpoint", plan: "Inspect layout " + at }),
    );
  }
  assert.equal(
    j.journalSearch({ ...a, messagesOnly: true, limit: 1 })[0].turnId,
    earlier.turnId,
  );
  assert.equal(
    j.journalSearch({ ...a, query: "redesign" })[0].turnId,
    earlier.turnId,
  );
  const now = turn(b, "Where were we?", { at: 30 });
  j.record(now);
  assert.equal(
    j.journalSearch({
      project,
      messagesOnly: true,
      excludeTurnId: now.turnId,
      limit: 1,
    })[0].turnId,
    earlier.turnId,
  );
});
