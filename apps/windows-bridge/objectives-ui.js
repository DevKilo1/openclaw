"use strict";
(() => {
  const open = el("missions"),
    panel = el("missions-panel");
  const statuses = {
    planning: "Planning",
    approval: "Needs approval",
    queued: "Queued",
    working: "Working",
    testing: "Testing",
    reviewing: "Reviewing",
    paused: "Paused",
    blocked: "Blocked",
    done: "Complete",
    cancelled: "Cancelled",
    failed: "Failed",
  };
  const finished = (j) => ["done", "failed", "cancelled"].includes(j.phase);
  const attention = (j) => ["approval", "blocked"].includes(j.phase);
  const call = (op, args = {}) => api.objectives(op, args);
  const make = (tag, cls, ...children) => {
    const item = node(tag, cls);
    item.append(...children);
    return item;
  };
  const identify = (item, name) => {
    item.id = "obj-" + name;
    return item;
  };
  const button = (name, label, fn, cls = "") => {
    const b = identify(node("button", cls, label), name);
    b.type = "button";
    b.addEventListener("click", fn);
    return b;
  };
  function icon(d) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  }
  const target = () =>
    icon("M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM15 9l-2 5-5 2 2-5 5-2Z");
  const folderIcon = () =>
    icon(
      "M2.5 6a2 2 0 0 1 2-2H9l2.5 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2ZM3 10h18",
    );
  const bubble = node("span", "obj-bubble");
  bubble.hidden = true;
  open.replaceChildren(target(), "Autopilot", bubble);
  const badge = identify(node("span", "obj-connect"), "connection");
  const close = button("close", "×", () => panel.close(), "square");
  close.setAttribute("aria-label", "Close Autopilot");
  const create = button("new", "New objective", () => choose(null), "outline");
  create.prepend(icon("M12 5v14M5 12h14"));
  const queue = identify(node("div", "obj-scroll"), "queue");
  const sidebar = make(
    "div",
    "obj-sidebar",
    create,
    queue,
    node(
      "p",
      "obj-caption",
      "Keep Bridge running and this PC awake to continue work.",
    ),
  );
  const content = identify(node("div", "obj-scroll"), "content");
  const actions = identify(node("div", "obj-actions"), "actions");
  const warning = identify(node("div", "obj-warning"), "warning");
  warning.setAttribute("role", "alert");
  const detail = node("div", "obj-detail");
  detail.append(content, warning, actions);
  panel.replaceChildren(
    make("div", "obj-top", target(), node("h2", "", "Autopilot"), badge, close),
    make("div", "obj-layout", sidebar, detail),
  );
  let state,
    selected,
    draft,
    stamp,
    queueStamp,
    seq = 0,
    timer,
    refreshTimer,
    mutating = false;
  function report(e) {
    warning.textContent = e ? failure(e) : "";
  }
  function duration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s >= 86400) {
      return Math.floor(s / 86400) + "d " + Math.floor((s / 3600) % 24) + "h";
    }
    if (s >= 3600) {
      return Math.floor(s / 3600) + "h " + Math.floor((s / 60) % 60) + "m";
    }
    if (s >= 60) {
      return Math.floor(s / 60) + "m " + (s % 60) + "s";
    }
    return s + "s";
  }
  const dateLabel = (at) =>
    new Date(at).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  function status(j) {
    const label = node("span", "obj-status", statuses[j.phase] || j.phase);
    label.dataset.phase = j.phase;
    return label;
  }
  function choose(id) {
    selected = id;
    stamp = null;
    report();
    display();
    content.scrollTop = 0;
    if (!id) {
      el("obj-goal")?.focus();
    }
  }
  function renderQueue() {
    const signature = JSON.stringify([
      selected,
      ...state.jobs.map((j) => [j.id, j.phase, j.goal]),
    ]);
    if (signature === queueStamp) {
      return;
    }
    queueStamp = signature;
    const rows = [];
    function group(title, jobs) {
      if (!jobs.length) {
        return;
      }
      rows.push(node("div", "obj-kicker", title + " · " + jobs.length));
      for (const j of jobs) {
        const entry = make(
          "button",
          "obj-entry",
          node("span", "obj-short", j.goal),
          make(
            "span",
            "obj-row",
            status(j),
            node("small", "", dateLabel(j.times.startedAt)),
          ),
        );
        entry.dataset.id = j.id;
        entry.setAttribute("aria-current", String(selected === j.id));
        entry.addEventListener("click", () => choose(j.id));
        rows.push(entry);
      }
    }
    group("Needs you", state.jobs.filter(attention));
    group(
      "Open",
      state.jobs.filter((j) => !finished(j) && !attention(j)),
    );
    group("History", state.jobs.filter(finished));
    if (!rows.length) {
      rows.push(
        node("div", "obj-kicker", "How it works"),
        ...[
          "Describe a result and choose its folder.",
          "Check the plan and grant access once.",
          "Come back for the report and time breakdown.",
        ].map((line, i) =>
          make(
            "div",
            "obj-intro",
            node("span", "", String(i + 1)),
            node("p", "", line),
          ),
        ),
      );
    }
    const top = queue.scrollTop;
    queue.replaceChildren(...rows);
    queue.scrollTop = top;
  }
  async function refresh(afterChange = false) {
    if (mutating && !afterChange) {
      return;
    }
    const id = ++seq;
    try {
      const next = await call("list");
      if (id !== seq) {
        return;
      }
      state = next;
      const count = state.jobs.filter(attention).length;
      bubble.hidden = !count;
      bubble.textContent = String(count);
      open.title = count
        ? count +
          (count === 1
            ? " objective needs attention"
            : " objectives need attention")
        : "Plan and track autonomous work";
      if (!panel.open || (mutating && !afterChange)) {
        return;
      }
      display();
    } catch (e) {
      if (panel.open && id === seq) {
        report(e);
      }
    }
  }
  async function act(op, args) {
    if (mutating) {
      return;
    }
    mutating = true;
    seq++;
    detail.inert = true;
    sidebar.inert = true;
    report();
    try {
      if (op === "create" && args.sessionKey && args.project) {
        const session = current;
        await window.bridgeContinuity.prepareJournal(session);
        if (
          current !== session ||
          session.key !== args.sessionKey ||
          !session.continuity?.enabled ||
          session.continuity.project !== args.project
        ) {
          throw new Error(
            "Continuity settings changed. Review the project and try again.",
          );
        }
      }
      const result = await call(op, args);
      if (op !== "pick") {
        stamp = null;
        actions.replaceChildren();
      }
      if (op === "pick" && result) {
        draft.root = result.root;
        stamp = null;
      } else if (op === "create") {
        selected = result.id;
        draft = null;
        stamp = null;
      } else if (op === "remove") {
        selected = undefined;
        stamp = null;
      }
    } catch (e) {
      report(e);
    } finally {
      await refresh(true);
      mutating = false;
      detail.inert = false;
      sidebar.inert = false;
    }
  }
  function form() {
    draft ??= { root: state.workspace, goal: "", limit: "18", deadline: "" };
    const goal = identify(node("textarea"), "goal");
    goal.value = draft.goal;
    goal.maxLength = 6000;
    goal.rows = 4;
    goal.placeholder = "Describe the outcome and how to check it…";
    goal.setAttribute("aria-label", "Objective");
    const title = make(
      "div",
      "obj-row",
      node("h3", "", "What should Bridge finish?"),
    );
    const promptText = sample() ? "" : el("prompt").value.trim();
    if (promptText && promptText.length <= goal.maxLength) {
      const copy = button(
        "draft",
        "Use chat draft",
        () => {
          goal.value = promptText;
          draft.goal = goal.value;
          copy.hidden = true;
          goal.focus();
        },
        "obj-link",
      );
      copy.hidden = Boolean(draft.goal);
      goal.addEventListener("input", () => {
        copy.hidden = Boolean(goal.value);
      });
      title.append(copy);
    }
    const location = make(
      "span",
      "obj-path",
      folderIcon(),
      node("span", "", draft.root),
    );
    location.title = draft.root;
    const pick = button(
      "folder",
      "Choose folder",
      () => act("pick"),
      "outline",
    );
    const limit = identify(node("input"), "limit");
    limit.type = "number";
    limit.min = "4";
    limit.max = "60";
    limit.value = draft.limit;
    limit.required = true;
    const deadline = identify(node("input"), "deadline");
    deadline.type = "datetime-local";
    deadline.value = draft.deadline;
    const row = make(
      "div",
      "obj-fields",
      make("label", "", "Model turns · 4–60", limit),
      make("label", "", "Deadline · optional, local time", deadline),
    );
    goal.addEventListener("input", () => {
      draft.goal = goal.value;
    });
    limit.addEventListener("input", () => {
      draft.limit = limit.value;
    });
    deadline.addEventListener("input", () => {
      draft.deadline = deadline.value;
    });
    const submit = button(
      "plan",
      state.ready ? "Make a plan" : "Queue planning",
      () => {
        if (!goal.value.trim()) {
          goal.focus();
          return report(new Error("Describe what you want Bridge to finish."));
        }
        if (!limit.reportValidity() || !deadline.reportValidity()) {
          return;
        }
        const deadlineAt = deadline.value
          ? new Date(deadline.value).getTime()
          : undefined;
        if (
          deadlineAt !== undefined &&
          (!Number.isFinite(deadlineAt) || deadlineAt <= Date.now())
        ) {
          report(new Error("Choose a future deadline or leave it empty."));
          deadline.focus();
          return;
        }
        void act("create", {
          root: draft.root,
          goal: goal.value.trim(),
          limit: Number(limit.value),
          deadlineAt,
          sessionKey: sample() ? undefined : current?.key,
          project: current?.continuity?.enabled
            ? current.continuity.project
            : undefined,
        });
      },
      "primary",
    );
    const project =
      current?.continuity?.enabled && !sample()
        ? current.continuity.project
        : null;
    content.replaceChildren(
      node(
        "div",
        "obj-kicker",
        project ? "New objective · " + project : "New objective",
      ),
      title,
      goal,
      node("h4", "", "Working folder"),
      make("div", "obj-folder", location, pick),
      node(
        "p",
        "obj-caption",
        "Choose a trusted folder. You’ll approve file access after reviewing the plan.",
      ),
      row,
      make(
        "div",
        "obj-info",
        icon("M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5M12 8v.2"),
        node(
          "p",
          "",
          "Bridge saves the objective locally and sends it to your signed-in model for planning. Leave out secrets. Planning uses your allowance and has no tools.",
        ),
      ),
    );
    actions.replaceChildren(
      node("span", "obj-caption", "Review permissions before work starts."),
      submit,
    );
  }
  function permissions(j) {
    const options = node("div", "obj-options");
    function check(id, label, sub, recommended) {
      const input = identify(node("input"), id);
      input.type = "checkbox";
      const title = node("strong", "", label);
      if (recommended) {
        title.append(node("small", "obj-suggest", "Suggested"));
      }
      options.append(
        make(
          "label",
          "obj-option",
          input,
          make("span", "", title, node("small", "", sub)),
        ),
      );
      return input;
    }
    const suggest = j.suggested || {};
    const read = check(
      "read",
      "Read files",
      "Share selected project text with the model.",
      suggest.read,
    );
    const write = check(
      "write",
      "Write files",
      "Create and edit files in this folder.",
      suggest.write,
    );
    const commit = check(
      "checkpoint",
      "Commit locally",
      "Save the objective’s verified changes in Git.",
      suggest.commit,
    );
    const test = identify(node("select"), "test");
    test.add(new Option("No project command", ""));
    for (const name of j.tests) {
      test.add(
        new Option(name === suggest.test ? name + " (suggested)" : name, name),
      );
    }
    const testRisk = node(
      "p",
      "obj-risk",
      "Runs project code, including agent edits, with your Windows account’s access outside this folder. Bridge may repeat this check after repairs. Only approve trusted code.",
    );
    function sync() {
      if (!read.checked) {
        write.checked = false;
        test.value = "";
      }
      if (!write.checked) {
        commit.checked = false;
      }
      write.disabled = !read.checked;
      test.disabled = !read.checked;
      commit.disabled = !write.checked;
      testRisk.hidden = !test.value;
      const names = [
        read.checked && "Read",
        write.checked && "Write",
        commit.checked && "Git",
        test.value && "Test",
      ].filter(Boolean);
      jump.textContent = names.length ? names.join(" · ") : "Review access";
      approve.textContent = read.checked
        ? "Approve & start"
        : "Start without files";
    }
    read.addEventListener("change", sync);
    write.addEventListener("change", sync);
    commit.addEventListener("change", sync);
    test.addEventListener("change", () => {
      sync();
      if (test.value) {
        testRisk.scrollIntoView({ block: "nearest" });
      }
    });
    const approve = button(
      "approve",
      "Approve & start",
      () => {
        const grants = {
          read: read.checked,
          write: write.checked,
          commit: commit.checked,
          test: test.value,
        };
        void act("approve", { id: j.id, grants });
      },
      "primary",
    );
    const allow = button(
      "files",
      "Allow read & write",
      () => {
        read.checked = true;
        write.checked = true;
        sync();
      },
      "obj-link",
    );
    const clear = button(
      "clear",
      "Clear all",
      () => {
        read.checked = false;
        sync();
      },
      "obj-link",
    );
    const title = make(
      "div",
      "obj-row",
      node("h4", "", "Access for this objective"),
      allow,
      clear,
    );
    if (j.tests.length) {
      options.append(
        make(
          "label",
          "obj-test-row",
          node("strong", "", "Project check"),
          test,
        ),
        testRisk,
      );
    }
    const section = make("div", "obj-permissions", title, options);
    if (j.reason) {
      section.insertBefore(node("p", "obj-caption", j.reason), options);
    }
    content.append(section);
    const jump = button(
      "access",
      "Review access",
      () => {
        section.scrollIntoView({ block: "center" });
        read.focus({ preventScroll: true });
      },
      "obj-link",
    );
    jump.title = "Review selected permissions";
    sync();
    actions.append(jump, approve);
  }
  function confirmAction(j, remove) {
    const previous = [...actions.children];
    const back = button(
      "back",
      "Back",
      () => actions.replaceChildren(...previous),
      "outline",
    );
    const confirm = button(
      "confirm",
      remove ? "Delete record" : "Cancel objective",
      () => act(remove ? "remove" : "cancel", { id: j.id }),
      "obj-danger",
    );
    actions.replaceChildren(
      node(
        "span",
        "obj-caption",
        remove
          ? "Erase this local objective and its timing history? Files will stay in place."
          : "Stop this objective? Changes already made will remain.",
      ),
      back,
      confirm,
    );
    back.focus();
  }
  function controls(j) {
    const remove = finished(j);
    const cancel = button(
      remove ? "delete" : "cancel",
      remove ? "Delete record" : "Cancel",
      () => confirmAction(j, remove),
      "obj-quiet",
    );
    actions.replaceChildren(
      cancel,
      node("span", "obj-caption", j.used + " / " + j.limit + " model turns"),
    );
    if (["paused", "blocked"].includes(j.phase)) {
      actions.append(
        button(
          "resume",
          "Resume",
          () => act("resume", { id: j.id }),
          "primary",
        ),
      );
    } else if (
      ["queued", "planning", "working", "testing", "reviewing"].includes(
        j.phase,
      )
    ) {
      actions.append(
        button("pause", "Pause", () => act("pause", { id: j.id }), "outline"),
      );
    }
  }
  function checklist(j) {
    const rows = j.checklist ?? j.steps;
    const count = rows.filter((s) => s.status === "completed").length;
    const bar = node("progress");
    bar.max = rows.length;
    bar.value = count;
    bar.setAttribute("aria-label", "Completed steps");
    const list = identify(node("ol"), "steps");
    for (const step of rows) {
      const mark = node("span", "marker");
      if (step.status === "completed") {
        mark.append(icon("m5 12 4 4 10-10"));
      }
      const row = make(
        "li",
        step.status === "active" ? "in_progress" : step.status,
        mark,
        node("span", "", step.title),
      );
      row.setAttribute("aria-label", step.title + " · " + step.status);
      list.append(row);
    }
    content.append(
      make(
        "div",
        "obj-row",
        node("h4", "", j.checklist ? "Live checklist" : "Work plan"),
        bar,
        node("span", "obj-caption", count + " of " + rows.length),
      ),
      list,
    );
    if (j.checklist) {
      const work = make(
        "details",
        "obj-history",
        node("summary", "", "Original work plan"),
      );
      const items = node("ol");
      for (const step of j.steps) {
        const item = node(
          "li",
          step.status === "active" ? "in_progress" : step.status,
          step.title,
        );
        item.setAttribute("aria-label", step.title + " · " + step.status);
        items.append(item);
      }
      work.append(items);
      content.append(work);
    }
  }
  function timing(j) {
    const f = j.forecast;
    const stats = node("div", "obj-metrics");
    function metric(key, label) {
      const value = node("strong");
      value.dataset.time = key;
      stats.append(make("div", "", node("small", "", label), value));
    }
    metric("elapsedMs", "Elapsed");
    metric("activeMs", "Active");
    metric("approvalMs", "Approval wait");
    metric("testingMs", "Testing");
    content.append(stats);
    const note = [];
    if (f?.samples && Number.isFinite(f.expectedMs)) {
      note.push(
        "Typical active time " +
          duration(f.expectedMs) +
          " across " +
          f.samples +
          " similar " +
          (f.samples === 1 ? "run" : "runs"),
      );
      if (!finished(j) && f.remainingMs > 0) {
        note.push("about " + duration(f.remainingMs) + " left");
      }
    }
    if (j.deadlineAt) {
      note.push("Deadline " + dateLabel(j.deadlineAt));
    }
    if (note.length) {
      content.append(node("p", "obj-forecast", note.join(" · ")));
    }
    if (!finished(j) && (f?.stalled || f?.overdue)) {
      content.append(
        node(
          "p",
          "obj-alert",
          f.stalled
            ? "This step has gone longer than expected without progress."
            : "Active time exceeds the estimate.",
        ),
      );
    }
  }
  function tick() {
    if (!panel.open || !state || !selected) {
      return;
    }
    const j = state.jobs.find((row) => row.id === selected);
    if (!j) {
      return;
    }
    const advance = finished(j)
      ? 0
      : Math.min(Math.max(0, Date.now() - state.now), 5000);
    for (const cell of content.querySelectorAll("[data-time]")) {
      const key = cell.dataset.time;
      const active = ["planning", "working", "testing", "reviewing"].includes(
        j.phase,
      );
      const running =
        key === "elapsedMs" ||
        key === "sinceProgressMs" ||
        key === j.phase + "Ms" ||
        (active && ["activeMs", "agentMs"].includes(key));
      const ms = j.times[key];
      const value = Number.isFinite(ms)
        ? duration(ms + (running ? advance : 0))
        : "—";
      if (cell.textContent !== value) {
        cell.textContent = value;
      }
    }
  }
  function breakdown(j) {
    const body = identify(
      make(
        "details",
        "obj-history",
        node("summary", "", "Time breakdown & activity"),
      ),
      "history",
    );
    const fields = node("div", "obj-totals");
    for (const [key, label] of Object.entries({
      planningMs: "Planning",
      workingMs: "Working",
      reviewingMs: "Reviewing",
      agentMs: "Agent effort",
      queuedMs: "In queue",
      pausedMs: "Paused",
      blockedMs: "Blocked",
      unknownMs: "Unobserved",
      sinceProgressMs: "Since progress",
    })) {
      const value = node("strong");
      value.dataset.time = key;
      fields.append(make("div", "", node("small", "", label), value));
    }
    body.append(
      fields,
      node(
        "p",
        "obj-caption",
        "Active time includes planning, work, testing and review. Agent effort can include overlapping work.",
      ),
    );
    for (const row of j.timeline.toReversed()) {
      const at = node("time", "", dateLabel(row.at));
      at.title = new Date(row.at).toLocaleString();
      body.append(make("div", "obj-record", at, node("span", "", row.label)));
    }
    content.append(body);
  }
  function renderJob(j) {
    const title = make(
      "div",
      "obj-row",
      status(j),
      node("span", "obj-caption", "Started " + dateLabel(j.times.startedAt)),
    );
    const root = make(
      "div",
      "obj-path",
      folderIcon(),
      node("span", "", j.root),
    );
    root.title = j.root;
    const goal = node("h3", "obj-goal", j.goal);
    content.replaceChildren(title, goal, root);
    controls(j);
    if (j.phase !== "approval") {
      timing(j);
    } else {
      root.classList.add("obj-approval-root");
    }
    if (j.detail && j.detail !== j.result) {
      content.append(
        node(
          "p",
          attention(j) || j.phase === "failed" ? "obj-alert" : "obj-activity",
          j.detail,
        ),
      );
    }
    if (j.steps.length) {
      checklist(j);
    }
    if (j.phase === "approval") {
      permissions(j);
      timing(j);
    }
    if (j.result) {
      content.append(
        node("h4", "", "Report"),
        identify(node("p", "obj-report", j.result), "result"),
      );
    }
    if (j.changes.length) {
      const files = make(
        "details",
        "obj-history",
        node("summary", "", "Changed files · " + j.changes.length),
      );
      for (const change of j.changes) {
        files.append(node("div", "obj-file", change.path));
      }
      content.append(files);
    }
    if (j.commit) {
      content.append(node("p", "obj-caption", "Local commit " + j.commit));
    }
    if (j.grants && j.phase !== "approval") {
      const g = j.grants;
      const parts = [
        g.read ? "Read files" : "No files",
        g.write && "Write files",
        g.commit && "Local commit",
        g.test,
      ].filter(Boolean);
      content.append(
        node("p", "obj-caption", "Approved · " + parts.join(" · ")),
      );
    }
    breakdown(j);
  }
  function display() {
    if (!state) {
      return;
    }
    badge.textContent = state.ready ? "Connected" : "Waiting for sign-in";
    badge.dataset.ready = String(state.ready);
    const jobs = state.jobs;
    if (selected !== null && !jobs.some((j) => j.id === selected)) {
      selected =
        (jobs.find(attention) || jobs.find((j) => !finished(j)) || jobs[0])
          ?.id ?? null;
    }
    renderQueue();
    const j = jobs.find((job) => job.id === selected);
    const signature = j
      ? JSON.stringify([
          j.id,
          j.phase,
          j.used,
          j.steps,
          j.checklist,
          j.result,
          j.detail,
          j.commit,
          j.changes,
          j.phase === "approval" ? null : j.timeline,
          j.grants,
          j.forecast?.stalled,
          j.forecast?.overdue,
          j.tests,
          j.suggested,
          j.reason,
        ])
      : "new";
    if (stamp !== signature) {
      const top = stamp ? content.scrollTop : 0;
      const expanded = stamp
        ? [...content.querySelectorAll("details")].map((item) => item.open)
        : [];
      if (j) {
        renderJob(j);
      } else {
        form();
      }
      content.querySelectorAll("details").forEach((item, i) => {
        item.open = Boolean(expanded[i]);
      });
      content.scrollTop = top;
      stamp = signature;
    }
    if (!j && el("obj-plan")) {
      el("obj-plan").textContent = state.ready
        ? "Make a plan"
        : "Queue planning";
    }
    tick();
  }
  open.addEventListener("click", () => {
    if (panel.open) {
      return;
    }
    stamp = null;
    content.replaceChildren();
    actions.replaceChildren();
    clearInterval(timer);
    clearInterval(refreshTimer);
    panel.showModal();
    report();
    void refresh();
    timer = setInterval(tick, 1000);
    refreshTimer = setInterval(() => {
      if (!mutating) {
        void refresh();
      }
    }, 5000);
  });
  panel.addEventListener("close", () => {
    if (panel.open) {
      return;
    }
    clearInterval(timer);
    clearInterval(refreshTimer);
  });
  let pending;
  api.onObjectives(() => {
    if (pending) {
      return;
    }
    pending = setTimeout(() => {
      pending = null;
      void refresh();
    }, 150);
  });
  void refresh();
})();
