"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  analyze,
  similarity,
  describeChanges,
  analyzeFrames,
} = require("./vision.cjs");

const electron =
  process.versions.electron && process.type === "browser"
    ? require("electron")
    : undefined;
if (electron) {
  test.after(() => {
    setImmediate(() => electron.app.exit(process.exitCode ?? 0));
  });
}

function frame({
  width = 320,
  height = 180,
  background = [19, 17, 13],
  paint,
} = {}) {
  const pixels = Buffer.alloc(
    width * height * 4,
    Buffer.from([background[2], background[1], background[0], 255]),
  );
  const put = (x, y, [r, g, b]) =>
    pixels.set([b, g, r, 255], (y * width + x) * 4);
  paint?.(put, width, height);
  if (electron) {
    return electron.nativeImage.createFromBitmap(pixels, { width, height });
  }
  return {
    getSize: () => ({ width, height }),
    toBitmap: () => pixels,
    resize: ({ width: w, height: h }) =>
      frame({
        width: w,
        height: h,
        paint: (draw) => {
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const i =
                4 *
                (Math.floor((y * height) / h) * width +
                  Math.floor((x * width) / w));
              draw(x, y, [pixels[i + 2], pixels[i + 1], pixels[i]]);
            }
          }
        },
      }),
  };
}

function dot(color = [246, 28, 31], corner = 1, radius = 3) {
  return (put, width, height) => {
    const cx = corner % 2 ? width - 16 : 16;
    const cy = corner >= 2 ? height - 16 : 16;
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) {
        if (x * x + y * y <= radius ** 2) {
          put(cx + x, cy + y, color);
        }
      }
    }
  };
}

test("still descriptions name visible dot colors and positions without guessing motion", () => {
  const colors = [
    [240, 26, 15],
    [15, 225, 32],
    [18, 44, 252],
    [255, 186, 127],
  ];
  const labels = [
    "red dot in the top-left",
    "green dot in the top-right",
    "blue dot in the bottom-left",
    "orange dot in the bottom-right",
  ];
  for (const [i, color] of colors.entries()) {
    const result = analyze(frame({ paint: dot(color, i, 2) }));
    assert.match(result.description, /Landscape 320 × 180.*black/);
    assert.ok(
      result.description.includes("tiny " + labels[i] + " corner"),
      result.description,
    );
    assert.doesNotMatch(result.description, /flash|puls|blink|moving/i);
    assert.equal(similarity(result.fingerprint, result.fingerprint), 1);
  }
});

test("detects round white indicators without matching square white controls", () => {
  const white = [252, 251, 247];
  assert.match(
    analyze(frame({ paint: dot(white) })).description,
    /tiny white dot/,
  );
  const control = frame({
    paint: (put) => {
      for (let y = 11; y < 18; y++) {
        for (let x = 11; x < 18; x++) {
          put(x, y, white);
        }
      }
    },
  });
  assert.doesNotMatch(analyze(control).description, /dot/);
});

test("a bullet in a HUD label is not a separate corner indicator", async () => {
  let image;
  if (electron) {
    await electron.app.whenReady();
    const win = new electron.BrowserWindow({
      show: false,
      webPreferences: { sandbox: true },
    });
    try {
      await win.loadURL("about:blank");
      const data = await win.webContents.executeJavaScript(`(()=>{
       const canvas=document.createElement("canvas");
       canvas.width=1200;canvas.height=540;
       const c=canvas.getContext("2d");
       const grad=c.createLinearGradient(0,0,1200,530);
       grad.addColorStop(0,"#182736");grad.addColorStop(1,"#0c121a");c.fillStyle=grad;c.fillRect(0,0,1200,540);
       c.fillStyle="#92aec3";c.font="bold 16px sans-serif";c.fillText("DESIGN STUDY   /   HUD     •     TEST FIXTURE",48,58);
       c.fillStyle="#ffa261";c.beginPath();c.arc(1155,42,8,0,Math.PI*2);c.fill();
       return canvas.toDataURL();
     })()`);
      image = electron.nativeImage.createFromDataURL(data);
    } finally {
      win.destroy();
    }
  } else {
    image = frame({
      width: 1200,
      height: 540,
      background: [24, 39, 54],
      paint: (put, w, h) => {
        const label = [146, 174, 195];
        for (const offset of [-60, -48, -37, 30, 41, 52]) {
          for (let y = 46; y < 58; y++) {
            for (let x = 0; x < 3; x++) {
              put(250 + offset + x, y, label);
            }
          }
        }
        dot(label, 0, 3)((x, y, rgb) => put(x + 234, y + 36, rgb), w, h);
        dot([255, 162, 97], 1, 8)(put, w, h);
      },
    });
  }
  const { description } = analyze(image);
  assert.match(description, /orange dot in the top-right corner/);
  assert.doesNotMatch(description, /top-left corner/);
});

test("a dot remains identifiable on a scaled-down high-resolution capture", () => {
  const photo = frame({
    width: 3840,
    height: 2160,
    paint: dot([242, 32, 27], 1, 6),
  });
  assert.match(
    analyze(photo).description,
    /3840 × 2160.*tiny red dot in the top-right corner/,
  );
});

test("ignores bars, large icons, central spots and uniform frames", () => {
  const mixed = frame({
    paint: (put, width, height) => {
      for (let y = 8; y < 12; y++) {
        for (let x = 8; x < 61; x++) {
          put(x, y, [255, 12, 33]);
        }
      }
      dot([231, 36, 12], 1, 12)(put, width, height);
      for (let y = 81; y < 87; y++) {
        for (let x = 160; x < 166; x++) {
          put(x, y, [25, 215, 21]);
        }
      }
    },
  });
  assert.doesNotMatch(analyze(mixed).description, /dot/);
  const flat = analyze(
    frame({ width: 90, height: 200, background: [45, 59, 240] }),
  );
  assert.match(flat.description, /Portrait .* blue/);
  assert.doesNotMatch(flat.description, /dot/);
});

test("compares paired frames conservatively, separating a possible pulse from a still", () => {
  const base = frame();
  const on = frame({ paint: dot() });
  const dim = frame({ paint: dot([145, 21, 20]) });
  assert.match(
    describeChanges(base, on),
    /tiny red dot in the top-right corner appeared.*Possible pulse, timing unconfirmed/,
  );
  assert.match(describeChanges(on, base), /disappeared/);
  assert.match(describeChanges(dim, on), /changed brightness/);
  const larger = frame({ paint: dot(undefined, 1, 4) });
  assert.match(describeChanges(on, larger), /changed size/);
  assert.equal(describeChanges(on, on), "");
  assert.equal(describeChanges(on, frame({ width: 201 })), "");
  assert.equal(describeChanges(on, frame({ background: [231, 228, 227] })), "");
});

test("combined frame analysis reads each bitmap once", () => {
  const on = frame({ paint: dot() });
  const off = frame();
  let reads = 0;
  const images = [off, on].map((img) => ({
    getSize: () => img.getSize(),
    toBitmap: (opts) => {
      reads++;
      return img.toBitmap(opts);
    },
  }));
  const result = analyzeFrames(images);
  assert.equal(reads, 2);
  assert.deepEqual(result.observations, [analyze(off), analyze(on)]);
  assert.equal(result.change, describeChanges(off, on));
  assert.equal(analyzeFrames([on]).change, "");
});

test("perceptual scores prefer similar layouts and stay bounded for unrelated inputs", () => {
  const fp = (options) => analyze(frame(options)).fingerprint;
  const original = fp({ paint: dot() });
  const darker = fp({ paint: dot(), background: [16, 12, 10] });
  const otherCorner = fp({ paint: dot([246, 28, 31], 2) });
  const white = fp({ background: [255, 255, 255] });
  assert.ok(similarity(original, darker) > similarity(original, otherCorner));
  assert.ok(similarity(original, otherCorner) > similarity(original, white));
  assert.equal(similarity(original, darker), similarity(darker, original));
  for (const other of [original, darker, otherCorner, white]) {
    const score = similarity(original, other);
    assert.ok(score >= 0 && score <= 1);
  }
  assert.equal(similarity(null, original), 0);
  assert.equal(similarity("v1.incomplete", original), 0);
});

test("empty or malformed bitmaps are rejected", () => {
  assert.throws(
    () => analyze({ getSize: () => ({ width: 0, height: 0 }) }),
    /Empty image/,
  );
  assert.throws(
    () =>
      analyze({
        getSize: () => ({ width: 24, height: 24 }),
        toBitmap: () => Buffer.alloc(0),
      }),
    /bitmap dimensions/,
  );
});
