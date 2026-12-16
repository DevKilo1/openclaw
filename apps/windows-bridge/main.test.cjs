"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: turn } = require("node:timers/promises");
const { randomUUID } = require("node:crypto");
const { runInNewContext } = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const noop = () => {};
const commit = "b".repeat(40);

async function desktop(t, state = {}) {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-desktop-"));
  t.after(() =>
    fs.rmSync(local, { recursive: true, force: true, maxRetries: 3 }),
  );
  const root = path.join(local, "Bridge-harness");
  if (!state.fresh) {
    fs.mkdirSync(path.join(root, "profile"), { recursive: true });
  }
  const install = path.join(local, "Programs", "OpenClaw Bridge");
  const resourcesPath = path.join(install, "resources");
  const script = path.join(resourcesPath, "memory", "desktop-update.cjs");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "desktop-update.cjs"), script);
  fs.writeFileSync(
    path.join(resourcesPath, "bridge-release.json"),
    JSON.stringify({ commit: "a".repeat(40) }),
  );
  const events = [];
  const handlers = new Map();
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    getURL: () => sender.mainFrame.url,
    setWindowOpenHandler: noop,
    send: (topic) => events.push(topic),
  });
  const invoke = (name, ...args) =>
    handlers.get(name)({ sender, senderFrame: sender.mainFrame }, ...args);
  const gateway = {
    connect: async () => ({}),
    request: async (op, params) =>
      op === "chat.send" ? { runId: params.idempotencyKey } : {},
    close: () => events.push("disconnect"),
  };
  const electron = {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      requestSingleInstanceLock: () => true,
      getPath: () => path.join(local, "user"),
      setName: noop,
      setAppUserModelId: noop,
      whenReady: async () => {},
      quit: () => events.push("quit"),
    }),
    dialog: {
      showMessageBoxSync: () =>
        state.fresh ? 2 : assert.fail("unexpected relocation"),
      showMessageBox: async (_win, options) => {
        state.confirm = options;
        state.onConfirm?.();
        return { response: state.allow ? 1 : 0 };
      },
      showOpenDialog: async () => ({
        canceled: !state.folder,
        filePaths: [state.folder],
      }),
      showErrorBox: (_title, message) => assert.fail(message),
    },
    BrowserWindow: class extends EventEmitter {
      webContents = sender;
      removeMenu() {}
      isDestroyed() {
        return false;
      }
      async loadFile(file) {
        sender.mainFrame.url = require("node:url").pathToFileURL(file).href;
      }
    },
    Menu: { buildFromTemplate: noop },
    Tray: class extends EventEmitter {
      setToolTip() {}
      setContextMenu() {}
      destroy() {}
    },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    session: {
      defaultSession: {
        setPermissionRequestHandler: noop,
        setPermissionCheckHandler: noop,
      },
    },
    powerMonitor: new EventEmitter(),
  };
  const modules = {
    electron,
    "./memory.cjs": {
      memoryService: (options) => {
        assert.equal(options.root, root);
        assert.equal(
          JSON.parse(
            fs.readFileSync(
              path.join(local, "Bridge-settings", "bridge-data-root.json"),
              "utf8",
            ),
          ).root,
          root,
        );
        events.push("memory");
        return {
          dispatch: async () => {},
          attach: async (params) => params,
          close: async () => events.push("close memory"),
        };
      },
    },
    "./prepare.cjs": { prepare: async () => path.join(root, "src") },
    "./engine.cjs": {
      startEngine: async () => ({
        isAlive: () => true,
        stop: async () => events.push("stop"),
      }),
      checkAccount: async () => !state.signedOut,
    },
    "./gateway.cjs": {
      createGateway: ({ onEvent }) => {
        state.event = onEvent;
        return gateway;
      },
    },
    "./objectives.cjs": {
      createObjectives: (options) => {
        state.options = options;
        return {
          dispatch: async (op) =>
            op === "pick" ? options.pick() : options.emit(),
          wake: () => events.push("wake"),
          busy: () => state.busy,
          close: async () => events.push("close jobs"),
        };
      },
    },
    "./desktop-update.cjs": {
      checkUpdate: async () => {
        events.push("check");
        return { version: "0.7.0", commit, available: !state.latest };
      },
    },
    "node:child_process": {
      spawn: (file, args, options) => {
        state.child = { file, args: Array.from(args), options };
        const child = Object.assign(new EventEmitter(), { unref: noop });
        queueMicrotask(() =>
          state.failLaunch
            ? child.emit("error", new Error("launch failed"))
            : child.emit("spawn"),
        );
        return child;
      },
    },
  };
  runInNewContext(fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8"), {
    __dirname,
    AbortController,
    Buffer,
    setTimeout,
    clearTimeout,
    process: {
      env: { LOCALAPPDATA: local },
      pid: 456,
      execPath: path.join(install, "Bridge.exe"),
      resourcesPath,
      platform: "win32",
    },
    require: (name) => modules[name] ?? require(name),
  });
  await turn();
  return { root, install, script, state, gateway, handlers, events, invoke };
}

test("cancelling storage selection does not start memory, the controller or setup", async (t) => {
  const { root, events, handlers } = await desktop(t, { fresh: true });
  assert.deepEqual(events, ["quit"]);
  assert.equal(handlers.size, 0);
  assert.equal(fs.existsSync(root), false);
});

test("only main-frame IPC can select folders, and only a signed-in gateway becomes available", async (t) => {
  const { state, handlers, events, invoke, root } = await desktop(t, {
    signedOut: true,
  });
  assert.equal(state.options.getGateway(), null);
  assert.equal(state.options.getSrc(), path.join(root, "src"));
  await assert.rejects(
    handlers.get("objectives")({}, "pick"),
    /Unknown window/,
  );
  assert.equal(await invoke("objectives", "pick"), null);
  state.folder = path.join(root, "workspace");
  assert.equal(await invoke("objectives", "pick"), state.folder);
  await invoke("objectives", "refresh");
  assert.equal(events.at(-1), "objectives-event");
  assert.ok(events.includes("wake"));
});

test("update waits for chat and objectives, confirms a fixed version and closes jobs before memory", async (t) => {
  const { state, gateway, invoke, events, script, install } = await desktop(t);
  assert.equal(state.options.getGateway(), gateway);
  assert.ok(!events.includes("check"));
  const sessionKey = "agent:main:bridge-" + randomUUID();
  const runId = randomUUID();
  await invoke("request", "send", sessionKey, "test", runId);
  await assert.rejects(invoke("desktop-update"), /finish active work/);
  state.event("chat", { sessionKey, runId, state: "final" });
  state.busy = true;
  await assert.rejects(invoke("desktop-update"), /finish active work/);
  state.busy = false;
  state.latest = true;
  assert.match(await invoke("desktop-update"), /up to date/);
  assert.equal(state.confirm, undefined);
  state.latest = false;
  assert.match(await invoke("desktop-update"), /No changes/);
  assert.match(state.confirm.message, /0\.7\.0/);
  assert.ok(state.confirm.detail.includes(commit));
  assert.equal(state.confirm.defaultId, state.confirm.cancelId);
  assert.equal(state.child, undefined);
  state.allow = true;
  state.onConfirm = () => {
    state.busy = true;
  };
  await assert.rejects(invoke("desktop-update"), /finish active work/);
  state.onConfirm = null;
  state.busy = false;
  assert.equal(state.child, undefined);
  state.failLaunch = true;
  await assert.rejects(invoke("desktop-update"), /launch failed/);
  assert.ok(!events.includes("quit"));
  state.failLaunch = false;
  await invoke("desktop-update", "c".repeat(40));
  assert.equal(state.child.file, path.join(install, "runtime", "node.exe"));
  assert.deepEqual(state.child.args, [script, commit, "456"]);
  assert.ok(state.child.options.detached && state.child.options.windowsHide);
  assert.deepEqual(events.slice(-6), [
    "close jobs",
    "voice-event",
    "disconnect",
    "stop",
    "close memory",
    "quit",
  ]);
});

test("a changed updater cannot start on approval", async (t) => {
  const { state, invoke, script, events } = await desktop(t, { allow: true });
  fs.appendFileSync(script, "changed");
  await assert.rejects(invoke("desktop-update"), /verify the updater/);
  assert.equal(state.child, undefined);
  assert.ok(!events.includes("quit"));
});
