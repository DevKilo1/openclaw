"use strict";

const grantMs = 10000;

function createMicGate({ getWindow, entryUrl }) {
  let pending;

  function reset() {
    if (!pending) {
      return;
    }
    const { timer, win, web } = pending;
    pending = undefined;
    clearTimeout(timer);
    win.off("hide", reset);
    win.off("blur", reset);
    win.off("closed", reset);
    web.off("did-start-navigation", reset);
    web.off("render-process-gone", reset);
    web.off("destroyed", reset);
  }

  function ready(win, web) {
    return Boolean(
      win &&
      !win.isDestroyed() &&
      win.isVisible() &&
      win.isFocused() &&
      web &&
      win.webContents === web &&
      !web.isDestroyed() &&
      entryUrl.startsWith("file:///") &&
      web.getURL() === entryUrl &&
      web.mainFrame?.url === entryUrl,
    );
  }

  function arm() {
    reset();
    const win = getWindow();
    const web = win && !win.isDestroyed() ? win.webContents : null;
    if (!ready(win, web)) {
      return false;
    }
    pending = {
      win,
      web,
      frame: web.mainFrame,
      until: performance.now() + grantMs,
      timer: setTimeout(reset, grantMs).unref(),
    };
    win.once("hide", reset);
    win.once("blur", reset);
    win.once("closed", reset);
    web.once("did-start-navigation", reset);
    web.once("render-process-gone", reset);
    web.once("destroyed", reset);
    return true;
  }

  function matches(web, details) {
    return Boolean(
      pending &&
      pending.web === web &&
      pending.win === getWindow() &&
      performance.now() < pending.until &&
      ready(pending.win, web) &&
      pending.frame === web.mainFrame &&
      details?.isMainFrame === true &&
      details.requestingUrl === entryUrl &&
      details.securityOrigin === "file:///",
    );
  }

  function request(web, permission, details) {
    if (permission !== "media" || !pending || pending.web !== web) {
      return false;
    }
    const granted =
      matches(web, details) &&
      Array.isArray(details.mediaTypes) &&
      details.mediaTypes.length === 1 &&
      details.mediaTypes[0] === "audio";
    reset();
    return granted;
  }

  function check(web, permission, origin, details) {
    return (
      permission === "media" &&
      origin === "file:///" &&
      matches(web, details) &&
      details.mediaType === "audio"
    );
  }

  return { arm, request, check, reset };
}

module.exports = { createMicGate };
