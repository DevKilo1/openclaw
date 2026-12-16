"use strict";

const assert = require("node:assert/strict");
const { captureWindow, allowWindowCapture } = require("./capture.cjs");

const sample = { name: "Test & check", id: "window:716:0" };
const own = { name: "Bridge", id: "window:21:0" };
const desktop = { name: "Everything", id: "screen:10:0" };
const duplicate = { name: sample.name, id: "window:757:0" };

function chooseSample(items) {
  assert.deepEqual(
    items.slice(2, -2).map((x) => x.label),
    ["1. Test && check"],
  );
  items[2].click();
}

function setup(list, choose = chooseSample) {
  return {
    desktopCapturer: {
      getSources: async (options) => {
        assert.deepEqual(options.types, ["window"]);
        assert.deepEqual(options.thumbnailSize, { width: 0, height: 0 });
        return list();
      },
    },
    Menu: {
      buildFromTemplate: (items) => ({
        popup: ({ callback }) => {
          choose(items);
          callback();
        },
      }),
    },
    nativeImage: { createFromDataURL: (url) => ({ isEmpty: () => !url }) },
  };
}

function parent() {
  let handler;
  const webContents = {
    mainFrame: {},
    session: {
      setDisplayMediaRequestHandler: (fn) => {
        handler = fn;
      },
    },
    executeJavaScriptInIsolatedWorld: async () => {
      assert.equal(allowWindowCapture({}, "display-capture"), false);
      assert.equal(allowWindowCapture(webContents, "media"), false);
      assert.equal(allowWindowCapture(webContents, "display-capture"), true);
      assert.equal(allowWindowCapture(webContents, "display-capture"), false);
      const request = {
        frame: webContents.mainFrame,
        userGesture: true,
        videoRequested: true,
        audioRequested: false,
      };
      const reject = (result) => assert.equal(result, null);
      handler({ ...request, frame: {} }, reject);
      handler({ ...request, userGesture: false }, reject);
      handler({ ...request, audioRequested: true }, reject);
      handler(request, (result) => assert.equal(result.video.id, sample.id));
      handler(request, reject);
      return ["A", "B"];
    },
  };
  return {
    webContents,
    isVisible: () => true,
    isDestroyed: () => false,
    getMediaSourceId: () => "window:21:1",
    get handler() {
      return handler;
    },
  };
}

async function testRenderer() {
  const { app, BrowserWindow, nativeImage } = require("electron");
  await app.whenReady();
  const win = new BrowserWindow({
    show: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  const fixture = new BrowserWindow({ show: true, width: 810, height: 620 });
  await fixture.loadURL(
    "data:text/html,<body style='background:orange'>Synthetic test</body>",
  );
  const session = win.webContents.session;
  session.setPermissionCheckHandler(() => false);
  await win.loadFile("index.html");
  win.focus();
  const real = session.setDisplayMediaRequestHandler.bind(session);
  session.setDisplayMediaRequestHandler = (handler) =>
    real(
      handler
        ? (request, cb) =>
            handler(request, (result) => {
              if (!result) {
                cb(null);
                return;
              }
              assert.equal(result.video.id, sample.id);
              cb({ video: fixture.webContents.mainFrame });
            })
        : null,
    );
  session.setPermissionRequestHandler((wc, p, cb) =>
    cb(allowWindowCapture(wc, p)),
  );
  const out = await captureWindow(win, {
    ...setup(() => [sample]),
    nativeImage,
  });
  assert.equal(out.images.length, 2);
  for (const image of out.images) {
    const [blue, green, red] = image.toBitmap();
    assert.ok(blue < 25 && green > 130 && green < 190 && red > 230);
  }
  console.log(
    "Captured two frames from the synthetic window under Bridge's content policy.",
  );
}

if (process.type === "browser") {
  const { app } = require("electron");
  setTimeout(() => app.exit(3), 13000);
  testRenderer().then(
    () => app.exit(0),
    (err) => {
      console.error(err);
      app.exit(1);
    },
  );
} else {
  const test = require("node:test");
  test("only one user-selected window is admitted for one video-only request", async () => {
    const win = parent();
    let calls = 0;
    const output = await captureWindow(
      win,
      setup(() =>
        ++calls === 1
          ? [
              own,
              desktop,
              sample,
              { name: "Other app frame", id: "window:99:1" },
            ]
          : [duplicate, sample],
      ),
    );
    assert.equal(output.title, sample.name);
    assert.equal(output.images.length, 2);
    assert.equal(calls, 3);
    assert.equal(win.handler, null);
    assert.equal(allowWindowCapture(win.webContents, "display-capture"), false);
  });
  test("closing or canceling the menu never requests a stream", async () => {
    const win = parent();
    for (const choice of [() => {}, (items) => items.at(-1).click()]) {
      assert.equal(
        await captureWindow(
          win,
          setup(() => [sample], choice),
        ),
        null,
      );
      assert.equal(win.handler, undefined);
    }
  });
  test("no target leaves the capture permission closed", async () => {
    const win = parent();
    await assert.rejects(
      captureWindow(
        win,
        setup(() => [own, desktop]),
      ),
      /Open the window/,
    );
    assert.equal(win.handler, undefined);
  });
  test("changed title or reused name invalidates the selection before or after recording", async () => {
    for (const stale of [duplicate, { ...sample, name: "Another window" }]) {
      for (const at of [2, 3]) {
        const win = parent();
        let calls = 0;
        await assert.rejects(
          captureWindow(
            win,
            setup(() => [++calls === at ? stale : sample]),
          ),
          /closed or changed/,
        );
        assert.equal(win.handler, at === 2 ? undefined : null);
      }
    }
  });
  test("failure revokes the capture permission and suppresses raw errors", async () => {
    const win = parent();
    win.webContents.executeJavaScriptInIsolatedWorld = async () => {
      throw new Error("private title");
    };
    await assert.rejects(
      captureWindow(
        win,
        setup(() => [sample]),
      ),
      /Could not capture/,
    );
    assert.equal(win.handler, null);
    assert.equal(allowWindowCapture(win.webContents, "display-capture"), false);
  });
}
