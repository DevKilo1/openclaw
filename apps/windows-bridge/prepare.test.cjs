"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { execFileSync } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const { prepare } = require("./prepare.cjs");
const revision = "a".repeat(40);
const fixtureTest = process.platform === "win32" ? test.skip : test;

async function fixture(t) {
  const base = await fs.mkdtemp(
    path.join(os.tmpdir(), "bridge harness & test-"),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, "home");
  const runtime = path.join(base, "tools");
  const src = path.join(root, "src");
  const updates = [];
  const config = {
    root,
    runtime,
    revision,
    report: (stage, detail) => updates.push([stage, detail]),
  };
  const history = () => fs.readFile(path.join(root, "calls"), "utf8");
  const flag = (name, value = "1") =>
    fs.writeFile(path.join(root, name), value);
  await fs.mkdir(path.join(runtime, "git", "cmd"), { recursive: true });
  await fs.mkdir(root);
  for (const tool of ["node.exe", "pnpm.exe", "git/cmd/git.exe"]) {
    await fs.writeFile(
      path.join(runtime, tool),
      `#!${process.execPath}
      const fs = require("node:fs");
      const name = require("node:path").basename(process.argv[1]);
      const args = process.argv.slice(name==="git.exe" ? 6 : 2);
      const [op] = args;
      const read = (f) => fs.existsSync(f) ? fs.readFileSync(f,"utf8") : "";
      const save = (f,value="") => fs.writeFileSync(f,value);
      const dir = f => fs.mkdirSync(f,{recursive:true});
      if (process.env.OPENAI_API_KEY || process.env.NODE_OPTIONS || process.env.CI!=="1") process.exit(34);
      fs.appendFileSync("../calls",name+" "+args.join(" ")+"\\n");
      if (name==="git.exe") {
        if(op==="init"){dir(".git");save(".git/branch","bridge-setup");}
        else if(op==="branch") console.log(read(".git/branch"));
        else if(op==="remote"){
          if(args.length===1) console.log(["origin","upstream"].filter(n=>read(".git/"+n)).join("\\n"));
          else if(args[1]==="add") save(".git/"+args[2],args[3]);
          else if(args[1]==="set-url") save(".git/push",args.at(-1));
          else console.log(read(".git/"+(args.includes("--push")?"push":args.at(-1))));
        } else if(op==="fetch"){
          if (read("../interrupt-fetch")) process.exit(128);
          if (!args.includes("--depth=1") || args.at(-1)!=="${revision}:refs/remotes/origin/custom") process.exit(41);
          save(".git/pin","${revision}");
          console.error("Receiving objects:  22%");
        } else if(op==="rev-parse") console.log(read(".git/pin"));
        else if(op==="switch"){
          if (!args.includes("--no-overwrite-ignore") || args.at(-1)!=="origin/custom") process.exit(42);
          save(".git/branch","custom");
          for (const n of ["openclaw.mjs","pnpm-lock.yaml","package.json"]) save(n);
        } else if(op==="status") console.log(read("../dirty"));
        else if (!["config","for-each-ref"].includes(op)) process.exit(43);
      }
      if(name==="pnpm.exe" && op==="install") {
        if(!args.includes("--frozen-lockfile")) process.exit(12);
        if(read("../broken-install")) {console.error("ERR_PNPM_FETCH_401 private-credential");process.exit(2);}
        dir("node_modules/tsx");save("node_modules/tsx/package.json","{}");
        console.log("Progress: resolved 7, downloaded 5, added 2");
      }
      if(name==="pnpm.exe" && op==="run"){
        if (args[1]!=="build:runtime") process.exit(23);
        console.error("[build-all] tsdown");
        console.error("[build-all] private-credential");
        if (read("../hang")) {save("../started");setInterval(()=>{},1000);}
        else if (read("../broken-build")) process.exit(1);
        else {dir("dist/control-ui");save("dist/entry.mjs");save("dist/control-ui/index.html");}
      }
    `,
      { mode: 0o700 },
    );
  }
  return { root, src, config, updates, history, flag };
}

fixtureTest(
  "one pinned checkout, no ambient tokens, build once and reuse without network",
  async (t) => {
    const { config, src, history, updates } = await fixture(t);
    const old = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "private-test-value";
    t.after(() => {
      if (old === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = old;
      }
    });
    assert.equal(await prepare(config), src);
    const calls = await history();
    assert.match(
      calls,
      /remote add origin https:\/\/github.com\/DevKilo1\/openclaw.git/,
    );
    assert.match(calls, /remote set-url --push upstream DISABLED/);
    assert.match(calls, /node.exe openclaw.mjs --version/);
    assert.deepEqual([...new Set(updates.map(([n]) => n))], [0, 1, 2]);
    assert.match(JSON.stringify(updates), /Compiling OpenClaw/);
    assert.doesNotMatch(JSON.stringify(updates), /private-credential/);
    assert.equal(await prepare(config), src);
    assert.doesNotMatch(
      (await history()).slice(calls.length),
      /fetch|switch|install|build:runtime/,
    );
    await fs.unlink(path.join(src, "dist", "entry.mjs"));
    await prepare(config);
    const repaired = (await history()).slice(calls.length);
    assert.doesNotMatch(repaired, /fetch|switch|install/);
    assert.match(repaired, /build:runtime/);
  },
);

fixtureTest(
  "resumes fetch, dependencies, then failed runtime build without repeating completed stages",
  async (t) => {
    const { config, flag, history, updates } = await fixture(t);
    await flag("interrupt-fetch");
    await assert.rejects(prepare(config), /fetch the pinned/);
    await flag("interrupt-fetch", "");
    await flag("broken-install");
    await assert.rejects(
      prepare(config),
      (e) =>
        /ERR_PNPM_FETCH/.test(e.message) &&
        !e.message.includes("private-credential"),
    );
    assert.doesNotMatch(JSON.stringify(updates), /private-credential/);
    await flag("broken-install", "");
    await flag("broken-build");
    await assert.rejects(prepare(config), /could not build.*tsdown/);
    const before = await history();
    await flag("broken-build", "");
    await prepare(config);
    assert.doesNotMatch(
      (await history()).slice(before.length),
      /fetch|switch|install/,
    );
    assert.equal((before.match(/git.exe init/g) || []).length, 1);
  },
);

fixtureTest(
  "leaves an existing unmanaged source, staged work, other revisions and tampered remotes untouched",
  async (t) => {
    const { config, src, history, flag } = await fixture(t);
    await fs.mkdir(src);
    const local = path.join(src, "mine");
    await fs.writeFile(local, "work");
    await assert.rejects(prepare(config), /managed installation/);
    assert.equal(await fs.readFile(local, "utf8"), "work");
    await fs.unlink(local);
    await prepare(config);
    const before = await history();
    for (const change of ["M  staged", " M tracked", "?? untracked"]) {
      await flag("dirty", change);
      await assert.rejects(prepare(config), /changes/);
    }
    await flag("dirty", "");
    await fs.writeFile(path.join(src, ".git", "pin"), "b".repeat(40));
    await assert.rejects(prepare(config), /different branch/);
    await fs.writeFile(path.join(src, ".git", "pin"), revision);
    await fs.writeFile(path.join(src, ".git", "origin"), "other");
    await assert.rejects(prepare(config), /managed installation/);
    assert.doesNotMatch(
      (await history()).slice(before.length),
      /install|switch|fetch|reset|clean/,
    );
  },
);

async function localRelease(t) {
  const sample = await fixture(t);
  const { root, config, src } = sample;
  const remote = path.join(root, "test.git");
  const git = (cwd, args, input) =>
    execFileSync("git", args, {
      cwd,
      input,
      encoding: "utf8",
      env: {
        HOME: root,
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
      },
    }).trim();
  git(root, ["init", "--bare", "--quiet", remote]);
  const add = (file, content) => {
    const blob = git(remote, ["hash-object", "-w", "--stdin"], content);
    git(remote, ["update-index", "--add", "--cacheinfo", "100644", blob, file]);
  };
  const release = (parent, files) => {
    for (const [name, content] of Object.entries(files)) {
      add(name, content);
    }
    const commit = git(remote, [
      "commit-tree",
      git(remote, ["write-tree"]),
      "-m",
      "Fixture release",
      ...(parent ? ["-p", parent] : []),
    ]);
    git(remote, ["update-ref", "refs/heads/custom", commit]);
    return commit;
  };
  const file = "apps/windows-bridge/preview.js";
  const first = release(null, {
    ".gitignore": "dist/\nnode_modules/\n*.log\n",
    "package.json": "{}",
    "openclaw.mjs": "export {};",
    "pnpm-lock.yaml": "lockfileVersion: '9.0'",
    [file]: "initial",
  });
  const next = release(first, { [file]: "updated" });
  const gitPath = path.join(config.runtime, "git", "cmd", "git.exe");
  await fs.writeFile(
    gitPath,
    `#!/bin/sh
set -e
echo "git.exe $5" >> ../calls
if [ "$5" = fetch ]; then
  test ! -f ../offline
  exec git -c "url.$PWD/../test.git.insteadOf=https://github.com/DevKilo1/openclaw.git" "$@"
fi
git "$@"
if [ "$5" = merge ] && [ -f ../interrupt ]; then exit 128; fi
`,
  );
  const install = (pin) => prepare({ ...config, revision: pin });
  await install(first);
  return {
    ...sample,
    install,
    first,
    next,
    file,
    release,
    sourceGit: (...args) => git(src, args),
  };
}

fixtureTest(
  "real shallow Git upgrade resumes after the fast-forward and preserves the existing build",
  async (t) => {
    const { src, root, first, next, file, history, flag, sourceGit, install } =
      await localRelease(t);
    assert.equal(sourceGit("rev-parse", "--is-shallow-repository"), "true");
    const before = await history();
    await flag("offline");
    await assert.rejects(install(next), /pinned Bridge update/);
    assert.equal(sourceGit("rev-parse", "HEAD"), first);
    await fs.unlink(path.join(root, "offline"));
    await flag("interrupt");
    await assert.rejects(install(next), /fast-forward/);
    assert.equal(sourceGit("rev-parse", "HEAD"), next);
    await flag("offline");
    assert.equal(await install(next), src);
    assert.equal(sourceGit("rev-parse", "origin/custom"), next);
    assert.equal(await fs.readFile(path.join(src, file), "utf8"), "updated");
    const receipt = JSON.parse(
      await fs.readFile(path.join(root, "bridge-source-v1.json"), "utf8"),
    );
    assert.equal(receipt.revision, next);
    assert.equal(receipt.stage, "ready");
    assert.equal(receipt.upgradingTo, undefined);
    assert.equal(await install(next), src);
    const calls = (await history()).slice(before.length);
    assert.equal((calls.match(/git.exe merge\n/g) || []).length, 1);
    assert.doesNotMatch(calls, /reset|stash|git.exe switch|pnpm.exe/);
  },
);

fixtureTest(
  "a pinned upgrade refuses local edits, incorrect HEADs, engine changes and unrelated history",
  async (t) => {
    const { src, first, next, history, file, release, sourceGit, install } =
      await localRelease(t);
    const engine = release(next, { "openclaw.mjs": "changed" });
    await assert.rejects(install(engine), /outside the desktop/);
    const unrelated = release(null, { [file]: "unrelated" });
    await assert.rejects(install(unrelated), /different branch/);
    assert.equal(sourceGit("rev-parse", "HEAD"), first);
    assert.equal(sourceGit("rev-parse", "origin/custom"), first);
    const before = await history();
    const edited = path.join(src, file);
    await fs.writeFile(edited, "local edits");
    await assert.rejects(install(next), /changes/);
    assert.equal(await fs.readFile(edited, "utf8"), "local edits");
    await fs.writeFile(edited, "initial");
    sourceGit("commit", "--quiet", "--allow-empty", "-m", "Local work");
    const local = sourceGit("rev-parse", "HEAD");
    await assert.rejects(install(next), /different branch/);
    assert.equal(sourceGit("rev-parse", "HEAD"), local);
    assert.doesNotMatch((await history()).slice(before.length), /fetch|merge/);
  },
);

fixtureTest(
  "an ignored file blocks an upgrade until moved and missing build output is rebuilt",
  async (t) => {
    const { src, first, next, history, release, sourceGit, install } =
      await localRelease(t);
    const name = "apps/windows-bridge/fixture.log";
    const target = release(next, { [name]: "release" });
    const local = path.join(src, name);
    await fs.writeFile(local, "protected");
    await assert.rejects(install(target), /fast-forward/);
    assert.equal(sourceGit("rev-parse", "HEAD"), first);
    assert.equal(await fs.readFile(local, "utf8"), "protected");
    await fs.rename(local, local + ".saved.log");
    await fs.unlink(path.join(src, "dist", "entry.mjs"));
    const before = await history();
    assert.equal(await install(target), src);
    assert.equal(sourceGit("rev-parse", "HEAD"), target);
    assert.equal(await fs.readFile(local, "utf8"), "release");
    const calls = (await history()).slice(before.length);
    assert.match(calls, /build:runtime/);
    assert.doesNotMatch(calls, /fetch|pnpm.exe install/);
  },
);

fixtureTest(
  "abort terminates the active build and allows a retry",
  async (t) => {
    const { config, flag, root } = await fixture(t);
    await flag("hang");
    const ac = new AbortController();
    const pending = prepare({ ...config, signal: ac.signal });
    try {
      await assert.rejects(prepare(config), /already running/);
      for (let n = 0; n < 400; n++) {
        if (await fs.stat(path.join(root, "started")).catch(() => null)) {
          break;
        }
        await new Promise((r) => {
          setTimeout(r, 25);
        });
      }
      assert.equal((await fs.stat(path.join(root, "started"))).isFile(), true);
    } finally {
      ac.abort();
    }
    await assert.rejects(pending, { name: "AbortError" });
    await flag("hang", "");
    await prepare(config);
  },
);
