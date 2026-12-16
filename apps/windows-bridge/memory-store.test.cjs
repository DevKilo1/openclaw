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
const query =
  "Which notification system used a tiny flashing dot in the corner?";

function fileFor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "Bridge memory & recall-"));
  t.after(() =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }),
  );
  return path.join(dir, "test.sqlite");
}

function open(t, file = ":memory:") {
  const db = store(file);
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
  const file = fileFor(t);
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
  const reopened = open(t, file);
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
    query,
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
  const file = fileFor(t);
  const db = open(t, file);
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
  const file = fileFor(t);
  const db = open(t, file);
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
  const best = db.browse({ query, project }).rows[0];
  assert.equal(best.id, old.id);
  assert.match(best.reason, /pulsing/);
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

test("reject a newer schema without replacing existing records", (t) => {
  const file = fileFor(t);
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
