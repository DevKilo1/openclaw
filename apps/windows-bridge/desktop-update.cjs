"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");

const run = promisify(execFile);
const origin = "https://github.com/DevKilo1/openclaw.git";
const upstream = "https://github.com/openclaw/openclaw.git";
const ref = "refs/heads/custom";
const folder = "apps/windows-bridge";
const invalid = "Invalid Bridge desktop release.";
const untrusted =
  "Bridge needs a clean managed installation. Check the data folder and Git settings.";
const quit =
  "Quit Bridge from the notification area before installing this update.";
const sha = (value) =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const hash = (data) => createHash("sha256").update(data).digest("hex");

function requireValid(ok, message = invalid) {
  if (!ok) {
    throw new Error(message);
  }
}
function json(buffer) {
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new Error(invalid);
  }
}
async function info(file) {
  try {
    return await fs.lstat(file);
  } catch (e) {
    if (e.code === "ENOENT") {
      return null;
    }
    throw e;
  }
}
async function localJson(file) {
  const stat = await info(file);
  requireValid(stat?.isFile() && stat.size < 16384, untrusted);
  return json(await fs.readFile(file));
}

function semver(version) {
  requireValid(
    typeof version === "string" &&
      /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version),
  );
  return version.split(".").map(Number);
}
function newer(version, old) {
  const before = semver(old);
  const diff = semver(version).map((n, i) => n - before[i]);
  return (diff.find((n) => n !== 0) ?? 0) > 0;
}

function validateManifest(release) {
  requireValid(release?.format === 1);
  semver(release.version);
  for (const group of ["files", "memory"]) {
    const names = release[group];
    requireValid(
      names &&
        typeof names === "object" &&
        !Array.isArray(names) &&
        Object.keys(names).length <= 150,
    );
    for (const [name, digest] of Object.entries(names)) {
      requireValid(
        /^[a-z][a-z0-9-]{0,80}\.(?:cjs|js|json|css|html|png|svg)$/.test(name) &&
          !/^(?:con|prn|aux|nul|com\d|lpt\d)\./.test(name) &&
          (group !== "memory" || name.endsWith(".cjs")) &&
          typeof digest === "string" &&
          /^[0-9a-f]{64}$/.test(digest),
      );
      if (group === "memory" && release.files[name]) {
        requireValid(release.files[name] === digest);
      }
    }
  }
  for (const name of [
    "package.json",
    "main.cjs",
    "index.html",
    "renderer.js",
    "preload.cjs",
    "desktop-update.cjs",
  ]) {
    requireValid(release.files[name]);
  }
  requireValid(release.memory["memory-worker.cjs"]);
}

function makeArchive(files) {
  const entries = {};
  let offset = 0;
  const blockSize = 4 * 1024 * 1024;
  for (const [name, bytes] of files) {
    const blocks = [];
    for (
      let start = 0;
      start < bytes.length || start === 0;
      start += blockSize
    ) {
      blocks.push(hash(bytes.subarray(start, start + blockSize)));
    }
    entries[name] = {
      size: bytes.length,
      offset: String(offset),
      integrity: { algorithm: "SHA256", hash: hash(bytes), blockSize, blocks },
    };
    offset += bytes.length;
  }
  const header = Buffer.from(JSON.stringify({ files: entries }));
  const padded = Math.ceil(header.length / 4) * 4;
  const pickle = Buffer.alloc(16 + padded);
  pickle.writeUInt32LE(4, 0);
  pickle.writeUInt32LE(padded + 8, 4);
  pickle.writeUInt32LE(padded + 4, 8);
  pickle.writeUInt32LE(header.length, 12);
  header.copy(pickle, 16);
  return Buffer.concat([pickle, ...files.values()]);
}

function bundledGit(app, src) {
  const runtime = path.join(app, "runtime");
  const git = path.join(runtime, "git", "cmd", "git.exe");
  const env = {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GCM_INTERACTIVE: "never",
    PATH: path.dirname(git),
  };
  const options = [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "credential.helper=",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "http.followRedirects=false",
    "-c",
    "http.sslVerify=true",
  ];
  if (process.platform === "win32") {
    const system = process.env.SystemRoot;
    env.SystemRoot = system;
    env.WINDIR = system;
    env.PATH += path.delimiter + path.join(system, "System32");
    options.push("-c", "http.sslBackend=schannel");
  }
  for (const key of ["TEMP", "TMP"]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  return async (args, message = untrusted) => {
    try {
      const { stdout } = await run(git, [...options, ...args], {
        cwd: src,
        env,
        shell: false,
        windowsHide: true,
        encoding: "buffer",
        maxBuffer: 8 * 1024 * 1024,
        timeout: 120000,
      });
      return stdout;
    } catch {
      throw new Error(message);
    }
  };
}

const allowedKey =
  /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|longpaths|autocrlf|precomposeunicode)|remote\.(?:origin|upstream)\.(?:url|fetch|tagopt)|remote\.upstream\.pushurl|branch\.(?:main|custom)\.(?:remote|merge)|push\.default|remote\.pushdefault)$/i;

async function checkSource(git, previous, approved) {
  const text = async (...args) => (await git(args)).toString("utf8").trim();
  const keys = await text(
    "config",
    "--local",
    "--no-includes",
    "--name-only",
    "--list",
  );
  requireValid(
    keys.split(/\r?\n/).every((k) => allowedKey.test(k)),
    untrusted,
  );
  const head = await text("rev-parse", "HEAD");
  requireValid(
    (await text("remote", "get-url", "--all", "origin")) === origin &&
      (await text("remote", "get-url", "--all", "upstream")) === upstream &&
      (await text("remote", "get-url", "--push", "--all", "upstream")) ===
        "DISABLED" &&
      (await text("branch", "--show-current")) === "custom" &&
      [previous, approved].includes(head) &&
      [previous, approved].includes(
        await text("rev-parse", "refs/remotes/origin/custom"),
      ),
    untrusted,
  );
  requireValid(
    !(await text(
      "status",
      "--porcelain=v1",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    )),
    untrusted,
  );
  return head;
}

function checkPackage(bytes) {
  const pkg = json(bytes);
  requireValid(
    pkg?.name === "openclaw-bridge-desktop" && pkg.main === "main.cjs",
  );
  semver(pkg.version);
  return pkg.version;
}

async function candidate(git, previous, approved) {
  const head = await checkSource(git, previous, approved);
  const blob = (id, name) =>
    git(["cat-file", "blob", id + ":" + folder + "/" + name], invalid);
  const current = checkPackage(await blob(previous, "package.json"));
  const query = await git(
    ["ls-remote", "--refs", "--exit-code", origin, ref],
    "Could not check the public Bridge branch. Check the network and try again.",
  );
  const match = /^([0-9a-f]{40})\trefs\/heads\/custom\r?\n?$/.exec(
    query.toString("utf8"),
  );
  requireValid(match);
  const commit = match[1];
  requireValid(
    !approved || commit === approved,
    "The release changed. Check again before installing.",
  );
  if (commit === previous) {
    return { status: { version: current, commit, available: false } };
  }
  if (head !== commit) {
    await git(
      [
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "--no-auto-maintenance",
        "--no-write-commit-graph",
        "--depth=64",
        "--refmap=",
        origin,
        commit,
      ],
      "Could not fetch the approved desktop release.",
    );
  }
  await git(
    ["merge-base", "--is-ancestor", previous, commit],
    "The release is not a verified continuation of this installation. Use the full installer.",
  );
  await git(
    [
      "diff",
      "--quiet",
      "--no-ext-diff",
      "--no-renames",
      "--ignore-submodules=none",
      previous,
      commit,
      "--",
      ".",
      ":(top,exclude)apps/windows-bridge/**",
    ],
    "The engine has changed. Use the full installer.",
  );
  const release = json(await blob(commit, "desktop-release.json"));
  validateManifest(release);
  const version = release.version;
  const tree = (await git(["ls-tree", "-z", commit + ":" + folder], invalid))
    .toString("utf8")
    .split("\0");
  const regular = new Set(
    tree
      .filter((line) => /^100(?:644|755) blob [0-9a-f]{40}\t/.test(line))
      .map((line) => line.slice(line.indexOf("\t") + 1)),
  );
  const names = { ...release.files, ...release.memory };
  requireValid(
    regular.has("desktop-release.json") &&
      Object.keys(names).every((name) => regular.has(name)),
  );
  const read = async (name) => {
    const bytes = await blob(commit, name);
    requireValid(
      hash(bytes) === names[name],
      "Desktop file verification failed. Nothing was installed.",
    );
    return bytes;
  };
  requireValid(checkPackage(await read("package.json")) === version);
  return {
    status: { version, commit, available: newer(version, current) },
    release,
    read,
  };
}

async function stageUpdate(next, stage) {
  const { read, release, status } = next;
  const files = new Map();
  const memory = path.join(stage, "memory");
  await fs.mkdir(memory);
  let total = 0;
  const write = async (dest, bytes) => {
    await fs.writeFile(dest, bytes, { flag: "wx", flush: true });
    requireValid(
      (await fs.readFile(dest)).equals(bytes),
      "Could not verify the staged update.",
    );
  };
  for (const name of new Set([
    ...Object.keys(release.files),
    ...Object.keys(release.memory),
  ])) {
    const bytes = await read(name);
    total += bytes.length;
    requireValid(total <= 32 * 1024 * 1024);
    if (release.files[name]) {
      files.set(name, bytes);
    }
    if (release.memory[name]) {
      await write(path.join(memory, name), bytes);
    }
  }
  await write(path.join(stage, "app.asar"), makeArchive(files));
  await write(
    path.join(stage, "bridge-release.json"),
    Buffer.from(JSON.stringify({ commit: status.commit }) + "\n"),
  );
}

async function waitForQuit(parent) {
  if (parent !== undefined) {
    requireValid(
      /^[1-9]\d{0,9}$/.test(String(parent)) && Number(parent) <= 2147483647,
      quit,
    );
    for (let i = 0; i <= 120; i++) {
      try {
        process.kill(Number(parent), 0);
      } catch (error) {
        if (error.code === "ESRCH") {
          break;
        }
        throw new Error(quit, { cause: error });
      }
      if (i === 120) {
        throw new Error(quit);
      }
      await delay(250);
    }
  }
  if (process.platform === "win32") {
    const exe = path.join(process.env.SystemRoot, "System32", "tasklist.exe");
    const { stdout } = await run(
      exe,
      ["/FI", "IMAGENAME eq Bridge.exe", "/FO", "CSV", "/NH"],
      { timeout: 15000, windowsHide: true },
    ).catch(() => {
      throw new Error(quit);
    });
    requireValid(!/^"Bridge\.exe"/im.test(stdout), quit);
  }
}

async function restartBridge(app) {
  await new Promise((resolve, reject) => {
    const child = spawn(path.join(app, "Bridge.exe"), [], {
      cwd: app,
      stdio: "ignore",
      detached: true,
      windowsHide: false,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function updater({
  local = process.env.LOCALAPPDATA,
  gitFactory = bundledGit,
  wait = waitForQuit,
  restart = restartBridge,
} = {}) {
  async function open(approved) {
    requireValid(local && path.isAbsolute(local), untrusted);
    const app = path.join(local, "Programs", "OpenClaw Bridge");
    const settings = path.join(local, "Bridge-settings");
    const saved = await info(settings);
    requireValid(!saved || saved.isDirectory(), untrusted);
    const override = path.join(settings, "bridge-data-root.json");
    const root = (await info(override))
      ? (await localJson(override))?.root
      : path.join(local, "Bridge-harness");
    requireValid(
      typeof root === "string" &&
        path.isAbsolute(root) &&
        path.normalize(root) === root &&
        path.basename(root) === "Bridge-harness" &&
        !root.includes("\0") &&
        (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(root)),
      untrusted,
    );
    const src = path.join(root, "src");
    const resources = path.join(app, "resources");
    for (const dir of [
      app,
      root,
      src,
      path.join(src, ".git"),
      path.join(app, "runtime"),
      path.join(app, "runtime", "git"),
      path.join(app, "runtime", "git", "cmd"),
    ]) {
      requireValid((await info(dir))?.isDirectory(), untrusted);
    }
    for (const file of [
      path.join(src, ".git", "config"),
      path.join(app, "Bridge.exe"),
      path.join(app, "runtime", "node.exe"),
      path.join(app, "runtime", "git", "cmd", "git.exe"),
    ]) {
      requireValid((await info(file))?.isFile(), untrusted);
    }
    const receipt = await localJson(path.join(root, "bridge-source-v1.json"));
    requireValid(
      receipt?.origin === origin &&
        receipt.stage === "ready" &&
        sha(receipt.revision) &&
        receipt.upgradingTo === undefined,
      untrusted,
    );
    const previous = receipt.revision;
    const backup = path.join(settings, "resources.previous-" + previous);
    if (
      approved &&
      !(await info(resources)) &&
      (await info(backup))?.isDirectory() &&
      (await localJson(path.join(backup, "bridge-release.json")))?.commit ===
        previous
    ) {
      await fs.rename(backup, resources);
    }
    requireValid(
      (await info(resources))?.isDirectory() &&
        (await localJson(path.join(resources, "bridge-release.json")))
          ?.commit === previous,
      untrusted,
    );
    const git = gitFactory(app, src);
    const next = await candidate(git, previous, approved);
    return { app, resources, backup, previous, git, next };
  }
  async function checkUpdate() {
    return (await open()).next.status;
  }
  async function installUpdate(approved, parent) {
    requireValid(sha(approved), "An approved release commit is required.");
    await wait(parent);
    const { app, resources, backup, previous, git, next } =
      await open(approved);
    requireValid(next.status.available, "A newer desktop release is required.");
    const settings = path.dirname(backup);
    await fs.mkdir(settings, { recursive: true });
    requireValid((await info(settings))?.isDirectory(), untrusted);
    const { bavail, bsize } = await fs.statfs(settings, { bigint: true });
    requireValid(
      bavail * bsize >= 64n * 1024n * 1024n,
      "Free at least 64 MiB on the Bridge installation drive and retry.",
    );
    const stage = await fs.mkdtemp(path.join(settings, "resources.stage-"));
    try {
      await stageUpdate(next, stage);
      await checkSource(git, previous, approved);
      await wait();
      requireValid(
        !(await info(backup)) &&
          (await localJson(path.join(resources, "bridge-release.json")))
            ?.commit === previous,
        untrusted,
      );
      await fs.rename(resources, backup);
      try {
        await fs.rename(stage, resources);
        await restart(app);
      } catch (error) {
        if (!(await info(stage)) && (await info(resources))?.isDirectory()) {
          await fs.rename(resources, stage);
        }
        await fs.rename(backup, resources);
        throw error;
      }
      return next.status;
    } finally {
      await fs.rm(stage, { force: true, recursive: true, maxRetries: 3 });
    }
  }
  return { checkUpdate, installUpdate };
}

module.exports = {
  checkUpdate: () => updater().checkUpdate(),
  updater,
  validateManifest,
};
if (require.main === module) {
  const [revision, parent, ...extra] = process.argv.slice(2);
  const update = updater();
  const action = async () => {
    requireValid(
      process.platform === "win32" && !extra.length,
      "Run this updater from Bridge on Windows.",
    );
    if (revision === "--check" && !parent) {
      return update.checkUpdate();
    }
    return update.installUpdate(revision, parent);
  };
  action().then(
    (result) => process.stdout.write(JSON.stringify(result) + "\n"),
    async (error) => {
      const message = error.code
        ? "Could not switch desktop resources. Close Bridge and check installation permissions."
        : error.message;
      process.stderr.write(message + "\n");
      process.exitCode = 1;
      if (
        parent &&
        process.platform === "win32" &&
        /^[a-z]:\\/i.test(process.env.SystemRoot)
      ) {
        const system = path.join(process.env.SystemRoot, "System32");
        await run(
          path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($env:BRIDGE_ERROR, 'Bridge update failed')",
          ],
          {
            windowsHide: true,
            cwd: system,
            timeout: 120000,
            env: { ...process.env, BRIDGE_ERROR: message },
          },
        ).catch(() => {});
      }
    },
  );
}
