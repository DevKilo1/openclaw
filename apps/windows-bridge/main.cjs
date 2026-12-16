const { app, BrowserWindow, ipcMain, session } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createGateway } = require("./gateway.cjs");
const { buildRequest, allowedSession } = require("./requests.cjs");

const entry = path.join(__dirname, "index.html");
const localUrl = pathToFileURL(entry).href;
let win;
let gateway;
let generation = 0;
app.setName("Bridge");
app.setAppUserModelId("OpenClaw.Bridge.Desktop");

function send(type, ...values) {
  if (win && !win.isDestroyed() && win.webContents.getURL() === localUrl) {
    win.webContents.send(type, ...values);
  }
}

function disconnect() {
  generation++;
  gateway?.close();
  gateway = undefined;
  send("state", "disconnected");
}

async function connect(token, port) {
  if (
    typeof token !== "string" ||
    token.length > 8192 ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error("Check the gateway port and token.");
  }
  disconnect();
  const active = generation;
  gateway = createGateway({
    userData: app.getPath("userData"),
    onStatus: (state) => {
      if (generation === active) send("state", state);
    },
    onEvent: (name, payload) => {
      if (generation !== active || !allowedSession(payload?.sessionKey)) return;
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
      if (name === "progressCard.changed" || name === "chat") {
        send("event", name, payload);
      }
    },
  });
  const hello = await gateway.connect(token, port);
  if (active !== generation) throw new Error("Connection changed.");
  const methods = hello?.features?.methods;
  return {
    progress: !Array.isArray(methods) || methods.includes("progressCard.get"),
  };
}

function handle(name, action) {
  ipcMain.handle(name, async (event, ...args) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== localUrl
    )
      throw new Error("Unknown window.");
    return action(...args);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler(
      (_contents, _permission, callback) => callback(false),
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    win = new BrowserWindow({
      width: 1250,
      height: 815,
      minWidth: 800,
      minHeight: 540,
      icon: path.join(__dirname, "bridge.png"),
      backgroundColor: "#171819",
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
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("render-process-gone", disconnect);
    win.webContents.on("did-start-loading", disconnect);
    handle("connect", connect);
    handle("disconnect", disconnect);
    handle("request", async (...args) => {
      if (!gateway) throw new Error("Connect to OpenClaw first.");
      const [method, params] = buildRequest(...args);
      return gateway.request(method, params);
    });
    win.once("ready-to-show", () => win.show());
    win.loadFile(entry);
  });
  app.on("window-all-closed", () => {
    disconnect();
    app.quit();
  });
}
