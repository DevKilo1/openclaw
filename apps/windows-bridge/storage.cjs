"use strict";

const fs = require("node:fs");
const path = require("node:path");

const baseName = "Bridge-harness";
const requiredGiB = { fetch: 12, install: 9, build: 4 };

function checkSpace(folder, stage) {
  const need = requiredGiB[stage];
  if (!need) {
    return;
  }
  let free;
  try {
    const { bavail, bsize } = fs.statfsSync(folder, { bigint: true });
    free = Number(bavail * bsize) / 1024 ** 3;
  } catch {
    throw new Error(
      "Bridge could not check available space. Reconnect the drive and check permissions for " +
        folder,
    );
  }
  if (!Number.isFinite(free) || free < need) {
    throw new Error(
      "Bridge needs " +
        need +
        " GiB free for this setup step. " +
        (Number.isFinite(free)
          ? Math.floor(free * 10) / 10 + " GiB available at "
          : "Check free space at ") +
        folder +
        ". Free space on that drive and retry.",
    );
  }
}

function validateRoot(root) {
  if (
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    path.normalize(root) !== root ||
    path.basename(root) !== baseName ||
    root.includes("\0") ||
    (process.platform === "win32" &&
      (!/^[a-z]:\\/i.test(root) || /[:*?"<>|]/.test(root.slice(2))))
  ) {
    throw new Error(
      "Invalid Bridge data location. Choose a local parent folder for Bridge-harness.",
    );
  }
}

function directory(root) {
  const stat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) {
    throw new Error("Bridge needs a regular data directory. Check " + root);
  }
  return Boolean(stat);
}

function chooseStorage({ install, defaultRoot, dialog }) {
  validateRoot(defaultRoot);
  const file = path.join(install, "bridge-data-root.json");
  const record = fs.lstatSync(file, { throwIfNoEntry: false });
  if (record) {
    let saved;
    try {
      if (!record.isFile() || record.size > 65536) {
        throw new Error();
      }
      saved = JSON.parse(fs.readFileSync(file, "utf8")).root;
      validateRoot(saved);
    } catch {
      throw new Error(
        "Bridge cannot read the saved data location. Check " +
          file +
          " before trying again.",
      );
    }
    if (!directory(saved)) {
      throw new Error(
        "Bridge cannot find its saved data at " +
          saved +
          ". Reconnect the original drive or restore that folder, then relaunch Bridge.",
      );
    }
    return saved;
  }

  let root = defaultRoot;
  if (!directory(defaultRoot) || !fs.readdirSync(defaultRoot).length) {
    const answer = dialog.showMessageBoxSync({
      type: "question",
      title: "OpenClaw Bridge",
      message: "Where should Bridge keep its data?",
      detail:
        "Allow 12 GiB free for the initial checkout, packages and build. Bridge keeps the engine, workspace, profile and memories together.\n\nDefault folder\n" +
        defaultRoot,
      buttons: [
        "Use default folder",
        "Choose another drive or folder",
        "Cancel",
      ],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (answer === 1) {
      const [parent] =
        dialog.showOpenDialogSync({
          title: "Choose a parent folder for Bridge-harness",
          properties: ["openDirectory", "createDirectory"],
          buttonLabel: "Choose folder",
        }) ?? [];
      if (!parent) {
        return null;
      }
      if (
        !path.isAbsolute(parent) ||
        !directory(parent) ||
        parent
          .split(path.sep)
          .some((name) => name.toLowerCase() === baseName.toLowerCase())
      ) {
        throw new Error(
          "Choose an existing parent folder outside Bridge-harness.",
        );
      }
      root = path.join(parent, baseName);
      validateRoot(root);
    } else if (answer !== 0) {
      return null;
    }
    const exists = directory(root);
    if (exists && fs.readdirSync(root).length) {
      throw new Error(
        "The chosen folder already contains Bridge-harness data. Its files were left untouched. Select a different parent folder.",
      );
    }
    if (process.platform === "win32") {
      checkSpace(path.dirname(root), "fetch");
    }
    if (!exists) {
      fs.mkdirSync(root, { mode: 0o700 });
    }
  }
  fs.writeFileSync(file, JSON.stringify({ root }), {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  return root;
}

module.exports = { chooseStorage, checkSpace };
