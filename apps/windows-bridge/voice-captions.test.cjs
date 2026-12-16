"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createCaptions } = require("./voice-captions.js");

function update(role, text, extra = {}) {
  return {
    type: "transcript",
    role,
    text,
    final: false,
    turnId: "a",
    ...extra,
  };
}

test("Quicksilver token fragments preserve spacing, overlap and authoritative final rewrites", () => {
  const c = createCaptions();
  const initial = c.push(update("user", "Pro"));
  c.push(update("user", "ject"));
  c.push(update("assistant", "Just"));
  c.push(update("user", " "));
  c.push(update("assistant", " a mo"));
  c.push(update("user", "one"));
  assert.deepEqual(
    c.rows().map((r) => r.text),
    ["Project one", "Just a mo"],
  );
  const user = c.push(
    update("user", "Project won.", { final: true, transcriptId: "u1" }),
  );
  assert.equal(user.id, initial.id);
  assert.equal(user.text, "Project won.");
  assert.equal(initial.text, "Pro");
  c.push(
    update("assistant", "One moment.", { final: true, transcriptId: "a1" }),
  );
  assert.deepEqual(
    c.rows().map((r) => r.text),
    ["Project won.", "One moment."],
  );
});

test("two identical spoken phrases can share a relay turn, while a replayed final is ignored", () => {
  const c = createCaptions();
  const first = update("user", "Yes.", { final: true, transcriptId: "u1" });
  c.push(first);
  const current = c.push(update("user", "Y"));
  assert.equal(c.push(first), null);
  assert.equal(c.push({ ...first, transcriptId: "u2" }).id, current.id);
  c.push(update("user", "Yes.", { final: true }));
  assert.equal(new Set(c.rows().map((row) => row.id)).size, 3);
  assert.ok(c.rows().every((row) => row.final && row.text === "Yes."));
});

test("snapshots replace rather than accumulate and verbatim fragments append exactly", () => {
  const c = createCaptions();
  const snapshot = (text) =>
    update("assistant", text, { textMode: "snapshot" });
  c.push(snapshot("I"));
  c.push(snapshot("I can"));
  c.push({ ...snapshot("We can."), final: true });
  c.push(update("assistant", "We ", { textMode: "verbatim" }));
  c.push(update("assistant", "can.", { final: true, textMode: "verbatim" }));
  assert.deepEqual(
    c.rows().map((row) => row.text),
    ["We can.", "We can."],
  );
});

test("a barge-in drops only matching assistant partials, and allows a new reply", () => {
  const c = createCaptions();
  c.push(update("assistant", "Previous.", { final: true, transcriptId: "a0" }));
  c.push(update("user", "Wa"));
  c.push(update("assistant", "Halfway"));
  c.push(update("assistant", "Unrelated", { turnId: "b" }));
  c.clear("a");
  assert.deepEqual(
    c.rows().map((row) => row.text),
    ["Previous.", "Wa", "Unrelated"],
  );
  c.clear();
  c.push(update("user", "it."));
  c.push(update("assistant", "Yes?"));
  assert.deepEqual(
    c.rows().map((row) => row.text),
    ["Previous.", "Wait.", "Yes?"],
  );
});

test("the transcript bounds Unicode text and display history independently from replay detection", () => {
  const c = createCaptions();
  const first = update("assistant", "🦋".repeat(9000), {
    final: true,
    transcriptId: "first",
  });
  const entry = c.push(first);
  assert.ok(entry.text.length <= 8000 && entry.text.isWellFormed());
  for (let i = 0; i < 140; i++) {
    c.push(update("user", String(i), { final: true, transcriptId: "u" + i }));
  }
  assert.equal(c.push(first), null);
  assert.equal(c.rows().length, 60);
  assert.equal(c.rows().at(-1).text, "139");
  c.rows().splice(0);
  assert.equal(c.rows().length, 60);
});

test("invalid callbacks or empty finals never create entries", () => {
  const c = createCaptions();
  for (const input of [
    undefined,
    { type: "audio" },
    update("tool", "hello"),
    update("user", null),
    update("user", " ", { final: true }),
    update("assistant", "text", { final: "false" }),
    update("user", "bad", { transcriptId: {} }),
    update("user", "bad", { textMode: "custom" }),
  ]) {
    assert.equal(c.push(input), null);
  }
  assert.deepEqual(c.rows(), []);
});
