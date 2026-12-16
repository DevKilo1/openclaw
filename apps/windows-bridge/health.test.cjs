"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Worker } = require("node:worker_threads");
const { once } = require("node:events");
const { health } = require("./health.cjs");

const hour = 3600000;

function temporaryFile(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-health-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return path.join(root, "timeline.sqlite");
}
function memory(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return [db, health(db, ":memory:")];
}

test("diagnostics never store or export arbitrary operation labels, errors or arguments", (t) => {
  const file = temporaryFile(t);
  const db = new DatabaseSync(file);
  const h = health(db, file);
  const secret = "private_client_token";
  h.event({ op: secret, code: secret, ms: secret, ok: false, args: [secret] });
  h.event({ op: "journalSearch", ms: 11, ok: true, count: 0, text: secret });
  const report = h.healthCheck({ deep: true });
  assert.equal(report.operations, 2);
  assert.equal(report.failures, 1);
  assert.equal(report.recent[0].op, "other");
  assert.equal(report.recent[0].code, "other");
  assert.equal(report.counters.find((c) => c.op === "journalSearch").empty, 1);
  assert.ok(report.sizeBytes > 0);
  assert.ok(report.deepCheckedAt);
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.ok(!JSON.stringify(report).includes(file));
  db.close();
  assert.ok(!fs.readFileSync(file).includes(Buffer.from(secret)));
  const again = new DatabaseSync(file);
  const log = health(again, file);
  assert.equal(log.healthCheck().operations, 2);
  again
    .prepare("UPDATE memory_counts SET op=?,code=? WHERE op='other'")
    .run(secret, secret);
  assert.ok(!JSON.stringify(log.metrics()).includes(secret));
  again.close();
});

test("hourly summaries roll off after 14 days and flag repeated slow or failing operations", (t) => {
  const [db, h] = memory(t);
  let now = Date.UTC(2026, 11, 20);
  t.mock.method(Date, "now", () => now);
  for (let i = 0; i < 24 * 45; i++) {
    h.event({ op: "browse", ms: 503, ok: false, code: "ERR_SQLITE_ERROR" });
    h.event({ op: "browse", ms: 10, ok: true, count: 0 });
    h.healthCheck();
    now += hour;
  }
  now -= hour;
  const current = h.metrics();
  assert.equal(current.status, "warning");
  assert.equal(current.failures, 14 * 24);
  assert.equal(current.operations, 14 * 24 * 2);
  assert.equal(current.slow, 14 * 24);
  assert.equal(current.recent.length, 40);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM memory_counts").get().n,
    14 * 24,
  );
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM memory_checks").get().n,
    14 * 24,
  );
  h.event({ op: "save", ms: 1, ok: false, code: 11 });
  h.event({ op: "save", ms: 1, ok: false, code: "invalid" });
  assert.equal(h.metrics().status, "critical");
  now += hour * 24 * 14;
  const clear = h.healthCheck();
  assert.equal(clear.operations, 0);
  assert.equal(clear.status, "ok");
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM memory_counts").get().n,
    0,
  );
});

test("missing links and search index drift are visible without exporting damaged references", (t) => {
  const [db, h] = memory(t);
  db.exec(`CREATE TABLE notes(id TEXT PRIMARY KEY,frames INTEGER);
    CREATE TABLE frames(owner TEXT REFERENCES notes(id));
    CREATE VIRTUAL TABLE lookup USING fts5(tokens);
    PRAGMA foreign_keys=OFF;
    INSERT INTO notes VALUES('hidden_record',0);
    INSERT INTO frames VALUES('private_reference');
    PRAGMA foreign_keys=ON;`);
  const r = h.healthCheck({ deep: true });
  assert.equal(r.status, "critical");
  assert.match(r.warnings.join(" "), /search index/);
  assert.match(r.warnings.join(" "), /missing data/);
  assert.doesNotMatch(JSON.stringify(r), /private_reference|hidden_record/);
  assert.equal(h.healthCheck().status, "critical");
  db.exec(
    `INSERT INTO lookup(rowid,tokens) VALUES(1,'example'); DELETE FROM frames;`,
  );
  assert.equal(h.healthCheck({ deep: true }).status, "ok");
});

test("diagnostic storage failure never blocks ordinary memory writes", (t) => {
  const [db, h] = memory(t);
  db.exec(
    "CREATE TABLE memory_counts(broken); CREATE TABLE workspace(value INTEGER);",
  );
  for (let i = 0; i < 500; i++) {
    h.event({ op: "record", ms: 1, ok: true });
  }
  db.exec("INSERT INTO workspace VALUES(1)");
  const r = h.healthCheck();
  assert.equal(r.status, "warning");
  assert.match(r.warnings.join(" "), /incomplete/);
  assert.equal(db.prepare("SELECT value FROM workspace").get().value, 1);
});

test("detects fast growth and low free space without consuming storage", (t) => {
  const [db] = memory(t);
  let now = Date.UTC(2026, 11, 20);
  t.mock.method(Date, "now", () => now);
  t.mock.method(fs, "statfsSync", () => ({ bavail: 1, bsize: 4096 }));
  const h = health(db, "timeline.sqlite");
  assert.equal(h.healthCheck().status, "critical");
  now += hour;
  const prepare = db.prepare.bind(db);
  t.mock.method(db, "prepare", (sql) =>
    sql === "PRAGMA page_count"
      ? { get: () => ({ page_count: 100000 }) }
      : prepare(sql),
  );
  const r = h.healthCheck();
  assert.ok(r.growthBytes >= 128 * 1024 ** 2);
  assert.match(r.warnings.join(" "), /grew/);
});

test("the delayed scan skips recently checked databases and large files", (t) => {
  const [db, h] = memory(t);
  let now = Date.UTC(2026, 11, 20);
  t.mock.method(Date, "now", () => now);
  const prior = h.healthCheck({ background: true });
  assert.equal(prior.deepCheckedAt, now);
  now += hour;
  assert.equal(
    h.healthCheck({ background: true }).deepCheckedAt,
    prior.deepCheckedAt,
  );
  const prepare = db.prepare.bind(db);
  now += 24 * hour;
  t.mock.method(db, "prepare", (sql) =>
    sql === "PRAGMA page_count"
      ? { get: () => ({ page_count: 100000 }) }
      : prepare(sql),
  );
  assert.equal(
    h.healthCheck({ background: true }).deepCheckedAt,
    prior.deepCheckedAt,
  );
  assert.equal(h.healthCheck({ deep: true }).deepCheckedAt, now);
});

test("detects a loss of search matches against previous days, not ordinary misses", (t) => {
  const [, h] = memory(t);
  let now = Date.UTC(2026, 11, 20);
  t.mock.method(Date, "now", () => now);
  for (let i = 0; i < 50; i++) {
    h.event({ op: "journalSearch", ms: 1, ok: true, count: 1 });
    h.event({ op: "advise", ms: 1, ok: true, count: 0 });
  }
  assert.equal(h.healthCheck().status, "ok");
  now += 25 * hour;
  for (let i = 0; i < 20; i++) {
    h.event({ op: "journalSearch", ms: 1, ok: true, count: 0 });
  }
  assert.match(h.healthCheck().warnings.join(" "), /few matches/);
});

test("journal search checks detect missing and surplus rows even with equal counts", (t) => {
  const [db, h] = memory(t);
  const { journal } = require("./journal.cjs");
  journal(db).record({
    project: "Demo",
    sessionKey: "agent:main:bridge-11111111-1111-1111-1111-111111111111",
    turnId: "t",
    role: "assistant",
    text: "record",
  });
  db.exec(`DELETE FROM journal_terms WHERE rowid=1;
  INSERT INTO journal_terms(rowid,tokens) VALUES(2,'record');`);
  const fault = h.healthCheck({ deep: true });
  assert.equal(fault.status, "critical");
  assert.match(fault.warnings.join(" "), /Journal/);
  db.exec(
    "DELETE FROM journal_terms WHERE rowid=2; INSERT INTO journal_terms(rowid,tokens) VALUES(1,'record')",
  );
  assert.equal(h.healthCheck({ deep: true }).status, "ok");
});

test("worker flushes on close, recovers on restart, and does not log its own reports", async (t) => {
  const file = temporaryFile(t);
  let n = 0;
  async function open() {
    const worker = new Worker(path.join(__dirname, "memory-worker.cjs"), {
      workerData: file,
    });
    const request = async (op, ...args) => {
      const response = once(worker, "message");
      worker.postMessage({ id: ++n, op, args }, []);
      const [message] = await response;
      assert.equal(message.id, n);
      return message;
    };
    const close = async () => {
      const exited = once(worker, "exit");
      await request("close");
      assert.deepEqual(await exited, [0]);
    };
    return { request, close, worker };
  }
  let c = await open();
  try {
    const before = (await c.request("metrics")).result;
    const first = (await c.request("healthCheck", { deep: true })).result;
    assert.equal(before.operations, first.operations);
    assert.ok(first.checkedAt);
    assert.ok(first.deepCheckedAt);
    assert.ok((await c.request("get", "private_missing_id")).error);
    assert.equal((await c.request("browse", {})).result.total, 0);
    await c.close();
    c = await open();
    const result = (await c.request("metrics")).result;
    assert.equal(
      result.counters.find((entry) => entry.op === "get").failures,
      1,
    );
    assert.equal(
      result.counters.find((entry) => entry.op === "browse").empty,
      1,
    );
    assert.doesNotMatch(JSON.stringify(result), /private_missing_id/);
    await c.close();
  } finally {
    await c.worker.terminate();
  }
});
