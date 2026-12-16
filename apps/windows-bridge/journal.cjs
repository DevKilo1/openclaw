"use strict";
const { createHash, randomUUID } = require("node:crypto");
const { allowedSession } = require("./requests.cjs");
const { terms } = require("./recall.cjs");
const { extract, sensitive } = require("./judgment.cjs");

function field(value, length, required = false) {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    value.length > length ||
    (required && !value.trim())
  ) {
    throw new Error("Check the length and contents of the journal entry.");
  }
  return value;
}
function scope(project) {
  return field(project, 80, true).trim();
}
function objective(key) {
  if (!allowedSession(key)) {
    throw new Error("Invalid journal objective.");
  }
  return key;
}
function page(options, fallback, max = 100) {
  const { limit = fallback, offset = 0 } = options;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > max
  ) {
    throw new Error("Invalid journal page.");
  }
  return [limit, offset];
}

function journal(db) {
  function write(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  write(() => {
    const setup = !db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='journal_terms'")
      .get();
    db.exec(`
      CREATE TABLE IF NOT EXISTS journal_sessions (
        sessionKey TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL,
        updatedAt INTEGER NOT NULL, status TEXT NOT NULL, plan TEXT NOT NULL, planAt INTEGER NOT NULL,
        summary TEXT NOT NULL, dirty INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS journal_recent ON journal_sessions(project,updatedAt DESC);
      CREATE INDEX IF NOT EXISTS journal_dirty ON journal_sessions(updatedAt) WHERE dirty=1;
      CREATE TABLE IF NOT EXISTS journal_turns (
        id INTEGER PRIMARY KEY, sessionKey TEXT NOT NULL REFERENCES journal_sessions ON DELETE CASCADE, project TEXT NOT NULL,
        turnId TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL,
        plan TEXT NOT NULL, status TEXT NOT NULL, UNIQUE(sessionKey,turnId,role)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS journal_project ON journal_turns(project,at DESC,id DESC);
      CREATE INDEX IF NOT EXISTS journal_history ON journal_turns(sessionKey,at DESC,id DESC);
      CREATE INDEX IF NOT EXISTS journal_speaker ON journal_turns(sessionKey,role,at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS journal_insights (
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, source INTEGER NOT NULL REFERENCES journal_turns ON DELETE CASCADE,
        sessionKey TEXT NOT NULL, project TEXT NOT NULL, at INTEGER NOT NULL,
        kind TEXT NOT NULL, text TEXT NOT NULL, key TEXT, trigger TEXT, dueAt INTEGER,
        topic TEXT NOT NULL, state TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS journal_current ON journal_insights(project,topic) WHERE state!='superseded';
      CREATE INDEX IF NOT EXISTS journal_source ON journal_insights(source);
      CREATE INDEX IF NOT EXISTS journal_archive ON journal_insights(project,at DESC);
      CREATE INDEX IF NOT EXISTS journal_local ON journal_insights(sessionKey,at DESC);
      CREATE INDEX IF NOT EXISTS journal_active ON journal_insights(project,at DESC) WHERE state='active';
      CREATE VIRTUAL TABLE IF NOT EXISTS journal_terms USING fts5(tokens);
      CREATE VIRTUAL TABLE IF NOT EXISTS insight_terms USING fts5(tokens);
      CREATE TRIGGER IF NOT EXISTS journal_remove AFTER DELETE ON journal_turns BEGIN
        DELETE FROM journal_terms WHERE rowid=old.id;
      END;
      CREATE TRIGGER IF NOT EXISTS journal_forget AFTER DELETE ON journal_insights BEGIN
        DELETE FROM insight_terms WHERE rowid=old.rowid;
      END;
    `);
    if (setup) {
      db.exec(`INSERT INTO journal_terms(journal_terms,rank) VALUES ('secure-delete',1);
        INSERT INTO insight_terms(insight_terms,rank) VALUES ('secure-delete',1);`);
    }
  });

  function learn(
    { kind, text, key = null, trigger = null, dueAt = null },
    source,
    { sessionKey, project, role, at },
  ) {
    const topic = createHash("sha256")
      .update(
        JSON.stringify([
          role,
          kind,
          key || [text.trim().toLowerCase(), trigger, dueAt],
        ]),
      )
      .digest("hex");
    const previous = db
      .prepare(
        "SELECT id,text,at,state FROM journal_insights WHERE project=? AND topic=? AND state!='superseded'",
      )
      .get(project, topic);
    let state = "active";
    if (previous) {
      if (previous.at > at) {
        state = "superseded";
      } else {
        if (previous.text.toLowerCase() === text.toLowerCase()) {
          state = previous.state;
        }
        db.prepare(
          "UPDATE journal_insights SET state='superseded' WHERE id=?",
        ).run(previous.id);
      }
    }
    const result = db
      .prepare(
        "INSERT INTO journal_insights VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        randomUUID(),
        source,
        sessionKey,
        project,
        at,
        kind,
        text,
        key,
        trigger,
        dueAt,
        topic,
        state,
      );
    db.prepare("INSERT INTO insight_terms(rowid,tokens) VALUES(?,?)").run(
      result.lastInsertRowid,
      terms([text, trigger, kind].join(" ")).join(" "),
    );
  }

  function record(data) {
    const project = scope(data.project),
      sessionKey = objective(data.sessionKey);
    const {
      role,
      at = Date.now(),
      status = role === "assistant" ? "done" : "running",
    } = data;
    if (
      !["user", "assistant", "checkpoint"].includes(role) ||
      !["running", "done", "failed", "interrupted"].includes(status) ||
      !Number.isSafeInteger(at) ||
      at < 0 ||
      at > Date.now() + 60000
    ) {
      throw new Error("Invalid journal entry.");
    }
    const turnId = field(data.turnId, 200, true);
    const raw = field(data.text ?? "", 131072, role !== "checkpoint");
    const title = field(data.title ?? "", 240);
    const plan = field(data.plan ?? "", 16384);
    const redacted = sensitive(raw);
    const text = redacted ? "[Sensitive content omitted]" : raw;
    const heading = redacted || sensitive(title) ? "" : title.trim();
    const checklist = sensitive(plan) ? "[Sensitive content omitted]" : plan;
    return write(() => {
      const prior = db
        .prepare("SELECT project FROM journal_sessions WHERE sessionKey=?")
        .get(sessionKey);
      if (prior && prior.project !== project) {
        throw new Error("This objective belongs to another project.");
      }
      if (!prior) {
        db.prepare(
          "INSERT INTO journal_sessions VALUES(?,?,?,?,?,?,?,?,?)",
        ).run(
          sessionKey,
          project,
          heading || text.trim().slice(0, 90) || "Objective",
          at,
          status,
          "",
          -1,
          "",
          1,
        );
      }
      const turn = db
        .prepare(
          `INSERT INTO journal_turns(sessionKey,project,turnId,role,text,at,plan,status) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(sessionKey,turnId,role) DO NOTHING`,
        )
        .run(sessionKey, project, turnId, role, text, at, checklist, status);
      if (!turn.changes) {
        return { saved: false };
      }
      db.prepare("INSERT INTO journal_terms(rowid,tokens) VALUES(?,?)").run(
        turn.lastInsertRowid,
        terms([text, checklist, prior ? "" : heading].join(" ")).join(" "),
      );
      db.prepare(
        `UPDATE journal_sessions SET
        title=COALESCE(NULLIF(?,''),title), updatedAt=?,status=?,summary=?,dirty=1
        WHERE sessionKey=? AND updatedAt<=?`,
      ).run(
        heading,
        at,
        status,
        (text.trim() || checklist).slice(0, 600),
        sessionKey,
        at,
      );
      if (checklist) {
        db.prepare(
          "UPDATE journal_sessions SET plan=?,planAt=? WHERE sessionKey=? AND planAt<=?",
        ).run(checklist, at, sessionKey, at);
      }
      if (!redacted && role !== "checkpoint") {
        for (const item of extract({ role, text, at })) {
          learn(item, turn.lastInsertRowid, { project, sessionKey, role, at });
        }
      }
      return { saved: true };
    });
  }

  function search(options, facts) {
    const {
      project,
      sessionKey,
      turnId,
      query = "",
      includeInactive = false,
    } = options;
    const filters = [
      facts ? "i.project=?" : "t.project=?",
      "s.project=t.project",
    ];
    if (facts) {
      filters.push("i.project=t.project");
    }
    const args = [scope(project)];
    if (sessionKey !== undefined) {
      filters.push(facts ? "i.sessionKey=?" : "t.sessionKey=?");
      args.push(objective(sessionKey));
    }
    if (turnId !== undefined) {
      filters.push("t.turnId=?");
      args.push(field(turnId, 200, true));
    }
    if (facts && options.id !== undefined) {
      filters.push("i.id=?");
      args.push(field(options.id, 36, true));
    }
    if (options.messagesOnly === true) {
      filters.push("t.role!='checkpoint'");
    }
    if (options.excludeTurnId !== undefined) {
      filters.push("t.turnId!=?");
      args.push(field(options.excludeTurnId, 200, true));
    }
    if (facts && includeInactive !== true) {
      filters.push("i.state='active'");
    }
    const tokens = terms(field(query, 32000)).slice(0, 32);
    if (query.trim() && !tokens.length) {
      return [];
    }
    const index = facts ? "insight_terms" : "journal_terms";
    let table = facts
      ? "journal_insights i JOIN journal_turns t ON t.id=i.source"
      : "journal_turns t";
    const fields = facts
      ? "i.id,i.kind,i.text,i.state,i.key,i.trigger,i.dueAt"
      : "t.id,t.text,t.plan,t.status";
    if (tokens.length) {
      table +=
        " JOIN " +
        index +
        " ON " +
        index +
        ".rowid=" +
        (facts ? "i" : "t") +
        ".rowid";
      filters.push(index + " MATCH ?");
      args.push(tokens.map((term) => '"' + term + '"*').join(" OR "));
    }
    return db
      .prepare(
        `SELECT s.project,s.title,t.sessionKey,t.turnId,t.role,t.at,${fields}
      FROM ${table} JOIN journal_sessions s ON s.sessionKey=t.sessionKey
      WHERE ${filters.join(" AND ")}
      ORDER BY ${tokens.length ? index + ".rank," : ""}${facts ? "i.at DESC,i.source DESC,i.rowid DESC" : "t.at DESC,t.id DESC"}
      LIMIT ? OFFSET ?`,
      )
      .all(...args, ...page(options, facts ? 40 : 30, facts ? 200 : 100));
  }

  function objectives(options) {
    const args = [scope(options.project)];
    if (options.sessionKey !== undefined) {
      args.push(objective(options.sessionKey));
    }
    return db
      .prepare(
        `SELECT project,sessionKey,title,status,plan,updatedAt,summary FROM journal_sessions
      WHERE project=? ${args.length === 2 ? "AND sessionKey=?" : ""} ORDER BY updatedAt DESC,rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, ...page(options, 50));
  }
  function journalScope({ sessionKey }) {
    return (
      db
        .prepare("SELECT project FROM journal_sessions WHERE sessionKey=?")
        .get(objective(sessionKey))?.project ?? ""
    );
  }
  function journalProjects() {
    return db
      .prepare(
        "SELECT project,count(*) AS count FROM journal_sessions GROUP BY project ORDER BY max(updatedAt) DESC LIMIT 500",
      )
      .all();
  }
  function revise({ project, id, state }) {
    if (!["done", "dismissed", "active"].includes(state)) {
      throw new Error("Invalid insight state.");
    }
    const result = db
      .prepare(
        "UPDATE journal_insights SET state=? WHERE project=? AND id=? AND state!='superseded'",
      )
      .run(state, scope(project), field(id, 36, true));
    if (!result.changes) {
      throw new Error("This insight is no longer current.");
    }
    return true;
  }
  function eraseObjective({ project, sessionKey }) {
    return write(
      () =>
        db
          .prepare(
            "DELETE FROM journal_sessions WHERE project=? AND sessionKey=?",
          )
          .run(scope(project), objective(sessionKey)).changes === 1,
    );
  }

  function consolidate() {
    return write(() => {
      const rows = db
        .prepare(
          "SELECT sessionKey FROM journal_sessions WHERE dirty=1 ORDER BY updatedAt LIMIT 25",
        )
        .all();
      if (rows.length) {
        const recent = db.prepare(
          "SELECT role,at,id,substr(text,1,300) AS text FROM journal_turns WHERE sessionKey=? AND role=? ORDER BY at DESC,id DESC LIMIT 1",
        );
        const save = db.prepare(
          "UPDATE journal_sessions SET summary=?,dirty=0 WHERE sessionKey=?",
        );
        for (const { sessionKey } of rows) {
          const user = recent.get(sessionKey, "user");
          const summary = [
            user,
            recent.get(sessionKey, "assistant"),
            recent.get(sessionKey, "checkpoint"),
          ]
            .filter(
              (row) =>
                row?.text &&
                (!user ||
                  row.at > user.at ||
                  (row.at === user.at && row.id >= user.id)),
            )
            .toSorted((a, b) => a.at - b.at || a.id - b.id)
            .map((row) => row.role + " · " + row.text)
            .join("\n");
          save.run(summary, sessionKey);
        }
        db.exec(
          "INSERT INTO journal_terms(journal_terms,rank) VALUES('merge',16); INSERT INTO insight_terms(insight_terms,rank) VALUES('merge',16)",
        );
      }
      return { consolidated: rows.length };
    });
  }

  return {
    record,
    objectives,
    journalProjects,
    journalScope,
    journalSearch: (options) => search(options, false),
    insights: (options) => search(options, true),
    revise,
    eraseObjective,
    consolidate,
  };
}
module.exports = { journal };
