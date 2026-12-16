"use strict";

const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { store } = require("./memory-store.cjs");
const { memoryService } = require("./memory.cjs");

const day = 86400000;
const hour = 3600000;
const clock = (month, date, hours = 0) =>
  new Date(2025, month - 1, date, hours).getTime();
const now = clock(5, 14, 16);
const scope = (project = "Studio") => ({
  project,
  sessionKey: "agent:main:bridge-" + randomUUID(),
});
const on = { enabled: true, share: true, interrupt: true };
function setup(t) {
  t.mock.method(Date, "now", () => now);
  const db = store(":memory:");
  t.after(() => db.close());
  const s = scope();
  db.configure({ ...s, ...on });
  const put = (text, at, extra = {}) =>
    db.journalWrite({
      ...s,
      turnId: randomUUID(),
      text,
      role: "user",
      at,
      ...extra,
    });
  const read = (query = "", extra = {}) =>
    db.temporal({ ...s, query, ...extra });
  return { s, db, put, read };
}

test("elapsed project and objective time excludes the pending turn and plan checkpoints", (t) => {
  const { s, db, put, read } = setup(t);
  const other = scope();
  db.configure({ ...other, ...on });
  put("Run the demo.", now - day - 2 * hour);
  put("Clean the docs.", now - hour, other);
  put("", now - 500, { role: "checkpoint", plan: "Remember the demo." });
  put("How long ago was that?", now, { turnId: "now" });
  const result = read("Keep going.", { excludeTurnId: "now" });
  assert.equal(result.lastProjectAt, now - hour);
  assert.equal(result.lastSessionAt, now - day - 2 * hour);
  assert.ok(result.context.includes(new Date(now).toString()));
  assert.match(result.context, /1d 2h ago/);
  assert.match(result.context, /1h ago/);
  assert.doesNotMatch(result.context, /Remember|How long/);
  assert.equal(db.eraseObjective(s), true);
  assert.equal(read().enabled, false);
});

test("landmark lookup crosses journal and visual records locally and keeps attachments out of automatic context", (t) => {
  const { db, s, put, read } = setup(t);
  put("The HUD needs more contrast.", now - 5 * day);
  put("A hosting company could help developers.", now - 4 * day);
  put("Verified fix: increased contrast on the HUD.", now - day, {
    role: "assistant",
  });
  const image = db.save({
    data: {
      project: s.project,
      title: "Badge mockup",
      createdAt: now - 2 * day,
      notes: "Private image description",
      version: "v0.3",
    },
    images: [
      {
        mime: "image/png",
        bytes: Buffer.from("image"),
        thumb: Buffer.from("small"),
        fingerprint: "v1.0",
      },
    ],
  });
  const { rows, anchor, context } = read(
    "What were we working on around the time I started talking about building a hosting company?",
  );
  assert.match(anchor.text, /hosting company/);
  assert.deepEqual(
    rows.map((r) => r.kind),
    ["conversation", "visual", "conversation"],
  );
  assert.equal(rows[1].id, image.id);
  assert.equal(rows[1].title, "Badge mockup");
  assert.match(rows[0].relation, /Before/);
  assert.match(rows[2].relation, /Reported fix.*After/);
  assert.match(context, /contrast/);
  assert.doesNotMatch(context, /Badge|mockup|v0.3|description/);
  const previous = read("HUD before Badge mockup");
  assert.equal(previous.rows.length, 1);
  assert.equal(previous.anchor.id, image.id);
  assert.doesNotMatch(previous.context, /Badge|HUD/);
  const next = read("HUD after hosting company");
  assert.deepEqual(
    next.rows.map((r) => r.role),
    ["assistant"],
  );
  assert.equal(read("Before nothing like this").unresolved, true);
});

test("calendar search supports inclusive date ranges and local month and week boundaries", (t) => {
  const { put, read } = setup(t);
  put("April", clock(4, 30, 23));
  put("Sunday", clock(5, 11, 22));
  put("Monday", clock(5, 12));
  put("Tuesday", clock(5, 13, 23));
  put("Wednesday", clock(5, 14, 2));
  const words = (q) => read(q).rows.map((r) => r.text);
  assert.deepEqual(words("last month"), ["April"]);
  assert.deepEqual(words("a month ago"), ["April"]);
  assert.deepEqual(words("this week"), ["Monday", "Tuesday", "Wednesday"]);
  assert.deepEqual(words("last week"), ["Sunday"]);
  assert.deepEqual(words("yesterday"), ["Tuesday"]);
  assert.deepEqual(words("today"), ["Wednesday"]);
  assert.deepEqual(words("two days ago"), ["Monday"]);
  assert.deepEqual(words("last 2 days"), ["Tuesday", "Wednesday"]);
  assert.deepEqual(words("before 2025-05"), ["April"]);
  assert.deepEqual(words("after 2025-05-13"), ["Wednesday"]);
  assert.deepEqual(words("2025-05-12 to 2025-05-13"), ["Monday", "Tuesday"]);
  assert.deepEqual(words("2025-05-13 through 2025-05-12"), []);
  assert.equal(read("2025-02-29").invalid, true);
  assert.deepEqual(words("2025-11"), []);
  assert.deepEqual(words("2025-05-14"), ["Wednesday"]);
});

test("date range uses a local calendar day at a daylight saving change", (t) => {
  const tz = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => {
    if (tz) {
      process.env.TZ = tz;
    } else {
      delete process.env.TZ;
    }
  });
  const { read } = setup(t);
  const result = read("2025-03-09");
  assert.equal(result.end - result.start, 23 * hour);
});

test("insight changes, repetitions and pending reminders reflect saved records and snoozes", (t) => {
  const { s, db, put, read } = setup(t);
  put("I prefer light mode.", now - 4 * day);
  put("I prefer dark mode.", now - 3 * day);
  put("Check the colors.", now - 2 * day);
  put("Check the colors.", now - day);
  put("Remind me in 2 hours to review the colors.", now - hour);
  const result = read("timeline");
  assert.match(result.rows[0].relation, /Superseded/);
  assert.match(result.rows[3].relation, /Repeated/);
  assert.equal(result.reminders[0].dueAt, now + hour);
  assert.match(result.context, /reminder due/);
  assert.equal(
    db.snooze({
      ...s,
      id: db.insights(s).find((i) => i.kind === "intention").id,
    }),
    true,
  );
  assert.equal(read().reminders.length, 0);
  assert.doesNotMatch(read("keep going").context, /reminder due/);
});

test("duration lookup separates elapsed dates from recorded active time and retains old completion evidence", (t) => {
  const { put, read } = setup(t);
  put("Start a new HUD.", now - 20 * day);
  put("Autopilot finished the HUD in 3h with 47m active.", now - 19 * day, {
    role: "assistant",
  });
  for (let i = 14; i > 0; i--) {
    put("Iterating HUD " + i, now - i * day);
  }
  const result = read("How long did it take us to develop the HUD?", {
    limit: 3,
  });
  assert.equal(result.rows.length, 3);
  assert.equal(result.rows[0].at, now - 20 * day);
  assert.equal(result.rows.at(-1).at, now - day);
  assert.match(result.context, /Reported duration/);
  assert.match(result.context, /47m active/);
  assert.match(result.context, /19d between sampled messages/);
  assert.match(result.context, /Do not count gaps as active work/);
  assert.ok(result.context.length < 3500);
  assert.throws(() => read("", { limit: 99 }), /timeline/);
});

test("queries and material shared with the model honor project consent, private records and explicit opt-outs", (t) => {
  const { s, db, put, read } = setup(t);
  const other = scope("Hidden");
  db.configure({ ...other, ...on });
  put("Theme selection.", now - day);
  put("A hidden milestone.", now - hour, other);
  put("Token is avoidme.", now - hour);
  db.save({
    data: {
      project: s.project,
      title: "API key: private code",
      createdAt: now - hour,
    },
  });
  assert.doesNotMatch(
    JSON.stringify(read("today")),
    /avoidme|idden|private code/,
  );
  assert.equal(read("today", { project: other.project }).enabled, false);
  assert.equal(read("today", { sessionKey: other.sessionKey }).context, "");
  assert.equal(
    read("Don't use my history, what did we do yesterday?").context,
    "",
  );
  assert.equal(read("Don’t\nshare my timeline").context, "");
  assert.equal(read("password: secret").context, "");
  assert.equal(
    db.temporal({ project: s.project, localOnly: true, query: "yesterday" })
      .context,
    "",
  );
  db.configure({ ...s, ...on, share: false });
  assert.equal(read("yesterday").rows.length, 1);
  assert.equal(read("yesterday").context, "");
  assert.equal(db.context({ ...s, query: "yesterday" }), null);
  db.configure({ ...s, enabled: false });
  assert.equal(read("yesterday").rows.length, 0);
  assert.equal(read("yesterday").lastProjectAt, null);
});

test("actual memory worker adds scoped timing to chat, respects the payload budget, and survives a restart", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "bridge-time-"));
  const s = scope();
  let service = memoryService({ root, files: __dirname });
  t.after(async () => {
    await service.close();
    rmSync(root, { recursive: true, force: true });
  });
  await service.dispatch("configure", { ...s, ...on });
  await service.dispatch("journalWrite", {
    ...s,
    text: "A prototype for Atlas.",
    at: Date.now() - hour,
    turnId: "first",
    role: "user",
  });
  await service.close();
  service = memoryService({ root, files: __dirname });
  const request = {
    message: "When did we last work on Atlas?",
    sessionKey: s.sessionKey,
    idempotencyKey: "new",
  };
  const reply = await service.recall(request, s.project);
  assert.match(reply.message, /prototype for Atlas/);
  assert.match(reply.message, /previousObjectiveMessage/);
  assert.equal(
    await service.recall(request, s.project, { maxPayload: 100 }),
    request,
  );
  assert.equal(
    (await service.dispatch("temporal", { ...s, query: "Atlas" })).rows.length,
    1,
  );
  await service.dispatch("eraseObjective", s);
  assert.equal(await service.recall(request, s.project), request);
});

test("relative lookup distinguishes a visual description from the reference and honors release ordering", (t) => {
  const { s, db, put, read } = setup(t);
  db.save({
    data: {
      title: "Legacy HUD",
      project: s.project,
      notes: "Small pulsing indicator in the corner",
      createdAt: now - 7 * day,
    },
  });
  put("We shipped the notification system.", now - 6 * day);
  put("We shipped a second notification system.", now - day);
  const result = read(
    "Do you remember the one we had before this notification system that had the tiny flashing dot in the corner?",
  );
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].title, "Legacy HUD");
  assert.equal(result.anchor.at, now - day);
  assert.equal(read("before the first launch").anchor.at, now - 6 * day);
  assert.equal(read("before launch").anchor.at, now - day);
  assert.doesNotMatch(result.context, /Legacy HUD/);
  assert.equal(read("today", { localOnly: true }).context, "");
});
