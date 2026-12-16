"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createMicGate } = require("./voice-permission.cjs");

const entry = path.join(__dirname, "index.html");
const entryUrl = pathToFileURL(entry).href;
const frame = {
  requestingUrl: entryUrl,
  securityOrigin: "file:///",
  isMainFrame: true,
};
const audio = { ...frame, mediaTypes: ["audio"] };
const preflight = { ...frame, mediaType: "audio" };

function fixture() {
  const web = Object.assign(new EventEmitter(), {
    mainFrame: { url: entryUrl },
    getURL: () => entryUrl,
    isDestroyed: () => false,
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: web,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true,
  });
  const gate = createMicGate({ getWindow: () => win, entryUrl });
  return { web, win, gate };
}

async function verifyRenderer({ app, BrowserWindow }) {
  await app.whenReady();
  const win = new BrowserWindow({
    show: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  const gate = createMicGate({ getWindow: () => win, entryUrl });
  const web = win.webContents;
  const approvals = [];
  web.session.setPermissionRequestHandler((wc, perm, respond, details) => {
    const allow = gate.request(wc, perm, details);
    if (allow) {
      approvals.push(details.mediaTypes);
    }
    respond(allow);
  });
  web.session.setPermissionCheckHandler(gate.check);
  await win.loadFile(entry);
  win.focus();
  const capture = (video) =>
    web.executeJavaScript(
      `(async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({audio:true, video:${video}});
          const tracks = stream.getTracks();
          tracks.forEach(t=>t.stop());
          return tracks.map(t=>t.kind);
        } catch (err) {
          return err.name;
        }
      })()`,
      true,
    );
  assert.equal(await capture(false), "NotAllowedError");
  assert.equal(gate.arm(), true);
  assert.equal(await capture(true), "NotAllowedError");
  assert.equal(await capture(false), "NotAllowedError");
  assert.equal(gate.arm(), true);
  assert.deepEqual(await capture(false), ["audio"]);
  assert.equal(await capture(false), "NotAllowedError");
  assert.deepEqual(approvals, [["audio"]]);
}

if (process.type === "browser") {
  const electron = require("electron");
  electron.app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  setTimeout(() => electron.app.exit(3), 15000);
  verifyRenderer(electron).then(
    () => {
      console.log("Only one armed synthetic microphone stream was admitted.");
      electron.app.exit(0);
    },
    (error) => {
      console.error(error);
      electron.app.exit(1);
    },
  );
} else {
  const test = require("node:test");

  test("a microphone request requires an active one-shot grant", () => {
    const { gate, web, win } = fixture();
    assert.equal(gate.request(web, "media", audio), false);
    assert.equal(gate.check(web, "media", "file:///", preflight), false);
    assert.equal(gate.arm(), true);
    assert.equal(gate.check(web, "media", "file:///", preflight), true);
    assert.equal(gate.request(web, "media", audio), true);
    assert.equal(gate.check(web, "media", "file:///", preflight), false);
    assert.equal(gate.request(web, "media", audio), false);
    assert.deepEqual(web.eventNames(), []);
    assert.deepEqual(win.eventNames(), []);
  });

  test("camera, mixed capture, malformed, foreign and subframe requests are denied", () => {
    const { gate, web } = fixture();
    gate.arm();
    assert.equal(gate.request({}, "media", audio), false);
    assert.equal(gate.request(null, "media", audio), false);
    assert.equal(gate.request(web, "display-capture", audio), false);
    assert.equal(
      gate.check(web, "media", "https://example.invalid", preflight),
      false,
    );
    assert.equal(
      gate.check(web, "media", "file:///", { ...frame, mediaType: "video" }),
      false,
    );
    assert.equal(gate.check(web, "media", "file:///", frame), false);
    assert.equal(
      gate.check(web, "speaker-selection", "file:///", preflight),
      false,
    );
    for (const details of [
      null,
      {},
      frame,
      { ...frame, mediaTypes: ["video"] },
      { ...frame, mediaTypes: ["audio", "video"] },
      { ...frame, mediaTypes: [] },
      { ...audio, securityOrigin: "https://example.invalid" },
      { ...audio, requestingUrl: entryUrl + "#another-page" },
      { ...audio, isMainFrame: false },
    ]) {
      gate.arm();
      assert.equal(gate.request(web, "media", details), false);
      assert.equal(gate.request(web, "media", audio), false);
    }
  });

  test("pending microphone access ends on dismissal, window loss or replacement", () => {
    for (const cancel of [
      ({ gate }) => gate.reset(),
      ({ web }) => web.emit("did-start-navigation"),
      ({ web }) => web.emit("render-process-gone"),
      ({ web }) => web.emit("destroyed"),
      ({ win }) => win.emit("blur"),
      ({ win }) => win.emit("hide"),
      ({ win }) => win.emit("closed"),
      ({ web }) => {
        web.mainFrame = { url: entryUrl };
      },
      ({ web }) => {
        web.getURL = () => "https://example.invalid";
      },
      ({ win }) => {
        win.isVisible = () => false;
      },
      ({ win }) => {
        win.isDestroyed = () => true;
      },
    ]) {
      const state = fixture();
      const { gate, web } = state;
      assert.equal(gate.arm(), true);
      cancel(state);
      assert.equal(gate.request(web, "media", audio), false);
    }
    const { win, gate } = fixture();
    win.isFocused = () => false;
    assert.equal(gate.arm(), false);
  });

  test("unspent grants expire and do not leave listeners", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { gate, web, win } = fixture();
    gate.arm();
    gate.arm();
    assert.equal(web.listenerCount("destroyed"), 1);
    t.mock.timers.tick(10001);
    assert.deepEqual(win.eventNames(), []);
    assert.deepEqual(web.eventNames(), []);
    assert.equal(gate.request(web, "media", audio), false);
  });
}
