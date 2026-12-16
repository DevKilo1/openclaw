"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Writable } = require("node:stream");
const { recognize } = require("./ocr.cjs");

const png = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.from("HUD & $(echo sample)"),
]);
const jpeg = Buffer.from("ffd8ffe0", "hex");
const windows = {
  platform: "win32",
  env: { SystemRoot: "C:\\Windows", OPENAI_API_KEY: "private-fixture" },
};

function reply(text, error = null) {
  return (exe, args, opts, done) => ({
    stdin: new Writable({
      write(chunk, enc, finished) {
        finished();
        done(error, text, "ignored");
      },
    }),
  });
}
test("OCR sends only the selected image through stdin, with no shell, credentials or profiles", async () => {
  let invocation;
  let received;
  const text = await recognize(png, {
    ...windows,
    invoke: (exe, args, opts, done) => {
      invocation = [exe, args, opts];
      return {
        stdin: new Writable({
          write(chunk, enc, finished) {
            received = chunk;
            finished();
            done(null, "\uFEFF ÉTAT\r\n\0\t Online \u202e", "ignored");
          },
        }),
      };
    },
  });
  assert.equal(text, "ÉTAT Online");
  assert.deepEqual(received, png);
  const [exe, args, opts] = invocation;
  assert.equal(
    exe,
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  assert.equal(args.includes("-NoProfile"), true);
  assert.equal(args.includes("-NonInteractive"), true);
  assert.doesNotMatch(
    args.join(" "),
    /Bypass|ExecutionPolicy|EncodedCommand|echo sample|\.png/i,
  );
  assert.equal(opts.env.OPENAI_API_KEY, undefined);
  assert.equal(opts.shell, false);
  assert.equal(opts.windowsHide, true);
  assert.ok(opts.timeout > 0 && opts.timeout <= 15000);
  assert.ok(opts.maxBuffer <= 32768);
});
test("OCR is optional on other platforms and rejects paths or unsupported content", async () => {
  let starts = 0;
  const opts = {
    ...windows,
    invoke: () => {
      starts++;
      throw new Error("unexpected");
    },
  };
  for (const input of [
    "\\\\share\\memory.png",
    "C:\\image.png",
    null,
    Buffer.alloc(0),
    Buffer.from("other"),
  ]) {
    assert.equal(await recognize(input, opts), "");
  }
  assert.equal(await recognize(png, { ...opts, platform: "linux" }), "");
  assert.equal(await recognize(png, { ...opts, env: {} }), "");
  assert.equal(starts, 0);
});
test("OCR safely handles failures and caps Unicode output", async () => {
  const invoke = reply("failed", new Error("unavailable or timed out"));
  assert.equal(await recognize(png, { ...windows, invoke }), "");
  const result = await recognize(jpeg, {
    ...windows,
    invoke: reply("x".repeat(3999) + "🟡" + "y".repeat(5000)),
  });
  assert.equal(result.length, 4000);
  assert.ok(result.isWellFormed());
});
test("An early exit before input is consumed degrades to an empty result", async () => {
  const invoke = () => ({
    stdin: new Writable({
      write(chunk, enc, finished) {
        finished(new Error("pipe closed"));
      },
    }),
  });
  assert.equal(await recognize(png, { ...windows, invoke }), "");
});
