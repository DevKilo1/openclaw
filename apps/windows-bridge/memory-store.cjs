"use strict";
const { DatabaseSync } = require("node:sqlite");
const { randomUUID, createHash } = require("node:crypto");
const { terms, rank, timeline } = require("./recall.cjs");
const { similarity } = require("./vision.cjs");
const { allowedSession } = require("./requests.cjs");

function text(value, limit, required = false) {
  if (value === undefined && !required) {
    return "";
  }
  if (
    typeof value !== "string" ||
    value.length > limit ||
    value.includes("\0") ||
    (required && !value.trim())
  ) {
    throw new Error("Check the length and contents of the memory fields.");
  }
  return value.trim();
}
function clean(data) {
  const createdAt = data.createdAt ?? Date.now();
  if (
    !Number.isSafeInteger(createdAt) ||
    createdAt < 0 ||
    createdAt > Date.now() + 60000
  ) {
    throw new Error("Choose a date no later than today.");
  }
  const status = data.status ?? "Unverified";
  if (
    !["Unverified", "Prototype", "Tested", "Released", "Retired"].includes(
      status,
    )
  ) {
    throw new Error("Unknown milestone status.");
  }
  const session = text(data.session, 65);
  if (session && !allowedSession(session)) {
    throw new Error("Unknown conversation.");
  }
  return {
    title: text(data.title, 150, true),
    project: text(data.project, 80, true),
    notes: text(data.notes, 6000),
    tags: text(data.tags, 300),
    version: text(data.version, 120),
    createdAt,
    status,
    session,
  };
}
const columns =
  "n.id,n.title,n.project,n.version,n.notes,n.tags,n.createdAt,n.status,n.session,n.kind,n.description,n.source,n.updatedAt,n.frames,n.ocr";
const pick = "SELECT " + columns + " FROM notes n ";
function periodScope(period, project) {
  const params = project ? [project] : [];
  let where = project ? "n.project=?" : "1=1";
  let select = pick;
  if (period.start !== undefined) {
    where += " AND n.createdAt>=?";
    params.push(period.start);
  }
  if (period.end !== undefined) {
    where += " AND n.createdAt<?";
    params.push(period.end);
  }
  if (period.label && period.end === undefined && period.start === undefined) {
    let condition = "instr(lower(title),lower(?))>0";
    if (period.version) {
      condition = "lower(version) IN (lower(?),lower('v'||?))";
      params.unshift(period.version, period.version);
    } else {
      if (period.status) {
        condition = "status=?";
      }
      params.unshift(period.status || period.label);
    }
    if (project) {
      condition = "project=? AND " + condition;
      params.unshift(project);
    }
    const before = period.direction === "before";
    const relation = before ? "<" : ">";
    const edge = before && period.version ? "ASC" : "DESC";
    select = `SELECT ${columns},p.id AS pivotId FROM notes n JOIN (
      SELECT id,project,createdAt,
        row_number() OVER (PARTITION BY project ORDER BY createdAt ${edge},rowid DESC) AS position
      FROM notes WHERE ${condition}
    ) p ON p.project=n.project AND p.position=1 AND n.createdAt${relation}p.createdAt `;
  }
  return { params, where, select };
}
function store(file) {
  const db = new DatabaseSync(file, {
    enableForeignKeyConstraints: true,
    allowExtension: false,
  });
  db.exec("PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;");
  const schema = db.prepare("PRAGMA user_version").get().user_version;
  if (schema > 1) {
    db.close();
    throw new Error("A newer Bridge version is needed to open these memories.");
  }
  if (schema === 0) {
    db.exec(`
 BEGIN IMMEDIATE;
 CREATE TABLE notes(id TEXT PRIMARY KEY,title TEXT NOT NULL,project TEXT NOT NULL,version TEXT NOT NULL,
 notes TEXT NOT NULL,tags TEXT NOT NULL,createdAt INTEGER NOT NULL,status TEXT NOT NULL,session TEXT NOT NULL,
 kind TEXT NOT NULL,description TEXT NOT NULL,source TEXT NOT NULL,updatedAt INTEGER NOT NULL,frames INTEGER NOT NULL,ocr TEXT NOT NULL) STRICT;
 CREATE INDEX timeline ON notes(project,createdAt DESC);
 CREATE INDEX recent ON notes(createdAt DESC);
 CREATE TABLE media(hash TEXT PRIMARY KEY,bytes BLOB NOT NULL,mime TEXT NOT NULL,thumb BLOB NOT NULL,fingerprint TEXT NOT NULL) STRICT;
 CREATE TABLE frames(owner TEXT REFERENCES notes(id) ON DELETE CASCADE,position INTEGER,hash TEXT REFERENCES media(hash),PRIMARY KEY(owner,position)) STRICT;
 CREATE INDEX hashes ON frames(hash);
 CREATE TABLE links(src TEXT REFERENCES notes(id) ON DELETE CASCADE,dst TEXT REFERENCES notes(id) ON DELETE CASCADE,
 reason TEXT NOT NULL,PRIMARY KEY(src,dst),CHECK(src!=dst)) STRICT;
 CREATE INDEX inbound ON links(dst);
 CREATE VIRTUAL TABLE lookup USING fts5(tokens,tokenize='unicode61 remove_diacritics 2');
 PRAGMA user_version=1; COMMIT;`);
  }
  function mutate(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      db.exec("COMMIT");
      return value;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  const evidence = require("./media.cjs").media(db, index);
  const conversations = require("./journal.cjs").journal(db);
  const continuity = require("./continuity.cjs").continuity(db, conversations);
  const diagnostics = require("./health.cjs").health(db, file);
  db.exec(`CREATE TABLE IF NOT EXISTS objective_jobs(
    id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(json_valid(state))
  ) STRICT`);
  const saveJob = db.prepare(
    "INSERT INTO objective_jobs(id,state) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state",
  );
  function jobStorage(op, value) {
    switch (op) {
      case "list":
        return db
          .prepare("SELECT state FROM objective_jobs ORDER BY rowid")
          .all()
          .map(({ state }) => JSON.parse(state));
      case "save": {
        const id = text(value?.id, 128, true);
        if (id !== value.id || Array.isArray(value)) {
          throw new Error("Invalid objective.");
        }
        const state = JSON.stringify(value);
        if (Buffer.byteLength(state) > 1024 ** 2) {
          throw new Error("The objective is too large to save.");
        }
        saveJob.run(id, state);
        return true;
      }
      case "remove":
        return (
          db
            .prepare("DELETE FROM objective_jobs WHERE id=?")
            .run(text(value, 128, true)).changes === 1
        );
      default:
        throw new Error("Unknown objective storage action.");
    }
  }
  function index(id) {
    const n = db.prepare("SELECT rowid,* FROM notes WHERE id=?").get(id);
    const extra = db
      .prepare("SELECT reason FROM links WHERE src=? OR dst=?")
      .all(id, id)
      .map((x) => x.reason);
    const values = [
      n.title,
      n.project,
      n.version,
      n.tags,
      n.notes,
      n.description,
      n.ocr,
      n.status,
      n.kind,
      evidence.mediaText(id),
      ...extra,
    ];
    const tokens = values.flatMap((x) => Array.from(terms(x))).join(" ");
    db.prepare("DELETE FROM lookup WHERE rowid=?").run(n.rowid);
    db.prepare("INSERT INTO lookup(rowid,tokens) VALUES(?,?)").run(
      n.rowid,
      tokens,
    );
  }
  function related(id) {
    return db
      .prepare(
        `SELECT n.id,n.title,n.version,n.createdAt,l.reason,l.src=? as outgoing FROM links l JOIN notes n
 ON n.id=CASE WHEN l.src=? THEN l.dst ELSE l.src END WHERE (l.src=? OR l.dst=?) ORDER BY n.createdAt DESC`,
      )
      .all(id, id, id, id);
  }
  function get(id) {
    const n = db.prepare(pick + " WHERE n.id=?").get(text(id, 36, true));
    if (!n) {
      throw new Error("This memory is no longer available.");
    }
    return { ...n, links: related(id) };
  }
  function frame(id, pos = 0, thumb = false) {
    if (pos !== 0 && pos !== 1) {
      throw new Error("Invalid image number.");
    }
    const img = db
      .prepare(
        "SELECT " +
          (thumb
            ? "m.thumb as bytes, 'image/jpeg' as mime"
            : "m.bytes,m.mime") +
          " FROM frames f JOIN media m ON m.hash=f.hash WHERE f.owner=? AND f.position=?",
      )
      .get(text(id, 36, true), pos);
    if (!img) {
      throw new Error("This image is no longer available.");
    }
    return img;
  }
  function save({
    data,
    images = [],
    source = "Note",
    description = "",
    ocr = "",
  }) {
    const n = clean(data);
    const id = data.id ? text(data.id, 36, true) : randomUUID();
    if (images.length > 2) {
      throw new Error("Expected one or two frames.");
    }
    return mutate(() => {
      if (data.id) {
        const prior = get(id);
        if (n.project !== prior.project && prior.links.length) {
          throw new Error("Remove links before changing the project.");
        }
        if (data.updatedAt !== prior.updatedAt) {
          throw new Error("The memory changed. Reopen it to edit.");
        }
        db.prepare(
          "UPDATE notes SET title=?,project=?,version=?,notes=?,tags=?,createdAt=?,status=?,updatedAt=? WHERE id=?",
        ).run(
          n.title,
          n.project,
          n.version,
          n.notes,
          n.tags,
          n.createdAt,
          n.status,
          Math.max(Date.now(), prior.updatedAt + 1),
          id,
        );
      } else {
        db.prepare(
          "INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ).run(
          id,
          n.title,
          n.project,
          n.version,
          n.notes,
          n.tags,
          n.createdAt,
          n.status,
          n.session,
          images.length ? "Image" : "Note",
          text(description, 2000),
          text(source, 120),
          Date.now(),
          images.length,
          text(ocr, 4000),
        );
        for (const [pos, img] of images.entries()) {
          const hash = createHash("sha256").update(img.bytes).digest("hex");
          db.prepare("INSERT OR IGNORE INTO media VALUES(?,?,?,?,?)").run(
            hash,
            img.bytes,
            img.mime,
            img.thumb,
            img.fingerprint,
          );
          db.prepare("INSERT INTO frames VALUES(?,?,?)").run(id, pos, hash);
        }
      }
      index(id);
      return get(id);
    });
  }
  function link({ id, target, reason, remove: unlink = false }) {
    return mutate(() => {
      const a = get(id),
        b = get(target);
      if (a.id === b.id || a.project !== b.project) {
        throw new Error("Choose another memory in this project.");
      }
      if (unlink) {
        db.prepare(
          "DELETE FROM links WHERE (src=? AND dst=?) OR (src=? AND dst=?)",
        ).run(id, target, target, id);
      } else {
        if (a.links.some((x) => x.id === target)) {
          throw new Error("These memories are already linked.");
        }
        db.prepare("INSERT INTO links VALUES(?,?,?)").run(
          id,
          target,
          text(reason, 300, true),
        );
      }
      index(id);
      index(target);
      return get(id);
    });
  }
  function remove(id) {
    return mutate(() => {
      const n = get(id);
      db.prepare(
        "DELETE FROM lookup WHERE rowid=(SELECT rowid FROM notes WHERE id=?)",
      ).run(id);
      db.prepare("DELETE FROM notes WHERE id=?").run(id);
      db.prepare(
        "DELETE FROM media WHERE NOT EXISTS(SELECT 1 FROM frames WHERE frames.hash=media.hash)",
      ).run();
      for (const x of n.links) {
        index(x.id);
      }
      return true;
    });
  }
  function browse({
    query = "",
    project: requested = "",
    offset = 0,
    similar = "",
  } = {}) {
    const raw = text(query, 500),
      scope = text(requested, 80);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error("Invalid page.");
    }
    const period = timeline(raw);
    const q = period.query;
    const { select, where, params } = periodScope(period, scope);
    const ascending = period.direction === "after";
    const order = ascending
      ? "n.createdAt,n.rowid"
      : "n.createdAt DESC,n.rowid DESC";
    const projects = db
      .prepare(
        "SELECT project,COUNT(*) AS count FROM notes GROUP BY project ORDER BY project COLLATE NOCASE",
      )
      .all();
    const total = projects
      .filter((p) => !scope || scope === p.project)
      .reduce((sum, p) => sum + p.count, 0);
    let rows;
    if (similar) {
      const src = get(similar);
      if (src.project !== scope) {
        throw new Error("Choose the same project for visual comparison.");
      }
      const fp = db
        .prepare(
          "SELECT fingerprint FROM frames JOIN media USING(hash) WHERE owner=? AND position=0",
        )
        .get(similar);
      if (!fp) {
        throw new Error("Select an image to compare.");
      }
      const matches = db
        .prepare(
          "SELECT n.id,m.fingerprint FROM notes n JOIN frames f ON f.owner=n.id AND f.position=0 JOIN media m ON m.hash=f.hash WHERE n.project=? AND n.id!=?",
        )
        .all(scope, similar);
      const read = db.prepare(pick + " WHERE n.id=?");
      rows = matches
        .map((r) => ({
          id: r.id,
          dist: similarity(fp.fingerprint, r.fingerprint),
        }))
        .toSorted((a, b) => b.dist - a.dist)
        .slice(offset, offset + 41)
        .map((x) =>
          Object.assign({}, read.get(x.id), {
            reason: "Similar layout and colors",
          }),
        );
    } else if (!q) {
      rows = db
        .prepare(`${select} WHERE ${where} ORDER BY ${order} LIMIT 41 OFFSET ?`)
        .all(...params, offset);
    } else {
      let candidates;
      const tokens = Array.from(terms(q))
        .slice(0, 32)
        .filter((t) => t.length);
      if (total <= 1500 || !tokens.length) {
        candidates = db
          .prepare(`${select} WHERE ${where} ORDER BY ${order} LIMIT 1500`)
          .all(...params);
      } else {
        const match = tokens
          .map((t) => '"' + t.replaceAll('"', '""') + '"*')
          .join(" OR ");
        candidates = db
          .prepare(
            `${select} JOIN lookup ON lookup.rowid=n.rowid WHERE ${where}
            AND lookup MATCH ? ORDER BY bm25(lookup),${order} LIMIT 1200`,
          )
          .all(...params, match);
      }
      const edges = db.prepare(
        "SELECT src,dst,reason FROM links WHERE src=? OR dst=?",
      );
      const scored = rank(
        candidates.map((r) => {
          const links = edges.all(r.id, r.id);
          return Object.assign({}, r, {
            transcript: evidence.mediaText(r.id),
            linked: links.some(
              (e) => e.src === r.pivotId || e.dst === r.pivotId,
            ),
            tags: [r.tags, r.status, ...links.map((e) => e.reason)].join(" "),
          });
        }),
        q,
        offset + 41,
        ascending,
      );
      rows = scored.slice(offset);
    }
    return {
      projects,
      total,
      more: rows.length > 40,
      rows: rows
        .slice(0, 40)
        .map(
          ({
            id,
            project,
            title,
            version,
            frames,
            createdAt,
            status,
            reason,
            linked,
            notes,
            description,
          }) => ({
            id,
            project,
            title,
            version,
            frames,
            createdAt,
            status,
            reason:
              period.label && !similar
                ? [
                    period.direction === "before"
                      ? "Before " + period.label
                      : "After " + period.label,
                    linked && "linked",
                    reason,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : reason,
            excerpt: (notes || description).slice(0, 135),
          }),
        ),
    };
  }
  function suggest({ query, project }) {
    const message = text(query, 500);
    const scope = text(project, 80, true);
    if (
      !/^(?:(?:hey[ ,]+)?(?:mira[ ,]+)?(?:do you remember|can you (?:remember|recall)|recall|show me (?:the|our) (?:old|previous|earlier))\b|#recall\s)/iu.test(
        message,
      )
    ) {
      return null;
    }
    if (
      /\b(?:do not|don't|never|without)\s+(?:share|send|attach|include|use)\b/i.test(
        message,
      )
    ) {
      return null;
    }
    const best = browse({ query: message, project: scope }).rows[0];
    if (!best || best.project !== scope) {
      return null;
    }
    const row = get(best.id);
    const known = new Set(
      terms(
        [row.title, row.notes, row.tags, row.version, row.description].join(
          " ",
        ),
      ),
    );
    const matching = terms(timeline(message).query).filter((t) => known.has(t));
    if (matching.length < 2) {
      return null;
    }
    return {
      id: row.id,
      title: row.title,
      project: row.project,
      updatedAt: row.updatedAt,
    };
  }
  return {
    ...conversations,
    jobStorage,
    ...continuity,
    ...require("./temporal.cjs").temporalRecall(db, continuity),
    ...diagnostics,
    ...evidence,
    browse,
    suggest,
    save,
    get,
    link,
    remove,
    frame,
    close: () => db.close(),
  };
}
module.exports = { store };
