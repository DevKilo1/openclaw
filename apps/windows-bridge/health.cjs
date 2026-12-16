"use strict";
const fs = require("node:fs");

const hour = 3600000;
const retentionDays = 14;
const mb = 1024 ** 2;
const actions = new Set([
  "browse",
  "get",
  "save",
  "link",
  "remove",
  "frame",
  "suggest",
  "record",
  "journalSearch",
  "temporal",
  "jobStorage",
  "objectives",
  "insights",
  "revise",
  "eraseObjective",
  "journalProjects",
  "journalScope",
  "advise",
  "consolidate",
  "context",
  "continuitySettings",
  "configure",
  "journalWrite",
  "snooze",
  "resumeState",

  "mediaSave",
  "mediaRead",
  "mediaList",
  "mediaForget",
  "other",
]);
const codes = new Map([
  [5, "busy"],
  [6, "busy"],
  [8, "readonly"],
  [10, "io"],
  [11, "corrupt"],
  [13, "full"],
  [14, "access"],
  [19, "constraint"],
  [26, "corrupt"],
  ["ERR_SQLITE_ERROR", "sqlite"],
  ["SQLITE_BUSY", "busy"],
  ["SQLITE_FULL", "full"],
  ["SQLITE_CORRUPT", "corrupt"],
  ["SQLITE_NOTADB", "corrupt"],
  ["SQLITE_IOERR", "io"],
  ["ENOSPC", "full"],
  ["EACCES", "access"],
]);
const safeCodes = new Set([...codes.values(), "other", ""]);
const safeOp = (op) => (actions.has(op) ? op : "other");
const safeNumber = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
const flags = {
  1: "SQLite integrity check failed. Preserve a backup before making changes.",
  2: "Some records reference missing data.",
  4: "The visual timeline and its search index disagree.",
  8: "A memory check could not finish.",
  16: "Journal entries and their search indexes disagree.",
};

function integrity(db) {
  let issues = 0;
  try {
    if (db.prepare("PRAGMA quick_check(1)").get().quick_check !== "ok") {
      return 1;
    }
    if (db.prepare("PRAGMA foreign_key_check").get()) {
      issues |= 2;
    }
    const timeline = db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notes'",
      )
      .get();
    if (
      timeline &&
      db
        .prepare(
          `SELECT 1 FROM notes n WHERE
      n.frames != (SELECT count(*) FROM frames f WHERE f.owner=n.id)
      OR NOT EXISTS (SELECT 1 FROM lookup l WHERE l.rowid=n.rowid)
      UNION ALL SELECT 1 FROM lookup l WHERE NOT EXISTS
      (SELECT 1 FROM notes n WHERE n.rowid=l.rowid) LIMIT 1`,
        )
        .get()
    ) {
      issues |= 4;
    }

    const journal = db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='journal_turns'",
      )
      .get();
    if (journal) {
      for (const [table, index] of [
        ["journal_turns", "journal_terms"],
        ["journal_insights", "insight_terms"],
      ]) {
        const missing = db
          .prepare(
            `SELECT rowid FROM ${table} EXCEPT SELECT rowid FROM ${index} ORDER BY 1 LIMIT 1`,
          )
          .get();
        const extra = db
          .prepare(
            `SELECT rowid FROM ${index} EXCEPT SELECT rowid FROM ${table} ORDER BY 1 LIMIT 1`,
          )
          .get();
        if (missing || extra) {
          issues |= 16;
          break;
        }
      }
    }
  } catch (error) {
    issues |= codes.get(error.errcode & 255) === "corrupt" ? 1 : 8;
  }
  return issues;
}

function health(db, file) {
  const pending = [];
  let ready = false;
  let lost = false;
  let checkedAt = 0;
  let sizeBytes = 0;
  let freeBytes = null;
  function event({ op, ms, ok, code, count }) {
    const failure = ok === true ? 0 : 1;
    const elapsed = Number.isFinite(ms)
      ? Math.max(0, Math.min(Math.round(ms), 600000))
      : 0;
    const category = typeof code === "number" ? code & 255 : code;
    pending.push([
      Math.floor(Date.now() / hour),
      safeOp(op),
      failure,
      Number(elapsed >= 500),
      Number(!failure && count === 0),
      elapsed,
      failure ? (codes.get(category) ?? "other") : "",
    ]);
    if (failure || pending.length >= 64) {
      flushHealth();
    }
  }
  function flushHealth() {
    if (!pending.length && ready) {
      return;
    }
    try {
      if (!ready) {
        db.exec(`CREATE TABLE IF NOT EXISTS memory_counts (
          bucket INTEGER, op TEXT, runs INTEGER, failures INTEGER, slow INTEGER,
          empty INTEGER, maxMs INTEGER, code TEXT, PRIMARY KEY(bucket,op)) STRICT;
          CREATE TABLE IF NOT EXISTS memory_checks (
          bucket INTEGER PRIMARY KEY, bytes INTEGER, deepAt INTEGER, issues INTEGER) STRICT;`);
        ready = true;
      }
      if (!pending.length) {
        return;
      }
      const add = db.prepare(`INSERT INTO memory_counts VALUES (?,?,1,?,?,?,?,?)
        ON CONFLICT(bucket,op) DO UPDATE SET runs=runs+1,
        failures=failures+excluded.failures, slow=slow+excluded.slow, empty=empty+excluded.empty,
        maxMs=max(maxMs,excluded.maxMs), code=CASE WHEN code IN ('full','io','corrupt') THEN code ELSE coalesce(nullif(excluded.code,''),code) END`);
      db.exec("SAVEPOINT memory_flush");
      try {
        for (const row of pending) {
          add.run(...row);
        }
        db.exec("RELEASE memory_flush");
      } catch (error) {
        db.exec("ROLLBACK TO memory_flush; RELEASE memory_flush");
        throw error;
      }
    } catch {
      lost = true;
    }
    pending.length = 0;
  }

  function healthCheck({ deep = false, background = false } = {}) {
    const bucket = Math.floor(Date.now() / hour);
    checkedAt = Date.now();
    flushHealth();
    try {
      if (file && file !== ":memory:") {
        const { bavail, bsize } = fs.statfsSync(file);
        freeBytes = Math.floor((bavail * bsize) / mb) * mb;
      }
    } catch {
      freeBytes = null;
    }
    try {
      sizeBytes =
        db.prepare("PRAGMA page_count").get().page_count *
        db.prepare("PRAGMA page_size").get().page_size;
      let scan = deep === true;
      if (background) {
        const { last } = db
          .prepare("SELECT max(deepAt) AS last FROM memory_checks")
          .get();
        scan = sizeBytes <= 64 * mb && (!last || checkedAt - last >= hour * 24);
      }
      const issues = scan ? integrity(db) : null;
      db.prepare(
        `INSERT INTO memory_checks VALUES (?,?,?,?) ON CONFLICT(bucket) DO UPDATE SET
        bytes=excluded.bytes, deepAt=coalesce(excluded.deepAt,deepAt), issues=coalesce(excluded.issues,issues)`,
      ).run(bucket, sizeBytes, scan ? checkedAt : null, issues);
      const oldest = bucket - retentionDays * 24 + 1;
      db.prepare(
        "DELETE FROM memory_counts WHERE bucket NOT BETWEEN ? AND ?",
      ).run(oldest, bucket);
      db.prepare(
        "DELETE FROM memory_checks WHERE bucket NOT BETWEEN ? AND ?",
      ).run(oldest, bucket);
    } catch {
      lost = true;
    }
    return metrics();
  }

  function metrics() {
    flushHealth();
    const bucket = Math.floor(Date.now() / hour);
    const oldest = bucket - retentionDays * 24 + 1;
    const warnings = [];
    const grouped = new Map();
    const recent = [];
    const searchRates = new Map();
    let growthBytes = null,
      deepCheckedAt = null,
      operations = 0,
      failures = 0,
      slow = 0,
      issues = 0;
    let critical = false;
    try {
      const last = db
        .prepare(
          "SELECT deepAt, issues FROM memory_checks WHERE deepAt IS NOT NULL AND bucket BETWEEN ? AND ? ORDER BY bucket DESC LIMIT 1",
        )
        .get(oldest, bucket);
      deepCheckedAt = safeNumber(last?.deepAt) || null;
      issues = safeNumber(last?.issues);
      const baseline = db
        .prepare(
          "SELECT bytes FROM memory_checks WHERE bucket BETWEEN ? AND ? ORDER BY bucket LIMIT 1",
        )
        .get(bucket - 24, bucket - 1);
      if (baseline) {
        growthBytes = sizeBytes - safeNumber(baseline.bytes);
      }
      const rows = db.prepare(
        "SELECT * FROM memory_counts WHERE bucket BETWEEN ? AND ? ORDER BY bucket DESC,failures DESC",
      );
      for (const row of rows.iterate(oldest, bucket)) {
        const op = safeOp(row.op);
        const code = safeCodes.has(row.code) ? row.code : "other";
        const details = {
          hour: safeNumber(row.bucket) * hour,
          op,
          code,
          runs: safeNumber(row.runs),
          failures: safeNumber(row.failures),
          slow: safeNumber(row.slow),
          empty: safeNumber(row.empty),
          maxMs: safeNumber(row.maxMs),
        };
        operations += details.runs;
        failures += details.failures;
        slow += details.slow;
        const group = grouped.get(op) ?? {
          op,
          runs: 0,
          failures: 0,
          slow: 0,
          empty: 0,
          maxMs: 0,
        };
        for (const key of ["runs", "failures", "slow", "empty"]) {
          group[key] += details[key];
        }
        group.maxMs = Math.max(group.maxMs, details.maxMs);
        grouped.set(op, group);
        if (op === "journalSearch" || op === "temporal" || op === "browse") {
          const rate = searchRates.get(op) ?? [
            { n: 0, miss: 0 },
            { n: 0, miss: 0 },
          ];
          const day = rate[row.bucket >= bucket - 23 ? 0 : 1];
          day.n += details.runs - details.failures;
          day.miss += details.empty;
          searchRates.set(op, rate);
        }
        if (recent.length < 40 && (details.slow || details.failures)) {
          recent.push(details);
        }
        if (
          details.hour >= (bucket - 23) * hour &&
          ["full", "io", "corrupt"].includes(code)
        ) {
          critical = true;
        }
      }
    } catch {
      lost = true;
    }
    if (critical) {
      warnings.push("Recent storage errors need attention.");
    }
    for (const [day, prior] of searchRates.values()) {
      if (
        day.n >= 10 &&
        prior.n >= 20 &&
        day.miss / day.n >= 0.8 &&
        prior.miss / prior.n <= 0.4
      ) {
        warnings.push(
          "Search returned unusually few matches today. Check the indexes.",
        );
        break;
      }
    }
    if (issues & (1 | 2 | 4 | 16)) {
      critical = true;
    }
    for (const [flag, label] of Object.entries(flags)) {
      if (issues & Number(flag)) {
        warnings.push(label);
      }
    }
    if (lost) {
      warnings.push("Diagnostics are incomplete for this session.");
    }
    if (freeBytes !== null && freeBytes < 1024 * mb) {
      warnings.push("Less than 1 GB of storage remains.");
      if (freeBytes < 128 * mb) {
        critical = true;
      }
    }
    if (
      sizeBytes > 64 * mb &&
      (!deepCheckedAt || Date.now() - deepCheckedAt > 7 * 24 * hour)
    ) {
      warnings.push(
        "Large memory library. Use Check now for a full integrity check when convenient.",
      );
    }
    if (growthBytes >= 128 * mb) {
      warnings.push("Memory storage grew by at least 128 MB within a day.");
    }
    if (failures >= 3) {
      warnings.push("Repeated memory operations failed.");
    }
    if (slow >= 3) {
      warnings.push("Multiple operations took at least half a second.");
    }
    return {
      status: critical ? "critical" : warnings.length ? "warning" : "ok",
      checkedAt,
      deepCheckedAt,
      sizeBytes,
      freeBytes,
      growthBytes,
      warnings,
      operations,
      failures,
      slow,
      counters: [...grouped.values()],
      recent,
      retentionDays,
    };
  }
  return { healthCheck, metrics, event, flushHealth };
}

module.exports = { health };
