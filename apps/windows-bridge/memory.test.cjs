"use strict";

const { test, mock } = require("node:test");
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ocr = require("./ocr.cjs");
const { recognize } = ocr;
const invoke = mock.fn(() => {
  throw new Error("OCR unavailable");
});
const probe = mock.method(ocr, "recognize", (bytes) =>
  recognize(bytes, {
    platform: "win32",
    env: { SystemRoot: "C:\\Windows" },
    invoke,
  }),
);
const { memoryService } = require("./memory.cjs");
probe.mock.restore();

const electron = process.type === "browser" ? require("electron") : undefined;
if (electron) {
  test.before(() => electron.app.whenReady());
  test.after(() => {
    setImmediate(() => electron.app.exit(process.exitCode ?? 0));
  });
}
const nativeTest = electron ? test : test.skip;
const project = "Demo";
const data = {
  title: "HUD milestone",
  project,
  version: "v1",
  status: "Prototype",
  notes: "Keep the small badge.",
};
const prompt = { message: "Draft a short changelog.", deliver: false };
function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "Bridge memory & media-"));
  const active = new Set();
  t.after(async () => {
    for (const service of active) {
      await service.close();
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const start = () => {
    const service = memoryService({
      root,
      files: __dirname,
      nativeImage: electron?.nativeImage,
      capture: async () => null,
      confirmDelete: () => false,
      exportImage: () => {
        throw new Error("Unexpected export");
      },
      ...overrides,
    });
    active.add(service);
    return {
      ...service,
      close: async () => {
        await service.close();
        active.delete(service);
      },
    };
  };
  return { start, root };
}

test("the worker saves only explicit input, survives restart, and invalidates old attachment references", async (t) => {
  const { start, root } = fixture(t);
  const first = start();
  assert.equal(await first.dispatch("stage", "window"), null);
  await assert.rejects(
    first.dispatch("save", { data, token: "missing" }),
    /Reselect/,
  );
  assert.equal((await first.dispatch("browse")).total, 0);
  const note = await first.dispatch("save", { data });
  assert.equal(note.frames, 0);
  assert.ok(fs.statSync(path.join(root, "memory", "timeline.sqlite")).isFile());
  await first.close();
  await assert.rejects(
    first.dispatch("get", note.id),
    /stopped|restart|closed/i,
  );
  const next = start();
  assert.deepEqual(await next.dispatch("get", note.id), note);
  assert.strictEqual(await next.attach(prompt, []), prompt);
  const attached = await next.attach(prompt, [note]);
  assert.equal(attached.attachments, undefined);
  assert.match(attached.message, /HUD milestone/);
  assert.match(attached.message, /Keep the small badge/);
  assert.equal(attached.deliver, false);
  await next.dispatch("save", { data: { ...note, notes: "Updated" } });
  await assert.rejects(next.attach(prompt, [note]), /changed/);
  await assert.rejects(next.attach(prompt, [note, note, note]), /two memories/);
});

test("private jobs survive a worker restart in queue order without leaking into memory views", async (t) => {
  const { start } = fixture(t);
  const first = start();
  const a = {
    id: randomUUID(),
    goal: "Draft veryprivateobjective",
    phase: "queued",
  };
  const b = { ...a, id: randomUUID() };
  const paused = {
    ...a,
    phase: "paused",
    events: [{ at: 1234, phase: "paused" }],
  };
  assert.deepEqual(await first.jobStorage("list"), []);
  await first.jobStorage("save", a);
  await first.jobStorage("save", b);
  await first.jobStorage("save", paused);
  await assert.rejects(
    first.jobStorage("save", { ...a, goal: "x".repeat(1024 ** 2) }),
    /large/,
  );
  await first.close();
  const { jobStorage, dispatch } = start();
  assert.deepEqual(await jobStorage("list"), [paused, b]);
  await assert.rejects(dispatch("jobStorage", "list"), /Unknown memory action/);
  await assert.rejects(
    dispatch("jobStorage", { op: "remove", id: a.id }),
    /Unknown memory action/,
  );
  assert.deepEqual(await dispatch("journalProjects"), []);
  assert.equal(
    (await dispatch("browse", { query: "veryprivateobjective" })).total,
    0,
  );
  assert.doesNotMatch(
    JSON.stringify(await dispatch("metrics")),
    /veryprivateobjective/,
  );
  assert.equal(await jobStorage("remove", b.id), true);
  assert.equal(await jobStorage("remove", b.id), false);
  assert.deepEqual(await jobStorage("list"), [paused]);
});

test("job recall and completion follow live project consent and journal only a short duration once", async (t) => {
  const { jobStorage, dispatch } = fixture(t).start();
  const scope = { project, sessionKey: "agent:main:bridge-" + randomUUID() };
  const input = {
    ...scope,
    id: randomUUID(),
    title: "Draft HUD",
    goal: "How long did the HUD take?",
    activeMs: 47 * 60000,
    elapsedMs: 3 * 3600000,
    root: "hiddenPath",
    plan: "hiddenPlan",
  };
  assert.equal(await jobStorage("project", scope), null);
  assert.equal(await jobStorage("complete", input), false);
  await dispatch("configure", { ...scope, enabled: true, share: false });
  assert.equal(await jobStorage("project", scope), project);
  assert.equal(await jobStorage("complete", input), true);
  assert.equal(await jobStorage("complete", input), false);
  const entries = await dispatch("journalSearch", scope);
  assert.equal(entries.length, 1);
  assert.match(
    entries[0].text,
    /^Autopilot finished.*Draft HUD.*3h.*47m active/,
  );
  assert.doesNotMatch(JSON.stringify(entries), /hidden|How long/);
  assert.equal(await jobStorage("context", input), "");
  await dispatch("configure", { ...scope, enabled: true, share: true });
  assert.match(
    await jobStorage("context", input),
    /Reported duration.*Draft HUD/,
  );
  const wrong = { ...input, project: "Other", id: randomUUID() };
  assert.equal(await jobStorage("context", wrong), "");
  assert.equal(await jobStorage("complete", wrong), false);
  assert.equal(
    await jobStorage("context", { ...input, goal: "Do not share history" }),
    "",
  );
  await dispatch("configure", { ...scope, enabled: false });
  assert.equal(await jobStorage("context", input), "");
  assert.equal(
    await jobStorage("complete", { ...input, id: randomUUID() }),
    false,
  );
  assert.equal((await dispatch("journalSearch", scope)).length, 1);
});

test("malformed or oversized images fail before any native decode", async (t) => {
  const { dispatch } = fixture(t).start();
  const bad = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bad);
  bad.writeUInt32BE(8192, 16);
  bad.writeUInt32BE(8192, 20);
  await assert.rejects(dispatch("stage", bad), /megapixels/);
  await assert.rejects(
    dispatch("stage", Buffer.from([255, 216, 255, 192])),
    /PNG or JPEG/,
  );
  await assert.rejects(dispatch("stage", "D:\\private.png"), /PNG or JPEG/);
});

function image(lit) {
  const width = 640,
    height = 360;
  const pixels = Buffer.alloc(
    width * height * 4,
    Buffer.from([16, 16, 16, 255]),
  );
  if (lit) {
    for (let y = -4; y <= 4; y++) {
      for (let x = -4; x <= 4; x++) {
        if (x * x + y * y <= 16) {
          pixels.set(
            [20, 20, 248, 255],
            4 * ((20 + y) * width + width - 20 + x),
          );
        }
      }
    }
  }
  return electron.nativeImage.createFromBitmap(pixels, { width, height });
}

nativeTest(
  "two captured frames give a searchable pulse without retaining other titles or requiring OCR",
  async (t) => {
    const images = [image(false), image(true)];
    let confirmed = false;
    const { start } = fixture(t, {
      capture: async () => ({ title: "Sensitive window title", images }),
      confirmDelete: (title) => {
        assert.equal(title, data.title);
        return confirmed;
      },
    });
    const { dispatch, attach } = start();
    const stage = await dispatch("stage", "window");
    assert.equal(stage.previews.length, 2);
    assert.match(stage.description, /top-right/);
    assert.match(stage.description, /possible pulse/i);
    assert.equal((await dispatch("browse")).total, 0);
    const count = invoke.mock.callCount();
    const saved = await dispatch("save", { data, token: stage.token });
    assert.equal(invoke.mock.callCount(), count + 1);
    assert.equal(saved.ocr, "");
    assert.equal(saved.frames, 2);
    assert.doesNotMatch(JSON.stringify(saved), /Sensitive window/);
    await assert.rejects(
      dispatch("save", { data, token: stage.token }),
      /Reselect/,
    );
    const { rows } = await dispatch("browse", {
      project,
      query: "tiny flashing dot in the corner",
    });
    assert.equal(rows[0].id, saved.id);
    const result = await attach(prompt, [saved]);
    assert.equal(result.attachments.length, 2);
    assert.match(result.message, /Prototype/);
    for (const [pos, attachment] of result.attachments.entries()) {
      const frame = await dispatch("frame", { id: saved.id, pos });
      assert.equal(
        frame,
        "data:image/png;base64," + images[pos].toPNG().toString("base64"),
      );
      assert.equal(attachment.mimeType, "image/jpeg");
      const decoded = electron.nativeImage.createFromBuffer(
        Buffer.from(attachment.content, "base64"),
      );
      assert.deepEqual(decoded.getSize(), images[pos].getSize());
      const r = decoded.toBitmap()[4 * (20 * 640 + 620) + 2];
      assert.equal(r > 128, pos === 1);
    }
    await assert.rejects(attach(prompt, [saved], { maxPayload: 80 }), /limit/);
    await assert.rejects(
      attach(prompt, [saved], { attachments: { maxBytes: 20 } }),
      /limit/,
    );
    assert.equal(await dispatch("remove", saved.id), false);
    assert.equal((await dispatch("get", saved.id)).frames, 2);
    confirmed = true;
    assert.equal(await dispatch("remove", saved.id), true);
    await assert.rejects(attach(prompt, [saved]), /no longer available/);
    await assert.rejects(
      dispatch("frame", { id: saved.id }),
      /no longer available/,
    );
    assert.equal((await dispatch("browse")).total, 0);
  },
);

nativeTest(
  "imported PNG and JPEG originals export byte for byte, separately from previews",
  async (t) => {
    const exported = [];
    const { dispatch, attach } = fixture(t, {
      exportImage: (bytes, ext) => {
        exported.push({ bytes, ext });
        return true;
      },
    }).start();
    const sample = image(true);
    const old = await dispatch("stage", sample.toPNG());
    await dispatch("discard");
    await assert.rejects(
      dispatch("save", { token: old.token, data }),
      /Reselect/,
    );
    const stills = [];
    for (const [bytes, ext] of [
      [sample.toPNG(), "png"],
      [sample.toJPEG(82), "jpg"],
    ]) {
      const staged = await dispatch("stage", new Uint8Array(bytes));
      assert.equal(staged.previews.length, 1);
      assert.doesNotMatch(staged.description, /pulse|flashing/i);
      const saved = await dispatch("save", { data, token: staged.token });
      stills.push(saved);
      assert.equal(await dispatch("export", { id: saved.id }), true);
      assert.deepEqual(exported.at(-1), { bytes, ext });
      const thumbnail = await dispatch("frame", { id: saved.id, thumb: true });
      assert.equal(
        electron.nativeImage.createFromDataURL(thumbnail).getSize().width,
        400,
      );
    }
    const pair = await attach(prompt, stills);
    assert.equal(pair.attachments.length, 2);
    assert.notEqual(pair.attachments[0].fileName, pair.attachments[1].fileName);
  },
);
