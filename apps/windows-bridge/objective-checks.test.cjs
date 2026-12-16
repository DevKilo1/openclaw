"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const {
  verify,
  checkpoint,
  availableTests,
  runTest,
} = require("./objective-checks.cjs");

function sha(data) {
  return createHash("sha256").update(data).digest("hex");
}
function fixture(t, git = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "Bridge & objective "));
  t.after(() =>
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
  );
  function write(file, text) {
    const full = path.join(root, file);
    const originalSha256 = fs.existsSync(full)
      ? sha(fs.readFileSync(full))
      : null;
    fs.writeFileSync(full, text);
    return { path: file, originalSha256, sha256: sha(text) };
  }
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(root, "no-global-config"),
  };
  function local(...args) {
    return execFileSync("git", args, {
      cwd: root,
      env,
      encoding: "utf8",
    }).trim();
  }
  if (git) {
    local("init", "-q");
    local("config", "user.name", "Fixture");
    local("config", "user.email", "fixture@localhost");
    local("config", "core.autocrlf", "false");
    write("alpha.txt", "begin\n");
    write("other.txt", "unrelated\n");
    local("add", "alpha.txt", "other.txt");
    local("commit", "-qm", "Initial");
  }
  return { root, write, local };
}

test("checks hashes and syntax without executing code", async (t) => {
  const { root, write } = fixture(t);
  const changes = [
    write("data.json", '\uFEFF{"key":42}'),
    write("first.js", "throw Error('should not execute');\n"),
    write("second.mjs", "export const abc=1\n"),
    write("source.cs", "class Test {}"),
  ];
  const result = await verify({ root, changes });
  assert.equal(result.ok, true, result.text);
  assert.match(result.text, /4 file hashes, 1 JSON document and 2 JavaScript/);
  assert.match(result.text, /Git diff unavailable/);
  assert.equal((await verify({ root, changes: [] })).ok, true);
  assert.equal((await checkpoint({ root, changes: [] })).ok, false);
  const broken = write("broken.json", "{");
  assert.match(
    (await verify({ root, changes: [broken] })).text,
    /JSON validation failed/,
  );
  assert.match(
    (await verify({ root, changes: [write("broken.cjs", "let = =")] })).text,
    /Node syntax check failed/,
  );
  write("first.js", "user edit\n");
  assert.match((await verify({ root, changes })).text, /changed after/);
  for (const bad of ["../data.json", ".git/index", "other\\x", "C:/file.txt"]) {
    assert.equal(
      (await verify({ root, changes: [{ ...broken, path: bad }] })).ok,
      false,
    );
  }
  assert.equal(
    (await verify({ root, changes: [changes[0], changes[0]] })).ok,
    false,
  );
});

test("commits exactly objective edits, preserves unrelated unstaged files and skips hooks", async (t) => {
  const { root, write, local } = fixture(t, true);
  const hooks = path.join(root, ".git", "hooks");
  for (const name of [
    "post-index-change",
    "pre-commit",
    "post-commit",
    "reference-transaction",
  ]) {
    fs.writeFileSync(
      path.join(hooks, name),
      "#!/bin/sh\necho hook > hook-marker\nexit 1\n",
      { mode: 0o755 },
    );
  }
  write("other.txt", "edits the user made\n");
  write("unrelated.txt", "do not include\n");
  const changes = [
    write("alpha.txt", "changed\n"),
    write("with spaces.txt", "new\n"),
  ];
  const verified = await verify({ root, changes });
  assert.equal(verified.ok, true, verified.text);
  const result = await checkpoint({ root, changes });
  assert.equal(result.ok, true, result.text);
  assert.equal(result.commit, local("rev-parse", "HEAD"));
  assert.equal(fs.existsSync(path.join(root, "hook-marker")), false);
  assert.equal(local("show", "--pretty=%an", "--no-patch"), "Bridge");
  assert.equal(
    local("diff", "--name-only", "HEAD^", "HEAD"),
    "alpha.txt\nwith spaces.txt",
  );
  assert.equal(local("diff", "--cached", "--name-only"), "");
  assert.equal(local("diff", "--name-only"), "other.txt");
  assert.equal(local("ls-files", "--others"), "unrelated.txt");
  assert.equal((await checkpoint({ root, changes })).ok, false);
  assert.equal(local("rev-parse", "HEAD"), result.commit);
  assert.equal(fs.existsSync(path.join(root, ".git", "index.lock")), false);
});

test("requires clean baseline, exact file identity and no active operations", async (t) => {
  const { root, write, local } = fixture(t, true);
  const before = local("rev-parse", "HEAD");
  async function refuse(changes, why) {
    const staged = local("diff", "--cached");
    const result = await checkpoint({ root, changes });
    assert.equal(result.ok, false);
    assert.match(result.text, why);
    assert.equal(local("rev-parse", "HEAD"), before);
    assert.equal(local("diff", "--cached"), staged);
    assert.equal(fs.existsSync(path.join(root, ".git", "index.lock")), false);
  }
  const previous = write("alpha.txt", "uncommitted user work\n");
  const change = write("alpha.txt", "replacement\n");
  await refuse([change], /local changes/);
  await refuse([previous], /changed after/);
  write("fresh.txt", "existing untracked\n");
  await refuse([write("fresh.txt", "new content\n")], /untracked/);
  const created = write("new.txt", "valid\n");
  write(".gitignore", "ignored.txt\n");
  await refuse([write("ignored.txt", "ignore me\n")], /could not stage/);
  await refuse([write("trailing.txt", "bad whitespace   \n")], /whitespace/);
  const merge = path.join(root, ".git", "MERGE_HEAD");
  fs.writeFileSync(merge, before);
  await refuse([created], /current Git operation/);
  fs.unlinkSync(merge);
  local("add", "other.txt", "fresh.txt");
  await refuse([created], /staged/);
  const lock = path.join(root, ".git", "index.lock");
  fs.writeFileSync(lock, "another operation");
  assert.equal((await checkpoint({ root, changes: [created] })).ok, false);
  assert.equal(fs.readFileSync(lock, "utf8"), "another operation");
});

test("blocks path escape, Git filters and whitespace before checkpoint", async (t) => {
  const { root, write, local } = fixture(t, true);
  const changed = write("alpha.txt", "trailing spaces   \n");
  assert.match((await verify({ root, changes: [changed] })).text, /whitespace/);
  write(".gitattributes", "alpha.txt filter=synthetic\n");
  local("config", "filter.synthetic.clean", "echo unexpected > marker");
  assert.match((await verify({ root, changes: [changed] })).text, /filter/);
  assert.match((await checkpoint({ root, changes: [changed] })).text, /filter/);
  assert.equal(fs.existsSync(path.join(root, "marker")), false);
  const linked = write("link.txt", "plain\n");
  fs.unlinkSync(path.join(root, "link.txt"));
  if (process.platform === "win32") {
    fs.linkSync(path.join(root, "other.txt"), path.join(root, "link.txt"));
  } else {
    fs.symlinkSync("other.txt", path.join(root, "link.txt"));
  }
  assert.equal((await verify({ root, changes: [linked] })).ok, false);
  const controller = new AbortController();
  controller.abort();
  assert.equal(
    (await checkpoint({ root, changes: [changed], signal: controller.signal }))
      .ok,
    false,
  );
});

test("runs only detected presets and returns no logs or inherited credentials", async (t) => {
  const { root, write } = fixture(t);
  assert.deepEqual(await availableTests({ root }), []);
  assert.equal((await runTest({ root, command: "node --test" })).ok, false);
  const key = "BRIDGE_TEST_HIDDEN";
  const old = process.env[key];
  process.env[key] = "secret";
  t.after(() => {
    if (old === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = old;
    }
  });
  write(
    "check.test.cjs",
    "const assert=require('node:assert/strict'); console.log('PRIVATE LOG');assert.equal(process.env.BRIDGE_TEST_HIDDEN, undefined);",
  );
  assert.deepEqual(await availableTests({ root }), ["node --test"]);
  const command = "node --test";
  for (const bad of [
    "node --test && echo echo",
    "node --test file.js",
    "dotnet test",
    "npm test",
    null,
  ]) {
    assert.equal((await runTest({ root, command: bad })).ok, false);
  }
  const result = await runTest({ root, command });
  assert.equal(result.ok, true, result.text);
  assert.doesNotMatch(result.text, /PRIVATE/);
  write("check.test.cjs", "throw Error('PRIVATE ERROR');");
  const failure = await runTest({ root, command });
  assert.equal(failure.ok, false);
  assert.match(failure.text, /code/);
  assert.doesNotMatch(failure.text, /PRIVATE/);
});
test("cancellation terminates a running project test tree", async (t) => {
  const { root, write } = fixture(t);
  write(
    "cancel.test.cjs",
    "const fs = require('node:fs'); fs.writeFileSync('started','1');setTimeout(()=>fs.writeFileSync('late','1'),400);",
  );
  const controller = new AbortController();
  const pending = runTest({
    root,
    command: "node --test",
    signal: controller.signal,
  });
  for (let i = 0; i < 200 && !fs.existsSync(path.join(root, "started")); i++) {
    await wait(20);
  }
  controller.abort();
  assert.match((await pending).text, /cancelled/);
  assert.equal(fs.existsSync(path.join(root, "started")), true);
  await wait(500);
  assert.equal(fs.existsSync(path.join(root, "late")), false);
});

test("respects Windows CRLF checkout policy, accepts new LF text and never commits incidental permission changes", async (t) => {
  const { root, write, local } = fixture(t, true);
  local("config", "core.autocrlf", "true");
  fs.writeFileSync(path.join(root, "alpha.txt"), "begin\r\n");
  const changes = [write("alpha.txt", "new\r\n"), write("note.txt", "added\n")];
  const result = await checkpoint({ root, changes });
  assert.equal(result.ok, true, result.text);
  assert.equal(local("show", "HEAD:alpha.txt"), "new");
  assert.equal(local("show", "HEAD:note.txt"), "added");
  assert.equal(
    fs.readFileSync(path.join(root, "alpha.txt"), "utf8"),
    "new\r\n",
  );
  assert.equal(fs.readFileSync(path.join(root, "note.txt"), "utf8"), "added\n");
  if (process.platform !== "win32") {
    local("config", "core.filemode", "true");
    const edit = write("alpha.txt", "next\r\n");
    fs.chmodSync(path.join(root, "alpha.txt"), 0o755);
    const modeResult = await checkpoint({ root, changes: [edit] });
    assert.equal(modeResult.ok, false);
    assert.match(modeResult.text, /permissions/);
    assert.equal(local("rev-parse", "HEAD"), result.commit);
  }
});
