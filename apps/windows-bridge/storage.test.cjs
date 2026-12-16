"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { chooseStorage, checkSpace } = require("./storage.cjs");

function fixture(t, answer = 0) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "bridge data "));
  t.after(() => fs.rmSync(parent, { force: true, recursive: true }));
  const install = path.join(parent, "Bridge-settings");
  const selected = path.join(parent, "Drive B");
  const custom = path.join(selected, "Bridge-harness");
  const defaultRoot = path.join(parent, "Bridge-harness");
  const pointer = path.join(install, "bridge-data-root.json");
  fs.mkdirSync(install);
  fs.mkdirSync(selected);
  const dialog = {
    showMessageBoxSync: () => answer,
    showOpenDialogSync: () => [selected],
  };
  const choose = () => chooseStorage({ install, defaultRoot, dialog });
  return {
    parent,
    install,
    selected,
    custom,
    defaultRoot,
    pointer,
    dialog,
    choose,
  };
}

test("fresh default and secondary selection persist once and never move an installation", (t) => {
  t.mock.method(fs, "statfsSync", () => ({ bavail: 12n, bsize: 1024n ** 3n }));
  for (const answer of [0, 1]) {
    const { choose, custom, defaultRoot, pointer, dialog } = fixture(t, answer);
    const expected = answer ? custom : defaultRoot;
    assert.equal(choose(), expected);
    assert.deepEqual(JSON.parse(fs.readFileSync(pointer, "utf8")), {
      root: expected,
    });
    assert.ok(fs.statSync(expected).isDirectory());
    assert.ok(!fs.existsSync(answer ? defaultRoot : custom));
    fs.writeFileSync(path.join(expected, "test"), "data");
    dialog.showMessageBoxSync = () => assert.fail("unnecessary choice");
    assert.equal(choose(), expected);
    assert.equal(fs.readFileSync(path.join(expected, "test"), "utf8"), "data");
  }
});

test("upgrades with any default data never ask for relocation", (t) => {
  const { choose, defaultRoot, dialog } = fixture(t, 1);
  fs.mkdirSync(defaultRoot);
  fs.mkdirSync(path.join(defaultRoot, "profile"));
  dialog.showMessageBoxSync = () => assert.fail("should reuse existing data");
  assert.equal(choose(), defaultRoot);
});

test("either dialog can be cancelled without leaving a pointer or starting setup", (t) => {
  for (const answer of [1, 2]) {
    const { choose, dialog, defaultRoot, custom, pointer } = fixture(t, answer);
    dialog.showOpenDialogSync = () => undefined;
    assert.equal(choose(), null);
    for (const name of [defaultRoot, custom, pointer]) {
      assert.ok(!fs.existsSync(name));
    }
  }
});

test("an unavailable selected drive cannot trigger a second copy, even if default data exists", (t) => {
  const { choose, dialog, custom, pointer, defaultRoot } = fixture(t);
  fs.mkdirSync(defaultRoot);
  fs.mkdirSync(path.join(defaultRoot, "memory"));
  fs.writeFileSync(pointer, JSON.stringify({ root: custom }));
  dialog.showMessageBoxSync = () => assert.fail("selection must not reappear");
  assert.throws(choose, /Reconnect/);
  assert.ok(!fs.existsSync(custom));
});

test("malformed pointers, non-directory targets and links are rejected", (t) => {
  const { choose, pointer, custom, selected } = fixture(t);
  for (const entry of [
    "{",
    {},
    { root: "Bridge-harness" },
    { root: selected },
    { root: custom + path.sep + ".." + path.sep + "Bridge-harness" },
  ]) {
    fs.writeFileSync(
      pointer,
      typeof entry === "string" ? entry : JSON.stringify(entry),
    );
    assert.throws(choose, /cannot read/);
  }
  fs.writeFileSync(pointer, JSON.stringify({ root: custom }));
  fs.writeFileSync(custom, "unrelated");
  assert.throws(choose, /regular data/);
  assert.equal(fs.readFileSync(custom, "utf8"), "unrelated");
  fs.unlinkSync(custom);
  fs.symlinkSync(selected, custom, "junction");
  assert.throws(choose, /regular data/);
});

test("fresh choice never takes over another nonempty harness or nests inside it", (t) => {
  const { choose, dialog, custom, pointer } = fixture(t, 1);
  fs.mkdirSync(custom);
  fs.writeFileSync(path.join(custom, "mine"), "data");
  assert.throws(choose, /untouched/);
  dialog.showOpenDialogSync = () => [custom];
  assert.throws(choose, /outside/);
  assert.equal(fs.readFileSync(path.join(custom, "mine"), "utf8"), "data");
  assert.ok(!fs.existsSync(pointer));
});

test("space checks vary with the remaining work and skip warm launch", (t) => {
  const disk = t.mock.method(fs, "statfsSync", () => ({
    bavail: 6n,
    bsize: 1024n ** 3n,
  }));
  checkSpace("drive", "ready");
  assert.equal(disk.mock.callCount(), 0);
  assert.throws(() => checkSpace("drive", "fetch"), /12 GiB.*6 GiB.*drive/);
  assert.throws(() => checkSpace("drive", "install"), /9 GiB/);
  checkSpace("drive", "build");
  disk.mock.mockImplementation(() => {
    throw new Error("no device");
  });
  assert.throws(() => checkSpace("drive", "build"), /Reconnect/);
});
