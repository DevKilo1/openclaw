"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const { createObjectives } = require("./objectives.cjs");
const { memoryService } = require("./memory.cjs");
const none = { read: false, write: false, test: "", commit: false };
const edits = { ...none, read: true, write: true };
const plan = {
  steps: ["Inspect", "Implement"],
  reason: "Read the input and change one file.",
  suggested: edits,
};
const action = (type, props = {}) => ({ step: 2, action: { type, ...props } });
const finish = action("finish", { report: "Checked the requested outcome." });
const pass = { pass: true, reason: "Verified against the evidence." };
const digest = (s) => createHash("sha256").update(s).digest("hex");

function fixture(t) {
  const temp = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "bridge-run-")),
  );
  const root = path.join(temp, "harness"),
    workspace = path.join(root, "workspace");
  const install = path.join(temp, "program"),
    profile = path.join(temp, "profile");
  const calls = [],
    replies = [];
  for (const folder of [
    workspace,
    install,
    profile,
    path.join(root, "profile"),
  ]) {
    fs.mkdirSync(folder, { recursive: true });
  }
  const gateway = {
    request: async (method, params, { signal }) => {
      assert.equal(method, "agent");
      assert.equal(params.modelRun, true);
      calls.push(params);
      const next = replies.shift();
      if (typeof next === "function") {
        return next(signal);
      }
      return {
        status: "ok",
        result: {
          payloads: [
            { text: typeof next === "string" ? next : JSON.stringify(next) },
          ],
        },
      };
    },
  };
  const state = { ready: true, folder: null };
  let api, memories;
  function start() {
    memories = memoryService({ root, files: __dirname });
    const store = memories.jobStorage;
    memories.jobStorage = async (op, value) => {
      if (op === "save" && value.phase === "blocked") {
        await state.onBlocked?.();
      }
      return store(op, value);
    };
    api = createObjectives({
      root,
      install,
      profile,
      runtime: path.dirname(process.execPath),
      getSrc: () => path.resolve(__dirname, "../.."),
      verifyAccount: async () => !state.disallowed,
      getGateway: () => (state.ready ? gateway : null),
      memories,
      pick: async () => state.folder,
      emit: () => {},
    });
  }
  async function stop() {
    await api.close();
    await memories.close();
  }
  start();
  t.after(async () => {
    await stop();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  const dispatch = (...args) => api.dispatch(...args);
  const create = (overrides = {}) =>
    dispatch("create", {
      root: workspace,
      goal: "Check the sample",
      limit: 16,
      ...overrides,
    });
  const phase = async (id, wanted) => {
    let j;
    for (let i = 0; i < 250; i++) {
      j = (await dispatch("list")).jobs.find((row) => row.id === id);
      if (j?.phase === wanted) {
        return j;
      }
      await wait(12);
    }
    assert.fail("Wanted " + wanted + ", got " + j?.phase + " / " + j?.detail);
  };
  return {
    temp,
    workspace,
    install,
    profile,
    root,
    state,
    calls,
    replies,
    create,
    dispatch,
    phase,
    wake: () => api.wake(),
    data: (...args) => memories.jobStorage(...args),
    restart: async () => {
      await stop();
      start();
      api.wake();
    },
  };
}
test("native selection rejects protected roots, substitution and forged projects", async (t) => {
  const f = fixture(t);
  for (const folder of [
    f.root,
    path.resolve(f.root, "profile"),
    f.temp,
    path.parse(f.root).root,
    os.homedir(),
    f.install,
    f.profile,
  ]) {
    f.state.folder = folder;
    await assert.rejects(f.dispatch("pick"), /folder/);
  }
  const folder = path.join(f.temp, "project");
  fs.mkdirSync(folder);
  await assert.rejects(f.create({ root: folder }), /Choose/);
  f.state.folder = folder;
  assert.deepEqual(await f.dispatch("pick"), { root: folder });
  fs.renameSync(folder, folder + "-old");
  fs.mkdirSync(folder);
  await assert.rejects(f.create({ root: folder }), /folder/);
  await assert.rejects(
    f.create({ project: "unknown", sessionKey: "forged" }),
    /project/,
  );
  await assert.rejects(f.create({ limit: 61 }));
  await assert.rejects(f.create({ goal: "secret = private" }));
  assert.equal(f.calls.length, 0);
});
test("queue survives a restart, requires approval, then re-reads, tests, repairs and independently reviews", async (t) => {
  const f = fixture(t);
  f.state.ready = false;
  const file = path.join(f.workspace, "data.json");
  const raw = '{"value":"unpublished-sample"}';
  fs.writeFileSync(file, raw);
  fs.writeFileSync(
    path.join(f.workspace, "check.test.cjs"),
    'const fs=require("node:fs");if(JSON.parse(fs.readFileSync("data.json")).value!=="correct")throw Error("bad");',
  );
  const { id } = await f.create();
  await f.restart();
  await f.phase(id, "queued");
  const read = action("read", { path: "data.json" });
  const write = (before, value) =>
    action("write", {
      path: "data.json",
      expectedSha256: digest(before),
      text: JSON.stringify({ value }),
    });
  f.replies.push(
    plan,
    read,
    write(raw, "wrong"),
    finish,
    read,
    write('{"value":"wrong"}', "correct"),
    finish,
    pass,
  );
  f.state.ready = true;
  f.wake();
  const proposed = await f.phase(id, "approval");
  assert.equal(f.calls.length, 1);
  assert.doesNotMatch(f.calls[0].message, /unpublished-sample|data\.json/);
  assert.deepEqual(proposed.tests, ["node --test"]);
  for (const grants of [
    { ...none, write: true },
    { ...none, commit: true },
    { ...edits, test: "npm test" },
    { ...edits, admin: true },
  ]) {
    await assert.rejects(f.dispatch("approve", { id, grants }), /permissions/);
  }
  await f.dispatch("approve", {
    id,
    grants: { ...edits, test: "node --test" },
  });
  const result = await f.phase(id, "done");
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].originalSha256, digest(raw));
  assert.match(result.result, /code 0/);
  assert.equal(
    result.steps.every((s) => s.status === "completed"),
    true,
  );
  assert.equal(fs.readFileSync(file, "utf8"), '{"value":"correct"}');
  assert.equal(f.calls.length, 8);
  assert.equal(new Set(f.calls.map((c) => c.sessionId)).size, 8);
  assert.match(f.calls.at(-1).message, /Independently review/);
  assert.match(f.calls.at(-1).message, /correct/);
  assert.match(f.calls.at(-1).message, /elapsedMs/);
  assert.doesNotMatch(
    JSON.stringify(await f.data("list")),
    /unpublished-sample|correct|wrong/,
  );
  await f.restart();
  await f.phase(id, "done");
  assert.equal(f.calls.length, 8);
  await f.dispatch("remove", { id });
  assert.deepEqual(await f.data("list"), []);
});
test("denied access stays denied and malformed model output is bounded", async (t) => {
  const f = fixture(t);
  f.replies.push(
    plan,
    action("write", { path: "forbidden.txt", text: "x" }),
    "bad",
    action("exec", { command: "bad" }),
  );
  const { id } = await f.create();
  await f.phase(id, "approval");
  await f.dispatch("approve", { id, grants: none });
  await f.phase(id, "blocked");
  await f.dispatch("resume", { id });
  assert.match((await f.phase(id, "blocked")).detail, /invalid responses/);
  assert.equal(fs.existsSync(path.join(f.workspace, "forbidden.txt")), false);
  await f.dispatch("cancel", { id });
  await f.phase(id, "cancelled");
});
test("interrupted effects require deliberate review, never automatic replay", async (t) => {
  const f = fixture(t);
  f.replies.push(plan);
  const { id } = await f.create();
  await f.phase(id, "approval");
  const [stored] = await f.data("list");
  await f.data("save", {
    ...stored,
    phase: "testing",
    grants: edits,
    pending: "project test",
  });
  await f.restart();
  assert.match((await f.phase(id, "blocked")).detail, /operation/);
  await f.dispatch("resume", { id });
  const approval = await f.phase(id, "approval");
  assert.equal(approval.grants, null);
  assert.equal(f.calls.length, 1);
});
test("serial execution, pause during inference, resume, review rejection and cancellation", async (t) => {
  const f = fixture(t);
  f.replies.push(
    plan,
    (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
    plan,
    finish,
    { pass: false, reason: "Missing detail" },
    action("finish", { report: "Corrected" }),
    pass,
  );
  const { id } = await f.create();
  await f.phase(id, "approval");
  await f.dispatch("approve", { id, grants: none });
  await f.phase(id, "working");
  for (let i = 0; i < 250 && f.calls.length < 2; i++) {
    await wait(5);
  }
  assert.equal(f.calls.length, 2);
  const other = await f.create();
  await f.phase(other.id, "queued");
  await f.dispatch("pause", { id });
  await f.phase(id, "paused");
  await f.phase(other.id, "approval");
  await f.dispatch("cancel", other);
  await f.dispatch("resume", { id });
  const final = await f.phase(id, "done");
  assert.match(final.result, /Corrected/);
  assert.equal(
    final.timeline.some((x) => /correction/.test(x.label)),
    true,
  );
});
test("no action after a queued deadline and no model calls past the turn limit", async (t) => {
  const f = fixture(t);
  f.state.ready = false;
  const expired = await f.create({ deadlineAt: Date.now() + 120 });
  await wait(160);
  await f.phase(expired.id, "failed");
  f.state.ready = true;
  f.replies.push(
    plan,
    finish,
    { pass: false, reason: "Try again." },
    finish,
    pass,
  );
  const { id } = await f.create({ limit: 4 });
  await f.phase(id, "approval");
  await f.dispatch("approve", { id, grants: none });
  await f.phase(id, "failed");
  assert.equal(f.calls.length, 4);
});

test("a transient disconnect recovers with no extra permissions and authentication is rechecked", async (t) => {
  const f = fixture(t);
  f.replies.push(
    () => {
      f.state.ready = false;
      setTimeout(() => {
        f.state.ready = true;
        f.wake();
      }, 120);
      throw new Error("disconnected");
    },
    plan,
    finish,
    pass,
  );
  const { id } = await f.create();
  await f.phase(id, "approval");
  f.state.disallowed = true;
  await f.dispatch("approve", { id, grants: none });
  assert.match((await f.phase(id, "blocked")).detail, /ChatGPT/);
  assert.equal(f.calls.length, 2);
  f.state.disallowed = false;
  await f.dispatch("resume", { id });
  await f.phase(id, "done");
  assert.equal(f.calls.length, 4);
});

test("cancel during the last blocked-state SQLite write is not lost", async (t) => {
  const f = fixture(t);
  const pending = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.state.onBlocked = () => {
    pending.resolve();
    return release.promise;
  };
  f.replies.push(plan, action("read", { path: "forbidden.txt" }));
  const { id } = await f.create();
  await f.phase(id, "approval");
  await f.dispatch("approve", { id, grants: none });
  await pending.promise;
  const cancelled = f.dispatch("cancel", { id });
  await wait(20);
  release.resolve();
  await cancelled;
  await f.phase(id, "cancelled");
  assert.equal((await f.data("list"))[0].phase, "cancelled");
});
