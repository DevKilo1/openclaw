"use strict";
const {
  app,
  BrowserWindow,
  nativeImage,
  ipcMain,
  session,
  Menu,
  powerMonitor,
  Tray,
  dialog,
  shell,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createGateway } = require("./gateway.cjs");
const { buildRequest, allowedSession } = require("./requests.cjs");
const { startEngine, accountLogin, checkAccount } = require("./engine.cjs");
const { prepare } = require("./prepare.cjs");

const { memoryService } = require("./memory.cjs");
const { captureWindow, allowWindowCapture } = require("./capture.cjs");
const { createMicGate } = require("./voice-permission.cjs");
const { createVoiceRelay, VOICES } = require("./voice-relay.cjs");
let gatewayPolicy;
const entry = path.join(__dirname, "index.html");
const localUrl = pathToFileURL(entry).href;
const packaged = app.isPackaged;
const root = packaged
  ? path.join(process.env.LOCALAPPDATA, "Bridge-harness")
  : path.join(app.getPath("userData"), "development");
const runtime = packaged
  ? path.join(path.dirname(process.execPath), "runtime")
  : path.dirname(
      process.env.BRIDGE_DEV_NODE ||
        process.env.npm_node_execpath ||
        process.execPath,
    );
const icon = path.join(__dirname, "bridge.png");
let win,
  tray,
  gateway,
  engine,
  src,
  booting,
  retry,
  quitting = false,
  failures = 0;
const mic = createMicGate({ getWindow: () => win, entryUrl: localUrl });
let voiceGrant = false;
const voice = createVoiceRelay({
  getGateway: () => gateway,
  emit: (event) => send("voice-event", event),
});
function endVoice() {
  mic.reset();
  voiceGrant = false;
  send("voice-event", { type: "shutdown" });
  void voice.close();
}
let activity = { stage: 0, detail: "Checking the installed version" };
let generation = 0;
const lifecycle = new AbortController();
const memories = memoryService({
  root,
  nativeImage,
  files: packaged ? path.join(process.resourcesPath, "memory") : __dirname,
  capture: () => captureWindow(win),
  confirmDelete: async (title) =>
    (
      await dialog.showMessageBox(win, {
        type: "warning",
        message: "Forget this memory?",
        detail:
          "This removes “" +
          title +
          "” and its links from local memory. Sent messages and exported files remain.",
        buttons: ["Cancel", "Forget memory"],
        defaultId: 0,
        cancelId: 0,
      })
    ).response === 1,
  exportHealth: async (snapshot) => {
    const chosen = await dialog.showSaveDialog(win, {
      title: "Export memory diagnostics",
      defaultPath: "Bridge-health-" + Date.now() + ".json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (chosen.canceled || !chosen.filePath) {
      return false;
    }
    await fs.promises
      .writeFile(
        chosen.filePath,
        JSON.stringify(
          { version: require("./package.json").version, ...snapshot },
          null,
          2,
        ),
        { flag: "wx" },
      )
      .catch(() => {
        throw new Error("Choose a new writable filename.");
      });
    return true;
  },
  exportImage: async (bytes, ext) => {
    const chosen = await dialog.showSaveDialog(win, {
      title: "Save original screenshot",
      defaultPath: "Bridge-" + Date.now() + "." + ext,
      filters: [{ name: "Screenshot", extensions: [ext] }],
    });
    if (chosen.canceled || !chosen.filePath) {
      return false;
    }
    await fs.promises
      .writeFile(chosen.filePath, bytes, { flag: "wx" })
      .catch(() => {
        throw new Error("Choose a new, writable filename.");
      });
    return true;
  },
});
app.setName("OpenClaw Bridge");
app.setAppUserModelId("OpenClaw.Bridge.Desktop");

function send(type, ...values) {
  if (win && !win.isDestroyed() && win.webContents.getURL() === localUrl) {
    win.webContents.send(type, ...values);
  }
}
function report(stage, detail, extra = {}) {
  activity = { stage, detail, ...extra };
  send("progress", activity);
}
function closeConnection() {
  endVoice();
  generation++;
  gateway?.close();
  gateway = undefined;
}
function recover() {
  if (quitting || booting || retry) {
    return;
  }
  closeConnection();
  if (++failures > 3) {
    report(4, "Bridge lost its local connection. Check the engine and retry.", {
      error: true,
    });
    return;
  }
  report(4, "Connection interrupted. Reconnecting…");
  retry = setTimeout(() => {
    retry = null;
    boot();
  }, 1000 * failures);
}
async function connect() {
  closeConnection();
  const active = generation;
  gateway = createGateway({
    userData: app.getPath("userData"),
    onStatus: (state) => {
      if (generation === active && state === "disconnected") {
        recover();
      }
    },
    onEvent: (name, payload) => {
      if (generation !== active) {
        return;
      }
      if (name === "talk.event") {
        voice.event(payload);
        return;
      }
      if (!allowedSession(payload?.sessionKey)) {
        return;
      }
      if (
        name === "agent" &&
        payload.stream === "plan" &&
        payload.data?.phase === "update"
      ) {
        send("event", "plan", {
          sessionKey: payload.sessionKey,
          runId: payload.runId,
          steps: payload.data.steps,
          markdown: payload.data.explanation,
        });
      }
      if (name === "chat" || name === "progressCard.changed") {
        send("event", name, payload);
      }
    },
  });
  const hello = await gateway.connect(engine.token, engine.port);
  gatewayPolicy = hello.policy;
  const account = await checkAccount(gateway);
  if (active !== generation || !engine.isAlive()) {
    throw new Error("The local engine stopped. Retry startup.");
  }
  const methods = hello.features?.methods;
  return {
    progress: !Array.isArray(methods) || methods.includes("progressCard.get"),
    account,
  };
}
async function open(login) {
  const signal = lifecycle.signal;
  if (!src) {
    if (packaged) {
      const release = JSON.parse(
        fs.readFileSync(
          path.join(process.resourcesPath, "bridge-release.json"),
          "utf8",
        ),
      );
      src = await prepare({
        root,
        runtime,
        revision: release.commit,
        report,
        signal,
      });
    } else {
      src = path.resolve(__dirname, "../..");
    }
  }
  signal.throwIfAborted();
  let loginResult;
  if (login) {
    report(
      4,
      "Complete the OpenAI sign-in in the window that opens. You can close that window to cancel.",
      { authorizing: true },
    );
    closeConnection();
    await engine?.stop();
    engine = undefined;
    loginResult = await accountLogin({ root, runtime, src });
  }
  signal.throwIfAborted();
  if (!engine?.isAlive()) {
    report(3, "Starting the private local engine");
    engine = await startEngine({ root, runtime, src, signal, onExit: recover });
  }
  report(4, "Connecting to your Bridge profile");
  const status = await connect();
  failures = 0;
  const authNotice =
    login && !status.account
      ? loginResult
        ? "OpenClaw did not find a usable account after sign-in. Please try again."
        : "Sign-in was canceled or failed. Select Sign in with ChatGPT to retry."
      : "";
  report(
    5,
    status.account
      ? "Ready"
      : authNotice || "Sign in to start your first objective.",
    { ...status, authNotice },
  );
}
function boot(login = false) {
  if (booting || quitting) {
    return;
  }
  clearTimeout(retry);
  retry = null;
  booting = open(login)
    .catch((err) => {
      if (!quitting) {
        closeConnection();
        report(activity.stage, err.message || "Could not start OpenClaw.", {
          error: true,
        });
      }
    })
    .finally(() => {
      booting = null;
    });
}
function handle(name, action) {
  ipcMain.handle(name, async (event, ...args) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== localUrl
    ) {
      throw new Error("Unknown window.");
    }
    return action(...args);
  });
}
function show() {
  if (win?.isMinimized()) {
    win.restore();
  }
  win?.show();
  win?.focus();
}
async function quit() {
  if (quitting) {
    return;
  }
  if (activity.stage < 5 && !activity.error) {
    const r = await dialog.showMessageBox(win, {
      type: "question",
      message: "Stop setup and quit Bridge?",
      detail: "Setup will resume when you open the app again.",
      buttons: ["Keep running", "Quit"],
      cancelId: 0,
      defaultId: 0,
    });
    if (r.response !== 1) {
      return;
    }
  }
  quitting = true;
  clearTimeout(retry);
  lifecycle.abort();
  closeConnection();
  await engine?.stop();
  await memories.close().catch(() => {});
  tray?.destroy();
  app.quit();
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", show);
  app.on("before-quit", (e) => {
    if (!quitting) {
      e.preventDefault();
      void quit();
    }
  });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler(
      (web, perm, cb, details) => {
        if (mic.request(web, perm, details)) {
          voiceGrant = true;
          cb(true);
          return;
        }
        cb(allowWindowCapture(web, perm));
      },
    );
    session.defaultSession.setPermissionCheckHandler(
      (web, perm, origin, details) => mic.check(web, perm, origin, details),
    );
    win = new BrowserWindow({
      width: 1250,
      height: 815,
      minWidth: 800,
      minHeight: 540,
      icon,
      backgroundColor: "#191a1c",
      title: "Bridge",
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        preload: path.join(__dirname, "preload.cjs"),
      },
    });
    win.removeMenu();
    win.on("hide", endVoice);
    win.on("minimize", endVoice);
    powerMonitor.on("suspend", endVoice);
    powerMonitor.on("lock-screen", endVoice);
    win.webContents.on("did-start-navigation", endVoice);
    win.webContents.on("render-process-gone", endVoice);
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    if (process.platform === "win32") {
      tray = new Tray(icon);
      tray.setToolTip("OpenClaw Bridge");
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "Open Bridge", click: show },
          { type: "separator" },
          { label: "Quit Bridge", click: () => void quit() },
        ]),
      );
      tray.on("click", show);
      win.on("close", (event) => {
        if (!quitting) {
          event.preventDefault();
          win.hide();
        }
      });
    }
    void memories.dispatch("metrics").catch(() => {});
    handle("voice", async (op, args) => {
      if (op === "voices") {
        return [...VOICES];
      }
      if (op === "stop") {
        voiceGrant = false;
        mic.reset();
        return voice.request("stop", args);
      }
      if (
        !gateway ||
        activity.stage !== 5 ||
        activity.error ||
        !activity.account ||
        !win.isVisible() ||
        win.isMinimized()
      ) {
        throw new Error("Open Bridge and sign in to start live voice.");
      }
      if (op === "arm") {
        voiceGrant = false;
        return mic.arm();
      }
      if (op === "start") {
        if (!voiceGrant) {
          throw new Error(
            "Select Start voice to enable the microphone for this call.",
          );
        }
        voiceGrant = false;
      }
      return voice.request(op, args);
    });
    handle("memory", (action, arg) => memories.dispatch(action, arg));
    handle("snapshot", () => activity);
    handle("retry", () => {
      if (activity.error) {
        failures = 0;
        boot();
      }
    });
    handle("login", () => {
      if (activity.stage === 5 && !activity.account && !activity.error) {
        boot(true);
      }
    });
    handle("folder", async () => {
      if (!fs.existsSync(root)) {
        return false;
      }
      return (await shell.openPath(root)) === "";
    });
    handle("quit", () => {
      void quit();
    });
    handle("request", async (...args) => {
      if (!gateway || activity.stage !== 5 || activity.error) {
        throw new Error("The engine is starting.");
      }
      if (args[0] === "send" && !activity.account) {
        throw new Error("Sign in with ChatGPT first.");
      }
      const [method, params] = buildRequest(...args);
      const active = gateway;
      let request =
        method === "chat.send"
          ? await memories.attach(params, args[4], gatewayPolicy)
          : params;
      if (method === "chat.send" && args[5]) {
        const recalled = await memories.recall(params, args[5], gatewayPolicy);
        if (recalled !== params) {
          const combined = {
            ...request,
            message:
              recalled.message + request.message.slice(params.message.length),
          };
          if (
            combined.message.length <= 32000 &&
            Buffer.byteLength(JSON.stringify(combined)) + 512 <=
              (gatewayPolicy?.maxPayload ?? 25000000)
          ) {
            request = combined;
          }
        }
      }
      if (active !== gateway) {
        throw new Error(
          "Connection changed. Review the conversation before retrying.",
        );
      }
      return active.request(method, request);
    });
    win.once("ready-to-show", show);
    win.loadFile(entry).then(() => boot());
  });
  app.on("window-all-closed", () => {
    if (!tray) {
      void quit();
    }
  });
}
