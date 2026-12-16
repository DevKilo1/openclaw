"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { validateManifest } = require("../desktop-update.cjs");
const { version } = require("../package.json");
const root = path.resolve(__dirname, "..");
const manifest = path.join(root, "desktop-release.json");

function inventory(entries) {
  const hashes = {};
  const names = new Set(entries);
  for (const name of names) {
    if (!/^[a-z][a-z0-9-]*\.(cjs|js|css|html|png|svg|json)$/.test(name)) {
      throw new Error("Invalid release filename " + name);
    }
    const file = path.join(root, name);
    if (!fs.lstatSync(file).isFile()) {
      throw new Error("Expected a regular file for " + name);
    }
    const bytes = fs.readFileSync(file);
    hashes[name] = createHash("sha256").update(bytes).digest("hex");
    if (name.endsWith(".cjs")) {
      for (const match of bytes
        .toString()
        .matchAll(/require\(["']\.\/([^"']+)["']\)/g)) {
        names.add(match[1]);
      }
    }
  }
  return Object.fromEntries(
    [...names].toSorted().map((name) => [name, hashes[name]]),
  );
}

function releaseManifest() {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const linked = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  const release = {
    format: 1,
    version,
    files: inventory([
      "bridge.png",
      "index.html",
      "main.cjs",
      "preload.cjs",
      "package.json",
      "voice-worklet.js",
      ...linked,
    ]),
    memory: inventory(["memory-worker.cjs", "desktop-update.cjs"]),
  };
  validateManifest(release);
  return release;
}

function checkManifest() {
  const release = releaseManifest();
  if (
    fs.readFileSync(manifest, "utf8") !==
    JSON.stringify(release, null, 2) + "\n"
  ) {
    throw new Error(
      "Stale release manifest. Run node installer/manifest.cjs --write and review the changes.",
    );
  }
  return release;
}

module.exports = { checkManifest, releaseManifest };
if (require.main === module) {
  if (process.argv[2] === "--write") {
    fs.writeFileSync(
      manifest,
      JSON.stringify(releaseManifest(), null, 2) + "\n",
    );
  }
  const release = checkManifest();
  console.log(
    "Bridge",
    release.version,
    Object.keys(release.files).length,
    "app files,",
    Object.keys(release.memory).length,
    "external files",
  );
}
