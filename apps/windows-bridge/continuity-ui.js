"use strict";
(() => {
  const options = el("continuity-options"),
    prompt = el("prompt"),
    panel = el("aside-note");
  let selected,
    shown,
    timer,
    generation = 0;
  const request = (op, arg) => api.memory(op, arg);
  const scope = (s) => ({ sessionKey: s.key, project: s.continuity?.project });
  function warning(s) {
    s.journalWarning = true;
    if (s === current) {
      paintScope(s);
    }
  }
  function paintScope(s) {
    const c = s.continuity;
    el("continuity").hidden = sample();
    el("continuity").dataset.live = String(
      Boolean(c?.enabled) && !s.journalWarning,
    );
    el("scope-name").textContent = s.journalWarning
      ? "Check memory"
      : c?.enabled
        ? c.project + (c.share ? " · Recall" : " · Local")
        : "Continuity";
    el("continuity").title = s.journalWarning
      ? "Memory access failed. See Local engine → Memory diagnostics."
      : c?.enabled
        ? c.project +
          " · " +
          (c.share
            ? "Relevant text can be sent with messages"
            : "Local journal only")
        : "Remember this objective";
  }
  function settingsFor(s) {
    if (!s.configured) {
      s.configured = request("continuitySettings", {
        sessionKey: s.key,
        fresh: !sessions.has(s.key),
      })
        .then((c) => {
          s.continuity = c;
          return c;
        })
        .catch(() => {
          warning(s);
          s.configured = null;
          return null;
        });
    }
    return s.configured;
  }
  function hide() {
    shown = null;
    panel.hidden = true;
    generation++;
  }
  function display(s, info) {
    if (!info) {
      hide();
      return;
    }
    shown = { s, info };
    el("note-quote").textContent = info.text;
    el("note-reason").textContent = info.reason;
    el("note-source").textContent =
      info.id === "priority"
        ? "Personal priority"
        : info.kind + " · " + new Date(info.at).toLocaleDateString();
    el("note-done").hidden = info.kind !== "intention";
    panel.hidden = false;
  }
  async function check(s, q) {
    const n = ++generation;
    if (
      !s.continuity?.enabled ||
      !s.continuity.interrupt ||
      s !== current ||
      sample()
    ) {
      hide();
      return;
    }
    try {
      const info = await request("advise", {
        ...scope(s),
        query: q,
        fresh: !sessions.has(s.key),
      });
      if (n !== generation || current !== s || q !== prompt.value.trim()) {
        return;
      }
      if (!info && shown?.info.kind === "intention") {
        return;
      }
      display(s, info);
      return info;
    } catch {
      warning(s);
    }
  }
  function activate() {
    const s = current;
    if (s === selected) {
      return;
    }
    hide();
    clearTimeout(timer);
    selected = s;
    paintScope(s);
    if (sample()) {
      return;
    }
    settingsFor(s).then((c) => {
      if (s !== current || !c) {
        return;
      }
      paintScope(s);
      if (c.enabled && !s.run) {
        void check(s, prompt.value.trim());
      }
    });
  }
  document.addEventListener("objective-changed", activate);
  activate();
  prompt.addEventListener("input", () => {
    clearTimeout(timer);
    generation++;
    if (!current.continuity?.enabled || !current.continuity.interrupt) {
      return;
    }
    timer = setTimeout(() => void check(current, prompt.value.trim()), 500);
  });
  function due() {
    if (
      !document.hidden &&
      !shown &&
      !prompt.value.trim() &&
      !document.querySelector("dialog[open]") &&
      !current.run &&
      current.continuity?.enabled
    ) {
      void check(current, "");
    }
  }
  setInterval(due, 60000);
  document.addEventListener("visibilitychange", due);
  async function dismiss(action) {
    if (!shown) {
      return;
    }
    const { s, info } = shown;
    hide();
    try {
      if (action === "done") {
        await request("revise", { ...scope(s), id: info.id, state: "done" });
      } else {
        await request("snooze", {
          ...scope(s),
          id: info.id,
          day: action === "day",
          fresh: !sessions.has(s.key),
        });
      }
    } catch {
      warning(s);
    }
  }
  el("note-close").addEventListener("click", () => dismiss("close"));
  el("note-done").addEventListener("click", () => dismiss("done"));
  el("note-snooze").addEventListener("click", () => dismiss("day"));
  el("note-review").addEventListener("click", () => {
    if (shown?.info.id === "priority") {
      el("continuity").click();
    } else {
      window.journalUI.open(current.continuity.project, shown?.info.id);
    }
  });
  el("conversations").addEventListener("click", () =>
    window.journalUI.open(
      el("project-filter").value || current.continuity?.project || "",
    ),
  );
  document.addEventListener("journal-erased", ({ detail }) => {
    const s = sessions.get(detail.sessionKey);
    if (s) {
      s.continuity = null;
      s.configured = null;
      s.journalRun = null;
    }
    hide();
    paintScope(current);
  });
  document.addEventListener("journal-revised", () => hide());
  window.resumeJournal = (project, key, title) => {
    const s = sessions.get(key) || make(key, title);
    sessions.set(key, s);
    el("memories").close();
    select(s);
    save();
    if (!connected()) {
      notify(
        s,
        "Reconnect and sign in to continue. Local history is available in Memory.",
      );
    }
    prompt.focus();
  };
  el("continuity").addEventListener("click", async () => {
    const s = current;
    if (sample() || options.open) {
      return;
    }
    const c = await settingsFor(s);
    if (s !== current) {
      return;
    }
    if (!c) {
      el("settings").click();
      el("diagnostics").click();
      return;
    }
    el("co-project").value = c.project || s.memoryProject || s.autoRecall || "";
    el("co-project").disabled = c.bound || Boolean(s.run);
    el("co-interrupt").checked = c.interrupt;
    el("co-share").checked = c.share;
    el("co-priority").value = c.priority;
    el("co-extra").open = false;
    el("co-default").checked =
      Boolean(c.defaultProject) && c.defaultProject === el("co-project").value;
    el("co-warning").textContent = s.journalWarning
      ? "A memory operation failed. Check Local engine → Memory diagnostics."
      : "";
    el("co-off").hidden = !c.enabled;
    el("co-save").textContent = c.enabled
      ? "Save changes"
      : "Start remembering";
    options.showModal();
    try {
      const projects = await request("journalProjects", {});
      el("co-projects").replaceChildren(
        ...projects.map((r) => new Option(r.project, r.project)),
      );
    } catch {
      warning(s);
    }
  });
  el("co-cancel").addEventListener("click", () => options.close());
  async function configure(enabled) {
    const s = current;
    const project = enabled
      ? el("co-project").value.trim()
      : s.continuity.project;
    const defaults = enabled && el("co-default").checked;
    el("co-save").disabled = el("co-off").disabled = true;
    try {
      const c = await request("configure", {
        sessionKey: s.key,
        project,
        enabled,
        interrupt: el("co-interrupt").checked,
        share: el("co-share").checked,
        priority: el("co-priority").value,
        defaultNew: defaults,
      });
      s.continuity = c;
      s.configured = Promise.resolve(c);
      s.journalWarning = false;
      if (!enabled) {
        s.journalRun = null;
      }
      if (s === current) {
        options.close();
        hide();
        paintScope(s);
        if (enabled) {
          void check(s, prompt.value.trim());
        }
      }
    } catch (err) {
      el("co-warning").textContent = failure(err);
    } finally {
      el("co-save").disabled = el("co-off").disabled = false;
    }
  }
  el("co-off").addEventListener("click", () => configure(false));
  el("co-save").addEventListener("click", () => configure(true));
  function planFor(s) {
    const list = Array.isArray(s.card?.steps) ? s.card.steps : [];
    return list
      .slice(0, 50)
      .map(
        (x) => String(x?.status || "pending") + " · " + String(x?.step || ""),
      )
      .join("\n")
      .slice(0, 16000);
  }
  async function write(s, role, text, status, turnId = s.journalRun) {
    if (!s.continuity?.enabled || !turnId) {
      return;
    }
    try {
      const saved = await request("journalWrite", {
        ...scope(s),
        role,
        text: text.replaceAll("\0", "").slice(0, 131072),
        status,
        turnId,
        title: s.title,
        plan: role === "user" ? "" : planFor(s),
      });
      if (saved.disabled) {
        warning(s);
      } else {
        s.continuity.bound = true;
      }
    } catch {
      warning(s);
    }
  }
  async function prepareJournal(s) {
    const c = await settingsFor(s);
    if (!c?.enabled || s !== current) {
      return;
    }
    if (!sessions.has(s.key) && !c.bound) {
      const applied = await request("configure", {
        sessionKey: s.key,
        project: c.project,
        enabled: true,
        share: c.share,
        interrupt: c.interrupt,
      });
      s.continuity = applied;
      s.configured = Promise.resolve(applied);
    }
  }
  async function before(s, text) {
    clearTimeout(timer);
    const c = await settingsFor(s);
    if (!c?.enabled || s !== current) {
      return true;
    }
    try {
      await prepareJournal(s);
      const seen = shown?.info.id;
      const info = await check(s, text);
      if (
        info &&
        info.id !== seen &&
        ["goal", "decision", "preference"].includes(info.kind)
      ) {
        el("note-reason").textContent = info.reason + " Send again to proceed.";
        prompt.focus();
        return false;
      }
      if (info && info.kind !== "intention") {
        await dismiss("close");
      }
    } catch {
      warning(s);
    }
    return true;
  }
  function start(s, run, text) {
    s.journalRun = s.continuity?.enabled ? run : null;
    s.previousPlan = "";
    return write(s, "user", text, "running");
  }
  function checkpoint(s) {
    if (!s.journalRun) {
      return;
    }
    const plan = planFor(s);
    if (plan && plan !== s.previousPlan) {
      s.previousPlan = plan;
      void write(
        s,
        "checkpoint",
        "",
        s.run ? "running" : s.journalStatus || "interrupted",
        crypto.randomUUID(),
      );
    }
  }
  function end(s, text, status) {
    if (!s.journalRun) {
      return;
    }
    s.journalStatus = status;
    void write(
      s,
      status === "done" && text.trim() ? "assistant" : "checkpoint",
      status === "done" ? text : "",
      status,
    );
    if (
      s === current &&
      text &&
      status === "done" &&
      !prompt.value.trim() &&
      !shown &&
      s.continuity?.interrupt
    ) {
      const n = ++generation;
      void request("advise", { ...scope(s), query: text.slice(0, 8000) })
        .then((info) => {
          if (
            n === generation &&
            current === s &&
            info?.kind === "intention" &&
            !prompt.value.trim()
          ) {
            display(s, info);
          }
        })
        .catch(() => warning(s));
    }
  }
  async function reconcile(s) {
    const c = await settingsFor(s);
    if (!c?.enabled) {
      return;
    }
    try {
      const row = await request("resumeState", scope(s));
      if (!row || !s.continuity?.enabled) {
        return;
      }
      if (!s.card && row.plan) {
        s.card = {
          steps: row.plan.split("\n").map((line) => {
            const [status, ...step] = line.split(" · ");
            return { status, step: step.join(" · ") };
          }),
        };
        s.card.markdown =
          "Last saved checklist. Verify the current state before resuming work.";
        if (s === current) {
          checklist();
        }
      }
      if (
        row.last?.role !== "user" ||
        !["running", "interrupted"].includes(row.status)
      ) {
        return;
      }
      const last = s.messages.findLastIndex((m) => m.role === "user");
      if (
        last < 0 ||
        originalMessage(rowText(s.messages[last])) !== row.last.text
      ) {
        return;
      }
      s.journalRun = row.last.turnId;
      const response = s.messages
        .slice(last + 1)
        .findLast((m) => m.role === "assistant" && rowText(m));
      if (!s.run && response) {
        end(s, rowText(response), "done");
      } else if (!s.run && row.status === "running") {
        end(s, "", "interrupted");
        notify(
          s,
          "Previous run interrupted. Review the saved checklist before continuing.",
        );
      }
    } catch {
      warning(s);
    }
  }
  window.bridgeContinuity = {
    settingsFor,
    prepareJournal,
    voiceTurn: (s, row, key) => write(s, row.role, row.text, "done", key),
    voiceAdvice: (s, query) => request("advise", { ...scope(s), query }),
    voiceDismiss: (s, id) => request("snooze", { ...scope(s), id }),
    warning,
    before,
    start,
    end,
    checkpoint,
    reconcile,
  };
  const health = el("health-dialog");
  function size(n) {
    return n == null
      ? "Unavailable"
      : (n / 1024 / 1024).toLocaleString(undefined, {
          maximumFractionDigits: 1,
        }) + " MB";
  }
  async function report(deep = false) {
    const body = el("health-report");
    el("health-deep").disabled = true;
    el("health-message").textContent = "";
    body.replaceChildren(
      node(
        "p",
        "",
        deep ? "Checking the database and indexes…" : "Reading diagnostics…",
      ),
    );
    try {
      const r = await request(deep ? "healthCheck" : "metrics", {});
      const badge = node(
        "strong",
        r.status === "ok" ? "healthy" : "caution",
        r.status === "ok" ? "No warnings detected" : "Review recommended",
      );
      const lines = [
        ["Local database", size(r.sizeBytes)],
        ["Disk space available", size(r.freeBytes)],
        ["Operations · " + r.retentionDays + " days", r.operations],
        ["Failed · slow", r.failures + " · " + r.slow],
        ["Session errors", r.sessionErrors],
        [
          "Last integrity check",
          r.deepCheckedAt
            ? new Date(r.deepCheckedAt).toLocaleString()
            : "Pending",
        ],
      ];
      const grid = node("dl", "");
      for (const [title, value] of lines) {
        grid.append(node("dt", "", title), node("dd", "", String(value)));
      }
      body.replaceChildren(
        badge,
        grid,
        ...r.warnings.map((w) => node("p", "caution", w)),
      );
    } catch {
      body.replaceChildren(
        node(
          "p",
          "caution",
          "The local database could not be read. Check storage and folder permissions. Preserve the memory folder before troubleshooting.",
        ),
      );
    } finally {
      el("health-deep").disabled = false;
    }
  }
  el("diagnostics").addEventListener("click", () => {
    health.showModal();
    void report();
  });
  el("health-close").addEventListener("click", () => health.close());
  el("health-deep").addEventListener("click", () => report(true));
  el("health-export").addEventListener("click", async () => {
    try {
      el("health-message").textContent = (await request("exportHealth"))
        ? "Saved a local report."
        : "";
    } catch (e) {
      el("health-message").textContent = failure(e);
    }
  });
})();
