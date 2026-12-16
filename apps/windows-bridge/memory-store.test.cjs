"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");
const { store } = require("./memory-store.cjs");

const project = "City tools";
const lookupQuestion =
  "Which notification system used a tiny flashing dot in the corner?";

function fileFor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "Bridge memory & recall-"));
  const file = path.join(dir, "test.sqlite");
  let db;
  t.after(() => {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { file, openFile: () => (db ??= store(file)) };
}

function open(t) {
  const db = store(":memory:");
  t.after(() => db.close());
  return db;
}

function note(title, fields = {}) {
  return { data: { title, project, ...fields } };
}

function image(label) {
  return {
    mime: "image/png",
    bytes: Buffer.from(label),
    thumb: Buffer.from(label + " preview"),
    fingerprint: "v1." + label,
  };
}

function mediaCount(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare("SELECT COUNT(*) AS total FROM media").get().total;
  } finally {
    db.close();
  }
}

test("an image and its context, paired frames and explained link survive reopening", (t) => {
  const { file, openFile } = fileFor(t);
  const session = "agent:main:bridge-" + randomUUID();
  const data = {
    title: "HUD sketch",
    project,
    session,
    tags: "accessibility",
    version: "v0.6.4b",
    status: "Prototype",
    createdAt: 123,
    notes: "Keep the small pulsing indicator in the upper right.",
  };
  const logo = fs.readFileSync(path.join(__dirname, "bridge.png"));
  const images = [{ ...image("bright"), bytes: logo }, image("dim")];
  const db = store(file);
  let id, target;
  try {
    id = db.save({
      data,
      images,
      source: "Window capture",
      description: "Tiny red dot in the top-right corner.",
      ocr: "Contrôle municipal",
    }).id;
    target = db.save(note("Design review", { createdAt: 124 })).id;
    db.link({ id, target, reason: "Feedback about contrast" });
  } finally {
    db.close();
  }
  const reopened = openFile();
  const item = reopened.get(id);
  assert.equal(item.kind, "Image");
  assert.equal(item.frames, 2);
  assert.equal(item.source, "Window capture");
  for (const [key, value] of Object.entries(data)) {
    assert.equal(item[key], value);
  }
  assert.equal(item.links[0].id, target);
  assert.equal(item.links[0].reason, "Feedback about contrast");
  assert.equal(item.links[0].outgoing, 1);
  assert.equal(reopened.get(target).links[0].outgoing, 0);
  for (const [i, img] of images.entries()) {
    const original = reopened.frame(id, i);
    assert.equal(original.mime, img.mime);
    assert.deepEqual(Buffer.from(original.bytes), img.bytes);
    const preview = reopened.frame(id, i, true);
    assert.equal(preview.mime, "image/jpeg");
    assert.deepEqual(Buffer.from(preview.bytes), img.thumb);
  }
  for (const term of [
    "controle",
    "accessibility",
    "0.6.4b",
    "prototype",
    "red",
    lookupQuestion,
  ]) {
    assert.equal(reopened.browse({ project, query: term }).rows[0].id, id);
  }
});

test("project scoping covers search, browsing, similar images and cross-project links", (t) => {
  const db = open(t);
  const images = [image("same")];
  const a = db.save({ ...note("Previous version", { createdAt: 1 }), images });
  const b = db.save({ ...note("Previous version", { createdAt: 2 }), images });
  const outside = db.save({
    ...note("Previous version", { createdAt: 3, project: "Other" }),
    images,
  });
  for (const term of ["", "previous"]) {
    const results = db.browse({ project, query: term });
    assert.equal(results.total, 2);
    assert.deepEqual(
      results.rows.map((row) => row.id),
      [b.id, a.id],
    );
    assert.equal(results.projects.length, 2);
  }
  assert.deepEqual(
    db.browse({ project, similar: a.id }).rows.map((row) => row.id),
    [b.id],
  );
  assert.throws(
    () => db.browse({ project, similar: outside.id }),
    /same project/,
  );
  assert.throws(
    () => db.link({ id: a.id, target: outside.id, reason: "same image" }),
    /this project/,
  );
  assert.equal(db.get(a.id).links.length, 0);
});

test("links are searchable in both directions and lose their search terms on unlink or deletion", (t) => {
  const db = open(t);
  const id = db.save(note("Layout")).id;
  const targets = Array.from(
    { length: 6 },
    (_, i) => db.save(note("Iteration " + i)).id,
  );
  const target = targets.at(-1);
  const reason = "Investigate ultramarine contrast";
  for (const dst of targets) {
    db.link({
      id,
      target: dst,
      reason: dst === target ? reason : "Review placement",
    });
  }
  const matches = () =>
    db.browse({ project, query: "ultramarine" }).rows.map((row) => row.id);
  assert.deepEqual(new Set(matches()), new Set([id, target]));
  assert.throws(
    () => db.link({ id: target, target: id, reason }),
    /already linked/,
  );
  assert.throws(() => db.link({ id, target: id, reason }), /another memory/);
  assert.throws(
    () => db.save({ data: { ...db.get(target), project: "Other" } }),
    /Remove links/,
  );
  db.link({ id: target, target: id, remove: true });
  assert.deepEqual(matches(), []);
  assert.equal(db.get(target).links.length, 0);
  assert.equal(db.get(id).links.length, 5);
  assert.throws(() => db.link({ id, target, reason: "   " }), /fields/);
  db.link({ id, target, reason });
  db.remove(target);
  assert.equal(db.get(id).links.length, 5);
  assert.deepEqual(matches(), []);
});

test("a stale update cannot overwrite newer edits or replace original evidence", (t) => {
  const db = open(t);
  const item = db.save({
    ...note("Draft", { createdAt: 1 }),
    images: [image("original")],
    ocr: "Retained marker",
  });
  const updated = db.save({
    data: {
      ...item,
      title: "Revised",
      status: "Tested",
      notes: "Found a workaround.",
    },
  });
  assert.ok(updated.updatedAt > item.updatedAt);
  assert.throws(
    () => db.save({ data: { ...item, title: "Outdated" } }),
    /changed/,
  );
  assert.deepEqual(db.get(item.id), updated);
  assert.equal(updated.status, "Tested");
  assert.equal(updated.createdAt, 1);
  assert.equal(updated.ocr, "Retained marker");
  assert.equal(Buffer.from(db.frame(item.id).bytes).toString(), "original");
  assert.equal(db.browse({ query: "workaround" }).rows[0].id, item.id);
  assert.equal(db.browse({ query: "Draft" }).rows.length, 0);
});

test("deduplicated media survives until its final reference is deleted", (t) => {
  const { file, openFile } = fileFor(t);
  const db = openFile();
  const shared = image("shared");
  const a = db.save({ ...note("First"), images: [shared, image("private")] });
  const b = db.save({ ...note("Second"), images: [shared] });
  assert.equal(mediaCount(file), 2);
  db.remove(a.id);
  assert.equal(mediaCount(file), 1);
  assert.throws(() => db.get(a.id), /no longer available/);
  assert.throws(() => db.frame(a.id), /no longer available/);
  assert.deepEqual(Buffer.from(db.frame(b.id).bytes), shared.bytes);
  db.remove(b.id);
  assert.equal(mediaCount(file), 0);
  assert.equal(db.browse().total, 0);
});

test("reject invalid metadata, frame positions and malformed writes without partial results", (t) => {
  const { file, openFile } = fileFor(t);
  const db = openFile();
  const noteOnly = db.save(note("Milestone"));
  assert.equal(noteOnly.kind, "Note");
  assert.equal(noteOnly.frames, 0);
  for (const fields of [
    { title: " " },
    { project: "" },
    { notes: "x".repeat(6001) },
    { version: "bad\0field" },
    { createdAt: -1 },
    { createdAt: Date.now() + 86400000 },
    { status: "Confirmed" },
    { session: "agent:main:main" },
  ]) {
    assert.throws(() => db.save(note("Invalid", fields)));
  }
  assert.throws(() =>
    db.save({ ...note("Bad second frame"), images: [image("first"), {}] }),
  );
  assert.throws(
    () =>
      db.save({ ...note("Too many"), images: Array(3).fill(image("frame")) }),
    /two frames/,
  );
  assert.throws(() => db.frame(noteOnly.id, 2), /image number/);
  assert.throws(() => db.browse({ offset: -1 }), /page/);
  assert.throws(
    () => db.browse({ project, similar: noteOnly.id }),
    /Select an image/,
  );
  assert.equal(mediaCount(file), 0);
  assert.equal(db.browse().total, 1);
});

test("a large project recalls an old HUD from a paraphrase and indexes image kind and link reasons", (t) => {
  const db = open(t);
  const old = db.save({
    ...note("HUD", {
      createdAt: 1,
      notes: "Small pulsing indicator in upper right.",
    }),
    images: [image("original")],
  });
  const design = db.save(note("Direction", { createdAt: 2 }));
  db.link({ id: old.id, target: design.id, reason: "Nighttime legibility" });
  for (let i = 0; i < 1500; i++) {
    db.save(
      note("Notification system", {
        createdAt: i + 3,
        notes: "Medium white arc on the map.",
      }),
    );
  }
  const first = db.browse({ project }),
    next = db.browse({ project, offset: 40 });
  assert.equal(first.more, true);
  assert.equal(first.rows.length, 40);
  assert.equal(first.rows.at(-1).createdAt - 1, next.rows[0].createdAt);
  const best = db.browse({ query: lookupQuestion, project }).rows[0];
  assert.equal(best.id, old.id);
  assert.match(best.reason, /pulsing/);
  const { mediaId } = db.mediaSave({
    id: old.id,
    name: "feedback.md",
    bytes: Buffer.from("Glare at high contrast"),
    transcript: "Feedback about rhythm",
  });
  const search = "Do you remember glare and rhythm before Direction?";
  assert.equal(db.browse({ project, query: search }).rows[0].id, old.id);
  assert.equal(db.suggest({ project, query: search }), null);
  db.mediaForget({ id: old.id, mediaId });
  assert.equal(db.browse({ project, query: search }).rows.length, 0);
  assert.equal(
    db.browse({ query: "screenshots", project }).rows[0]?.id,
    old.id,
  );
  assert.deepEqual(
    new Set(
      db.browse({ query: "legibility", project }).rows.map((row) => row.id),
    ),
    new Set([old.id, design.id]),
  );
  db.remove(design.id);
  assert.equal(db.browse({ query: "legibility", project }).rows.length, 0);
});

test("adding the job queue to an existing v1 timeline preserves records, consent and search", (t) => {
  const { file, openFile } = fileFor(t);
  const scope = { sessionKey: "agent:main:bridge-" + randomUUID(), project };
  const first = store(file);
  let existing;
  try {
    existing = first.save(note("Launch drawing"));
    first.configure({ ...scope, enabled: true, share: false });
    first.journalWrite({
      ...scope,
      role: "user",
      turnId: randomUUID(),
      text: "I prefer the small pulsing indicator.",
    });
  } finally {
    first.close();
  }
  const legacy = new DatabaseSync(file);
  try {
    legacy.exec("DROP TABLE objective_jobs");
  } finally {
    legacy.close();
  }
  const db = openFile();
  assert.deepEqual(db.jobStorage("list"), []);
  db.jobStorage("save", { id: randomUUID(), phase: "queued" });
  assert.deepEqual(db.get(existing.id), existing);
  assert.equal(db.continuitySettings(scope).share, false);
  assert.equal(db.temporal({ ...scope, query: "indicator" }).rows.length, 1);
  assert.equal(db.healthCheck({ deep: true }).status, "ok");
});

test("reject a newer schema without replacing existing records", (t) => {
  const { file } = fileFor(t);
  const newer = new DatabaseSync(file);
  try {
    newer.exec(
      "PRAGMA user_version=999; CREATE TABLE future(title TEXT); INSERT INTO future VALUES('Do not overwrite');",
    );
  } finally {
    newer.close();
  }
  assert.throws(() => store(file), /newer Bridge/);
  const reader = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(
      reader.prepare("SELECT title FROM future").get().title,
      "Do not overwrite",
    );
    assert.equal(reader.prepare("PRAGMA user_version").get().user_version, 999);
  } finally {
    reader.close();
  }
});
test("objective recall requires a project, a recall request and two matching details", () => {
  const db = store(":memory:");
  try {
    const earlier = db.save({
      data: {
        project: "Demo",
        title: "HUD",
        notes: "Small pulsing indicator in upper right",
        createdAt: new Date(2025, 1, 15).getTime(),
      },
    });
    db.save({
      data: {
        project: "Other",
        title: "HUD with a tiny flashing dot",
        notes: "Small pulsing indicator in upper right",
      },
    });
    const question = "Do you remember the tiny flashing dot in the corner?";
    assert.equal(
      db.suggest({ project: "Demo", query: question }).id,
      earlier.id,
    );
    assert.equal(
      db.suggest({ project: "Demo", query: "I want a new flashing dot" }),
      null,
    );
    assert.equal(
      db.suggest({ project: "Demo", query: question + " Don't share it." }),
      null,
    );
    assert.equal(
      db.suggest({ project: "Demo", query: "Do you remember a green dot?" }),
      null,
    );
    assert.equal(db.suggest({ project: "Empty", query: question }), null);
    assert.throws(() => db.suggest({ project: "", query: question }));
    assert.equal(
      db.browse({ query: "2025-02", project: "Demo" }).rows[0].id,
      earlier.id,
    );
    assert.equal(
      db.browse({ query: "2025-03", project: "Demo" }).rows.length,
      0,
    );
  } finally {
    db.close();
  }
});

test("before a named milestone uses saved dates, a linked visual and project-local evidence after restart", (t) => {
  const { file, openFile } = fileFor(t);
  const db = store(file);
  const query =
    "Can you recall the HUD before this notification system that had a tiny flashing dot in a corner?";
  let early, milestone;
  try {
    const visual = (createdAt, name = project) =>
      db.save({
        ...note("HUD", {
          createdAt,
          project: name,
          notes: "Small pulsing indicator in upper right corner.",
        }),
        images: [image("marker")],
      });
    visual(500);
    milestone = db.save(
      note("Notification system · Banner", {
        createdAt: 300,
        version: "Iteration 04",
      }),
    );
    early = visual(100);
    visual(200);
    visual(300);
    visual(260, "Other");
    db.link({ id: early.id, target: milestone.id, reason: "Prior treatment" });
  } finally {
    db.close();
  }
  const reopened = openFile();
  const rows = reopened.browse({ query }).rows;
  assert.deepEqual(
    rows.map((r) => r.createdAt),
    [100, 200],
  );
  assert.match(
    rows[0].reason,
    /before notification system · linked · .*pulsing/i,
  );
  assert.equal(reopened.suggest({ query, project }).id, early.id);
  assert.deepEqual(
    reopened
      .browse({ project, query: "HUD after iteration 04" })
      .rows.map((r) => r.createdAt),
    [500],
  );
  assert.equal(reopened.suggest({ query, project: "Other" }), null);
  reopened.link({ id: early.id, target: milestone.id, remove: true });
  assert.equal(reopened.browse({ query, project }).rows[0].createdAt, 200);
  reopened.remove(milestone.id);
  assert.equal(reopened.suggest({ query, project }), null);
});

test("before and after resolve versions and saved release milestones per project without inferring version order", (t) => {
  const db = open(t);
  for (const [createdAt, version, status] of [
    [1, "3.0", "Prototype"],
    [2, "v2.0b", "Released"],
    [3, "v1.2", "Tested"],
    [4, "v1.21", "Retired"],
  ]) {
    db.save(note("Dashboard", { createdAt, version, status }));
  }
  db.save(
    note("Dashboard", {
      project: "Other",
      createdAt: 7,
      version: "v2.0b",
      status: "Released",
    }),
  );
  const times = (query) => db.browse({ query }).rows.map((r) => r.createdAt);
  assert.deepEqual(times("dashboard before v2.0b"), [1]);
  assert.deepEqual(times("before version 2.0b"), [1]);
  assert.deepEqual(times("after the release"), [3, 4]);
  assert.deepEqual(times("dashboard after 2.0b"), [3, 4]);
  assert.deepEqual(times("before the retirement"), [3, 2, 1]);
  assert.deepEqual(times("before v2.0"), []);
  assert.deepEqual(times("after absent milestone"), []);
  db.save(note("More work", { createdAt: 5, version: "2.0b" }));
  assert.deepEqual(times("before v2.0b"), [1]);
  assert.deepEqual(times("after v2.0b"), []);
  assert.equal(
    db.suggest({ project, query: "Do you remember dashboard before v2.0b?" }),
    null,
  );
});

test("local days, months and strict boundaries reject invalid dates", (t) => {
  const db = open(t);
  for (const [month, day] of [
    [1, 28],
    [1, 29],
    [2, 1],
    [2, 2],
  ]) {
    db.save(
      note("Layout", { createdAt: Number(new Date(2024, month, day, 12)) }),
    );
  }
  const days = (query) =>
    db
      .browse({ query, project })
      .rows.map((r) => new Date(r.createdAt).getDate());
  assert.deepEqual(days("2024-02"), [29, 28]);
  assert.deepEqual(days("layout before 2024-02-29"), [28]);
  assert.deepEqual(days("layout 2024-02-29"), [29]);
  assert.deepEqual(days("layout after 2024-02-29"), [1, 2]);
  assert.deepEqual(days("layout after 2024-02"), [1, 2]);
  assert.deepEqual(days("before 2024-02-30"), []);
  assert.deepEqual(days("2024-13"), []);
});
