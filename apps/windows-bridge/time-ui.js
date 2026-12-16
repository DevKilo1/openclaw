"use strict";
(() => {
  const date = (at) =>
    new Date(at).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  function ago(at, now) {
    const minutes = Math.floor(Math.abs(now - at) / 60000);
    if (!minutes) {
      return "Just now";
    }
    const [size, unit] =
      minutes >= 1440
        ? [1440, "day"]
        : minutes >= 60
          ? [60, "hour"]
          : [1, "minute"];
    const sign = at < now ? -1 : 1;
    return new Intl.RelativeTimeFormat(undefined, { numeric: "always" }).format(
      sign * Math.floor(minutes / size),
      unit,
    );
  }
  function open(project) {
    if (!project || el("time-dialog")?.open) {
      return;
    }
    el("time-dialog")?.remove();
    const dialog = node("dialog");
    dialog.id = "time-dialog";
    dialog.setAttribute("aria-labelledby", "time-heading");
    const head = node("div", "mem-top");
    const heading = node("h2", "", "Timeline");
    heading.id = "time-heading";
    const close = node("button", "square", "×");
    close.setAttribute("aria-label", "Close timeline");
    close.id = "time-close";
    close.addEventListener("click", () => dialog.close());
    head.append(
      heading,
      node("span", "local", "On this PC"),
      node("span", "time-project", project),
      close,
    );
    const controls = node("div", "time-controls");
    const input = node("input");
    input.type = "search";
    input.id = "time-search";
    input.placeholder =
      "Try “around the first release”, “HUD last week” or “2026-11 to 2026-12”…";
    input.setAttribute("aria-label", "Search the project timeline");
    input.maxLength = 320;
    const shortcuts = node("div", "time-shortcuts");
    for (const [title, query] of [
      ["Recent", ""],
      ["Today", "today"],
      ["Yesterday", "yesterday"],
      ["This week", "this week"],
      ["Last week", "last week"],
      ["Last month", "last month"],
    ]) {
      const chip = node("button", "", title);
      chip.dataset.query = query;
      chip.addEventListener("click", () => {
        input.value = query;
        load();
        input.focus();
      });
      shortcuts.append(chip);
    }
    const status = node("div", "time-status");
    status.id = "time-status";
    status.setAttribute("role", "status");
    controls.append(input, shortcuts, status);
    const scroll = node("div", "time-scroll");
    scroll.id = "time-results";
    scroll.tabIndex = 0;
    const foot = node(
      "div",
      "time-foot",
      "Recorded dates show when activity was logged. Gaps can include idle time.",
    );
    dialog.append(head, controls, scroll, foot);
    document.body.append(dialog);
    let generation = 0,
      timer;
    dialog.addEventListener("close", () => {
      clearTimeout(timer);
      generation++;
      dialog.remove();
    });
    input.addEventListener("input", () => load(200));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        load();
      }
    });
    dialog.showModal();
    input.focus();
    load();

    function entry(row) {
      const item = node("article", "time-entry");
      item.dataset.kind = row.kind;
      if (row.relation === "Reference") {
        item.classList.add("time-reference");
      }
      const stamp = node("time", "", date(row.at));
      stamp.dateTime = new Date(row.at).toISOString();
      const body = node("div", "time-copy");
      const label =
        row.kind === "conversation"
          ? row.role === "user"
            ? "You"
            : "Bridge"
          : row.kind === "visual"
            ? "Image"
            : "Note";
      const meta = node("div", "time-meta");
      meta.append(node("strong", "", label), stamp);
      if (row.relation) {
        meta.append(node("small", "", row.relation));
      }
      body.append(meta);
      if (row.kind === "conversation") {
        body.append(node("p", "", row.text));
        const resume = node("button", "time-resume", row.title + "  →");
        resume.title = "Resume this objective";
        resume.addEventListener("click", () => {
          dialog.close();
          el("journal")?.close();
          window.resumeJournal(project, row.sessionKey, row.title);
        });
        body.append(resume);
      } else {
        body.append(
          node("p", "", row.title),
          node("small", "", [row.status, row.text].filter(Boolean).join(" · ")),
        );
      }
      item.append(body);
      if (row.kind === "visual") {
        const image = node("img");
        image.alt = "Preview";
        image.width = 96;
        image.height = 62;
        item.append(image);
        window.bridge
          .memory("frame", { id: row.id, thumb: true })
          .then((url) => {
            if (image.isConnected) {
              image.src = url;
            }
          })
          .catch(() => image.remove());
      }
      return item;
    }
    function render(data) {
      if (!data.enabled || data.invalid || data.unresolved) {
        status.textContent = !data.enabled
          ? "Use a project and search without sensitive details."
          : data.invalid
            ? "Check the dates in this range."
            : "No matching reference. Try a shorter milestone name.";
        return;
      }
      const rows = [...data.rows];
      if (data.anchor) {
        rows.push(data.anchor);
      }
      rows.sort((a, b) => (input.value.trim() ? a.at - b.at : b.at - a.at));
      const count = data.rows.length;
      status.textContent = [
        count === 30
          ? "Showing up to 30 matches"
          : count === 1
            ? "1 match"
            : count + " matches",
        data.lastProjectAt != null
          ? "Last conversation " +
            ago(data.lastProjectAt, data.now).toLowerCase()
          : "",
      ]
        .filter(Boolean)
        .join("  ·  ");
      if (data.reminders.length && !input.value.trim()) {
        const box = node("details", "time-due");
        box.append(node("summary", "", "Upcoming and due reminders"));
        for (const reminder of data.reminders) {
          const text = node("p");
          text.append(
            node("strong", "", date(reminder.dueAt) + " · "),
            document.createTextNode(reminder.text),
          );
          box.append(text);
        }
        scroll.append(box);
      }
      if (!rows.length) {
        scroll.append(
          node(
            "p",
            "time-empty",
            "No matching activity. Try a project detail, a date or a different time period.",
          ),
        );
        return;
      }
      scroll.append(...rows.map(entry));
      scroll.scrollTop = 0;
      const reference = scroll.querySelector(".time-reference");
      if (reference) {
        reference.scrollIntoView({ block: "nearest" });
      }
    }
    function load(delay = 0) {
      const ticket = ++generation;
      clearTimeout(timer);
      const query = input.value.trim();
      status.textContent = "Searching…";
      scroll.replaceChildren();
      for (const chip of shortcuts.children) {
        chip.setAttribute(
          "aria-pressed",
          String(chip.dataset.query === query.toLowerCase()),
        );
      }
      timer = setTimeout(async () => {
        try {
          const data = await window.bridge.memory("temporal", {
            project,
            query,
            localOnly: true,
            limit: 30,
          });
          if (dialog.open && ticket === generation) {
            render(data);
          }
        } catch (e) {
          if (dialog.open && ticket === generation) {
            status.textContent = failure(e);
          }
        }
      }, delay);
    }
  }
  window.timeUI = { open };
})();
