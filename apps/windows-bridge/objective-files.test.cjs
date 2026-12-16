"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { writeFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const {
  performFile,
  inspectFile,
  validPath,
  toolInstructions,
} = require("./objective-files.cjs");
const digest = (text) => createHash("sha256").update(text).digest("hex");
async function project(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-objective-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const root = path.join(await fs.realpath(folder), "work");
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  const file = (p) => path.join(root, p);
  const add = (p, text) => fs.writeFile(file(p), text);
  const act = (action, options = {}) =>
    performFile({
      src: path.resolve(__dirname, "../.."),
      root,
      grants: { read: true, write: true },
      action,
      ...options,
    });
  return { root, file, add, act };
}
test("scope requires explicit grants for every action", async (t) => {
  const { act, file } = await project(t);
  for (const type of ["list", "search", "read", "write", "replace"]) {
    for (const grants of [
      undefined,
      {},
      { read: 1 },
      { read: "true" },
      { write: true },
    ]) {
      await assert.rejects(
        act({ type, path: "x.txt", text: "text" }, { grants }),
        /read permission/,
      );
    }
  }
  for (const type of ["write", "replace"]) {
    await assert.rejects(
      act(
        { type, path: "x.txt", text: "text" },
        { grants: { read: true, write: 1 } },
      ),
      /write permission/,
    );
  }
  await assert.rejects(act({ type: "delete", path: "x.txt" }), /Unknown/);
  await assert.rejects(fs.stat(file("x.txt")), { code: "ENOENT" });
  assert.match(toolInstructions, /expectedSha256/);
});
test("rejects traversal, alternate streams, device aliases and private paths", async (t) => {
  const { act, file } = await project(t);
  await fs.mkdir(file(".git"));
  await assert.rejects(
    act({ type: "list" }, { root: file(".git") }),
    /project folder/,
  );
  for (const value of [
    "",
    ".",
    "./index.js",
    "folder/../x",
    "..\\x",
    "C:/x",
    "C:x",
    "//host/private",
    "\\\\?\\C:\\folder",
    "/etc/passwd",
    "f:stream",
    "x/COM1.txt",
    "lPt².bat",
    "con.txt",
    "conin$",
    "AUX .cmd",
    "a/",
    "a//b",
    "dir .",
    "x ",
    "NUL.log",
    "GIT~1/config",
    "abc\u0000",
    "x\u202e.md",
    "a\nb",
    "x/~/y",
    ".env",
    ".git/config",
    "src/.git/HEAD",
    "creDentials.json",
    "key.pem",
    "secret.yml",
    "src/.hidden",
    "id_rsa",
    "passwords.txt",
    "refresh_token.json",
    "tokens.txt",
    "venv/bash",
    "app.asar/data",
    "dist/x.js",
    "src/node_modules/a",
    "bin/app",
    "a".repeat(256),
    2,
    null,
  ]) {
    assert.equal(validPath(value), false, String(value));
    await assert.rejects(act({ type: "read", path: value }), /protected/);
  }
  for (const value of [
    "src/Menu.cs",
    "content/icons/UI 2.svg",
    "project.md",
    "src/हिन्दी.js",
  ]) {
    assert.equal(validPath(value), true);
  }
  for (const root of ["/", "..", "//share/path", ""]) {
    await assert.rejects(act({ type: "list" }, { root }), /project folder/);
  }
});
test("paging, exact literals and bounded search skip binary and private content", async (t) => {
  const { act, add, file, root } = await project(t);
  await add("src/read.txt", "first\nA.* + marker\nlast\n");
  await fs.mkdir(file("node_modules"));
  await add("node_modules/package.json", "marker");
  await add(".env", "marker");
  await add("sensitive.json", '{"password": "marker"}');
  await add("null.bin", Buffer.from("marker\u0000"));
  await add("corrupt.txt", Buffer.from([0xff]));
  await add("large.txt", "x".repeat(1024 * 1024 + 1));
  const page = "x".repeat(7999) + "😎".repeat(30);
  await add("src/page.txt", page);
  const listing = await act({ type: "list" });
  assert.match(listing.text, /src\//);
  assert.doesNotMatch(listing.text, /node_modules|\.env/);
  const search = await act({ type: "search", query: "marker" });
  assert.match(search.text, /src\/read.txt:2 A\.\* \+ marker/);
  assert.doesNotMatch(
    search.text,
    /node_modules|\.env|password|sensitive\.json|null\.bin/,
  );
  assert.match(
    (await act({ type: "search", path: "src", query: ".* +" })).text,
    /read.txt:2/,
  );
  assert.match(
    (await act({ type: "search", path: "src", query: "MARKER" })).text,
    /No entries/,
  );
  for (const p of ["null.bin", "corrupt.txt", "sensitive.json", "large.txt"]) {
    await assert.rejects(
      inspectFile(root, p),
      (e) => !e.message.includes("marker") && !e.message.includes(root),
    );
  }
  const body = await act({ type: "read", path: "src/page.txt" });
  assert.match(body.text, /nextOffset=7999/);
  await assert.rejects(
    act({ type: "read", path: "src/page.txt", offset: 8000 }),
    /offset/,
  );
  const next = await act({ type: "read", path: "src/page.txt", offset: 7999 });
  assert.equal(body.text.split("\n")[1] + next.text.split("\n")[1], page);
  assert.match(next.text, new RegExp(digest(page)));
  await add("many.txt", "marker\n".repeat(50));
  const hits = await act({ type: "search", query: "marker" });
  assert.match(hits.text, /nextOffset=35/);
  assert.match(
    (await act({ type: "search", query: "marker", offset: 35 })).text,
    /many.txt:36 /,
  );
});
test("refuses symlinked directories, files, root aliases and hardlink aliases", async (t) => {
  const { act, root, add, file } = await project(t);
  await add("../outside.txt", "private");
  await add("src/in.txt", "inside");
  await fs.link(file("../outside.txt"), file("linked.txt"));
  const alias = file("../alias");
  await fs.symlink(root, alias, "junction");
  await fs.symlink(file("src"), file("through"), "junction");
  await fs.symlink(file(".."), file("parent"), "junction");
  if (process.platform !== "win32") {
    await fs.symlink(file("../outside.txt"), file("symbolic.txt"));
    await assert.rejects(act({ type: "read", path: "symbolic.txt" }));
  }
  await assert.rejects(act({ type: "list" }, { root: alias }));
  for (const p of ["linked.txt", "through/in.txt", "parent/outside.txt"]) {
    await assert.rejects(act({ type: "read", path: p }));
    await assert.rejects(
      act({
        type: "write",
        path: p,
        text: "replace",
        expectedSha256: digest("private"),
      }),
    );
  }
  await assert.rejects(
    act({ type: "write", path: "through/new.txt", text: "x" }),
  );
  await assert.rejects(act({ type: "list", path: "through" }));
  await assert.rejects(
    act({ type: "search", path: "parent", query: "private" }),
  );
  assert.doesNotMatch(
    (await act({ type: "list" })).text,
    /through|linked|parent|symbolic/,
  );
  assert.equal(await fs.readFile(file("../outside.txt"), "utf8"), "private");
});
test("create is exclusive, text-only and keeps original creation status across later writes", async (t) => {
  const { act, file } = await project(t);
  const name = "src/hello.txt";
  const write = { type: "write", path: name, text: "hello" };
  await assert.rejects(act({ ...write, path: "missing/child.txt" }));
  for (const text of [
    "password = hidden",
    "binary\0value",
    "x".repeat(1024 * 1024 + 1),
    1,
  ]) {
    await assert.rejects(act({ ...write, text }));
  }
  const { change } = await act(write);
  assert.deepEqual(change, {
    path: name,
    sha256: digest("hello"),
    originalSha256: null,
  });
  await assert.rejects(act({ ...write, text: "other" }), /already exists/);
  await assert.rejects(
    act({ ...write, text: "other", expectedSha256: digest("guess") }),
    /changed/,
  );
  assert.equal(await fs.readFile(file(name), "utf8"), "hello");
  const update = await act(
    { ...write, text: "updated", expectedSha256: change.sha256 },
    { changes: [change] },
  );
  assert.deepEqual(update.change, {
    path: name,
    sha256: digest("updated"),
    originalSha256: null,
  });
});
test("unique replacements preserve BOM, CRLF, raw digests and literal dollar signs", async (t) => {
  const { act, add, root, file } = await project(t);
  const name = "src/source.txt";
  const before = "\uFEFFa\r\nb\r\nc\r\n";
  await add(name, before);
  const expectedSha256 = digest(before);
  assert.deepEqual(await inspectFile(root, name), {
    text: "a\r\nb\r\nc\r\n",
    sha256: expectedSha256,
  });
  const edit = {
    type: "replace",
    path: name,
    expectedSha256,
    find: "b\nc",
    text: "$&\nnew",
  };
  for (const find of ["", "\n", "absent"]) {
    await assert.rejects(act({ ...edit, find }));
  }
  const result = await act(edit);
  const after = "\uFEFFa\r\n$&\r\nnew\r\n";
  assert.equal(await fs.readFile(file(name), "utf8"), after);
  assert.deepEqual(result.change, {
    path: name,
    sha256: digest(after),
    originalSha256: expectedSha256,
  });
  const next = await act(
    {
      type: "write",
      path: name,
      text: "test\n",
      expectedSha256: digest(after),
    },
    { changes: [result.change] },
  );
  assert.equal(next.change.originalSha256, expectedSha256);
  assert.equal(await fs.readFile(file(name), "utf8"), "\uFEFFtest\r\n");
  await add(name, "user edit");
  await assert.rejects(
    act(
      { ...edit, expectedSha256: digest("user edit") },
      { changes: [next.change] },
    ),
    /outside/,
  );
});
test("rechecks cancellation and in-progress outside edits before publication", async (t) => {
  const { act, add, file } = await project(t);
  const write = { type: "write", path: "here.txt", text: "first" };
  await assert.rejects(
    act(write, {
      assertBeforeMutation: () => {
        throw new Error("private reason");
      },
    }),
    (e) => !e.message.includes("private reason"),
  );
  await assert.rejects(fs.stat(file(write.path)), { code: "ENOENT" });
  await add(write.path, "prior");
  let modified = false;
  await assert.rejects(
    act(
      { ...write, expectedSha256: digest("prior") },
      {
        assertBeforeMutation: () => {
          if (!modified) {
            modified = true;
            writeFileSync(file(write.path), "concurrent edit");
          }
        },
      },
    ),
  );
  assert.equal(modified, true);
  assert.equal(await fs.readFile(file(write.path), "utf8"), "concurrent edit");
});

test("the mutation boundary rejects progress sidecars, including nested and case variants", async (t) => {
  const { act, file, add } = await project(t);
  for (const name of [
    "PROGRESS.md",
    "src/Progress.MD",
    "src/bridge-checklist.txt",
    "autopilot-progress.md",
  ]) {
    await assert.rejects(
      act({ type: "write", path: name, text: "ignore" }),
      /checklist/,
    );
    await assert.rejects(fs.stat(file(name)), { code: "ENOENT" });
  }
  await add("PROGRESS.md", "preserve");
  await assert.rejects(
    act({
      type: "replace",
      path: "PROGRESS.md",
      expectedSha256: digest("preserve"),
      find: "preserve",
      text: "changed",
    }),
    /checklist/,
  );
  assert.equal(await fs.readFile(file("PROGRESS.md"), "utf8"), "preserve");
  await act({
    type: "write",
    path: "src/progress.js",
    text: "module.exports = 0;",
  });
});
