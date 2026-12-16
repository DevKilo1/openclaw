"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const res = require("resedit");
const asar = require("@electron/asar");

const app = path.resolve(__dirname, "..");
const runGit = (...args) =>
  execFileSync("git", args, { cwd: app, encoding: "utf8" }).trim();
const files = [
  "bridge.svg",
  "bridge.png",
  "package.json",
  "index.html",
  "style.css",
  "main.cjs",
  "renderer.js",
  "preload.cjs",
  "engine.cjs",
  "gateway.cjs",
  "prepare.cjs",
  "requests.cjs",
  "memory.cjs",
  "vision.cjs",
  "ocr.cjs",
  "capture.cjs",
  "memories.js",
  "memories.css",
  "continuity-ui.js",
  "continuity.css",
  "journal-ui.js",
  "journal.css",
  "media-ui.js",
  "media.css",
  "voice-relay.cjs",
  "voice-permission.cjs",
  "voice-ui.js",
  "voice.css",
  "voice-audio.js",
  "voice-captions.js",
  "voice-worklet.js",
];
async function pack(folder, electron, ico) {
  if (!folder || !electron || !ico) {
    throw new Error(
      "Provide the assembled payload directory, original electron.exe and Bridge .ico paths.",
    );
  }
  const output = path.resolve(folder);
  const resource = (name) => path.join(output, "resources", name);
  const commit = runGit("rev-parse", "HEAD");
  if (
    !/^[0-9a-f]{40}$/.test(commit) ||
    runGit("status", "--porcelain", "--", ".")
  ) {
    throw new Error("Commit the app before packaging a pinned release.");
  }
  for (const name of [
    "runtime/node.exe",
    "runtime/pnpm.exe",
    "runtime/git/cmd/git.exe",
    "OpenClaw-LICENSE.txt",
  ]) {
    if (!fs.statSync(path.join(output, name)).isFile()) {
      throw new Error(name + " is missing.");
    }
  }
  if (fs.existsSync(resource("default_app.asar"))) {
    throw new Error("Remove Electron's sample app from the payload.");
  }
  fs.mkdirSync(path.join(output, "resources"), { recursive: true });
  fs.mkdirSync(resource("memory"), { recursive: true });
  for (const file of [
    "memory-worker.cjs",
    "journal.cjs",
    "continuity.cjs",
    "judgment.cjs",
    "health.cjs",
    "media.cjs",
    "memory-store.cjs",
    "requests.cjs",
    "vision.cjs",
    "recall.cjs",
  ]) {
    fs.copyFileSync(path.join(app, file), path.join(resource("memory"), file));
  }
  const archive = resource("app.asar");
  const entries = files.map((n) => path.join(app, n));
  await asar.createPackageFromFiles(app, archive, entries);
  if (asar.listPackage(archive).length !== entries.length) {
    throw new Error("Unexpected app archive contents");
  }
  for (const name of files) {
    if (
      !asar
        .extractFile(archive, name)
        .equals(fs.readFileSync(path.join(app, name)))
    ) {
      throw new Error("Failed to verify " + name);
    }
  }
  fs.writeFileSync(
    resource("bridge-release.json"),
    JSON.stringify({ commit }) + "\n",
  );
  fs.copyFileSync(
    path.join(app, "README.md"),
    path.join(output, "Getting-Started.txt"),
  );
  const exe = res.NtExecutable.from(fs.readFileSync(electron));
  const resources = res.NtExecutableResource.from(exe);
  const icon = res.Data.IconFile.from(fs.readFileSync(ico));
  res.Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    1,
    1033,
    icon.icons.map((i) => i.data),
  );
  const version = res.Resource.VersionInfo.fromEntries(resources.entries)[0];
  const number = require("../package.json").version;
  version.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      FileDescription: "OpenClaw Bridge",
      ProductName: "Bridge",
      InternalName: "Bridge",
      OriginalFilename: "Bridge.exe",
      CompanyName: "Bridge",
      ProductVersion: number,
    },
  );
  version.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  const data = Buffer.from(exe.generate());
  const check = res.NtExecutableResource.from(res.NtExecutable.from(data));
  if (
    res.Resource.VersionInfo.fromEntries(check.entries)[0].getStringValues({
      lang: 1033,
      codepage: 1200,
    }).ProductVersion !== number
  ) {
    throw new Error("Incorrect version resource.");
  }
  fs.writeFileSync(path.join(output, "Bridge.exe"), data);
  console.log("Verified Bridge", number, commit, files.length, "app files");
}
pack(...process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
