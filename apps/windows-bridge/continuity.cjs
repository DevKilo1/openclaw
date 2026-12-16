"use strict";
const { allowedSession } = require("./requests.cjs");
const { terms } = require("./recall.cjs");
const { advise: choose, sensitive } = require("./judgment.cjs");

function session(key) {
  if (!allowedSession(key)) {
    throw new Error("Select a Bridge objective.");
  }
  return key;
}
function continuity(db, journal) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS continuity_settings(
 sessionKey TEXT PRIMARY KEY, project TEXT NOT NULL, enabled INTEGER NOT NULL,
 interrupt INTEGER NOT NULL, share INTEGER NOT NULL, modified INTEGER NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS continuity_pause(
 project TEXT NOT NULL, id TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY(project,id)) STRICT;
 CREATE TABLE IF NOT EXISTS continuity_followups(
 id TEXT PRIMARY KEY REFERENCES journal_insights(id) ON DELETE CASCADE, dueAt INTEGER NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS continuity_priority(
 id INTEGER PRIMARY KEY CHECK(id=1), text TEXT NOT NULL) STRICT;
 CREATE TRIGGER IF NOT EXISTS continuity_forget AFTER DELETE ON journal_sessions BEGIN
 DELETE FROM continuity_settings WHERE sessionKey=old.sessionKey;
 END;
 CREATE TRIGGER IF NOT EXISTS continuity_clean AFTER DELETE ON journal_insights BEGIN
 DELETE FROM continuity_pause WHERE id=old.id AND project=old.project;
 END;
 CREATE INDEX IF NOT EXISTS journal_events ON journal_insights(project,at DESC)
 WHERE trigger IS NOT NULL AND state='active';
 CREATE INDEX IF NOT EXISTS journal_due ON journal_insights(project,dueAt)
 WHERE dueAt IS NOT NULL AND state='active';`);
  const read = db.prepare(
    "SELECT * FROM continuity_settings WHERE sessionKey=?",
  );
  const write = db.prepare(
    "INSERT OR REPLACE INTO continuity_settings VALUES(?,?,?,?,?,?)",
  );
  const priority = () =>
    db.prepare("SELECT text FROM continuity_priority WHERE id=1").get()?.text ??
    "";
  function continuitySettings({ sessionKey, fresh = false }) {
    const defaults = read.get("default");
    const saved = read.get(session(sessionKey));
    const scope = journal.journalScope({ sessionKey });
    const cfg = saved || (!scope && fresh === true ? defaults : null);
    return {
      project: scope || cfg?.project || "",
      bound: Boolean(scope),
      enabled: Boolean(cfg?.enabled),
      interrupt: cfg ? Boolean(cfg.interrupt) : true,
      share: Boolean(cfg?.share),
      defaultProject: defaults?.project || "",
      priority: priority(),
    };
  }
  function configure({
    sessionKey,
    project,
    enabled,
    interrupt,
    share,
    defaultNew,
    priority: rule,
  }) {
    const before = continuitySettings({ sessionKey });
    const p = typeof project === "string" ? project.trim() : "";
    if (
      (enabled === true && !p) ||
      p.length > 80 ||
      Array.from(p).some((c) => c.charCodeAt(0) < 32) ||
      sensitive(p)
    ) {
      throw new Error("Use a short project name without credentials.");
    }
    if (before.bound && before.project !== p) {
      throw new Error(
        "This objective already belongs to a project. Start a new one to switch.",
      );
    }
    if (
      rule !== undefined &&
      (typeof rule !== "string" || rule.length > 400 || sensitive(rule))
    ) {
      throw new Error("Keep the priority short and free of credentials.");
    }
    const values = [
      p,
      Number(enabled === true),
      Number(interrupt === true),
      Number(share === true),
      Date.now(),
    ];
    db.exec("BEGIN IMMEDIATE");
    try {
      write.run(sessionKey, ...values);
      if (defaultNew === true && enabled === true) {
        write.run("default", ...values);
      }
      if (defaultNew === false && before.defaultProject === p) {
        db.prepare(
          "DELETE FROM continuity_settings WHERE sessionKey='default'",
        ).run();
      }
      if (rule !== undefined && rule.trim() !== before.priority) {
        db.prepare(
          "INSERT OR REPLACE INTO continuity_priority VALUES(1,?)",
        ).run(rule.trim());
        db.prepare("DELETE FROM continuity_pause WHERE id='priority'").run();
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return continuitySettings({ sessionKey });
  }
  function active({ sessionKey, project }) {
    const s = read.get(session(sessionKey));
    return s?.enabled && s.project === project ? s : null;
  }
  function journalWrite(input) {
    if (!active(input)) {
      return { saved: false, disabled: true };
    }
    const receipt = journal.record(input);
    if (
      receipt.saved &&
      input.role !== "checkpoint" &&
      active(input).interrupt &&
      input.text &&
      !sensitive(input.text)
    ) {
      const now = Date.now();
      const items = triggers(input.project);
      const hit = choose({ query: input.text, insights: items, now });
      if (hit) {
        db.prepare(
          "INSERT OR IGNORE INTO continuity_followups VALUES(?,?)",
        ).run(hit.id, now);
      }
    }
    return receipt;
  }
  function triggers(project) {
    return db
      .prepare(
        "SELECT id,sessionKey,text,kind,dueAt,at,state,trigger FROM journal_insights WHERE project=? AND state='active' AND trigger IS NOT NULL ORDER BY at DESC LIMIT 200",
      )
      .all(project);
  }
  function allowAdvice(input) {
    const { sessionKey, project, fresh } = input;
    if (active(input)?.interrupt) {
      return true;
    }
    if (fresh !== true || read.get(sessionKey) || journal.journalScope(input)) {
      return false;
    }
    const cfg = read.get("default");
    return cfg?.project === project && cfg.interrupt === 1;
  }
  function advise(input) {
    const { project, query = "" } = input;
    if (
      !allowAdvice(input) ||
      typeof query !== "string" ||
      query.length > 32000 ||
      sensitive(query)
    ) {
      return null;
    }
    const now = Date.now();
    const excluded = new Set(
      db
        .prepare("SELECT id FROM continuity_pause WHERE project=? AND until>?")
        .all(project, now)
        .map((x) => x.id),
    );
    const due = db
      .prepare(
        "SELECT id,text,kind,dueAt,at,state,trigger,sessionKey FROM journal_insights i WHERE project=? AND state='active' AND dueAt IS NOT NULL AND dueAt<=? AND NOT EXISTS (SELECT 1 FROM continuity_pause p WHERE p.id=i.id AND p.project=i.project AND p.until>?) ORDER BY dueAt LIMIT 64",
      )
      .all(project, now, now);
    const milestones = db
      .prepare(
        "SELECT i.id,i.text,i.kind,f.dueAt,i.at,i.state,i.trigger,i.sessionKey FROM continuity_followups f JOIN journal_insights i ON i.id=f.id WHERE i.project=? AND i.state='active' AND f.dueAt<=? AND NOT EXISTS (SELECT 1 FROM continuity_pause p WHERE p.id=i.id AND p.project=i.project AND p.until>?) ORDER BY f.dueAt LIMIT 32",
      )
      .all(project, now, now);
    const pool = [...due, ...milestones];
    if (query.trim()) {
      const rule = priority();
      if (rule) {
        pool.push({
          id: "priority",
          kind: "goal",
          state: "active",
          text: rule,
          at: 1,
        });
      }
      pool.push(
        ...triggers(project),
        ...journal.insights({ project, query, limit: 22 }),
        ...journal.insights({ project, limit: 120 }),
      );
    }
    const unique = new Map();
    for (const item of pool) {
      if (!excluded.has(item.id) && !unique.has(item.id)) {
        unique.set(item.id, item);
      }
    }
    const result = choose({ query, insights: [...unique.values()], now });
    if (!result) {
      return null;
    }
    const source = unique.get(result.id);
    return source
      ? {
          id: source.id,
          text: source.text,
          reason:
            source.trigger && source.dueAt
              ? "A previously discussed milestone may have been reached."
              : result.reason,
          kind: source.kind,
          at: source.at,
          sessionKey: source.sessionKey,
        }
      : null;
  }
  function snooze(input) {
    const { project, id } = input;
    if (
      !allowAdvice(input) ||
      typeof id !== "string" ||
      !(
        id === "priority" ||
        db
          .prepare("SELECT 1 FROM journal_insights WHERE project=? AND id=?")
          .get(project, id)
      )
    ) {
      return false;
    }
    db.prepare("INSERT OR REPLACE INTO continuity_pause VALUES(?,?,?)").run(
      project,
      id,
      Date.now() + (input.day === true ? 86400000 : 1800000),
    );
    if (input.day === true) {
      db.prepare(
        "INSERT OR REPLACE INTO continuity_followups SELECT id,? FROM journal_insights WHERE id=? AND project=? AND kind='intention'",
      ).run(Date.now() + 86400000, id, project);
    }
    return true;
  }
  function resumeState(input) {
    if (!active(input)) {
      return null;
    }
    const { project, sessionKey } = input;
    const row = journal.objectives({ project, sessionKey })[0];
    if (!row) {
      return null;
    }
    const last = journal.journalSearch({
      project,
      sessionKey,
      messagesOnly: true,
      limit: 1,
    });
    return { ...row, last: last.find((x) => x.role !== "checkpoint") };
  }
  function context(input) {
    const { project, query, sessionKey, excludeTurnId } = input;
    if (
      !active(input)?.share ||
      typeof query !== "string" ||
      !query.trim() ||
      query.length > 32000 ||
      sensitive(query) ||
      /\b(?:do not|don't|never|without)\b.{0,32}\b(?:memor(?:y|ies)|include|share|attach|recall|use|send|history|context)\b/iu.test(
        query,
      )
    ) {
      return null;
    }
    const resume =
      /\b(?:where were we|pick up|left off|recap|continue|resume|catch me up|what.s next|keep going)\b/iu.test(
        query,
      );
    const asking =
      /\b(?:recall|remember|did we|discuss|talked|previous|last time|what did|earlier)\b/iu.test(
        query,
      );
    const wanted = new Set(terms(query).filter((t) => t.length > 2));
    const relevant = (txt) => terms(txt).some((t) => wanted.has(t));
    const result = [];
    const seen = new Set([query.trim()]);
    function add(kind, text, at, role) {
      if (
        !text ||
        sensitive(text) ||
        text.includes("[Sensitive content omitted]") ||
        seen.has(text) ||
        result.length >= 7
      ) {
        return;
      }
      seen.add(text);
      result.push({
        kind,
        role,
        text: text.slice(0, 540),
        at: new Date(at).toISOString(),
      });
    }
    if (resume) {
      const history = { project, excludeTurnId, messagesOnly: true, limit: 2 };
      let turns = journal.journalSearch({ ...history, sessionKey });
      if (!turns.length) {
        const last = journal.journalSearch({ ...history, limit: 1 })[0];
        if (last) {
          turns = journal.journalSearch({
            ...history,
            sessionKey: last.sessionKey,
          });
        }
      }
      if (turns.length) {
        const row = journal.objectives({
          project,
          sessionKey: turns[0].sessionKey,
        })[0];
        add("last reported plan", row.plan, row.updatedAt, "assistant");
        for (const msg of turns) {
          add("previous turn", msg.text, msg.at, msg.role);
        }
      }
    }
    for (const r of journal.insights({
      project,
      query,
      excludeTurnId,
      limit: 12,
    })) {
      if (relevant(r.text)) {
        add(r.kind, r.text, r.at, r.role);
      }
      if (result.length >= 4) {
        break;
      }
    }
    if (asking) {
      for (const m of journal.journalSearch({
        project,
        query,
        messagesOnly: true,
        excludeTurnId,
        limit: 8,
      })) {
        if (m.role !== "checkpoint" && relevant(m.text)) {
          add("related turn", m.text, m.at, m.role);
        }
        if (result.length >= 6) {
          break;
        }
      }
    }
    for (const r of journal.insights({ project, excludeTurnId, limit: 24 })) {
      if (["goal", "preference"].includes(r.kind)) {
        add(r.kind, r.text, r.at, r.role);
      }
      if (result.length >= 2) {
        break;
      }
    }
    return result.length ? result : null;
  }
  return {
    continuitySettings,
    configure,
    journalWrite,
    advise,
    snooze,
    resumeState,
    context,
  };
}
module.exports = { continuity };
