"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { rank, terms, timeline } = require("./recall.cjs");

const question =
  "Can you show me the one before this notification system with the tiny flashing dot in a corner?";
const still = {
  id: "still",
  title: "Notification system",
  kind: "image",
  description:
    "Landscape 1920 × 1080. Possible tiny red dot in the top-right corner.",
  createdAt: 300,
};

test("a described pulse beats frame differences and a static lookalike", () => {
  const paired = {
    ...still,
    id: "paired",
    description:
      still.description +
      " The tiny red dot in the top-right corner changed brightness between frames. Possible pulse, timing unconfirmed.",
    createdAt: 200,
  };
  const old = {
    id: "early",
    title: "HUD",
    notes: "Small pulsing indicator in upper right",
    createdAt: 100,
  };
  const rows = [
    still,
    paired,
    old,
    {
      id: "other",
      title: "Notification system",
      notes: "Flashing banner at the center of the screen",
    },
    {
      id: "typo",
      title: "Notification system",
      notes: "the word 'flashing' in a tooltip",
    },
  ];
  const hits = rank(rows, question);
  assert.equal(hits[0].id, "early");
  assert.match(hits[0].reason, /pulsing/);
  assert.equal(hits[1].id, "paired");
  assert.match(hits[1].reason, /possible pulse/i);
  assert.match(
    hits.find((row) => row.id === "still").reason,
    /motion unverified/i,
  );
});

test("notes that rule out flashing do not corroborate it", () => {
  const rows = [
    { id: "active", title: "Blinking pip" },
    {
      id: "removed",
      title: "Tiny flashing dot removed from corner notifications",
    },
    { id: "negative", notes: "Tiny dot in the corner does not flash" },
    { id: "steady", notes: "Small non-pulsing dot in the corner" },
  ];
  assert.deepEqual(
    rank(rows, "flashing").map((item) => item.id),
    ["active"],
  );
  assert.equal(rank(rows, question)[0].id, "active");
  assert.ok(
    rank([still], "flashing dot")[0].reason.includes("Motion unverified"),
  );
  assert.match(
    rank([{ ...still, ocr: "FLASHING DOT" }], "pulsing dot")[0].reason,
    /possible pulse/i,
  );
  assert.deepEqual(rank([{ title: "Lost purse" }], "flash"), []);
});

test("rare visual details beat generic repetition, with recency breaking ties", () => {
  const results = rank(
    [
      { id: "special", notes: "Amethyst", createdAt: 20 },
      ...Array.from({ length: 18 }, (_, i) => ({
        id: i,
        title: "HUD HUD HUD",
        createdAt: 200 + i,
      })),
    ],
    "amethyst HUD",
    3,
  );
  assert.deepEqual(
    results.map((row) => row.id),
    ["special", 17, 16],
  );
});

test("project, version, OCR and tags are searchable across fields", () => {
  const row = {
    id: 1,
    project: "Road Show",
    version: "v0.6.4b",
    ocr: "État du véhicule",
    tags: "volunteer",
    kind: "image",
  };
  const rows = [row, { id: 2, title: "Road show", version: "0.6.5b" }];
  assert.equal(rank(rows, "Road Show 0.6.4b")[0].id, 1);
  assert.equal(rank(rows, "vehicule")[0].id, 1);
  assert.equal(rank(rows, "volunteer")[0].id, 1);
  assert.equal(rank(rows, "screenshots")[0].id, 1);
  assert.deepEqual(rank(rows, "0.6.4c"), []);
  assert.equal(
    rank([row, { id: 3, notes: "Road Show" }], "Road Show")[0].id,
    1,
  );
});

test("typos are a fallback, with exact terms preferred", () => {
  const rows = [
    { title: "widescreen" },
    { title: "wide-screen" },
    { title: "widescreens" },
  ];
  assert.equal(rank(rows, "widescr")[0].title, "widescreen");
  assert.equal(rank(rows, "widescren")[0].title, "widescreen");
  assert.equal(rank(rows, "widesceren")[0].title, "widescreen");
  assert.deepEqual(
    rank(rows, "widescreen").map((row) => row.title),
    ["widescreen"],
  );
  assert.deepEqual(rank(rows, "surprise"), []);
});

test("empty search returns a limited timeline without changing input", () => {
  const input = Object.freeze([
    Object.freeze({ title: "first", createdAt: 10 }),
    Object.freeze({ title: "second", createdAt: 15 }),
  ]);
  assert.deepEqual(
    rank(input, "   ", 1).map((row) => row.title),
    ["second"],
  );
  assert.equal(rank(input, "first", 0).length, 0);
  assert.deepEqual(rank(input, "do you remember?"), []);
  assert.deepEqual(
    terms("the tiny flashing dot in the corner"),
    terms("Small pulsing indicator at upper right corner").filter(
      (token) => !["top", "right"].includes(token),
    ),
  );
  assert.equal(input[0].title, "first");
  assert.equal(input[0].score, undefined);
});

test("time markers separate the reference from the thing being sought", () => {
  const parsed = timeline(
    "Show me the HUD before we changed the notification system with a flashing dot.",
  );
  assert.equal(parsed.direction, "before");
  assert.equal(parsed.label, "notification system");
  assert.deepEqual(terms(parsed.query), ["hud", "pulse", "dot"]);
  assert.equal(timeline("redesign after version v1.2.3").version, "1.2.3");
  assert.equal(timeline("HUD before v1.2.3-rc.4").version, "1.2.3-rc.4");
  assert.equal(timeline("after the release").status, "Released");
  assert.equal(timeline("before the release").query, "");
  assert.equal(timeline("new design").query, "new design");
});

test("last month crosses the calendar year and after excludes the entire reference period", () => {
  const january = new Date(2025, 0, 15);
  const lastMonth = timeline("last month", january);
  assert.equal(lastMonth.start, Number(new Date(2024, 11, 1)));
  assert.equal(lastMonth.end, Number(new Date(2025, 0, 1)));
  assert.equal(timeline("after last month", january).start, lastMonth.end);
  assert.equal(timeline("before this month", january).end, lastMonth.end);
});
