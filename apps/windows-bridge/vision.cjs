"use strict";

const corners = ["top-left", "top-right", "bottom-left", "bottom-right"];
const gridBytes = 8 * 8 * 3;
const vectorBytes = gridBytes + 3 * corners.length + 1;

function colorName(r, g, b) {
  const high = Math.max(r, g, b);
  const range = high - Math.min(r, g, b);
  if (high < 42) {
    return "black";
  }
  if (range < 32) {
    return high > 214 ? "white" : "gray";
  }
  const hue =
    (360 +
      60 *
        (high === r
          ? (g - b) / range
          : high === g
            ? 2 + (b - r) / range
            : 4 + (r - g) / range)) %
    360;
  if (hue < 17 || hue >= 345) {
    return "red";
  }
  if (hue < 45) {
    return "orange";
  }
  if (hue < 70) {
    return "yellow";
  }
  if (hue < 164) {
    return "green";
  }
  if (hue < 198) {
    return "cyan";
  }
  if (hue < 255) {
    return "blue";
  }
  return hue < 295 ? "purple" : "pink";
}

function cornerSpot({ pixels, width, height }, index) {
  const w = Math.ceil(width * 0.28);
  const h = Math.ceil(height * 0.3);
  const left = index % 2 ? width - w : 0;
  const top = index >= 2 ? height - h : 0;
  const limit = Math.max(
    10,
    Math.min(28, Math.round(Math.min(width, height) * 0.035)),
  );
  const offset = (x, y) => 4 * ((y + top) * width + x + left);
  const mask = new Uint8Array(w * h);
  const queue = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0, p = offset(0, y); x < w; x++, p += 4) {
      const b = pixels[p],
        g = pixels[p + 1],
        r = pixels[p + 2];
      const high = Math.max(b, g, r);
      if (
        pixels[p + 3] >= 110 &&
        high >= 95 &&
        (high >= 195 || high - Math.min(b, g, r) >= 55)
      ) {
        mask[y * w + x] = 1;
      }
    }
  }
  let best;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) {
      continue;
    }
    let x1 = w,
      x2 = 0,
      y1 = h,
      y2 = 0,
      count = 0;
    const add = (position) => {
      if (mask[position]) {
        mask[position] = 0;
        queue[count++] = position;
      }
    };
    add(start);
    for (let n = 0; n < count; n++) {
      const id = queue[n],
        x = id % w,
        y = Math.floor(id / w);
      x1 = Math.min(x1, x);
      x2 = Math.max(x2, x);
      y1 = Math.min(y1, y);
      y2 = Math.max(y2, y);
      if (x) {
        add(id - 1);
      }
      if (x + 1 < w) {
        add(id + 1);
      }
      if (y) {
        add(id - w);
      }
      if (y + 1 < h) {
        add(id + w);
      }
    }
    const dx = x2 - x1 + 1,
      dy = y2 - y1 + 1;
    const size = Math.max(dx, dy),
      fill = count / (dx * dy);
    if (
      count < 3 ||
      size > limit ||
      Math.min(dx, dy) < 0.68 * size ||
      fill < 0.5 ||
      (size > 8 && fill > 0.94)
    ) {
      continue;
    }
    if (x1 < 2 || y1 < 2 || x2 + 2 >= w || y2 + 2 >= h) {
      continue;
    }
    const x = Math.floor((x1 + x2) / 2),
      y = Math.floor((y1 + y2) / 2);
    const p = offset(x, y),
      b = pixels[p],
      g = pixels[p + 1],
      r = pixels[p + 2];
    const peak = Math.max(b, g, r);
    const neutral = peak - Math.min(b, g, r) < 45;
    if (neutral && (peak < 195 || count < 9 || fill > 0.9)) {
      continue;
    }
    let isolated = true;
    for (const a of [x1 - 2, x, x2 + 2]) {
      for (const d of [y1 - 2, y, y2 + 2]) {
        if (a === x && d === y) {
          continue;
        }
        const q = offset(a, d);
        if (
          Math.max(
            Math.abs(b - pixels[q]),
            Math.abs(g - pixels[q + 1]),
            Math.abs(r - pixels[q + 2]),
          ) < (neutral ? 148 : 78)
        ) {
          isolated = false;
        }
      }
    }
    if (!isolated) {
      continue;
    }
    const span = Math.max(48, 6 * size);
    let nearbyColumns = 0;
    for (
      let a = Math.max(-left, x1 - span);
      a <= Math.min(width - left - 1, x2 + span);
      a++
    ) {
      if (a >= x1 - 2 && a <= x2 + 2) {
        continue;
      }
      for (let d = y - 2; d <= y + 2; d++) {
        const q = offset(a, d);
        if (
          Math.max(
            Math.abs(b - pixels[q]),
            Math.abs(g - pixels[q + 1]),
            Math.abs(r - pixels[q + 2]),
          ) < 35
        ) {
          nearbyColumns++;
          break;
        }
      }
      if (nearbyColumns >= 8) {
        break;
      }
    }
    if (nearbyColumns >= 8) {
      continue;
    }
    const score =
      ((peak * Math.min(size, 5) * Math.min(dx, dy)) / size) *
      (neutral ? 0.6 : 1);
    if (!best || score > best.score) {
      best = { score, r, g, b, x, y, peak, size, color: colorName(r, g, b) };
    }
  }
  return best;
}

function features(image) {
  const original = image.getSize();
  if (
    ![original.width, original.height].every(
      (x) => Number.isSafeInteger(x) && x > 0,
    )
  ) {
    throw new Error("Empty image.");
  }
  const scale = Math.min(1, 1920 / Math.max(original.width, original.height));
  const width = Math.max(1, Math.round(original.width * scale));
  const height = Math.max(1, Math.round(original.height * scale));
  const pixels = (
    scale < 1 ? image.resize({ width, height, quality: "best" }) : image
  ).toBitmap({ scaleFactor: 1 });
  if (pixels.length !== width * height * 4) {
    throw new Error("Unexpected bitmap dimensions.");
  }
  const colors = new Map();
  const grid = new Uint32Array(gridBytes);
  const vector = Buffer.alloc(vectorBytes);
  const samples = 128;
  const block = samples / 8;
  for (let y = 0; y < samples; y++) {
    const row = Math.floor(((y + 0.5) * height) / samples) * width;
    for (let x = 0; x < samples; x++) {
      const p = 4 * (row + Math.floor(((x + 0.5) * width) / samples));
      const cell = 3 * (Math.floor(y / block) * 8 + Math.floor(x / block));
      const b = pixels[p],
        g = pixels[p + 1],
        r = pixels[p + 2];
      grid[cell] += r;
      grid[cell + 1] += g;
      grid[cell + 2] += b;
      const color = pixels[p + 3] < 64 ? "transparent" : colorName(r, g, b);
      colors.set(color, (colors.get(color) ?? 0) + 1);
    }
  }
  for (let i = 0; i < gridBytes; i++) {
    vector[i] = Math.round(grid[i] / block ** 2);
  }
  const dots = corners.map((_, index) =>
    cornerSpot({ pixels, width, height }, index),
  );
  for (const [index, dot] of dots.entries()) {
    if (dot) {
      vector.set([dot.r, dot.g, dot.b], gridBytes + index * 3);
    }
  }
  vector[vectorBytes - 1] = Math.round((255 * width) / (width + height));
  const dominant = [...colors]
    .filter(([, n]) => n >= samples * samples * 0.08)
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([color]) => color);
  return { original, vector, dots, dominant };
}

function observation(data) {
  const {
    original: { width, height },
    vector,
    dots,
    dominant,
  } = data;
  const shape =
    width === height ? "Square" : width > height ? "Landscape" : "Portrait";
  const lines = [shape + " " + width + " × " + height + "."];
  if (dominant.length) {
    lines.push("Main colors include " + dominant.join(", ") + ".");
  }
  for (const [i, dot] of dots.entries()) {
    if (dot) {
      lines.push(
        "Possible tiny " + dot.color + " dot in the " + corners[i] + " corner.",
      );
    }
  }
  return {
    fingerprint: "v1." + vector.toString("base64url"),
    description: lines.join(" "),
  };
}

function layoutDistance(a, b) {
  let total = 0;
  for (let i = 0; i < gridBytes; i++) {
    total += (a[i] - b[i]) ** 2;
  }
  return Math.sqrt(total / gridBytes) / 255;
}

function similarity(first, second) {
  const bytes = [first, second].map((value) =>
    typeof value === "string" &&
    value.length === 3 + Math.ceil((vectorBytes * 4) / 3) &&
    /^v1\.[a-zA-Z0-9_-]+$/.test(value)
      ? Buffer.from(value.slice(3), "base64url")
      : null,
  );
  const [a, b] = bytes;
  if (!a || !b) {
    return 0;
  }
  let detail = 0;
  for (let i = gridBytes; i < vectorBytes - 1; i++) {
    detail = Math.max(detail, Math.abs(a[i] - b[i]));
  }
  const aspect = Math.abs(a.at(-1) - b.at(-1)) / 255;
  return Math.max(
    0,
    1 - 1.7 * layoutDistance(a, b) - (0.15 * detail) / 255 - 0.5 * aspect,
  );
}

function changes(a, b) {
  if (
    a.original.width !== b.original.width ||
    a.original.height !== b.original.height ||
    layoutDistance(a.vector, b.vector) > 0.1
  ) {
    return "";
  }
  const differences = [];
  for (const [i, corner] of corners.entries()) {
    const before = a.dots[i],
      after = b.dots[i];
    const dot = after ?? before;
    if (!dot) {
      continue;
    }
    const location = "tiny " + dot.color + " dot in the " + corner + " corner";
    if (!before || !after) {
      differences.push(
        "A " +
          location +
          (after ? " appeared" : " disappeared") +
          " between frames.",
      );
    } else if (
      Math.hypot(before.x - after.x, before.y - after.y) <= 2 &&
      before.color === after.color
    ) {
      if (Math.abs(before.peak - after.peak) > 35) {
        differences.push(
          "The " + location + " changed brightness between frames.",
        );
      } else if (Math.abs(before.size - after.size) >= 2) {
        differences.push("The " + location + " changed size between frames.");
      }
    }
  }
  if (differences.length === 1) {
    differences.push("Possible pulse, timing unconfirmed.");
  }
  return differences.join(" ");
}

function analyze(image) {
  return observation(features(image));
}

function describeChanges(first, second) {
  return changes(features(first), features(second));
}

function analyzeFrames(images) {
  const frames = images.map(features);
  return {
    observations: frames.map(observation),
    change: frames.length === 2 ? changes(frames[0], frames[1]) : "",
  };
}

module.exports = { analyze, similarity, describeChanges, analyzeFrames };
