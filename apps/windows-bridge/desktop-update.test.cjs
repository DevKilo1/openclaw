"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { updater } = require("./desktop-update.cjs");

const initial = "a".repeat(40);
const commit = "b".repeat(40);
const origin = "https://github.com/DevKilo1/openclaw.git";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (obj) => Buffer.from(JSON.stringify(obj));
const packageJson = (version) =>
  json({ name: "openclaw-bridge-desktop", main: "main.cjs", version });

function fixture(t, { custom = false, version = "0.6.0" } = {}) {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-update-"));
  t.after(() => fs.rmSync(local, { force: true, recursive: true }));
  const app = path.join(local, "Programs", "OpenClaw Bridge");
  const settings = path.join(local, "Bridge-settings");
  const root = path.join(
    local,
    custom ? "Alternate disk" : "",
    "Bridge-harness",
  );
  const src = path.join(root, "src");
  const resources = path.join(app, "resources");
  const backup = path.join(settings, "resources.previous-" + initial);
  const write = (file, value = "") => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };
  if (custom) {
    write(path.join(settings, "bridge-data-root.json"), json({ root }));
  }
  for (const file of [
    "Bridge.exe",
    "runtime/git/cmd/git.exe",
    "runtime/node.exe",
  ]) {
    write(path.join(app, file), "old runtime");
  }
  const receipt = path.join(root, "bridge-source-v1.json");
  write(receipt, json({ stage: "ready", revision: initial, origin }));
  write(path.join(src, ".git", "config"));
  write(path.join(resources, "app.asar"), "old");
  write(path.join(resources, "bridge-release.json"), json({ commit: initial }));
  const blobs = {
    "package.json": packageJson(version),
    "main.cjs": Buffer.from("main"),
    "renderer.js": Buffer.from("UI"),
    "index.html": Buffer.from("Hello 🌎"),
    "desktop-update.cjs": Buffer.from("updater"),
    "preload.cjs": Buffer.alloc(0),
    "bridge.png": Buffer.from([0, 255, 15, 0, 5]),
    "memory-worker.cjs": Buffer.from("worker"),
  };
  const release = { format: 1, version, files: {}, memory: {} };
  for (const [name, bytes] of Object.entries(blobs)) {
    (name === "memory-worker.cjs" ? release.memory : release.files)[name] =
      hash(bytes);
  }
  const observed = { calls: [], restarts: 0, waits: [] };
  const state = {
    origin,
    remote: commit,
    keys: "core.repositoryformatversion\nremote.origin.url\nremote.origin.tagopt\npush.default",
    head: initial,
    status: "",
  };
  const gitFactory = (installed, checkout) => {
    assert.equal(installed, app);
    assert.equal(checkout, src);
    return async (args, hint) => {
      observed.calls.push(args);
      switch (args[0]) {
        case "config":
          return Buffer.from(state.keys);
        case "remote":
          return Buffer.from(
            args.at(-1) === "origin"
              ? state.origin
              : args.includes("--push")
                ? "DISABLED"
                : "https://github.com/openclaw/openclaw.git",
          );
        case "branch":
          return Buffer.from("custom");
        case "rev-parse":
          return Buffer.from(state.head);
        case "status":
          return Buffer.from(state.status);
        case "ls-remote":
          assert.deepEqual(args.slice(-2), [origin, "refs/heads/custom"]);
          return Buffer.from(state.remote + "\trefs/heads/custom\n");
        case "fetch":
          assert.deepEqual(args.slice(-2), [origin, commit]);
          assert.ok(
            args.includes("--refmap=") &&
              args.includes("--no-write-fetch-head") &&
              args.includes("--no-tags"),
          );
          return Buffer.alloc(0);
        case "merge-base":
          assert.deepEqual(args.slice(1), ["--is-ancestor", initial, commit]);
          if (state.diverged) {
            throw new Error(hint);
          }
          return Buffer.alloc(0);
        case "diff":
          assert.deepEqual(args.slice(-5), [
            initial,
            commit,
            "--",
            ".",
            ":(top,exclude)apps/windows-bridge/**",
          ]);
          if (state.engine) {
            throw new Error(hint);
          }
          return Buffer.alloc(0);
        case "ls-tree":
          return Buffer.from(
            ["desktop-release.json", ...Object.keys(blobs)]
              .map(
                (name) =>
                  (state.link === name ? "120000" : "100644") +
                  " blob " +
                  initial +
                  "\t" +
                  name +
                  "\0",
              )
              .join(""),
          );
        case "cat-file": {
          if (args[2] === initial + ":apps/windows-bridge/package.json") {
            return packageJson("0.5.0");
          }
          assert.ok(args[2].startsWith(commit + ":apps/windows-bridge/"));
          const name = path.basename(args[2]);
          if (name === "desktop-release.json") {
            return json(release);
          }
          if (state.mutate && name === "renderer.js") {
            state.status = " M index.html";
          }
          return blobs[name];
        }
        default:
          assert.fail("Unexpected Git command " + args[0]);
      }
    };
  };
  const api = updater({
    local,
    gitFactory,
    wait: async (pid) => {
      observed.waits.push(pid);
      if (state.inUse) {
        throw new Error("in use");
      }
    },
    restart: async (dir) => {
      assert.equal(dir, app);
      if (state.restartError) {
        throw new Error("failed to restart");
      }
      observed.restarts++;
    },
  });
  return {
    ...api,
    root,
    app,
    settings,
    resources,
    backup,
    release,
    receipt,
    blobs,
    state,
    observed,
  };
}

function verifyUnchanged(f) {
  assert.equal(
    fs.readFileSync(path.join(f.resources, "app.asar"), "utf8"),
    "old",
  );
  assert.equal(f.observed.restarts, 0);
  assert.equal(fs.existsSync(f.backup), false);
  if (fs.existsSync(f.settings)) {
    assert.equal(
      fs
        .readdirSync(f.settings)
        .some((name) => name.startsWith("resources.stage-")),
      false,
    );
  }
}

test("checks the exact remote tip, stages no files and leaves the source unchanged", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await f.checkUpdate(), {
    commit,
    version: "0.6.0",
    available: true,
  });
  assert.deepEqual(f.observed.waits, []);
  assert.equal(fs.existsSync(f.settings), false);
  f.state.remote = initial;
  assert.deepEqual(await f.checkUpdate(), {
    commit: initial,
    version: "0.5.0",
    available: false,
  });
  assert.equal(f.observed.calls.filter(([op]) => op === "fetch").length, 1);
  verifyUnchanged(f);
});

test("applies a pinned desktop release with a custom data location and an intact rollback outside Programs", async (t) => {
  const f = fixture(t, { custom: true, version: "0.10.12" });
  const before = fs.readFileSync(f.receipt);
  const result = await f.installUpdate(commit, "12345");
  assert.equal(result.version, "0.10.12");
  assert.equal(f.observed.restarts, 1);
  assert.deepEqual(f.observed.waits, ["12345", undefined]);
  assert.deepEqual(fs.readFileSync(f.receipt), before);
  assert.deepEqual(
    fs.readFileSync(path.join(f.resources, "memory", "memory-worker.cjs")),
    f.blobs["memory-worker.cjs"],
  );
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(f.resources, "bridge-release.json"))),
    { commit },
  );
  assert.equal(fs.readFileSync(path.join(f.backup, "app.asar"), "utf8"), "old");
  assert.deepEqual(fs.readdirSync(f.app).toSorted(), [
    "Bridge.exe",
    "resources",
    "runtime",
  ]);
  assert.equal(
    fs.readFileSync(path.join(f.app, "Bridge.exe"), "utf8"),
    "old runtime",
  );
  const archive = path.join(f.resources, "app.asar");
  const data = fs.readFileSync(archive);
  assert.equal(data.readUInt32LE(0), 4);
  const start = 8 + data.readUInt32LE(4);
  const header = JSON.parse(data.subarray(16, 16 + data.readUInt32LE(12)));
  assert.deepEqual(
    Object.keys(header.files).toSorted(),
    Object.keys(f.release.files).toSorted(),
  );
  for (const [name, entry] of Object.entries(header.files)) {
    const pos = start + Number(entry.offset);
    assert.deepEqual(data.subarray(pos, pos + entry.size), f.blobs[name]);
    assert.equal(entry.integrity.hash, f.release.files[name]);
    assert.deepEqual(entry.integrity.blocks, [f.release.files[name]]);
  }
  if (process.env.BRIDGE_TEST_ASAR === "1") {
    const asar = require("@electron/asar");
    assert.equal(
      asar.listPackage(archive).length,
      Object.keys(f.release.files).length,
    );
    for (const name of Object.keys(f.release.files)) {
      assert.deepEqual(asar.extractFile(archive, name), f.blobs[name]);
    }
  }
});

test("a desktop upgrade preserves stored notes and includes the complete app and SQLite worker", async (t) => {
  const { releaseManifest } = require("./installer/manifest.cjs");
  const { memoryService } = require("./memory.cjs");
  const f = fixture(t, { custom: true });
  const release = releaseManifest();
  Object.assign(f.release, release);
  for (const name of Object.keys({ ...release.files, ...release.memory })) {
    f.blobs[name] = fs.readFileSync(path.join(__dirname, name));
  }
  const before = memoryService({ root: f.root, files: __dirname });
  const note = await before
    .dispatch("save", {
      data: {
        project: "Bridge",
        title: "Preserve me",
        notes: "Upgrade fixture",
      },
    })
    .finally(() => before.close());
  await f.installUpdate(commit);
  const files = path.join(f.resources, "memory");
  for (const [name, digest] of Object.entries(release.memory)) {
    assert.equal(hash(fs.readFileSync(path.join(files, name))), digest, name);
  }
  for (const name of [
    "judgment.cjs",
    "objectives.cjs",
    "objective-root.cjs",
    "voice-worklet.js",
    "time-ui.js",
  ]) {
    assert.ok(release.files[name], name);
  }
  assert.equal(
    release.files["desktop-update.cjs"],
    release.memory["desktop-update.cjs"],
  );
  if (process.env.BRIDGE_TEST_ASAR === "1") {
    const asar = require("@electron/asar");
    const archive = path.join(f.resources, "app.asar");
    for (const [name, digest] of Object.entries(release.files)) {
      assert.equal(hash(asar.extractFile(archive, name)), digest, name);
    }
  }
  const after = memoryService({ root: f.root, files });
  try {
    assert.deepEqual(await after.dispatch("get", note.id), note);
    assert.deepEqual(await after.jobStorage("list"), []);
  } finally {
    await after.close();
  }
});

test("accepts an already fast-forwarded clean checkout only at the approved public desktop revision", async (t) => {
  const f = fixture(t);
  f.state.head = commit;
  await assert.rejects(f.checkUpdate(), /clean managed/);
  f.state.remote = "d".repeat(40);
  await assert.rejects(f.installUpdate(commit), /release changed/);
  verifyUnchanged(f);
  f.state.remote = commit;
  f.state.engine = true;
  await assert.rejects(f.installUpdate(commit), /engine has changed/);
  verifyUnchanged(f);
  f.state.engine = false;
  await f.installUpdate(commit);
  assert.equal(f.observed.restarts, 1);
  assert.equal(
    f.observed.calls.some(([op]) => op === "fetch"),
    false,
  );
});

test("insufficient free space leaves installed resources and rollback untouched", async (t) => {
  const f = fixture(t);
  t.mock.method(fs.promises, "statfs", async () => ({
    bavail: 1024n,
    bsize: 4096n,
  }));
  await assert.rejects(f.installUpdate(commit), /64 MiB/);
  verifyUnchanged(f);
});

test("checks managed identity, approval, source and ancestry again before replacement", async (t) => {
  for (const state of [
    { origin: "https://example.org/repo.git" },
    { head: "d".repeat(40) },
    { remote: "c".repeat(40) },
    { keys: "url.example.insteadof" },
    { keys: "include.path" },
    { keys: "http.sslverify" },
    { diverged: true },
    { engine: true },
    { status: " M README.md" },
    { link: "main.cjs" },
    { mutate: true },
    { inUse: true },
    { restartError: true },
  ]) {
    const f = fixture(t);
    Object.assign(f.state, state);
    await assert.rejects(f.installUpdate(commit));
    verifyUnchanged(f);
  }
});

test("rejects malformed versions, missing or unsafe files, case collisions and checksum drift", async (t) => {
  for (const version of ["0.5.0", "0.4.8", "0.5.01", "1.0.0-a1", "1.0"]) {
    const f = fixture(t, { version });
    await assert.rejects(f.installUpdate(commit));
    verifyUnchanged(f);
  }
  for (const name of [
    "..\\file.cjs",
    "../file.cjs",
    "CON.cjs",
    "nul.js",
    "B.cjs",
    "index.html:c.js",
    "main.cjs.",
  ]) {
    const f = fixture(t);
    f.blobs[name] = Buffer.alloc(0);
    f.release.files[name] = hash(f.blobs[name]);
    await assert.rejects(f.installUpdate(commit), /Invalid Bridge/);
    verifyUnchanged(f);
  }
  const f = fixture(t);
  f.blobs["memory-worker.cjs"] = Buffer.from("different");
  await assert.rejects(f.installUpdate(commit), /verification failed/);
  verifyUnchanged(f);
  delete f.release.files["main.cjs"];
  await assert.rejects(f.installUpdate(commit), /Invalid Bridge/);
  verifyUnchanged(f);
});

test("requires a ready receipt and approved SHA before any Git request or swap", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.installUpdate("custom"), /approved/);
  fs.writeFileSync(
    f.receipt,
    json({ origin, stage: "build", revision: initial }),
  );
  await assert.rejects(f.installUpdate(commit), /clean managed/);
  assert.equal(f.observed.calls.length, 0);
  verifyUnchanged(f);
});

test("an interrupted resource swap recovers only on an explicit install", async (t) => {
  const f = fixture(t, { custom: true });
  fs.renameSync(f.resources, f.backup);
  await assert.rejects(f.checkUpdate(), /clean managed/);
  assert.equal(fs.existsSync(f.resources), false);
  await f.installUpdate(commit);
  assert.equal(f.observed.restarts, 1);
  assert.ok(fs.existsSync(f.backup));
});
