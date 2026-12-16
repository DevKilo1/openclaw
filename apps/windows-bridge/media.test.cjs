"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { media } = require("./media.cjs");
const { store } = require("./memory-store.cjs");
const { memoryService } = require("./memory.cjs");

function sample() {
  const wave = Buffer.alloc(844, 128);
  wave.write("RIFF");
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(8000, 24);
  wave.writeUInt32LE(8000, 28);
  wave.writeUInt16LE(1, 32);
  wave.writeUInt16LE(8, 34);
  wave.write("data", 36);
  wave.writeUInt32LE(wave.length - 44, 40);
  return { name: "tone.wav", bytes: wave, transcript: "quieter chime" };
}

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-files-"));
  t.after(() =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }),
  );
  return dir;
}

test("files survive restart, match transcripts in the correct project, and disappear on removal", (t) => {
  let db;
  t.after(() => db?.close());
  const file = path.join(tmp(t), "db.sqlite");
  db = store(file);
  const { id } = db.save({ data: { title: "Iteration", project: "Alpha" } });
  const other = db.save({ data: { title: "Candidate", project: "Beta" } }).id;
  const audio = db.mediaSave({ id, ...sample() });
  db.mediaSave({
    id,
    name: "change.cs",
    bytes: Buffer.from("class ExampleRunner {}"),
  });
  db.close();
  db = store(file);
  const matches = (query, project = "Alpha") =>
    db.browse({ project, query }).rows.map((r) => r.id);
  assert.deepEqual(matches("quieter chime"), [id]);
  assert.deepEqual(matches("quieter chime", "Beta"), []);
  assert.deepEqual(matches("ExampleRunner"), [id]);
  assert.deepEqual(
    db.mediaList({ id }).map((f) => f.name),
    ["tone.wav", "change.cs"],
  );
  assert.deepEqual(
    Buffer.from(db.mediaRead({ id, ...audio }).bytes),
    sample().bytes,
  );
  assert.throws(() => db.mediaRead({ id: other, ...audio }), /no longer/);
  assert.throws(() => db.mediaForget({ id: other, ...audio }), /no longer/);
  assert.throws(() => db.mediaSave({ id, ...sample() }), /already/);
  assert.equal(db.mediaForget({ id, ...audio }), true);
  assert.deepEqual(matches("chime"), []);
  assert.deepEqual(matches("ExampleRunner"), [id]);
  db.remove(id);
  assert.equal(db.mediaText(id), "");
  assert.throws(() => db.mediaSave({ id, ...sample() }), /no longer/);
});

test("unsupported content, oversize files and invalid captions do not create files", (t) => {
  const db = store(":memory:");
  t.after(() => db.close());
  const { id } = db.save({ data: { title: "Files", project: "Test" } });
  for (const bad of [
    { name: "../bad.wav" },
    { name: "C:\\bad.wav" },
    { name: "tone.wav.exe" },
    { name: "bad.webm" },
    { name: "bad.txt" },
    { name: "bad.txt", bytes: Buffer.from([0xff]) },
    { name: "bad.txt", bytes: Buffer.alloc(512 * 1024 + 1) },
    { name: "bad.wav", bytes: {} },
    { bytes: Buffer.alloc(0) },
    { bytes: Buffer.alloc(24 * 1024 ** 2 + 1) },
    { transcript: "s".repeat(4097) },
    { transcript: "a\0b" },
  ]) {
    assert.throws(() => db.mediaSave({ id, ...sample(), ...bad }));
  }
  assert.deepEqual(db.mediaList({ id }), []);
  for (let i = 0; i < 6; i++) {
    db.mediaSave({ id, name: i + ".md", bytes: Buffer.from("Document " + i) });
  }
  assert.throws(() => db.mediaSave({ id, ...sample() }), /six/);
});

test("a failed reindex rolls back and damaged attachments fail integrity checks", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE notes(id TEXT PRIMARY KEY)");
  const id = randomUUID();
  db.prepare("INSERT INTO notes VALUES (?)").run(id);
  const interrupted = media(db, () => {
    throw new Error("index failure");
  });
  assert.throws(
    () => interrupted.mediaSave({ id, ...sample() }),
    /index failure/,
  );
  const repo = media(db);
  assert.deepEqual(repo.mediaList({ id }), []);
  const file = repo.mediaSave({ id, ...sample() });
  assert.throws(
    () => interrupted.mediaForget({ id, ...file }),
    /index failure/,
  );
  assert.equal(repo.mediaRead({ id, ...file }).type, "audio/wav");
  db.exec("UPDATE memory_files SET bytes=zeroblob(44)");
  assert.throws(() => repo.mediaRead({ id, ...file }), /integrity/);
  db.exec("DELETE FROM notes");
  assert.equal(db.prepare("SELECT count(*) n FROM memory_files").get().n, 0);
});

test("files stay local when the corresponding memory is attached to chat", async (t) => {
  const svc = memoryService({ root: tmp(t), files: __dirname });
  try {
    const note = await svc.dispatch("save", {
      data: { title: "Milestone", project: "Files" },
    });
    const file = await svc.dispatch("mediaSave", { id: note.id, ...sample() });
    const clip = await svc.dispatch("mediaRead", { id: note.id, ...file });
    assert.equal(clip.transcript, sample().transcript);
    const payload = await svc.attach({ message: "Draft a short update" }, [
      note,
    ]);
    assert.doesNotMatch(
      JSON.stringify(payload),
      /tone\.wav|quieter chime|audio\/wav/,
    );
    assert.equal(payload.attachments, undefined);
    assert.equal(
      await svc.dispatch("mediaForget", { id: note.id, ...file }),
      true,
    );
    assert.deepEqual(await svc.dispatch("mediaList", { id: note.id }), []);
  } finally {
    await svc.close();
  }
});

if (process.type === "browser") {
  const { app, BrowserWindow, ipcMain } = require("electron");
  test.after(() => setImmediate(() => app.exit(process.exitCode ?? 0)));
  test(
    "the memory detail previews clips and inert text under Bridge CSP, releasing media on close",
    { timeout: 15000 },
    async (t) => {
      await app.whenReady();
      const svc = memoryService({ root: tmp(t), files: __dirname });
      ipcMain.handle("memory", (_event, action, args) =>
        svc.dispatch(action, args),
      );
      ipcMain.handle("snapshot", () => ({ stage: 1, detail: "Testing" }));
      ipcMain.handle("objectives", (_event, op) => {
        assert.equal(op, "list");
        return { jobs: [], ready: false };
      });
      const win = new BrowserWindow({
        show: false,
        webPreferences: {
          preload: path.join(__dirname, "preload.cjs"),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          backgroundThrottling: false,
        },
      });
      try {
        await svc.dispatch("save", {
          data: { title: "Audio test", project: "Demo" },
        });
        await win.loadFile(path.join(__dirname, "index.html"));
        const run = (js) => win.webContents.executeJavaScript(js);
        const until = async (js) => {
          for (let i = 0; i < 100; i++) {
            if (await run("Boolean(" + js + ")")) {
              return;
            }
            await new Promise((resolve) => {
              setTimeout(resolve, 30);
            });
          }
          assert.fail(
            "Timed out waiting for " +
              js +
              ": " +
              (await run(
                "document.querySelector('.evidence-message')?.textContent || document.getElementById('mem-message').textContent",
              )),
          );
        };
        await run("document.getElementById('mem-open').click()");
        await until("document.querySelector('.evidence input')");
        await run(`window.chooseLocal = (file) => {
          const picker = document.querySelector(".evidence input");
          const transfer = new DataTransfer();
          transfer.items.add(file);
          picker.files = transfer.files;
          picker.dispatchEvent(new Event("change"));
          document.querySelector(".evidence-draft textarea").value = "Soft chime";
          document.querySelector(".evidence-draft .outline").click();
        }; window.chooseLocal(new File([Uint8Array.from(atob("${sample().bytes.toString("base64")}"),c=>c.charCodeAt(0))],"test.wav"))`);
        await until("document.querySelector('.evidence-open')");
        await run("document.querySelector('.evidence-open').click()");
        await until(
          "document.querySelector('.evidence-preview audio')?.duration > 0",
        );
        assert.equal(
          await run(
            "document.querySelector('.evidence-preview p').textContent",
          ),
          "Soft chime",
        );
        await run(`window.fixtureAudio=document.querySelector('.evidence-preview audio');
          window.fixtureAudio.muted=true;
          window.fixtureAudio.loop=true;
          window.fixtureAudio.play()`);
        await until("window.fixtureAudio.currentTime > 0");
        await run(
          `window.chooseLocal(new File(["<p>Design document</p>"], "theme.html"))`,
        );
        await until("document.querySelectorAll('.evidence-open').length === 2");
        await until(
          "!window.fixtureAudio.hasAttribute('src') && window.fixtureAudio.paused",
        );
        await run("document.querySelectorAll('.evidence-open')[1].click()");
        await until("document.querySelector('.evidence-preview pre')");
        assert.equal(
          await run(
            "document.querySelector('.evidence-preview pre').textContent",
          ),
          "<p>Design document</p>",
        );
        assert.equal(
          await run(
            "document.querySelector('.evidence-preview pre').children.length",
          ),
          0,
        );
        await run(`(async () => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 48;
          const ctx = canvas.getContext("2d");
          const stream = canvas.captureStream(20);
          const recorder = new MediaRecorder(stream, {mimeType:"video/webm;codecs=vp8"});
          const clip = new Promise(resolve => {
            recorder.addEventListener("dataavailable", e=>resolve(e.data), {once:true});
          });
          recorder.start();
          for (let i=0;i<6;i++) {
            ctx.fillStyle = i%2?"#333":"#abc";
            ctx.fillRect(0,0,48,48);
            await new Promise(resolve=>{setTimeout(resolve,60);});
          }
          recorder.stop();
          const blob = await clip;
          stream.getTracks().forEach(track=>track.stop());
          window.chooseLocal(new File([blob],"video.webm"));
        })()`);
        await until("document.querySelectorAll('.evidence-open').length === 3");
        await run("document.querySelectorAll('.evidence-open')[2].click()");
        await until(
          "document.querySelector('.evidence-preview video')?.videoWidth===48",
        );
        await run(`window.fixtureVideo=document.querySelector('.evidence-preview video');
          window.fixtureVideo.muted=true;
          window.fixtureVideo.play()`);
        await until("window.fixtureVideo.currentTime > 0");
        await run("document.getElementById('memories').close()");
        await until(
          "!window.fixtureVideo.hasAttribute('src') && window.fixtureVideo.paused",
        );
      } finally {
        await svc.close();
        win.destroy();
        ipcMain.removeHandler("memory");
        ipcMain.removeHandler("snapshot");
        ipcMain.removeHandler("objectives");
      }
    },
  );
}
