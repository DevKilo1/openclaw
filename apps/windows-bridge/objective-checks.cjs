"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { validPath, inspectFile } = require("./objective-files.cjs");

const windows = process.platform === "win32";
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const hash = /^[0-9a-f]{64}$/;
const testLimit = 10 * 60 * 1000;
const nodeTest = "node --test";
const dotnetBuild = "dotnet build --no-restore";
const dotnetTest = "dotnet test --no-restore";

class CheckError extends Error {}
function requireCheck(ok, message) {
  if (!ok) {
    throw new CheckError(message);
  }
}
function count(n, singular, plural = singular + "s") {
  return n + " " + (n === 1 ? singular : plural);
}
function failure(error) {
  return {
    ok: false,
    text:
      error instanceof CheckError
        ? error.message
        : "The local check could not finish. Check the selected folder and installed tools.",
  };
}
function checkAbort(signal) {
  requireCheck(!signal?.aborted, "Local check cancelled.");
}
async function stat(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
async function validateRoot(root) {
  requireCheck(
    typeof root === "string" &&
      path.isAbsolute(root) &&
      !/^[\\/]{2}/u.test(root) &&
      path.resolve(root) !== path.parse(root).root &&
      (await stat(root))?.isDirectory() &&
      !path.relative(path.resolve(root), await fs.realpath(root)),
    "Choose a local project folder.",
  );
}
function tools(runtime = path.dirname(process.execPath)) {
  return {
    node: path.join(runtime, windows ? "node.exe" : "node"),
    git: windows ? path.join(runtime, "git", "cmd", "git.exe") : "/usr/bin/git",
    dotnet: windows
      ? path.join(
          process.env.ProgramFiles || "C:\\Program Files",
          "dotnet",
          "dotnet.exe",
        )
      : "/usr/bin/dotnet",
  };
}
function environment(runtime) {
  const env = {};
  for (const key of [
    "SystemRoot",
    "SystemDrive",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramData",
    "LANG",
    "LC_ALL",
    "TZ",
    "PATHEXT",
    "ComSpec",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  const executables = tools(runtime);
  const dirs = Object.values(executables).map((file) => path.dirname(file));
  if (windows) {
    dirs.push(path.join(env.SystemRoot, "System32"), env.SystemRoot);
  } else {
    dirs.push("/bin");
  }
  return {
    ...env,
    PATH: dirs.join(path.delimiter),
    CI: "1",
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: "1",
    DOTNET_NOLOGO: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_ALLOW_PROTOCOL: "",
    GIT_AUTHOR_NAME: "Bridge",
    GIT_AUTHOR_EMAIL: "bridge@localhost",
    GIT_COMMITTER_NAME: "Bridge",
    GIT_COMMITTER_EMAIL: "bridge@localhost",
  };
}

function stop(child, env) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (windows) {
    const taskkill = spawn(
      path.join(env.SystemRoot, "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore", env, timeout: 5000 },
    );
    taskkill.once("error", () => child.kill());
    taskkill.once("exit", (code) => {
      if (code !== 0) {
        child.kill();
      }
    });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

function run(file, args, { root, runtime, signal }, opts = {}) {
  checkAbort(signal);
  const env = { ...environment(runtime), ...opts.env };
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: root,
      env,
      windowsHide: true,
      shell: false,
      detached: !windows,
      stdio: ["ignore", opts.capture ? "pipe" : "ignore", "ignore"],
    });
    let reason,
      bytes = 0;
    const chunks = [];
    function cancel(message) {
      if (reason) {
        return;
      }
      reason = message;
      child.stdout?.destroy();
      stop(child, env);
    }
    const abort = () => cancel("Local check cancelled.");
    const timer = setTimeout(
      () => cancel("Local check timed out."),
      opts.timeout ?? 30000,
    );
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout?.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 2 * 1024 * 1024) {
        cancel("Git output exceeded the local check limit.");
        return;
      }
      chunks.push(chunk);
    });
    child.once("error", () => {
      reason ||= "The local tool could not start.";
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (reason) {
        reject(new CheckError(reason));
      } else {
        resolve({ code, output: Buffer.concat(chunks) });
      }
    });
  });
}

async function availableTests({ root, runtime }) {
  try {
    await validateRoot(root);
    const bins = tools(runtime);
    const entries = await fs.readdir(root, { withFileTypes: true });
    const choices = [];
    const hasNode = entries.some(
      (e) =>
        (e.isFile() &&
          (e.name === "package.json" ||
            /^(?:.*[.-])?test\.[cm]?js$/i.test(e.name))) ||
        (e.isDirectory() && e.name === "test"),
    );
    if (hasNode && (await fs.stat(bins.node).catch(() => null))?.isFile()) {
      choices.push(nodeTest);
    }
    const hasDotnet = entries.some(
      (e) => e.isFile() && /\.(?:slnx?|[cf]sproj|vbproj)$/i.test(e.name),
    );
    if (hasDotnet && (await fs.stat(bins.dotnet).catch(() => null))?.isFile()) {
      choices.push(dotnetBuild, dotnetTest);
    }
    return choices;
  } catch {
    return [];
  }
}

async function runTest(options) {
  try {
    const { command, runtime, signal } = options;
    checkAbort(signal);
    requireCheck(
      (await availableTests(options)).includes(command),
      "That project test is unavailable or unrecognized.",
    );
    const bins = tools(runtime);
    const file = command === nodeTest ? bins.node : bins.dotnet;
    const { code } = await run(file, command.split(" ").slice(1), options, {
      timeout: testLimit,
    });
    return {
      ok: code === 0,
      text:
        command +
        " " +
        (code === null
          ? "was interrupted."
          : "exited with code " + code + ".") +
        " Output stays private.",
    };
  } catch (e) {
    return failure(e);
  }
}

function gitClient(options, index) {
  const { runtime, root } = options;
  const directory = path.join(root, ".git");
  const prefix = [
    "--no-pager",
    "--no-replace-objects",
    "--literal-pathspecs",
    "-c",
    "core.hooksPath=" + path.join(directory, "HEAD"),
    "-c",
    "core.fsmonitor=false",
    "-c",
    "maintenance.auto=false",
    "-c",
    "gc.auto=0",
    "-c",
    "commit.gpgSign=false",
    ...["unset", "unspecified"].flatMap((name) =>
      ["smudge", "clean", "process"].flatMap((key) => [
        "-c",
        "filter." + name + "." + key + "=",
      ]),
    ),
  ];
  const env = {
    GIT_DIR: directory,
    GIT_WORK_TREE: root,
    ...(index ? { GIT_INDEX_FILE: index } : {}),
  };
  return async (args, message, atomic = false) => {
    const { code, output } = await run(
      tools(runtime).git,
      [...prefix, ...args],
      atomic ? { ...options, signal: undefined } : options,
      { env, capture: true },
    );
    requireCheck(
      code === 0,
      message || "The Git check failed. Inspect the local repository.",
    );
    return output;
  };
}

async function ensureNoFilters(git, paths) {
  const attrs = (await git(["check-attr", "-z", "filter", "--", ...paths]))
    .toString()
    .split("\0");
  requireCheck(
    attrs.length === paths.length * 3 + 1 &&
      paths.every(
        (file, i) =>
          attrs[i * 3] === file &&
          ["unspecified", "unset"].includes(attrs[i * 3 + 2]),
      ),
    "A project filter requires manual review.",
  );
}
async function inspect(options, change) {
  checkAbort(options.signal);
  let file;
  try {
    file = await inspectFile(options.root, change.path, options.src);
  } catch {
    throw new CheckError(
      "A changed file is no longer available in the selected folder.",
    );
  }
  requireCheck(
    file.sha256 === change.sha256,
    "A file changed after Bridge wrote it. Review the local edits first.",
  );
  return file;
}
async function validateChanges(options) {
  const { root, changes, runtime } = options;
  checkAbort(options.signal);
  await validateRoot(root);
  requireCheck(
    Array.isArray(changes) && changes.length <= 256,
    "Invalid or oversized change list.",
  );
  const paths = [];
  const unique = new Set();
  let json = 0,
    js = 0;
  for (const item of changes) {
    requireCheck(
      typeof item?.path === "string" &&
        validPath(item.path) &&
        hash.test(item.sha256) &&
        (item.originalSha256 === null || hash.test(item.originalSha256)) &&
        !unique.has(item.path.toLowerCase()),
      "Invalid or duplicate file in the change list.",
    );
    unique.add(item.path.toLowerCase());
    paths.push(item.path);
    const { text } = await inspect(options, item);
    if (/\.json$/i.test(item.path)) {
      try {
        JSON.parse(text.replace(/^\uFEFF/, ""));
      } catch {
        throw new CheckError("JSON validation failed for " + item.path + ".");
      }
      json++;
    } else if (/\.[cm]?js$/i.test(item.path)) {
      const result = await run(
        tools(runtime).node,
        ["--check", path.join(root, item.path)],
        options,
      );
      requireCheck(
        result.code === 0,
        "Node syntax check failed for " + item.path + ".",
      );
      js++;
    }
  }
  requireCheck(
    paths.join(" ").length < 24000,
    "Too many paths for the local Git command.",
  );
  return { paths, json, js };
}

async function verify(options) {
  try {
    const { paths, json, js } = await validateChanges(options);
    if (!paths.length) {
      return {
        ok: true,
        text: "No files changed. No file checks were required.",
      };
    }
    let diff = "Git diff unavailable at the selected root.";
    if ((await stat(path.join(options.root, ".git")))?.isDirectory()) {
      const git = gitClient(options);
      await ensureNoFilters(git, paths);
      await git(
        [
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--ignore-submodules=all",
          "--check",
          "--",
          ...paths,
        ],
        "Git diff check failed. Review whitespace and conflict markers.",
      );
      diff = "Git diff check passed for tracked changes against the index.";
    }
    checkAbort(options.signal);
    return {
      ok: true,
      text:
        "Verified " +
        count(paths.length, "file hash", "file hashes") +
        ", " +
        count(json, "JSON document") +
        " and " +
        count(js, "JavaScript syntax check") +
        ". " +
        diff,
    };
  } catch (e) {
    return failure(e);
  }
}

async function checkState(git, dir) {
  for (const file of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_START",
    "rebase-merge",
    "rebase-apply",
    "sequencer",
  ]) {
    requireCheck(
      !(await stat(path.join(dir, file))),
      "Finish the current Git operation first.",
    );
  }
  const branch = (
    await git(
      ["symbolic-ref", "--quiet", "HEAD"],
      "Switch to a local branch first.",
    )
  )
    .toString()
    .trim();
  requireCheck(branch.startsWith("refs/heads/"), "Select a local branch.");
  const head = (
    await git(
      ["rev-parse", "--verify", "HEAD"],
      "Create the initial commit first.",
    )
  )
    .toString()
    .trim();
  requireCheck(oid.test(head), "Unexpected Git revision.");
  return { branch, head };
}
async function indexFiles(git, paths) {
  const tracked = new Map();
  const records = (await git(["ls-files", "--stage", "-z", "--", ...paths]))
    .toString()
    .split("\0")
    .filter(Boolean);
  for (const entry of records) {
    const match = /^(100(?:644|755)) ([0-9a-f]{40,64}) 0\t(.+)$/.exec(entry);
    requireCheck(
      match && paths.includes(match[3]),
      "The Git file type or path requires review.",
    );
    tracked.set(match[3], { mode: match[1], blob: match[2] });
  }
  return tracked;
}
async function matchesFile(git, file, blob, expected) {
  const raw = await git(["cat-file", "blob", blob]);
  if (createHash("sha256").update(raw).digest("hex") === expected) {
    return true;
  }
  const checkedOut = await git([
    "cat-file",
    "--filters",
    "--path=" + file,
    blob,
  ]);
  return createHash("sha256").update(checkedOut).digest("hex") === expected;
}
async function checkBaseline(git, changes, paths) {
  const tracked = await indexFiles(git, paths);
  for (const change of changes) {
    const file = change.path;
    const entry = tracked.get(file);
    if (!entry) {
      requireCheck(
        change.originalSha256 === null,
        "An existing untracked file requires manual review.",
      );
    } else {
      requireCheck(
        await matchesFile(git, file, entry.blob, change.originalSha256),
        "A file had local changes before this objective. Review it before committing.",
      );
    }
  }
  return tracked;
}

async function checkpoint(options) {
  let ownLock = false,
    lock,
    commit;
  try {
    const { paths } = await validateChanges(options);
    requireCheck(paths.length, "No objective edits to checkpoint.");
    const dir = path.join(options.root, ".git");
    const index = path.join(dir, "index");
    lock = index + ".lock";
    requireCheck(
      (await stat(dir))?.isDirectory() &&
        (await stat(index))?.isFile() &&
        (await stat(path.join(dir, "HEAD")))?.isFile(),
      "Select a regular Git repository with an initial commit.",
    );
    try {
      const handle = await fs.open(lock, "wx", 0o600);
      ownLock = true;
      await handle.close();
    } catch {
      throw new CheckError(
        "The Git index is busy. Try again after the current operation.",
      );
    }
    await fs.copyFile(index, lock);
    const git = gitClient(options, lock);
    const { branch, head } = await checkState(git, dir);
    const compare = [
      "diff",
      "--cached",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
    ];
    await git(
      [...compare, "--quiet", head],
      "The index contains staged changes. Review them first.",
    );
    await ensureNoFilters(git, paths);
    const initial = await checkBaseline(git, options.changes, paths);
    await git(
      ["add", "--", ...paths],
      "Git could not stage these files. Check ignored files and repository boundaries.",
    );
    const staged = (await git([...compare, "--name-only", "-z", head]))
      .toString()
      .split("\0")
      .filter(Boolean);
    requireCheck(
      staged.length && staged.every((file) => paths.includes(file)),
      "The staged changes did not match this objective.",
    );
    await git(
      [...compare, "--check", head],
      "Git found a conflict marker or whitespace problem.",
    );
    const contents = await indexFiles(git, paths);
    for (const item of options.changes) {
      await inspect(options, item);
      const entry = contents.get(item.path);
      requireCheck(
        entry && entry.mode === (initial.get(item.path)?.mode ?? "100644"),
        "File permissions or the staged path changed. Review before committing.",
      );
      requireCheck(
        await matchesFile(git, item.path, entry.blob, item.sha256),
        "Git would change a file's contents. Review the file and line endings.",
      );
    }
    const tree = (await git(["write-tree"])).toString().trim();
    requireCheck(oid.test(tree), "Git could not verify the tree.");
    const subject = "chore: checkpoint objective changes";
    const next = (await git(["commit-tree", tree, "-p", head, "-m", subject]))
      .toString()
      .trim();
    requireCheck(oid.test(next), "Git could not prepare a checkpoint.");
    const current = await checkState(git, dir);
    requireCheck(
      current.branch === branch && current.head === head,
      "The branch changed while preparing the checkpoint.",
    );
    checkAbort(options.signal);
    await git(
      ["update-ref", "-m", subject, branch, next, head],
      "The local branch moved before the checkpoint.",
      true,
    );
    commit = next;
    await fs.rename(lock, index);
    ownLock = false;
    return {
      ok: true,
      text:
        "Created local Git checkpoint " +
        commit.slice(0, 12) +
        " for " +
        count(staged.length, "file") +
        ".",
      commit,
    };
  } catch (e) {
    if (commit) {
      return {
        ok: false,
        text:
          "Checkpoint " +
          commit.slice(0, 12) +
          " exists, but Git could not refresh the index. Review it manually.",
        commit,
      };
    }
    return failure(e);
  } finally {
    if (ownLock) {
      await fs.unlink(lock).catch(() => {});
    }
  }
}
module.exports = { verify, checkpoint, runTest, availableTests };
