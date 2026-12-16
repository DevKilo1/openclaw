"use strict";

const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const childProcess = require("node:child_process");
const { checkSpace } = require("./storage.cjs");

const origin = "https://github.com/DevKilo1/openclaw.git";
const upstream = "https://github.com/openclaw/openclaw.git";
const changed =
  "Bridge found changes in its source directory. Your files were left in place. Review src before retrying.";
const wrongRevision =
  "The existing source is on a different branch or commit. No automatic checkout or reset was attempted.";
const unmanaged =
  "The src folder does not match this managed installation. Check its path and contents before retrying.";
const active = new Set();
const isRevision = (value) =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const buildLabels = new Map([
  ["native-protocol", "Preparing the gateway protocol"],
  ["runtime:scripts:check", "Checking the OpenClaw runtime scripts"],
  ["plugins:assets:build", "Building the plugin interfaces"],
  ["tsdown", "Compiling OpenClaw. This can take several minutes."],
  ["external-plugins:local-dist", "Packaging the local plugins"],
  ["check-cli-bootstrap-imports", "Checking the command line dependencies"],
  ["plugins:assets:copy", "Installing plugin assets in the build"],
  ["runtime-postbuild", "Assembling the runtime"],
  ["ui:build", "Compiling the Control UI"],
  ["write-build-info", "Recording the build version"],
  ["write-cli-startup-metadata", "Preparing the command line"],
]);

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

async function directory(folder) {
  await fs.mkdir(folder, { recursive: true });
  if (!(await stat(folder))?.isDirectory()) {
    throw new Error(unmanaged);
  }
}

async function buildEnvironment(root, runtime, temp) {
  const home = path.join(root, "tool-home");
  const local = path.join(home, "Local");
  const roaming = path.join(home, "Roaming");
  for (const folder of [home, local, roaming]) {
    await directory(folder);
  }
  const env = {};
  for (const key of [
    "SystemRoot",
    "SystemDrive",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_IDENTIFIER",
    "OS",
    "LANG",
    "LC_ALL",
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  const search = [runtime, path.join(runtime, "git", "cmd")];
  if (process.platform === "win32") {
    const system = path.join(env.SystemRoot, "System32");
    search.push(
      system,
      env.SystemRoot,
      path.join(system, "WindowsPowerShell", "v1.0"),
    );
  } else {
    search.push("/usr/bin", "/bin");
  }
  return {
    ...env,
    PATH: search.join(path.delimiter),
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    HOME: home,
    USERPROFILE: home,
    APPDATA: roaming,
    LOCALAPPDATA: local,
    XDG_CONFIG_HOME: roaming,
    XDG_CACHE_HOME: local,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    CI: "1",
    NO_COLOR: "1",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    PNPM_CONFIG_CHILD_CONCURRENCY: "1",
    PNPM_CONFIG_NETWORK_CONCURRENCY: "4",
    PNPM_CONFIG_WORKSPACE_CONCURRENCY: "1",
    PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
    PNPM_CONFIG_SIDE_EFFECTS_CACHE: "false",
  };
}

function stopTree(child, env) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (process.platform === "win32") {
    const kill = childProcess.spawn(
      path.join(env.SystemRoot, "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore", env },
    );
    kill.on("error", () => child.kill());
    kill.on("exit", (code) => {
      if (code) {
        child.kill();
      }
    });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill();
    }
  }
}

function run(file, args, { cwd, env, signal }, hint, onProgress) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(file, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const cancel = () => stopTree(child, env);
    signal?.addEventListener("abort", cancel, { once: true });
    let output = "";
    let codeHint = "";
    child.stdout.on("data", (buf) => {
      if (output.length < 1024) {
        output += buf.toString().slice(0, 1024 - output.length);
      }
      readProgress(buf);
    });
    child.stderr.on("data", readProgress);
    function readProgress(buf) {
      const text = buf.toString();
      const code = text.match(
        /\b(?:ERR_PNPM_[A-Z0-9_]{2,50}|ENOSPC|ECONNRESET|ETIMEDOUT|EACCES|EPERM)\b/,
      );
      if (code) {
        codeHint = code[0];
      }
      if (onProgress && !signal?.aborted) {
        onProgress(text);
      }
    }
    child.once("error", () => {
      signal?.removeEventListener("abort", cancel);
      reject(
        new Error(hint + " Check the bundled tools and Windows permissions."),
      );
    });
    child.once("close", (code) => {
      signal?.removeEventListener("abort", cancel);
      if (signal?.aborted) {
        return reject(signal.reason);
      }
      if (code !== 0) {
        return reject(
          new Error(hint + " (" + (codeHint || "exit " + code) + ")"),
        );
      }
      resolve(output.trim());
    });
  });
}

async function upgradeDesktop({
  git,
  checkClean,
  report,
  state,
  revision,
  save,
}) {
  const previous = state.revision;
  const ref = "refs/remotes/origin/custom";
  const head = await git(["rev-parse", "HEAD"]);
  const pending = state.upgradingTo === revision;
  if (head !== previous && head !== revision) {
    throw new Error(wrongRevision);
  }
  const tracked = await git(["rev-parse", ref]);
  if (tracked !== previous && tracked !== revision) {
    throw new Error(wrongRevision);
  }
  report(0, "Checking the Bridge update at " + revision.slice(0, 9));
  const ancestry = ["merge-base", "--is-ancestor", previous, revision];
  try {
    await git(ancestry, wrongRevision);
  } catch (error) {
    if (pending) {
      throw error;
    }
    await git(
      [
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "--depth=64",
        "origin",
        revision,
      ],
      "Could not fetch the pinned Bridge update. Check the connection and retry.",
    );
    await git(ancestry, wrongRevision);
  }
  await git(
    [
      "diff",
      "--quiet",
      "--no-ext-diff",
      "--no-renames",
      "--ignore-submodules=none",
      previous,
      revision,
      "--",
      ".",
      ":(top,exclude)apps/windows-bridge/**",
    ],
    "The update changes OpenClaw outside the desktop app. This installer cannot reuse the existing engine.",
  );
  if (!pending) {
    state.upgradingTo = revision;
    await save(state.stage);
  }
  if (head !== revision) {
    await checkClean();
    if (
      (await git(["branch", "--show-current"])) !== "custom" ||
      (await git(["rev-parse", "HEAD"])) !== previous
    ) {
      throw new Error(wrongRevision);
    }
    report(0, "Updating Bridge in the existing checkout");
    await git(
      [
        "merge",
        "--ff-only",
        "--no-autostash",
        "--no-overwrite-ignore",
        revision,
      ],
      "Git could not fast-forward Bridge. Check for local changes or conflicting files in src before retrying.",
    );
  }
  if (
    (await git(["branch", "--show-current"])) !== "custom" ||
    (await git(["rev-parse", "HEAD"])) !== revision
  ) {
    throw new Error(wrongRevision);
  }
  await checkClean();
  if (tracked !== revision) {
    await git(["update-ref", ref, revision, previous]);
  }
  state.revision = revision;
  delete state.upgradingTo;
  await save(state.stage);
}

async function prepare({ root, runtime, revision, report = () => {}, signal }) {
  if (
    !path.isAbsolute(root) ||
    !path.isAbsolute(runtime) ||
    !isRevision(revision)
  ) {
    throw new Error("Invalid Bridge setup paths or revision.");
  }
  const src = path.join(root, "src");
  const lock = path.resolve(src).toLowerCase();
  if (active.has(lock)) {
    throw new Error("Bridge setup is already running.");
  }
  active.add(lock);
  let temp;
  try {
    signal?.throwIfAborted();
    report(0, "Checking the OpenClaw source");
    await directory(root);
    await directory(src);
    const receipt = path.join(root, "bridge-source-v1.json");
    const record = await stat(receipt);
    let state;
    if (record) {
      if (!record.isFile()) {
        throw new Error(unmanaged);
      }
      try {
        state = JSON.parse(await fs.readFile(receipt, "utf8"));
      } catch {
        throw new Error(unmanaged);
      }
      if (
        state?.origin !== origin ||
        !["fetch", "install", "build", "ready"].includes(state.stage)
      ) {
        throw new Error(unmanaged);
      }
      if (
        !isRevision(state.revision) ||
        (state.upgradingTo !== undefined && state.upgradingTo !== revision)
      ) {
        throw new Error(wrongRevision);
      }
    } else {
      if ((await fs.readdir(src)).length) {
        throw new Error(unmanaged);
      }
      state = { origin, revision, stage: "fetch" };
      await fs.writeFile(receipt, JSON.stringify(state), {
        flag: "wx",
        mode: 0o600,
      });
    }
    const save = async (stage) => {
      signal?.throwIfAborted();
      const draft = receipt + "." + randomUUID();
      state.stage = stage;
      await fs.writeFile(draft, JSON.stringify(state), {
        flag: "wx",
        mode: 0o600,
      });
      await fs.rename(draft, receipt);
    };
    if (process.platform === "win32" && state.stage !== "ready") {
      checkSpace(root, state.stage);
    }
    temp = await fs.mkdtemp(path.join(root, ".setup-"));
    const opts = {
      cwd: src,
      env: await buildEnvironment(root, runtime, temp),
      signal,
    };
    const gitExe = path.join(runtime, "git", "cmd", "git.exe");
    const pnpm = path.join(runtime, "pnpm.exe");
    const node = path.join(runtime, "node.exe");
    const git = (args, hint, progress) =>
      run(
        gitExe,
        [
          "-c",
          "core.hooksPath=" + path.join(root, "disabled-hooks"),
          "-c",
          "credential.helper=",
          ...args,
        ],
        opts,
        hint ?? "Git could not verify the local checkout.",
        progress,
      );
    const checkClean = async () => {
      if (
        await git([
          "status",
          "--porcelain=v1",
          "--untracked-files=normal",
          "--ignore-submodules=none",
        ])
      ) {
        throw new Error(changed);
      }
    };
    const metadata = await stat(path.join(src, ".git"));
    if (!metadata) {
      if (state.stage !== "fetch" || (await fs.readdir(src)).length) {
        throw new Error(unmanaged);
      }
      await git(
        ["init", "--initial-branch=bridge-setup", "."],
        "Could not initialize Git in the installation folder.",
      );
    } else if (!metadata.isDirectory()) {
      throw new Error(unmanaged);
    }
    const branch = await git(["branch", "--show-current"]);
    if (branch === "bridge-setup" && state.stage === "fetch") {
      if (
        (await fs.readdir(src)).some((name) => name !== ".git") ||
        (await git([
          "for-each-ref",
          "--count=1",
          "--format=%(refname)",
          "refs/heads/",
        ]))
      ) {
        throw new Error(changed);
      }
      await checkClean();
      if (state.revision !== revision) {
        state.revision = revision;
        await save("fetch");
      }
      await git(["config", "--local", "core.longpaths", "true"]);
      await git(["config", "--local", "core.autocrlf", "false"]);
      const remotes = (await git(["remote"])).split(/\r?\n/);
      for (const [name, url] of [
        ["origin", origin],
        ["upstream", upstream],
      ]) {
        if (!remotes.includes(name)) {
          await git(["remote", "add", name, url]);
        }
        if ((await git(["remote", "get-url", "--all", name])) !== url) {
          throw new Error(unmanaged);
        }
      }
      await git(["remote", "set-url", "--push", "upstream", "DISABLED"]);
      report(0, "Fetching DevKilo1/openclaw at " + revision.slice(0, 9));
      let percent = -1;
      await git(
        [
          "fetch",
          "--no-tags",
          "--no-recurse-submodules",
          "--depth=1",
          "--progress",
          "origin",
          revision + ":refs/remotes/origin/custom",
        ],
        "Could not fetch the pinned OpenClaw commit from GitHub. Check the connection and available disk space, then retry.",
        (line) => {
          const match = line.match(/Receiving objects:\s*(\d{1,3})%/);
          if (match && Number(match[1]) > percent) {
            percent = Number(match[1]);
            report(0, "Receiving source files · " + percent + "%");
          }
        },
      );
      if (
        (await git(["rev-parse", "refs/remotes/origin/custom"])) !== revision
      ) {
        throw new Error(wrongRevision);
      }
      await checkClean();
      report(0, "Preparing the custom branch");
      await git(
        [
          "switch",
          "--no-overwrite-ignore",
          "--create",
          "custom",
          "--track",
          "origin/custom",
        ],
        "Git could not populate the checkout. Check the source path and space available.",
      );
    } else if (branch !== "custom") {
      throw new Error(wrongRevision);
    }
    if (
      (await git(["remote", "get-url", "--all", "origin"])) !== origin ||
      (await git(["remote", "get-url", "--all", "upstream"])) !== upstream ||
      (await git(["remote", "get-url", "--push", "--all", "upstream"])) !==
        "DISABLED"
    ) {
      throw new Error(unmanaged);
    }
    await checkClean();
    if (state.revision !== revision) {
      await upgradeDesktop({ git, checkClean, report, state, revision, save });
    } else if ((await git(["rev-parse", "HEAD"])) !== revision) {
      throw new Error(wrongRevision);
    }
    for (const name of ["package.json", "pnpm-lock.yaml", "openclaw.mjs"]) {
      if (!(await stat(path.join(src, name)))?.isFile()) {
        throw new Error(unmanaged);
      }
    }
    const installed = async () =>
      (await stat(path.join(src, "node_modules")))?.isDirectory() &&
      Boolean(
        (
          await stat(path.join(src, "node_modules", "tsx", "package.json"))
        )?.isFile(),
      );
    const built = async () =>
      (await stat(path.join(src, "dist")))?.isDirectory() &&
      ((await stat(path.join(src, "dist", "entry.js")))?.isFile() ||
        (await stat(path.join(src, "dist", "entry.mjs")))?.isFile()) &&
      (
        await stat(path.join(src, "dist", "control-ui", "index.html"))
      )?.isFile();
    if (state.stage === "ready" && (await installed()) && (await built())) {
      report(1, "Dependencies are installed");
      report(2, "Using the verified local build");
      return src;
    }
    report(1, "Checking build requirements");
    await run(
      node,
      ["scripts/lib/tsdown-memory-admission.mts"],
      opts,
      "The build memory check failed. Check RAM and the bundled Node runtime.",
    );
    if (!["build", "ready"].includes(state.stage) || !(await installed())) {
      if (process.platform === "win32" && state.stage !== "install") {
        checkSpace(root, "install");
      }
      await save("install");
      report(
        1,
        "Installing the pinned packages. The first run can take several minutes.",
      );
      let lastCount = -1;
      await run(
        pnpm,
        [
          "install",
          "--frozen-lockfile",
          "--prefer-offline",
          "--config.ignore-scripts=false",
          "--config.enable-pre-post-scripts=true",
        ],
        opts,
        "Package installation failed. Check your network and disk space, then retry.",
        (line) => {
          const match = line.match(/downloaded (\d+), added (\d+)/);
          if (match && Number(match[2]) > lastCount) {
            lastCount = Number(match[2]);
            report(
              1,
              "Packages downloaded · " + match[1] + "   Added · " + match[2],
            );
          }
        },
      );
      if (!(await installed())) {
        throw new Error("The package installation is incomplete. Retry setup.");
      }
    }
    if (process.platform === "win32" && state.stage !== "build") {
      checkSpace(root, "build");
    }
    await save("build");
    report(2, "Building OpenClaw, its plugins and the Control UI");
    let buildPhase;
    await run(
      pnpm,
      ["run", "build:runtime"],
      opts,
      "OpenClaw could not build. Check memory and free disk space, then retry.",
      (output) => {
        for (const match of output.matchAll(
          /^\[build-all\] ([a-z:-]+)(?: \(cache restored\))?\r?$/gm,
        )) {
          const label = buildLabels.get(match[1]);
          if (label) {
            buildPhase = match[1];
            report(2, label);
          }
        }
      },
    ).catch((error) => {
      if (!buildPhase || signal?.aborted) {
        throw error;
      }
      throw new Error(error.message + " Build step: " + buildPhase);
    });
    if (!(await built())) {
      throw new Error(
        "OpenClaw did not finish building its runtime. Retry setup.",
      );
    }
    report(2, "Checking the OpenClaw command line");
    await run(
      node,
      ["openclaw.mjs", "--version"],
      opts,
      "The newly built OpenClaw command did not launch.",
    );
    await save("ready");
    return src;
  } catch (error) {
    if (error.code === "ENOSPC" || error.message?.includes("ENOSPC")) {
      throw new Error(
        "The setup drive ran out of space. Free space on the drive containing " +
          root +
          " and retry setup.",
        { cause: error },
      );
    }
    throw error;
  } finally {
    try {
      if (temp) {
        await fs.rm(temp, {
          recursive: true,
          force: true,
          maxRetries: 4,
          retryDelay: 150,
        });
      }
    } finally {
      active.delete(lock);
    }
  }
}

module.exports = { prepare };
