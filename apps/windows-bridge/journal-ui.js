"use strict";
(() => {
  const memory = (op, args) => window.bridge.memory(op, args);
  const displayDate = (ts) =>
    new Date(ts).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  const labels = {
    user: "You",
    assistant: "Bridge",
    checkpoint: "Checkpoint",
    goal: "Goal",
    preference: "Preference",
    decision: "Decision",
    procedure: "Procedure",
    intention: "Reminder",
    lesson: "Lesson",
    running: "In progress",
    done: "Done",
    interrupted: "Interrupted",
    failed: "Failed",
    dismissed: "Dismissed",
    active: "Active",
    superseded: "Superseded",
  };
  const label = (key) => labels[key] || key;
  const turnState = (status) =>
    status === "done" ? "Reply saved" : label(status);
  const summary = (text) =>
    text?.replace(
      /^(user|assistant|checkpoint) · /gmu,
      (_, role) => label(role) + " · ",
    );
  const pageSize = 24;
  function open(preferred, selectedId) {
    let focusId = selectedId;
    if (el("journal")?.open) {
      return;
    }
    el("journal")?.remove();
    const modal = node("dialog");
    modal.id = "journal";
    modal.setAttribute("aria-label", "Conversations");
    const error = node("div", "journal-error");
    error.setAttribute("role", "alert");
    const top = node("div", "mem-top");
    const picker = node("select");
    picker.id = "journal-project";
    picker.setAttribute("aria-label", "Conversation project");
    const close = button("×", () => modal.close(), "square", "close");
    close.setAttribute("aria-label", "Close conversations");
    const timeline = button(
      "Timeline",
      () => window.timeUI.open(picker.value),
      "outline",
      "timeline",
    );
    timeline.hidden = true;
    top.append(
      node("h2", "", "Conversations"),
      node("span", "local", "On this PC"),
      timeline,
      picker,
      close,
    );
    const body = node("div", "journal-body");
    const sidebar = node("section", "journal-sidebar");
    const detail = node("section", "journal-detail");
    detail.setAttribute("aria-label", "Selection");
    const tabs = node("div", "journal-tabs");
    const conversations = button(
      "Objectives",
      () => mode(false),
      "",
      "conversations",
    );
    const insights = button("Insights", () => mode(true), "", "insights");
    tabs.append(conversations, insights);
    const search = node("input");
    search.id = "journal-search";
    search.type = "search";
    search.maxLength = 240;
    const inactive = node("label");
    const check = node("input");
    check.type = "checkbox";
    inactive.append(check, "Include inactive");
    const list = node("div", "journal-list");
    const pager = node("div", "journal-pager");
    sidebar.append(tabs, search, inactive, list, pager);
    body.append(sidebar, detail);
    modal.append(top, error, body);
    sidebar.hidden = true;
    picker.hidden = true;
    document.body.append(modal);
    let learned = Boolean(focusId),
      timer,
      generation = 0;
    modal.addEventListener("close", () => {
      clearTimeout(timer);
      modal.remove();
    });
    picker.addEventListener("change", () => mode(learned));
    check.addEventListener("change", () => load());
    search.addEventListener("input", () => load(0, 180));
    modal.showModal();
    populate(preferred).catch(report);

    function report(e) {
      if (modal.open) {
        error.textContent = failure(e);
      }
    }
    function button(text, click, cls = "outline", id = "") {
      const b = node("button", cls, text);
      if (id) {
        b.id = "journal-" + id;
      }
      b.addEventListener("click", async () => {
        if (b.disabled) {
          return;
        }
        error.textContent = "";
        b.disabled = true;
        try {
          await click(b);
        } catch (e) {
          if (b.isConnected) {
            report(e);
          }
        } finally {
          b.disabled = false;
        }
      });
      return b;
    }
    function empty(title, text) {
      const box = node("div", "mem-empty");
      box.append(node("h2", "", title), node("p", "", text));
      detail.replaceChildren(box);
    }
    async function populate(project) {
      const ticket = ++generation;
      clearTimeout(timer);
      const projects = await memory("journalProjects", {});
      if (!modal.open || ticket !== generation) {
        return;
      }
      if (project && !projects.some((p) => p.project === project)) {
        projects.unshift({ project, count: 0 });
      }
      picker.replaceChildren(
        ...projects.map((p) => new Option(p.project, p.project)),
      );
      picker.hidden = !projects.length;
      timeline.hidden = !projects.length;
      body.classList.toggle("no-projects", !projects.length);
      sidebar.hidden = !projects.length;
      if (!projects.length) {
        empty(
          "Your conversations will appear here",
          "Open Continuity on an objective and choose Start remembering. Bridge will keep its conversation and checklist on this PC.",
        );
        return;
      }
      if (project) {
        picker.value = project;
      }
      mode(learned);
      search.focus();
    }
    function mode(showInsights) {
      learned = showInsights;
      conversations.setAttribute("aria-pressed", String(!learned));
      insights.setAttribute("aria-pressed", String(learned));
      inactive.hidden = !learned;
      search.value = "";
      search.placeholder = learned
        ? "Search insights…"
        : "Search conversations…";
      search.setAttribute("aria-label", search.placeholder);
      load();
    }
    function load(offset = 0, delay = 0) {
      clearTimeout(timer);
      const ticket = ++generation;
      const project = picker.value;
      const query = search.value.trim();
      error.textContent = "";
      detail.replaceChildren();
      pager.replaceChildren();
      list.replaceChildren();
      timer = setTimeout(async () => {
        try {
          const op = learned
            ? "insights"
            : query
              ? "journalSearch"
              : "objectives";
          const args = { project, offset, limit: pageSize + 1 };
          if (query) {
            args.query = query;
          }
          if (learned) {
            args.includeInactive = check.checked;
          }
          const rows = await memory(op, args);
          if (
            focusId &&
            learned &&
            project === preferred &&
            !query &&
            !offset
          ) {
            const requested = focusId;
            focusId = undefined;
            const target = (
              await memory("insights", { project, id: requested, limit: 1 })
            )[0];
            if (target) {
              const index = rows.findIndex((row) => row.id === target.id);
              if (index >= 0) {
                rows.splice(index, 1);
              }
              rows.unshift(target);
            }
          }
          if (!modal.open || ticket !== generation) {
            return;
          }
          if (!rows.length && offset) {
            return load(offset - pageSize);
          }
          if (!rows.length) {
            empty(
              query
                ? "No matches"
                : learned
                  ? "No saved insights"
                  : "No conversations in this project",
              query
                ? "Try another word or project."
                : learned
                  ? "Goals, preferences, decisions and reminders can appear here as you talk."
                  : "Choose another project or turn on Continuity for an objective here.",
            );
            return;
          }
          if (offset) {
            pager.append(button("Previous", () => load(offset - pageSize)));
          }
          if (rows.length > pageSize) {
            pager.append(button("Next", () => load(offset + pageSize)));
          }
          for (const row of rows.slice(0, pageSize)) {
            const selectRow = button(
              "",
              (b) => {
                list
                  .querySelector("[aria-current]")
                  ?.removeAttribute("aria-current");
                b.setAttribute("aria-current", "true");
                present(row, project, offset);
              },
              "journal-row",
            );
            const title = learned ? label(row.kind) : row.title;
            const state = learned
              ? label(row.state)
              : query
                ? label(row.role)
                : turnState(row.status);
            const caption = node("span", "row-copy");
            caption.append(
              node("strong", "", title),
              node(
                "span",
                "",
                (row.text || summary(row.summary) || row.plan || "").slice(
                  0,
                  150,
                ),
              ),
              node(
                "small",
                "",
                [state, displayDate(row.at ?? row.updatedAt)]
                  .filter(Boolean)
                  .join(" · "),
              ),
            );
            selectRow.append(caption);
            list.append(selectRow);
          }
          list.scrollTop = 0;
          list.firstChild.click();
        } catch (e) {
          if (ticket === generation) {
            report(e);
          }
        }
      }, delay);
    }
    function present(row, project, offset) {
      const key = { project, sessionKey: row.sessionKey };
      const scroll = node("div", "journal-scroll");
      const bottom = node("div", "journal-actions");
      detail.replaceChildren(scroll, bottom);
      const pickedInsight = learned;
      const isMatch = !learned && search.value.trim();
      const source = row.turnId;
      async function read() {
        const objective =
          pickedInsight || isMatch ? (await memory("objectives", key))[0] : row;
        if (!scroll.isConnected || !modal.open) {
          return;
        }
        if (!objective) {
          empty("Conversation unavailable", "Choose another conversation.");
          return;
        }
        const resume = button(
          "Resume",
          () => {
            modal.close();
            return window.resumeJournal(
              project,
              key.sessionKey,
              objective.title,
            );
          },
          "primary",
          "resume",
        );
        const info = node("div", "meta");
        info.append(
          node(
            "span",
            "status",
            pickedInsight ? label(row.state) : turnState(objective.status),
          ),
          node(
            "span",
            "",
            displayDate(pickedInsight ? row.at : objective.updatedAt),
          ),
        );
        scroll.append(
          info,
          node("h2", "", pickedInsight ? label(row.kind) : objective.title),
        );
        if (pickedInsight) {
          scroll.append(node("p", "journal-highlight", row.text));
          if (row.dueAt || row.trigger) {
            scroll.append(
              node(
                "div",
                "journal-due",
                row.dueAt
                  ? "Due " + displayDate(row.dueAt)
                  : "When · " + row.trigger,
              ),
            );
          }
          const revise = (caption, state) =>
            button(
              caption,
              async () => {
                await memory("revise", { project, id: row.id, state });
                document.dispatchEvent(
                  new CustomEvent("journal-revised", {
                    detail: { project, id: row.id },
                  }),
                );
                if (scroll.isConnected && modal.open) {
                  load(offset);
                }
              },
              "outline",
              state,
            );
          if (row.state === "active") {
            bottom.append(revise("Dismiss", "dismissed"));
            if (row.kind === "intention" || row.kind === "goal") {
              bottom.append(revise("Mark done", "done"));
            }
          } else if (row.state !== "superseded") {
            bottom.append(revise("Reactivate", "active"));
          }
          bottom.append(resume);
          scroll.append(
            node("h3", "", "Source"),
            node("strong", "", objective.title),
          );
          const turns = await memory("journalSearch", {
            ...key,
            turnId: source,
            limit: 3,
          });
          const turn = turns.find((t) => t.role === row.role);
          scroll.append(
            turn
              ? message(turn)
              : node("p", "", "Original message unavailable."),
          );
          return;
        }
        function actions() {
          bottom.replaceChildren(
            button("Forget", confirmErase, "danger", "erase"),
            resume,
          );
        }
        function confirmErase() {
          const prompt = node(
            "span",
            "",
            "Erase the saved conversation and its insights? Chat history and separate memories remain.",
          );
          bottom.replaceChildren(
            prompt,
            button("Cancel", actions),
            button(
              "Erase",
              async () => {
                await memory("eraseObjective", key);
                document.dispatchEvent(
                  new CustomEvent("journal-erased", { detail: key }),
                );
                if (scroll.isConnected && modal.open) {
                  await populate(project);
                }
              },
              "outline",
              "confirm",
            ),
          );
          bottom.querySelector("button").focus();
        }
        actions();
        if (isMatch) {
          scroll.append(node("h3", "", "Matching message"), message(row));
        }
        if (objective.summary && !isMatch) {
          const recap = node("details");
          recap.append(
            node("summary", "", "Latest activity"),
            node("p", "journal-summary", summary(objective.summary)),
          );
          scroll.append(recap);
        }
        if (objective.plan) {
          const plan = node("details");
          plan.append(
            node("summary", "", "Saved checklist"),
            node("p", "", objective.plan),
          );
          scroll.append(plan);
        }
        scroll.append(node("h3", "", "Conversation · newest first"));
        await more(0);
      }
      async function more(start, previous) {
        const turns = await memory("journalSearch", {
          ...key,
          offset: start,
          limit: pageSize + 1,
        });
        if (!scroll.isConnected || !modal.open) {
          return;
        }
        previous?.remove();
        scroll.append(...turns.slice(0, pageSize).map(message));
        if (turns.length > pageSize) {
          scroll.append(
            button("Older messages", (b) => more(start + pageSize, b)),
          );
        }
      }
      read().catch((e) => {
        if (scroll.isConnected) {
          report(e);
        }
      });
    }
    function message(turn) {
      const block = node("article");
      block.append(
        node("strong", "", label(turn.role)),
        node("small", "", displayDate(turn.at)),
        node("p", "", turn.text || turn.plan || turnState(turn.status)),
      );
      return block;
    }
  }
  window.journalUI = { open };
})();
