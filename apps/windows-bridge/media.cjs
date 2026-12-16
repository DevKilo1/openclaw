"use strict";
const { randomUUID, createHash } = require("node:crypto");

const maxBytes = 24 * 1024 ** 2;
const textTypes = new Set(
  "txt md csv json yaml yml toml ini srt vtt log js jsx ts tsx css html cs cpp h py lua sql diff patch".split(
    " ",
  ),
);
const mime = new Map([
  ["wav", "audio/wav"],
  ["mp3", "audio/mpeg"],
  ["ogg", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["flac", "audio/flac"],
  ["m4a", "audio/mp4"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
]);

function identify(name, bytes) {
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 180 ||
    name !== name.trim() ||
    /[\\/:*?"<>|\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)
  ) {
    throw new Error("Choose a short filename without directory names.");
  }
  if (
    !(bytes instanceof Uint8Array) ||
    !bytes.length ||
    bytes.length > maxBytes
  ) {
    throw new Error("Choose a nonempty file up to 24 MiB.");
  }
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (textTypes.has(ext)) {
    if (bytes.length > 512 * 1024) {
      throw new Error("Text documents can be up to 512 KiB.");
    }
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("Save the document as UTF-8 text.");
    }
    if (!text.trim() || /[^\P{Cc}\t\n\r]/u.test(text)) {
      throw new Error("This document contains binary data or has no text.");
    }
    return { type: "text/plain", excerpt: text.slice(0, 4096) };
  }
  const type = mime.get(ext);
  if (!type) {
    throw new Error("Choose a supported audio clip, video or text document.");
  }
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const starts = (mark, offset = 0) =>
    b.toString("latin1", offset, offset + mark.length) === mark;
  const signatures = {
    wav: () => starts("RIFF") && starts("WAVE", 8) && b.length >= 44,
    ogg: () => starts("OggS") && b[4] === 0,
    opus: () => starts("OggS") && starts("OpusHead", 28),
    mp3: () =>
      (starts("ID3") && b[3] >= 2 && b[3] <= 4) ||
      (b[0] === 255 && (b[1] & 0xe6) === 0xe2),
    flac: () => starts("fLaC"),
    mp4: () =>
      starts("ftyp", 4) &&
      b.readUInt32BE(0) >= 12 &&
      b.readUInt32BE(0) <= b.length,
    webm: () =>
      b.readUInt32BE(0) === 0x1a45dfa3 && b.subarray(0, 100).includes("webm"),
  };
  if (b.length < 16 || !signatures[ext === "m4a" ? "mp4" : ext]()) {
    throw new Error("The file header does not match its extension.");
  }
  return { type, excerpt: "" };
}

function media(db, index = () => {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS memory_files(
    mediaId TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    name TEXT NOT NULL, type TEXT NOT NULL, transcript TEXT NOT NULL, excerpt TEXT NOT NULL,
    digest TEXT NOT NULL, bytes BLOB NOT NULL, UNIQUE(owner,digest)
  ) STRICT`);
  const labels = db.prepare(
    "SELECT name,transcript,excerpt FROM memory_files WHERE owner=?",
  );
  const owner = db.prepare("SELECT 1 FROM notes WHERE id=?");
  function validate(id) {
    if (typeof id !== "string" || id.length !== 36 || !owner.get(id)) {
      throw new Error("The selected memory no longer exists.");
    }
  }
  function mediaText(id) {
    return labels
      .all(id)
      .map((r) => [r.name, r.transcript, r.excerpt].join(" "))
      .join(" ");
  }
  function change(id, work) {
    db.exec("BEGIN IMMEDIATE");
    try {
      validate(id);
      const result = work();
      index(id);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  function mediaSave({ id, name, bytes, transcript = "" }) {
    const { type, excerpt } = identify(name, bytes);
    if (
      typeof transcript !== "string" ||
      transcript.length > 4096 ||
      transcript.includes("\0")
    ) {
      throw new Error(
        "Keep the caption or transcript within 4,096 characters.",
      );
    }
    const digest = createHash("sha256").update(bytes).digest("hex");
    return change(id, () => {
      const existing = db
        .prepare("SELECT digest FROM memory_files WHERE owner=?")
        .all(id);
      if (existing.some((x) => x.digest === digest)) {
        throw new Error("This file is already in this memory.");
      }
      if (existing.length >= 6) {
        throw new Error("Each memory can have up to six files.");
      }
      const mediaId = randomUUID();
      db.prepare(
        "INSERT INTO memory_files(mediaId,owner,name,type,transcript,excerpt,digest,bytes) VALUES(?,?,?,?,?,?,?,?)",
      ).run(mediaId, id, name, type, transcript.trim(), excerpt, digest, bytes);
      return { mediaId, name, type };
    });
  }
  function mediaList({ id }) {
    validate(id);
    return db
      .prepare(
        "SELECT mediaId,name,type,length(bytes) AS size FROM memory_files WHERE owner=? ORDER BY rowid",
      )
      .all(id);
  }
  function validateFile(mediaId) {
    if (typeof mediaId !== "string" || mediaId.length !== 36) {
      throw new Error("Invalid file identifier.");
    }
  }
  function mediaRead({ id, mediaId }) {
    validate(id);
    validateFile(mediaId);
    const row = db
      .prepare(
        "SELECT name,type,transcript,bytes,digest FROM memory_files WHERE owner=? AND mediaId=?",
      )
      .get(id, mediaId);
    if (!row) {
      throw new Error("This file is no longer available.");
    }
    if (
      createHash("sha256").update(row.bytes).digest("hex") !== row.digest ||
      identify(row.name, row.bytes).type !== row.type
    ) {
      throw new Error("This file failed its integrity check.");
    }
    return {
      type: row.type,
      name: row.name,
      bytes: row.bytes,
      transcript: row.transcript,
    };
  }
  function mediaForget({ id, mediaId }) {
    validateFile(mediaId);
    return change(id, () => {
      if (
        !db
          .prepare("DELETE FROM memory_files WHERE owner=? AND mediaId=?")
          .run(id, mediaId).changes
      ) {
        throw new Error("This file is no longer available.");
      }
      return true;
    });
  }
  return { mediaSave, mediaList, mediaRead, mediaForget, mediaText };
}
module.exports = { media };
