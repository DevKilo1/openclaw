"use strict";
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");

function profile(root) {
  const state = path.join(root, "profile");
  const workspace = path.join(root, "workspace");
  for (const dir of [root, state, workspace]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) {
      throw new Error("Bridge needs its own local profile folder.");
    }
  }
  const config = path.join(state, "openclaw.json");
  if (!fs.existsSync(config)) {
    const initial = {
      gateway: {
        mode: "local",
        bind: "loopback",
        auth: { mode: "token" },
        controlUi: { enabled: false },
        tailscale: { mode: "off" },
      },
      agents: {
        defaults: { workspace, model: { primary: "openai/gpt-6-astra" } },
      },
      tools: {
        allow: ["read", "write", "edit", "session_status", "progress_card"],
        fs: { workspaceOnly: true },
        exec: { mode: "deny" },
        elevated: { enabled: false },
      },
      browser: { enabled: false },
      discovery: { mdns: { mode: "off" } },
    };
    fs.writeFileSync(config, JSON.stringify(initial, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  }
  if (!fs.lstatSync(config).isFile()) {
    throw new Error("Bridge profile configuration must be a regular file.");
  }
  return { config, workspace, state };
}

function environment(root, runtime) {
  const p = profile(root);
  const env = {};
  for (const name of [
    "SystemRoot",
    "SystemDrive",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LOCALAPPDATA",
    "APPDATA",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
    "LANG",
    "LC_ALL",
    "TZ",
    "USERNAME",
    "USER",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "HOME",
    "TERM",
    "COLORTERM",
  ]) {
    if (process.env[name]) {
      env[name] = process.env[name];
    }
  }
  const paths = [runtime, path.join(runtime, "git", "cmd")];
  if (process.platform === "win32") {
    const sys = path.join(env.SystemRoot, "System32");
    paths.push(
      sys,
      env.SystemRoot,
      path.join(sys, "WindowsPowerShell", "v1.0"),
    );
  } else {
    paths.push("/usr/local/bin", "/usr/bin", "/bin");
  }
  return {
    ...env,
    PATH: paths.join(path.delimiter),
    OPENCLAW_PROFILE: "bridge",
    OPENCLAW_STATE_DIR: p.state,
    OPENCLAW_CONFIG_PATH: p.config,
    OPENCLAW_WORKSPACE_DIR: p.workspace,
    CODEX_HOME: path.join(p.state, "codex"),
    OPENCLAW_NO_RESPAWN: "1",
    NODE_DISABLE_COMPILE_CACHE: "1",
    OPENCLAW_DISABLE_BONJOUR: "1",
    OPENCLAW_LOG_LEVEL: "info",
    NO_COLOR: "1",
  };
}

function unusedPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
function ready(port) {
  return new Promise((resolve) => {
    const request = http.get(
      { host: "127.0.0.1", port, path: "/readyz", agent: false, timeout: 1500 },
      (r) => {
        r.resume();
        resolve(r.statusCode === 200);
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(false));
  });
}

function nodeFile(runtime) {
  return path.join(runtime, process.platform === "win32" ? "node.exe" : "node");
}
async function startEngine({ root, runtime, src, signal, onExit = () => {} }) {
  const port = await unusedPort();
  const token = randomBytes(32).toString("hex");
  const env = {
    ...environment(root, runtime),
    OPENCLAW_GATEWAY_TOKEN: token,
    OPENCLAW_GATEWAY_PORT: String(port),
  };
  const args = [
    "--stack-size=2048",
    "--require",
    path.join(src, "apps", "windows-bridge", "parent.cjs"),
    path.join(src, "openclaw.mjs"),
    "--profile",
    "bridge",
    "gateway",
    "run",
    "--bind",
    "loopback",
    "--port",
    String(port),
    "--auth",
    "token",
    "--tailscale",
    "off",
  ];
  signal?.throwIfAborted();
  const proc = spawn(nodeFile(runtime), args, {
    cwd: src,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let ended = false,
    stopping = false,
    started = false,
    reason = "";
  const done = new Promise((resolve) => {
    function finish() {
      if (ended) {
        return;
      }
      ended = true;
      signal?.removeEventListener("abort", stop);
      resolve();
      if (started && !stopping) {
        onExit();
      }
    }
    proc.once("error", () => {
      reason = "The bundled Node runtime could not start.";
      finish();
    });
    proc.once("exit", finish);
  });
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on("data", (chunk) => {
      const line = chunk.toString();
      if (/invalid config|config invalid/i.test(line)) {
        reason =
          "OpenClaw rejected the Bridge profile. Review profile/openclaw.json.";
      }
      if (/already running|another gateway/i.test(line)) {
        reason =
          "This profile is already running. Close the other Bridge instance and retry.";
      }
      if (/EADDRINUSE/.test(line)) {
        reason = "The local port was taken. Retry to use another port.";
      }
    });
  }
  async function stop() {
    if (!ended && !stopping) {
      stopping = true;
      if (proc.connected) {
        proc.disconnect();
      }
      const deadline = setTimeout(() => {
        if (!ended) {
          proc.kill();
        }
      }, 8000);
      deadline.unref();
      await done;
      clearTimeout(deadline);
    } else {
      await done;
    }
  }
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const until = Date.now() + 180000;
    while (Date.now() < until) {
      signal?.throwIfAborted();
      if (ended) {
        throw new Error(
          reason ||
            "The local engine exited during startup. Check the profile and retry.",
        );
      }
      if ((await ready(port)) && !ended) {
        signal?.throwIfAborted();
        started = true;
        return { port, token, stop, isAlive: () => !ended && !stopping };
      }
      await wait(500, undefined, { signal });
    }
    throw new Error(
      "OpenClaw did not become ready in three minutes. Retry startup.",
    );
  } catch (err) {
    await stop();
    throw err;
  }
}

function accountLogin({ root, runtime, src }) {
  if (process.platform !== "win32") {
    throw new Error("Use the installed Windows application for sign-in.");
  }
  const env = environment(root, runtime);
  delete env.NO_COLOR;
  env.BRIDGE_LOGIN_NODE = nodeFile(runtime);
  const command =
    'start "Bridge - OpenAI sign-in" /wait "%BRIDGE_LOGIN_NODE%" openclaw.mjs --profile bridge models auth login --agent main --provider openai --method oauth --set-default';
  return new Promise((resolve, reject) => {
    const proc = spawn(
      path.join(env.SystemRoot, "System32", "cmd.exe"),
      ["/d", "/c", command],
      {
        cwd: src,
        env,
        windowsVerbatimArguments: true,
        windowsHide: true,
        stdio: "ignore",
      },
    );
    proc.once("error", () =>
      reject(new Error("Could not open the OpenClaw sign-in window.")),
    );
    proc.once("exit", (code) => resolve(code === 0));
  });
}
function signedIn(status) {
  return (
    status?.providers?.some(
      (p) =>
        p.provider === "openai" &&
        p.profiles?.some(
          (a) =>
            a.type === "oauth" &&
            !a.reconnectRequired &&
            ["ok", "expiring"].includes(a.status) &&
            !(a.disabledUntil > Date.now()),
        ),
    ) === true
  );
}
async function objectiveAccount(gateway, root, signal) {
  const file = path.join(root, "profile", "openclaw.json");
  const cfg = JSON.parse(await fs.promises.readFile(file, "utf8"));
  const defaults = cfg.agents?.defaults?.model;
  const selected =
    cfg.agents?.list?.find((entry) => entry.id === "main")?.model ?? defaults;
  const primary = typeof selected === "string" ? selected : selected?.primary;
  if (
    !primary?.startsWith("openai/") ||
    selected?.fallbacks?.length ||
    defaults?.fallbacks?.length ||
    Object.keys(cfg.models?.providers ?? {}).length
  ) {
    return false;
  }
  const status = await gateway.request(
    "models.authStatus",
    {
      agentId: "main",
      refresh: false,
      refreshUsage: false,
    },
    { signal, timeoutMs: 15000 },
  );
  return (
    signedIn(status) &&
    status.providers.every(
      (provider) =>
        provider.provider !== "openai" ||
        provider.profiles.every((a) => a.type === "oauth"),
    )
  );
}
async function checkAccount(gateway) {
  for (const refresh of [false, true]) {
    const result = await gateway.request("models.authStatus", {
      agentId: "main",
      refresh,
      refreshUsage: false,
    });
    if (!result?.unavailable && Array.isArray(result?.providers)) {
      return signedIn(result);
    }
  }
  throw new Error(
    "Bridge connected, but OpenClaw could not check the saved sign-in. Retry setup.",
  );
}
module.exports = {
  startEngine,
  profile,
  environment,
  signedIn,
  objectiveAccount,
  accountLogin,
  checkAccount,
};
