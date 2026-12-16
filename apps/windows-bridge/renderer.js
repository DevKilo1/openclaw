"use strict";
const el = (id) => document.getElementById(id);
const api = window.bridge;
const instruction =
  "\n\n[Bridge checklist] For substantial work, use progress_card early with a short plan of meaningful outcomes. Keep completed steps visible and update the card as work changes. Include verification. If blocked, explain what is needed. Skip the card for quick replies.";
const sessions = new Map();
let current;
let online = false;
let hasProgress = false;
let epoch = 0;
let sampleTimer;
let storageKey;
let host = { stage: 0, detail: "Preparing your local engine…" };
const phases = [
  "Get the verified fork",
  "Install its dependencies",
  "Build OpenClaw",
  "Start the local engine",
  "Connect Bridge",
];
const bootTime = Date.now();
function starting() {
  return host.stage < phases.length || host.error;
}
function connected() {
  return online && host.account;
}
function blank() {
  return !sample() && !sessions.has(current.key);
}
const titles = [
  "Reproduce the reconnect failure",
  "Trace the expired connection",
  "Restore the session after wake",
  "Check for duplicate messages",
  "Test a second sleep cycle",
  "Summarize the results",
];
function make(key, title) {
  return {
    key,
    title,
    messages: [],
    draft: "",
    refs: [],
    phase: "idle",
    run: null,
    card: null,
    update: 0,
    fetch: 0,
    seq: -1,
    live: "",
    notice: "",
  };
}
function sample() {
  return current?.key === "sample";
}
function newObjective() {
  select(make("agent:main:bridge-" + crypto.randomUUID(), "New objective"));
  el("prompt").focus();
}
function select(s) {
  clearInterval(sampleTimer);
  sampleTimer = null;
  if (current && !sample()) {
    current.draft = el("prompt").value;
  }
  if (current !== s) {
    el("scroll").scrollTop = 0;
  }
  current = s;
  document.dispatchEvent(new Event("objective-changed"));
  el("prompt").value = s.draft;
  paint();
  if (online && sessions.has(s.key)) {
    restore(s);
  }
}
function save() {
  try {
    const rows = Array.from(sessions.values(), (s) => [s.key, s.title]).slice(
      -50,
    );
    localStorage.setItem(storageKey, JSON.stringify(rows));
  } catch {
    current.notice = "Recent titles couldn’t be saved on this device.";
  }
}
function readRecent(port) {
  storageKey = "bridge.recent." + port;
  sessions.clear();
  try {
    for (const [key, title] of JSON.parse(
      localStorage.getItem(storageKey) || "[]",
    )) {
      if (
        /^agent:main:bridge-[a-f0-9-]{36}$/.test(key) &&
        typeof title === "string"
      ) {
        sessions.set(key, make(key, title));
      }
    }
  } catch {
    sessions.clear();
  }
}
function node(tag, cls, text) {
  const item = document.createElement(tag);
  if (cls) {
    item.className = cls;
  }
  if (text) {
    item.textContent = text;
  }
  return item;
}
function rowText(m) {
  if (typeof m?.content === "string") {
    return m.content;
  }
  return (Array.isArray(m?.content) ? m.content : [])
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((p) => p.text)
    .join("\n");
}
function originalMessage(text) {
  const shown = text
    .split("\n\n[Bridge conversation excerpts •")[0]
    .split("\n\n[Bridge memory references •")[0];
  return shown.endsWith(instruction)
    ? shown.slice(0, -instruction.length)
    : shown;
}
function message(role, text, attachedTitles) {
  const item = node("div", "message " + role);
  if (role === "assistant") {
    const author = node("div", "author");
    const icon = node("img");
    icon.src = "bridge.svg";
    icon.alt = "";
    author.append(icon, "Bridge");
    item.append(author);
  }
  const marker = text.indexOf("\n\n[Bridge memory references •");
  item.append(
    document.createTextNode(role === "user" ? originalMessage(text) : text),
  );
  if (role === "user") {
    let labels = attachedTitles;
    if (marker > 0) {
      try {
        const values = JSON.parse(
          text.slice(text.indexOf("\n", marker + 2) + 1),
        );
        if (Array.isArray(values)) {
          labels = values.slice(0, 2).map((r) => r.title);
        }
      } catch {
        labels = ["Memory attached"];
      }
    }
    if (labels?.length) {
      item.prepend(node("small", "sent-ref", "Memory · " + labels.join(" + ")));
    }
  }
  return item;
}
function showFeed(force = false) {
  const feed = el("feed");
  const scroll =
    force || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 70;
  const rows = current.messages.filter(
    (m) => (m.role === "assistant" || m.role === "user") && rowText(m),
  );
  feed.replaceChildren(
    ...rows.map((m) => message(m.role, rowText(m), m.memoryTitles)),
  );
  if (current.live) {
    feed.append(message("assistant", current.live));
  }
  const empty = !sample() && !sessions.has(current.key);
  feed.hidden = empty;
  el("welcome").hidden = !empty;
  el("greeting").textContent = host.error
    ? "Setup needs attention"
    : starting()
      ? host.authorizing
        ? "Finish signing in"
        : "Getting Bridge ready"
      : connected()
        ? "What should we work on?"
        : "Your local engine is ready";
  el("intro").textContent =
    starting() || host.authNotice
      ? host.detail
      : connected()
        ? "Describe the result you want. Follow the plan as each step is reported."
        : "Sign in once to start an objective. OpenClaw will open a separate sign-in window.";
  el("setup").textContent = host.error ? "Retry setup" : "Sign in with ChatGPT";
  el("setup").hidden = !host.error && (starting() || connected());
  el("try").hidden = starting() && !host.error;
  el("new").disabled = starting() && !host.error;
  el("example").disabled = starting() && !host.error;
  if (scroll) {
    feed.scrollTop = feed.scrollHeight;
  }
}
function showControls() {
  document.dispatchEvent(new Event("chat-availability"));
  el("feedback").textContent = current.notice;
  el("feedback").hidden = !current.notice;
  el("demoControls").hidden = !sample();
  el("composer").hidden = sample() || (!connected() && blank());
  el("submit").hidden = Boolean(current.run);
  el("submit").disabled =
    !connected() || !el("prompt").value.trim() || current.loading;
  el("stop").hidden = !current.run || !online;
  el("stop").disabled =
    current.phase === "stopping" || current.phase === "sending";
  el("prompt").placeholder = current.run
    ? "Draft a follow-up…"
    : sessions.has(current.key)
      ? "Send a follow-up…"
      : "Describe an objective…";
  el("refresh").hidden = sample() || !online || !sessions.has(current.key);
  el("refresh").disabled =
    Boolean(current.loading) || current.phase === "sending";
  el("play").textContent =
    current.phase === "finished" ? "Replay" : sampleTimer ? "Pause" : "Resume";
}
function clock() {
  const s = current;
  if (blank() && starting()) {
    const secs = Math.floor((Date.now() - bootTime) / 1000);
    el("elapsed").textContent = host.error
      ? ""
      : Math.floor(secs / 60) + "m " + (secs % 60) + "s";
    return;
  }
  const seconds =
    s.seconds ??
    Math.max(
      0,
      Math.floor(((s.end || Date.now()) - (s.start || Date.now())) / 1000),
    );
  el("elapsed").textContent =
    s.start || sample()
      ? Math.floor(seconds / 60) + "m " + (seconds % 60) + "s"
      : "";
}
function checklist() {
  const startup = blank() && !connected();
  const s = startup
    ? {
        phase: host.error ? "paused" : starting() ? "running" : "idle",
        card: {
          steps: phases.map((step, i) => ({
            step,
            status:
              i < host.stage
                ? "completed"
                : i === host.stage
                  ? "in_progress"
                  : "pending",
          })),
          markdown: host.error
            ? "Resolve the issue, then retry. Completed installation steps are saved."
            : starting()
              ? "First launch requires internet access and may take several minutes."
              : "The engine is connected. Sign in to enable model responses.",
        },
      }
    : current;
  const rows = Array.isArray(s.card?.steps)
    ? s.card.steps.filter((x) => x && typeof x.step === "string").slice(0, 50)
    : [];
  const done = rows.filter((x) => x.status === "completed").length;
  el("count").textContent = rows.length
    ? done + " of " + rows.length + " complete"
    : "No plan yet";
  el("bar").max = rows.length || 1;
  el("bar").value = done;
  const running = s.phase === "running" && (startup || sample() || online);
  const title = {
    completed: "Completed",
    in_progress: "In progress",
    pending: "Pending",
    paused: "Last active step",
  };
  const list = el("steps");
  const position = list.parentElement.scrollTop;
  list.replaceChildren(
    ...rows.map((step) => {
      const state =
        step.status === "completed"
          ? "completed"
          : step.status === "in_progress"
            ? running
              ? "in_progress"
              : "paused"
            : "pending";
      const item = node("li", state);
      item.setAttribute("aria-label", title[state] + " · " + step.step);
      const mark = node("span", "marker", state === "paused" ? "Ⅱ" : "");
      mark.setAttribute("aria-hidden", "true");
      if (state === "completed") {
        const check = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "svg",
        );
        check.setAttribute("viewBox", "0 0 16 16");
        const path = document.createElementNS(check.namespaceURI, "path");
        path.setAttribute("d", "M3.5 8.5 6.5 11.5 12.5 4.5");
        check.append(path);
        mark.append(check);
      }
      item.append(mark, node("span", "", step.step));
      return item;
    }),
  );
  list.parentElement.scrollTop = position;
  const note =
    typeof s.card?.markdown === "string"
      ? s.card.markdown
          .replace(/<progress\b[^>]*>.*?<\/progress>/gis, "")
          .trim()
      : "";
  el("note").textContent =
    note ||
    (rows.length
      ? ""
      : s.run
        ? "Waiting for the agent to report a plan."
        : "For multi-step work, the agent’s plan will appear here. Quick replies may have no checklist.");
  const stamp = {
    running: "In progress",
    sending: "Sending…",
    stopping: "Stopping…",
    finished: "Run ended",
    stopped: "Stopped",
    error: "Run failed",
    paused: startup ? "Needs attention" : "Sample paused",
    idle: "",
  }[s.phase];
  const when = s.card?.updatedAt
    ? "Updated " +
      new Date(s.card.updatedAt).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      })
    : "";
  el("stamp").textContent =
    !online && !sample() && sessions.has(s.key)
      ? "Disconnected · Last known progress"
      : [stamp, when].filter(Boolean).join("  ·  ");
  clock();
}
function paint() {
  el("title").textContent =
    blank() && !connected() ? "Bridge setup" : current.title;
  el("title").title = current.title;
  el("badge").hidden = !sample();
  el("example").setAttribute("aria-current", String(sample()));
  el("recent").replaceChildren(
    ...Array.from(sessions.values())
      .toReversed()
      .map((s) => {
        const b = node("button", "", s.title);
        b.title = s.title;
        b.setAttribute("aria-current", String(s === current));
        b.addEventListener("click", () => select(s));
        return b;
      }),
  );
  if (!sessions.size) {
    el("recent").append(node("p", "", "No objectives yet"));
  }
  showFeed(true);
  showControls();
  checklist();
}
function advance(step) {
  current.seconds = step * 5;
  current.card = {
    steps: titles.map((text, i) => ({
      step: text,
      status: i < step ? "completed" : i === step ? "in_progress" : "pending",
    })),
  };
  current.messages = [
    {
      role: "user",
      content:
        "When my PC wakes up, the app loses the conversation. Can you fix that and check that I won’t get duplicate replies?",
    },
  ];
  current.messages.push({
    role: "assistant",
    content:
      "I’ll reproduce it with an active conversation, then test the repair across two sleep cycles.",
  });
  if (step >= 2) {
    current.messages.push({
      role: "assistant",
      content:
        "I reproduced it. The old connection was still marked as open after the PC woke up.",
    });
  }
  if (step >= 3) {
    current.messages.push({
      role: "assistant",
      content:
        "The conversation now returns after wake. I’m checking that each reply appears only once.",
    });
  }
  if (step >= titles.length) {
    current.messages.push({
      role: "assistant",
      content:
        "Both sleep cycles passed. The conversation returned each time, with no duplicate replies.",
    });
    clearInterval(sampleTimer);
    sampleTimer = null;
    current.phase = "finished";
  }
  paint();
}
function play() {
  current.phase = "running";
  sampleTimer = setInterval(() => {
    current.seconds++;
    if (current.seconds % 5 === 0) {
      advance(current.seconds / 5);
    } else {
      clock();
    }
  }, 1000);
  showControls();
  checklist();
}
function demo(step = 0) {
  select(make("sample", "Reconnect after sleep"));
  advance(step);
  play();
}
el("play").addEventListener("click", () => {
  if (current.phase === "finished") {
    return demo();
  }
  if (!sampleTimer) {
    return play();
  }
  clearInterval(sampleTimer);
  sampleTimer = null;
  current.phase = "paused";
  showControls();
  checklist();
});
el("example").addEventListener("click", () => demo(2));
el("try").addEventListener("click", () => demo(2));
el("replay").addEventListener("click", () => demo());
el("new").addEventListener("click", newObjective);
el("prompt").addEventListener("input", showControls);
el("prompt").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!current.run && !el("submit").disabled) {
      send();
    }
  }
});
document.addEventListener("keydown", (e) => {
  if (
    e.ctrlKey &&
    e.key.toLowerCase() === "n" &&
    !document.querySelector("dialog[open]")
  ) {
    e.preventDefault();
    newObjective();
  }
});
setInterval(clock, 1000);

function valid(s, id) {
  return online && epoch === id && sessions.get(s.key) === s;
}
function failure(error) {
  return String(error?.message || "Request failed.").replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    "",
  );
}
function notify(s, text) {
  s.notice = text;
  if (current === s) {
    showControls();
  }
}
async function loadPlan(s, id = epoch) {
  if (!hasProgress || !valid(s, id)) {
    return;
  }
  const revision = ++s.update;
  try {
    const result = await api.request("plan", s.key);
    if (!valid(s, id) || revision !== s.update) {
      return;
    }
    if (result.card && result.card.sessionKey !== s.key) {
      throw new Error("Unmatched progress.");
    }
    if (
      result.card &&
      result.card.revision === s.previousRevision &&
      result.card.updatedAt === s.previousTime
    ) {
      return;
    }
    if (result.card || !s.transient) {
      s.card = result.card;
    }
    if (result.card) {
      s.transient = false;
      window.bridgeContinuity?.checkpoint(s);
    }
    if (s === current) {
      checklist();
    }
  } catch (e) {
    if (valid(s, id) && revision === s.update) {
      notify(s, "Checklist unavailable. " + failure(e));
    }
  }
}
async function subscribe(s) {
  if (s.subscribed === epoch) {
    return;
  }
  const id = epoch;
  await api.request("subscribe", s.key);
  if (valid(s, id)) {
    s.subscribed = id;
  }
}
async function restore(s) {
  const id = epoch;
  const request = ++s.fetch;
  s.loading = true;
  notify(s, "");
  try {
    await subscribe(s);
    if (!valid(s, id) || request !== s.fetch) {
      return;
    }
    const seq = s.seq;
    const result = await api.request("history", s.key);
    if (!valid(s, id) || request !== s.fetch || seq !== s.seq) {
      return;
    }
    if (result.sessionKey && result.sessionKey !== s.key) {
      throw new Error("Unmatched conversation.");
    }
    s.messages = Array.isArray(result.messages) ? result.messages : [];
    const active = result.inFlightRun;
    if (active?.runId) {
      s.run = active.runId;
      s.live = active.text || "";
      s.phase = "running";
      s.end = null;
      s.start = active.startedAt;
      if (active.plan?.steps) {
        s.transient = true;
        s.card = {
          steps: active.plan.steps,
          markdown: active.plan.explanation,
        };
      }
    } else if (s.phase === "unknown") {
      s.live = "";
      s.run = null;
      s.phase = "idle";
      s.start = null;
    }
    if (s === current) {
      paint();
    }
    await loadPlan(s, id);
    if (valid(s, id) && request === s.fetch) {
      await window.bridgeContinuity?.reconcile(s);
    }
  } catch (e) {
    if (valid(s, id) && request === s.fetch) {
      notify(s, failure(e));
    }
  } finally {
    if (request === s.fetch) {
      s.loading = false;
      if (s === current) {
        showControls();
      }
    }
  }
}
async function send() {
  const s = current;
  const text = el("prompt").value.trim();
  if (!text || sample() || s.run || s.loading || s.preparing) {
    return;
  }
  if (!connected()) {
    return settings();
  }
  const id = epoch;
  s.preparing = true;
  try {
    if (!(await window.bridgeContinuity.before(s, text))) {
      return;
    }
    if (
      current !== s ||
      s.run ||
      s.loading ||
      epoch !== id ||
      !connected() ||
      text !== el("prompt").value.trim()
    ) {
      return;
    }
  } finally {
    s.preparing = false;
  }
  const run = crypto.randomUUID();
  const isNew = !sessions.has(s.key);
  if (isNew) {
    s.title = text.replace(/\s+/g, " ").slice(0, 64);
    sessions.set(s.key, s);
    save();
  }
  s.run = run;
  s.phase = "sending";
  s.seq = -1;
  s.fetch++;
  s.update++;
  s.previousRevision = s.card?.revision;
  s.previousTime = s.card?.updatedAt;
  s.card = null;
  s.transient = false;
  s.end = null;
  s.start = Date.now();
  s.notice = "";
  s.draft = "";
  el("prompt").value = "";
  const references = s.refs;
  s.refs = [];
  document.dispatchEvent(new Event("objective-changed"));
  const body = text + (el("tracking").checked ? instruction : "");
  const outgoing = {
    role: "user",
    content: text,
    memoryTitles: references.map((r) => r.title),
  };
  s.messages.push(outgoing);
  const project = s.autoRecall;
  paint();
  try {
    await subscribe(s);
    if (!valid(s, id) || s.run !== run) {
      return;
    }
    if (!references.length && project && text.length <= 500) {
      const match = await api.memory("suggest", { query: text, project });
      if (!valid(s, id) || s.run !== run) {
        return;
      }
      if (match && match.project === project && s.autoRecall === project) {
        references.push(match);
        outgoing.memoryTitles = [match.title];
        if (current === s) {
          showFeed();
        }
      }
    }
    await window.bridgeContinuity.start(s, run, text);
    if (!valid(s, id) || s.run !== run) {
      return;
    }
    const reply = await api.request(
      "send",
      s.key,
      body,
      run,
      references.map((ref) => ({ id: ref.id, updatedAt: ref.updatedAt })),
      s.continuity?.share && s.continuity.enabled
        ? s.continuity.project
        : undefined,
    );
    if (!valid(s, id) || s.run !== run) {
      return;
    }
    if (["error", "timeout"].includes(reply?.status)) {
      throw new Error("Couldn’t confirm the run. Refresh before retrying.");
    }
    s.run = reply?.runId || run;
    s.phase = "running";
    if (!hasProgress) {
      notify(
        s,
        "This gateway doesn’t advertise saved checklists. Live plans may still appear.",
      );
    }
    if (s === current) {
      showControls();
      checklist();
    }
  } catch (e) {
    if (!valid(s, id) || s.run !== run) {
      return;
    }
    s.run = null;
    s.phase = "error";
    window.bridgeContinuity.end(s, "", "failed");
    s.end = Date.now();
    s.messages.pop();
    s.refs = references;
    if (current === s) {
      document.dispatchEvent(new Event("objective-changed"));
    }
    s.draft =
      text +
      ((s === current ? el("prompt").value : s.draft)
        ? "\n" + (s === current ? el("prompt").value : s.draft)
        : "");
    if (current === s) {
      el("prompt").value = s.draft;
    }
    notify(s, failure(e) + " Check the conversation before retrying.");
    if (current === s) {
      paint();
    }
  }
}
el("submit").addEventListener("click", send);
el("refresh").addEventListener("click", () => restore(current));
el("stop").addEventListener("click", async () => {
  const s = current;
  const run = s.run;
  if (!run || !online) {
    return;
  }
  s.phase = "stopping";
  showControls();
  checklist();
  try {
    const result = await api.request("stop", s.key, run);
    if (s.run !== run) {
      return;
    }
    if (!result?.aborted) {
      throw new Error("Stop wasn’t confirmed.");
    }
    s.run = null;
    s.end = Date.now();
    s.phase = "stopped";
    window.bridgeContinuity.end(s, "", "interrupted");
    await restore(s);
  } catch (e) {
    if (s.run === run) {
      s.phase = "running";
      notify(s, failure(e));
    }
  }
  if (s === current) {
    paint();
  }
});
api.onEvent((name, p) => {
  const s = sessions.get(p.sessionKey);
  if (!s || !online) {
    return;
  }
  if (name === "progressCard.changed") {
    if (p.revision === null) {
      s.update++;
      s.card = null;
      s.transient = false;
      if (s === current) {
        checklist();
      }
    } else {
      loadPlan(s);
    }
    return;
  }
  if (!s.run || (p.runId && s.run !== p.runId)) {
    return;
  }
  if (name === "plan" && Array.isArray(p.steps)) {
    s.update++;
    s.card = { steps: p.steps, markdown: p.markdown, updatedAt: Date.now() };
    s.transient = true;
    window.bridgeContinuity.checkpoint(s);
    if (s === current) {
      checklist();
    }
    return;
  }
  if (name !== "chat" || (typeof p.seq === "number" && p.seq <= s.seq)) {
    return;
  }
  if (typeof p.seq === "number") {
    s.seq = p.seq;
  }
  if (p.state === "delta") {
    s.live =
      rowText(p.message) || (p.replace ? "" : s.live) + (p.deltaText || "");
    if (s === current) {
      showFeed();
    }
  } else if (["final", "error", "aborted"].includes(p.state)) {
    s.phase =
      p.state === "final"
        ? "finished"
        : p.state === "error"
          ? "error"
          : "stopped";
    s.end = Date.now();
    s.run = null;
    s.fetch++;
    s.loading = false;
    const text = rowText(p.message) || s.live;
    if (text) {
      s.messages.push({ role: "assistant", content: text });
    }
    s.live = "";
    window.bridgeContinuity.end(
      s,
      text,
      p.state === "final"
        ? "done"
        : p.state === "error"
          ? "failed"
          : "interrupted",
    );
    if (p.state === "error") {
      notify(s, p.errorMessage || "Run failed. Check the gateway.");
    }
    if (s === current) {
      paint();
    }
    loadPlan(s);
  }
});
function setEngineState(value) {
  el("state").textContent = value;
  el("settings").dataset.live = String(online);
}
function updateHost(value) {
  const wasOnline = online;
  host = value;
  online = !starting();
  hasProgress = Boolean(value.progress);
  if (wasOnline && !online) {
    epoch++;
    for (const s of sessions.values()) {
      s.loading = false;
      if (s.run) {
        s.phase = "unknown";
        s.end = Date.now();
        s.notice =
          "Reconnecting to the engine. Check this run before sending more work.";
      }
    }
  }
  setEngineState(
    host.error
      ? "Needs attention"
      : host.authorizing
        ? "Signing in…"
        : starting()
          ? "Starting…"
          : connected()
            ? "Connected"
            : "Sign in",
  );
  el("engine-summary").textContent = host.detail;
  el("update").hidden = !host.updates;
  el("update").disabled = !online || updating;
  if (host.version) {
    el("config-title").textContent = "OpenClaw Bridge " + host.version;
  }
  el("login").hidden = connected() || starting();
  if (online && !wasOnline) {
    epoch++;
    if (connected() && blank() && !el("prompt").value && sessions.size) {
      select(Array.from(sessions.values()).at(-1));
      return;
    }
    if (sessions.has(current.key)) {
      void restore(current);
    }
  }
  if (!online && !sample() && !blank() && host.error) {
    current.notice = host.detail + " Choose New objective to retry.";
  }
  if (!sample()) {
    paint();
  }
}
function settings() {
  el("issue").textContent = "";
  el("config").showModal();
}
el("settings").addEventListener("click", settings);
el("cancel").addEventListener("click", () => el("config").close());
function setupOrLogin() {
  el("config").close();
  if (host.error) {
    api.retry();
  } else if (online && !host.account) {
    api.login();
  }
}
el("setup").addEventListener("click", setupOrLogin);
el("login").addEventListener("click", setupOrLogin);
el("quit").addEventListener("click", () => api.quit());
let updating = false;
el("update").addEventListener("click", async () => {
  if (updating) {
    return;
  }
  updating = true;
  el("update").disabled = true;
  const status = el("update-status");
  status.hidden = false;
  status.textContent = "Checking the Bridge release on GitHub…";
  try {
    status.textContent = await api.checkUpdate();
  } catch (error) {
    status.textContent = failure(error);
  } finally {
    updating = false;
    el("update").disabled = !online;
  }
});
el("folder").addEventListener("click", async () => {
  if (!(await api.folder())) {
    el("issue").textContent = "The data folder is not available yet.";
  }
});
readRecent("local-harness");
newObjective();
let initial = true;
api.onProgress((value) => {
  initial = false;
  updateHost(value);
});
api.snapshot().then((value) => {
  if (initial) {
    updateHost(value);
  }
});
