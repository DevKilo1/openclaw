"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { validPath } = require("./objective-files.cjs");

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return (
    !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep)
  );
}

function objectiveRoot({ root, install, profile, getSrc }) {
  const workspace = path.join(root, "workspace");
  function inspect(folder, previous) {
    const unavailable = new Error(
      "Choose the original local project folder or Bridge workspace. The folder may have changed or be protected.",
    );
    try {
      if (
        typeof folder !== "string" ||
        !path.isAbsolute(folder) ||
        /^[\\/]{2}/u.test(folder) ||
        folder !== path.resolve(folder) ||
        !validPath(path.basename(folder))
      ) {
        throw unavailable;
      }
      const stat = fs.lstatSync(folder, { bigint: true });
      if (
        !stat.isDirectory() ||
        !stat.ino ||
        path.relative(folder, fs.realpathSync.native(folder))
      ) {
        throw unavailable;
      }
      const protectedPaths = [
        install,
        profile && inside(profile, root) && inside(workspace, folder)
          ? null
          : profile,
        getSrc(),
        process.env.LOCALAPPDATA &&
          path.join(process.env.LOCALAPPDATA, "Bridge-settings"),
      ].filter(Boolean);
      if (
        inside(folder, os.homedir()) ||
        inside(folder, root) ||
        (inside(root, folder) && !inside(workspace, folder)) ||
        protectedPaths.some((dir) => inside(dir, folder) || inside(folder, dir))
      ) {
        throw unavailable;
      }
      const identity = [stat.dev, stat.ino, stat.birthtimeNs].join("/");
      if (previous !== undefined && identity !== previous) {
        throw unavailable;
      }
      return identity;
    } catch {
      throw unavailable;
    }
  }
  return { workspace, inspect };
}
module.exports = { objectiveRoot };
