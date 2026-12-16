"use strict";

const skip = new Set(
  "a an and are as at be before by can could did do does for from had has have i in is it its like look me my of on one or our please recall remember see show that the their there this to us was we were what when where which with would you your".split(
    " ",
  ),
);
const aliases = new Map();
for (const group of [
  "small tiny little miniature",
  "dot dots pip pips blip blips indicator indicators",
  "pulse pulses pulsed pulsing flash flashes flashed flashing blink blinks blinking blinked flicker flickers flickering",
  "notification notifications alert alerts toast toasts",
  "image images screenshot screenshots picture pictures capture captures photo photos",
  "hud huds",
  "static steady stationary",
  "corner corners",
  "top upper",
  "bottom lower",
  "left lefthand",
  "right righthand",
  "gray grey",
  "color colour colors colours",
  "previous prior older old earlier legacy",
  "blog devblog devblogs blogs",
]) {
  const names = group.split(" ");
  for (const name of names) {
    aliases.set(name, names[0]);
  }
}

function words(text) {
  return (
    String(text ?? "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/['’]/g, "")
      .replace(/\bheads?[ -]up display\b/g, "hud")
      .replace(
        /\b(top|bottom|upper|lower)[ -](left|right)\b(?![ -]corner)/g,
        "$1 $2 corner",
      )
      .replace(/\bv(?=\d+\.\d)/g, "")
      .match(/[\p{L}\p{N}]+(?:\.\d+\p{L}*)*(?:[+#]+)?/gu) ?? []
  );
}

function key(word) {
  return aliases.get(word) ?? word;
}

function terms(text) {
  return [
    ...new Set(
      words(text)
        .filter((token) => !skip.has(token))
        .map(key),
    ),
  ];
}

function timeline(input, now = new Date()) {
  const date =
    /\b(?:(before|after)\s+)?(last month|this month|20\d\d-\d\d(?:-\d\d)?)\b/i.exec(
      input,
    );
  const strip = (value) => {
    const query = value.replace(/\b(?:just|immediately)\b/gi, "").trim();
    return terms(query).length ? query : "";
  };
  if (date) {
    const query = strip(input.replace(date[0], " "));
    const direction = date[1]?.toLowerCase();
    const calendar = date[2];
    const [year, month, day] = calendar.startsWith("20")
      ? calendar.split("-").map(Number)
      : [now.getFullYear(), now.getMonth() + (/^last/i.test(calendar) ? 0 : 1)];
    const start = new Date(year, month - 1, day ?? 1);
    if (
      calendar.startsWith("20") &&
      (start.getMonth() !== month - 1 || start.getDate() !== (day ?? 1))
    ) {
      return { query, end: 0 };
    }
    const end =
      day === undefined
        ? new Date(year, month, 1)
        : new Date(year, month - 1, day + 1);
    if (direction === "before") {
      return { query, direction, end: start.getTime(), label: calendar };
    }
    if (direction === "after") {
      return { query, direction, start: end.getTime(), label: calendar };
    }
    return { query, start: start.getTime(), end: end.getTime() };
  }
  const pivot = /\b(before|after)\s+(.+)/i.exec(input);
  if (!pivot) {
    return { query: input };
  }
  const direction = pivot[1].toLowerCase();
  const tail = pivot[2].replace(
    /^(?:(?:we|you|i)\s+(?:changed|replaced|redesigned|introduced)\s+)?(?:(?:this|that|the|our|current|new|last|latest)\s+)*/i,
    "",
  );
  const version =
    /^(?:(?:release|version)\s+)?(v?\d+(?:\.\d+)*[a-z]?(?:[-+][a-z0-9]+(?:[.-][a-z0-9]+)*)?|(?:iteration|build)\s+\d+)\b/i.exec(
      tail,
    );
  const anchor =
    version?.[0] ??
    tail
      .split(/\s+(?:with|that|which|where|when|having)\b|[?!,]/i, 1)[0]
      .trim();
  const label = anchor.replace(/^[“"]|[.”"]+$/gu, "").trim();
  if (!label) {
    return { query: input };
  }
  const query = strip(
    input.slice(0, pivot.index) + " " + tail.slice(anchor.length),
  );
  const status = {
    release: "Released",
    released: "Released",
    launch: "Released",
    prototype: "Prototype",
    testing: "Tested",
    tested: "Tested",
    retirement: "Retired",
    retired: "Retired",
    unverified: "Unverified",
  };
  if (version) {
    return {
      query,
      direction,
      label,
      version: version[1].replace(/^v(?=\d)/i, ""),
    };
  }
  if (Object.hasOwn(status, label.toLowerCase())) {
    return { query, direction, label, status: status[label.toLowerCase()] };
  }
  return { query, direction, label };
}

function typo(a, b) {
  if (Math.abs(a.length - b.length) > 1) {
    return false;
  }
  let i = 0;
  while (i < a.length && a[i] === b[i]) {
    i++;
  }
  if (a.length !== b.length) {
    return a.length > b.length
      ? a.slice(i + 1) === b.slice(i)
      : b.slice(i + 1) === a.slice(i);
  }
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] &&
      a[i + 1] === b[i] &&
      a.slice(i + 2) === b.slice(i + 2))
  );
}

function pulseEvidence(tokens, i) {
  const before = tokens.slice(Math.max(i - 4, 0), i);
  const after = tokens.slice(i + 1, i + 5);
  if (
    before.some((word) =>
      /^(?:no|not|never|non|without|doesnt|isnt|removed|stopped|disabled)$/.test(
        word,
      ),
    ) ||
    after.some((word) => /^(?:removed|gone|disabled|stopped)$/.test(word))
  ) {
    return 0;
  }
  if (
    [...before, ...after].some((word) =>
      /^(?:possible|possibly|might|maybe|unconfirmed|uncertain|unknown|cannot|cant)$/.test(
        word,
      ),
    )
  ) {
    return 0.65;
  }
  return 1;
}

const weights = Object.entries({
  project: 1.45,
  version: 1.4,
  title: 1.25,
  tags: 1.15,
  notes: 1,
  description: 1,
  ocr: 0.9,
  transcript: 0.85,
  kind: 0.8,
});
function collect(rows, wanted, approximate = []) {
  const freq = new Map();
  const matches = [];
  for (const row of rows) {
    const hits = new Map();
    for (const [field, weight] of weights) {
      if (!row[field]) {
        continue;
      }
      const tokens = words(row[field]);
      for (const [i, word] of tokens.entries()) {
        const normalized = key(word);
        let token = normalized;
        if (!wanted.has(token)) {
          if (
            !approximate.length ||
            word.length < 3 ||
            !/^\p{L}+$/u.test(word)
          ) {
            continue;
          }
          token = approximate.find(
            (term) =>
              normalized.startsWith(term) ||
              word.startsWith(term) ||
              (term.length >= 5 && typo(term, word)),
          );
          if (!token) {
            continue;
          }
        }
        const evidence =
          normalized === "pulse"
            ? Math.min(pulseEvidence(tokens, i), field === "ocr" ? 0.65 : 1)
            : 1;
        const value = weight * evidence * (token === normalized ? 1 : 0.6);
        if (value > (hits.get(token)?.value ?? 0)) {
          const nextToDot =
            normalized === "pulse" &&
            tokens
              .slice(Math.max(0, i - 4), i + 5)
              .some((t) => key(t) === "dot");
          hits.set(token, { word, value, evidence, nextToDot });
        }
      }
    }
    if (hits.size) {
      matches.push({ row, hits });
      for (const term of hits.keys()) {
        freq.set(term, (freq.get(term) ?? 0) + 1);
      }
    }
  }
  return { freq, matches };
}

function rank(rows, query = "", limit = 30, ascending = false) {
  if (!Number.isInteger(limit) || limit < 1) {
    return [];
  }
  const chronological = (a, b) =>
    ((b.createdAt ?? 0) - (a.createdAt ?? 0)) * (ascending ? -1 : 1);
  if (!String(query ?? "").trim()) {
    return rows
      .toSorted(chronological)
      .slice(0, limit)
      .map((row) =>
        Object.assign({}, row, {
          score: 0,
          reason: ascending ? "Oldest first" : "Newest first",
        }),
      );
  }
  const wanted = new Set(terms(query).slice(0, 32));
  if (!wanted.size) {
    return [];
  }
  let { freq, matches } = collect(rows, wanted);
  const fuzzy = [...wanted].filter(
    (term) =>
      !freq.has(term) && !aliases.has(term) && /^\p{L}{3,32}$/u.test(term),
  );
  if (fuzzy.length) {
    ({ freq, matches } = collect(rows, wanted, fuzzy));
  }
  const ranked = matches.map(({ row, hits }) => {
    let score = 0;
    for (const [term, hit] of hits) {
      score +=
        hit.value * (1 + Math.log((1 + rows.length) / (1 + freq.get(term))));
    }
    let note;
    if (wanted.has("pulse")) {
      const pulse = hits.get("pulse");
      if (!pulse) {
        score *= 0.35;
        note = "Motion unverified";
      } else if (pulse.evidence < 1) {
        score *= 0.7;
        note = "Possible pulse";
      }
      if (wanted.has("dot")) {
        if (!hits.has("dot")) {
          score *= 0.45;
        } else if (pulse?.nextToDot && !note) {
          score *= 2;
        }
      }
    }
    if (row.linked) {
      score *= 1.12;
    }
    return { row, score, hits, note };
  });
  return ranked
    .toSorted((a, b) => b.score - a.score || chronological(a.row, b.row))
    .slice(0, limit)
    .map(({ row, score, hits, note }) => {
      const reasons = note ? [note] : [];
      for (const [token, hit] of hits) {
        if (!note || token !== "pulse") {
          reasons.push(hit.word.slice(0, 40));
        }
      }
      return Object.assign({}, row, {
        score,
        reason: reasons.slice(0, 6).join(" · "),
      });
    });
}

module.exports = { rank, terms, timeline };
