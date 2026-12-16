"use strict";

let busy = false;
let requestOwner = null;

function allowWindowCapture(contents, permission) {
  if (
    !contents ||
    permission !== "display-capture" ||
    contents !== requestOwner
  ) {
    return false;
  }
  requestOwner = null;
  return true;
}

function cleanTitle(name) {
  return name
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function choose(Menu, win, sources) {
  return new Promise((resolve) => {
    const items = sources.map((source, index) => ({
      label: index + 1 + ". " + cleanTitle(source.name).replaceAll("&", "&&"),
      click: () => resolve(source),
    }));
    const menu = Menu.buildFromTemplate([
      { label: "Capture two frames from one window", enabled: false },
      { type: "separator" },
      ...items,
      { type: "separator" },
      { label: "Cancel", click: () => resolve(null) },
    ]);
    menu.popup({
      window: win,
      callback: () => {
        setImmediate(resolve, null);
      },
    });
  });
}

async function readFrames() {
  let stream;
  let stopped = false;
  const video = document.createElement("video");
  const stop = () => {
    stopped = true;
    stream?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
  };
  const deadline = setTimeout(stop, 6000);
  document.addEventListener("visibilitychange", stop, { once: true });
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
    });
    if (stopped || document.hidden) {
      return [];
    }
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height || stopped) {
      return [];
    }
    const factor = Math.min(1, 1920 / width, 1080 / height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(width * factor));
    canvas.height = Math.max(1, Math.floor(height * factor));
    const context = canvas.getContext("2d", { alpha: false });
    const snapshot = () => {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    };
    const frames = [snapshot()];
    await new Promise((resolve) => {
      setTimeout(resolve, 420);
    });
    if (stopped || document.hidden) {
      return [];
    }
    if (
      video.videoWidth === width &&
      video.videoHeight === height &&
      video.readyState >= 2
    ) {
      frames.push(snapshot());
    }
    return frames;
  } finally {
    stop();
    clearTimeout(deadline);
    document.removeEventListener("visibilitychange", stop);
  }
}

async function selectedFrames(win, source) {
  const contents = win.webContents;
  const session = contents.session;
  let used = false;
  session.setDisplayMediaRequestHandler((request, respond) => {
    if (
      used ||
      !request.userGesture ||
      !request.videoRequested ||
      request.audioRequested ||
      win.isDestroyed() ||
      !win.isVisible() ||
      request.frame !== contents.mainFrame
    ) {
      respond(null);
      return;
    }
    used = true;
    respond({ video: source });
  });
  let timer;
  try {
    requestOwner = contents;
    const frames = await Promise.race([
      contents.executeJavaScriptInIsolatedWorld(
        1058,
        [{ code: "(" + readFrames.toString() + ")()" }],
        true,
      ),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 8000, []);
      }),
    ]);
    return used ? frames : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    requestOwner = null;
    session.setDisplayMediaRequestHandler(null);
  }
}

async function captureWindow(win, electron = require("electron")) {
  if (busy || win.isDestroyed() || !win.isVisible()) {
    return null;
  }
  busy = true;
  try {
    const { Menu, desktopCapturer, nativeImage } = electron;
    const own = win.getMediaSourceId().split(":")[1];
    const list = async () => {
      try {
        const sources = await desktopCapturer.getSources({
          types: ["window"],
          thumbnailSize: { width: 0, height: 0 },
          fetchWindowIcons: false,
        });
        return sources.filter(
          ({ name, id }) =>
            /^window:-?\d+:0$/.test(id) &&
            id.split(":")[1] !== own &&
            cleanTitle(name),
        );
      } catch {
        throw new Error(
          "Window list unavailable. Check capture permissions or import a screenshot.",
        );
      }
    };
    const sources = await list();
    if (win.isDestroyed() || !win.isVisible()) {
      return null;
    }
    if (!sources.length) {
      throw new Error("Open the window you want to capture, then try again.");
    }
    const source = await choose(Menu, win, sources);
    if (!source || win.isDestroyed() || !win.isVisible()) {
      return null;
    }
    const validate = async () => {
      const current = (await list()).find(({ id }) => id === source.id);
      if (!current || current.name !== source.name) {
        throw new Error(
          "The selected window closed or changed. Choose it again.",
        );
      }
      return !win.isDestroyed() && win.isVisible();
    };
    if (!(await validate())) {
      return null;
    }
    const frames = await selectedFrames(win, source);
    if (win.isDestroyed() || !win.isVisible() || !(await validate())) {
      return null;
    }
    const images = frames.map((frame) => nativeImage.createFromDataURL(frame));
    if (!images.length || images.some((image) => image.isEmpty())) {
      throw new Error(
        "Could not capture that window. Restore it or import a screenshot.",
      );
    }
    return { title: cleanTitle(source.name), images };
  } finally {
    busy = false;
  }
}

module.exports = { captureWindow, allowWindowCapture };
