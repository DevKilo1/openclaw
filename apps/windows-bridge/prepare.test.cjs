"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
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
    await assert.rejects(
      prepare({ ...config, revision: "b".repeat(40) }),
      /different branch/,
    );
    await flag("dirty", "");
    await fs.writeFile(path.join(src, ".git", "origin"), "other");
    await assert.rejects(prepare(config), /managed installation/);
    assert.doesNotMatch(
      (await history()).slice(before.length),
      /install|switch|fetch|reset|clean/,
    );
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
