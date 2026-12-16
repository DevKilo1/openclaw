"use strict";

const { test: fixtureTest } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const childProcess = require("node:child_process");
const { execFileSync, spawn } = childProcess;
const os = require("node:os");
const path = require("node:path");
const { prepare } = require("./prepare.cjs");
const revision = "a".repeat(40);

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
  t.mock.method(require("node:fs"), "statfsSync", () => ({
    bavail: 20n,
    bsize: 1024n ** 3n,
  }));
  t.mock.method(childProcess, "spawn", (file, args, options) => {
    if (!file.startsWith(runtime + path.sep)) {
      return spawn(file, args, options);
    }
    return spawn(process.execPath, [file + ".cjs", ...args], {
      ...options,
      env: { ...options.env, TEST_GIT_PATH: process.env.PATH },
    });
  });
  for (const tool of ["node.exe", "pnpm.exe", "git/cmd/git.exe"]) {
    await fs.writeFile(
      path.join(runtime, tool + ".cjs"),
      `const fs = require("node:fs");
      const name = require("node:path").basename(process.argv[1], ".cjs");
      const args = process.argv.slice(name==="git.exe" ? 6 : 2);
      const [op] = args;
      const read = (f) => fs.existsSync(f) ? fs.readFileSync(f,"utf8") : "";
      const save = (f,value="") => fs.writeFileSync(f,value);
      const dir = f => fs.mkdirSync(f,{recursive:true});
      if (process.env.OPENAI_API_KEY || process.env.NODE_OPTIONS || process.env.CI!=="1") process.exit(34);
      fs.appendFileSync("../calls",name+" "+args.join(" ")+"\\n");
      const temp=process.env.TEMP;
      if(!temp||temp!==process.env.TMP||temp!==process.env.TMPDIR||require("node:path").dirname(temp)!==require("node:path").resolve(".."))process.exit(35);
      save(require("node:path").join(temp,"scratch"));
      save("../last-temp",temp);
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
        if(read("../disk-full")) {console.error("ENOSPC");process.exit(3);}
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
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        USERPROFILE: root,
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
  const gitPath = path.join(config.runtime, "git", "cmd", "git.exe.cjs");
  await fs.writeFile(
    gitPath,
    `const fs = require("node:fs");
    const args = process.argv.slice(2);
    const op = args[4];
    fs.appendFileSync("../calls","git.exe " + op + "\\n");
    if (op === "fetch") {
      if (fs.existsSync("../offline")) process.exit(128);
      if (!args.includes(args.includes("--no-write-fetch-head") ? "--depth=64" : "--depth=1")) process.exit(42);
      const url = require("node:url").pathToFileURL(require("node:path").resolve("../test.git")).href;
      args.unshift("-c","url." + url + ".insteadOf=https://github.com/DevKilo1/openclaw.git");
    }
    const result = require("node:child_process").spawnSync("git", args, {
      stdio: "inherit", windowsHide: true,
      env: { ...process.env, PATH: process.env.TEST_GIT_PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file" }
    });
    if (op === "merge" && fs.existsSync("../interrupt")) process.exit(128);
    process.exit(result.status ?? 1);`,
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
  "an already advanced clean checkout reconciles only a verified desktop pin",
  async (t) => {
    const {
      root,
      src,
      first,
      next,
      install,
      history,
      sourceGit,
      flag,
      release,
    } = await localRelease(t);
    const updateHead = (pin) => {
      sourceGit(
        "fetch",
        "--no-tags",
        "--depth=64",
        path.join(root, "test.git"),
        pin,
      );
      sourceGit("merge", "--ff-only", pin);
      sourceGit("update-ref", "refs/remotes/origin/custom", pin);
    };
    const receipt = path.join(root, "bridge-source-v1.json");
    const read = async () => JSON.parse(await fs.readFile(receipt, "utf8"));
    const before = await history();
    updateHead(next);
    await flag("offline");
    assert.equal((await read()).revision, first);
    assert.equal(await install(next), src);
    assert.equal((await read()).revision, next);
    assert.doesNotMatch(
      (await history()).slice(before.length),
      /git\.exe (merge|fetch)\n|pnpm\.exe/,
    );
    const engine = release(next, { "openclaw.mjs": "changed" });
    updateHead(engine);
    await assert.rejects(install(engine), /outside the desktop/);
    assert.equal((await read()).revision, next);
  },
);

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
    await assert.rejects(
      fs.stat(await fs.readFile(path.join(root, "last-temp"), "utf8")),
      { code: "ENOENT" },
    );
    await flag("hang", "");
    await prepare(config);
  },
);

fixtureTest(
  "setup cleans only its own temporary data on failure and successful retry",
  async (t) => {
    const { config, root, flag } = await fixture(t);
    const other = path.join(root, ".setup-unrelated");
    await fs.mkdir(other);
    await fs.writeFile(path.join(other, "keep"), "user data");
    await flag("disk-full");
    await assert.rejects(prepare(config), /out of space/);
    const temp = () => fs.readFile(path.join(root, "last-temp"), "utf8");
    const failed = await temp();
    await assert.rejects(fs.stat(failed), { code: "ENOENT" });
    await flag("disk-full", "");
    await prepare(config);
    const succeeded = await temp();
    assert.notEqual(succeeded, failed);
    await assert.rejects(fs.stat(succeeded), { code: "ENOENT" });
    assert.equal(
      await fs.readFile(path.join(other, "keep"), "utf8"),
      "user data",
    );
  },
);
fixtureTest(
  "an update already present locally can fast-forward while offline",
  async (t) => {
    const { root, src, next, install, history, sourceGit, flag } =
      await localRelease(t);
    sourceGit(
      "fetch",
      "--no-tags",
      "--depth=64",
      path.join(root, "test.git"),
      next,
    );
    const before = await history();
    await flag("offline");
    assert.equal(await install(next), src);
    assert.equal(sourceGit("rev-parse", "HEAD"), next);
    assert.equal(sourceGit("rev-parse", "origin/custom"), next);
    assert.doesNotMatch(
      (await history()).slice(before.length),
      /git.exe fetch/,
    );
  },
);
