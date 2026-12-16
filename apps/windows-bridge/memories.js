"use strict";
(() => {
  const modal = el("memories"),
    form = el("mem-form"),
    list = el("mem-list"),
    detail = el("mem-detail"),
    query = el("mem-query"),
    filter = el("project-filter");
  const mem = (op, arg) => api.memory(op, arg);
  const niceDate = (ts) =>
    new Date(ts).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  function localDate(ts) {
    const d = new Date(ts);
    return new Date(ts - d.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10);
  }
  let selected,
    editing,
    draft,
    similar = "",
    pending = false,
    offset = 0,
    generation = 0,
    look = 0,
    searchTimer,
    hintTimer;
  function notice(text = "") {
    el("mem-message").textContent = text;
    el("mem-message").hidden = !text;
  }
  function attempt(fn) {
    return async (...args) => {
      try {
        await fn(...args);
      } catch (e) {
        notice(failure(e));
      }
    };
  }
  function on(id, fn) {
    el(id).addEventListener("click", attempt(fn));
  }
  function button(text, fn, cls = "outline") {
    const b = node("button", cls, text);
    b.type = "button";
    b.addEventListener("click", attempt(fn));
    return b;
  }
  function image(src, label) {
    const img = node("img");
    img.src = src;
    img.alt = label;
    return img;
  }
  function busy(flag) {
    pending = flag;
    for (const id of [
      "add-note",
      "conversations",
      "import-image",
      "capture",
      "save-memory",
      "cancel-memory",
      "mem-close",
    ]) {
      el(id).disabled = flag;
    }
  }
  function closeEditor() {
    editing = null;
    draft = null;
    el("editor-preview").replaceChildren();
    form.hidden = true;
    el("mem-body").hidden = false;
    for (const id of ["add-note", "capture", "import-image", "conversations"]) {
      el(id).hidden = false;
    }
    notice();
  }
  function reset() {
    clearTimeout(searchTimer);
    generation++;
    look++;
    similar = "";
    offset = 0;
    selected = undefined;
    closeEditor();
    detail.replaceChildren();
    list.replaceChildren();
    void mem("discard").catch(() => {});
  }
  modal.addEventListener("cancel", (e) => {
    if (pending || !form.hidden) {
      e.preventDefault();
      if (!pending) {
        el("cancel-memory").click();
      }
    }
  });
  modal.addEventListener("close", () => {
    if (!modal.open) {
      reset();
    }
  });
  on("mem-close", () => {
    if (form.hidden) {
      modal.close();
    } else {
      el("cancel-memory").click();
    }
  });
  function frame(id, pos = 0, thumb = false) {
    return mem("frame", { id, pos, thumb });
  }
  function showImage(url, title) {
    el("enlarged").src = url;
    el("enlarged").alt = title;
    el("zoom").showModal();
  }
  on("zoom-close", () => el("zoom").close());
  el("zoom").addEventListener("close", () =>
    el("enlarged").removeAttribute("src"),
  );
  el("enlarged").addEventListener("click", () =>
    el("enlarged").classList.toggle("actual"),
  );
  function placeholder(empty) {
    const wrap = node("div", "mem-empty");
    wrap.append(
      node("div", "mem-glyph", empty ? "✦" : "⌕"),
      node(
        "h2",
        "",
        empty ? "Start a visual timeline" : "No matching memories",
      ),
      node(
        "p",
        "",
        empty
          ? "Add a design, paste a screenshot or save a decision. Search later using the details you remember."
          : "Try a color, a version or a shorter description.",
      ),
    );
    if (empty) {
      wrap.append(
        button(
          "Add your first image",
          () => el("choose-image").click(),
          "primary",
        ),
      );
    } else {
      wrap.append(
        button("Show full timeline", () => {
          similar = "";
          query.value = "";
          filter.value = "";
          return refresh();
        }),
      );
    }
    detail.replaceChildren(wrap);
  }
  function miniature(row) {
    const slot = node("span", "mem-thumb");
    if (!row.frames) {
      slot.textContent = "Aa";
      return slot;
    }
    void frame(row.id, 0, true)
      .then((url) => slot.replaceChildren(image(url, "")))
      .catch(() => {
        slot.textContent = "—";
      });
    return slot;
  }
  function rowButton(row) {
    const b = button("", () => view(row.id), "mem-row");
    b.dataset.id = row.id;
    const box = node("div", "row-copy");
    box.append(
      node("strong", "", row.title),
      node("span", "", [row.project, row.version].filter(Boolean).join(" · ")),
      node(
        "small",
        row.reason ? "matches" : "",
        row.reason || niceDate(row.createdAt),
      ),
    );
    b.append(miniature(row), box);
    return b;
  }
  async function refresh(preferred = "", more = false) {
    const ticket = ++generation;
    clearTimeout(searchTimer);
    if (!more) {
      look++;
      offset = 0;
    }
    notice();
    const text = query.value.trim();
    const page = await mem("browse", {
      query: text,
      project: filter.value,
      similar,
      offset,
    });
    if (ticket !== generation || !modal.open) {
      return;
    }
    const active = filter.value;
    filter.replaceChildren(
      new Option("All projects", ""),
      ...page.projects.map((p) => new Option(p.project, p.project)),
    );
    if (page.projects.some((p) => p.project === active)) {
      filter.value = active;
    }
    el("project-names").replaceChildren(
      ...page.projects.map((p) => new Option(p.project, p.project)),
    );
    el("mem-count").textContent = page.total + " saved";
    availability();
    el("reset-filter").hidden = !similar;
    if (!more) {
      list.replaceChildren();
      list.scrollTop = 0;
    }
    list.querySelector(".next-page")?.remove();
    let last = more ? list.dataset.last : "";
    for (const row of page.rows) {
      const section = text
        ? "Search results"
        : similar
          ? "Visually similar"
          : new Date(row.createdAt).toLocaleDateString(undefined, {
              month: "long",
              year: "numeric",
            });
      if (section !== last) {
        list.append(node("h3", "", section));
        last = section;
      }
      list.append(rowButton(row));
    }
    list.dataset.last = last || "";
    if (page.more) {
      list.append(
        button(
          "Load more",
          () => {
            offset += 40;
            return refresh("", true);
          },
          "next-page",
        ),
      );
    }
    if (!more) {
      if (page.rows.length || preferred) {
        await view(preferred || page.rows[0].id);
      } else {
        selected = null;
        placeholder(!page.total && !text && !similar);
      }
    }
  }
  async function openMemory(search = "") {
    if (!modal.open) {
      reset();
      modal.showModal();
    }
    query.value = search.slice(0, 500);
    filter.value = current.autoRecall || current.memoryProject || "";
    query.focus();
    await refresh();
  }
  on("mem-open", () => openMemory());
  on("attach", () => openMemory());
  on("reset-filter", () => {
    similar = "";
    return refresh();
  });
  filter.addEventListener(
    "change",
    attempt(() => {
      similar = "";
      return refresh();
    }),
  );
  query.addEventListener("input", () => {
    similar = "";
    generation++;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(
      attempt(() => refresh()),
      180,
    );
  });
  document.addEventListener("keydown", (e) => {
    if (
      e.ctrlKey &&
      e.key.toLowerCase() === "m" &&
      !document.querySelector("dialog[open]")
    ) {
      e.preventDefault();
      el("mem-open").click();
    }
  });
  async function editor(item = null, staged = null, title = "") {
    clearTimeout(searchTimer);
    generation++;
    look++;
    notice();
    editing = item;
    draft = staged;
    for (const id of ["add-note", "capture", "import-image", "conversations"]) {
      el(id).hidden = true;
    }
    el("mem-body").hidden = true;
    form.hidden = false;
    el("edit-heading").textContent = item
      ? "Edit memory"
      : staged
        ? "Remember this image"
        : "New note";
    el("mem-title").value = item?.title || title;
    el("mem-project").value =
      item?.project ||
      filter.value ||
      current.memoryProject ||
      localStorage.getItem("last-memory-project") ||
      "General";
    el("mem-notes").value = item?.notes || "";
    el("mem-status").value = item?.status || "Unverified";
    el("mem-version").value = item?.version || "";
    el("mem-tags").value = item?.tags || "";
    el("mem-date").max = localDate(Date.now());
    el("mem-date").value = localDate(item?.createdAt ?? Date.now());
    el("session-label").hidden = Boolean(item) || !sessions.has(current.key);
    el("mem-session").checked = false;
    const preview = el("editor-preview");
    preview.replaceChildren();
    const previews =
      staged?.previews || (item?.frames ? [await frame(item.id)] : []);
    preview.hidden = !previews.length;
    el("form-scroll").classList.toggle("just-text", preview.hidden);
    if (previews.length) {
      preview.append(image(previews[0], "Screenshot to save"));
      if (previews.length === 2) {
        preview.append(
          button("Switch frames", () => {
            const img = preview.querySelector("img");
            img.src = img.src === previews[0] ? previews[1] : previews[0];
          }),
        );
      }
      preview.append(node("p", "", staged?.description || item?.description));
    }
    el("form-scroll").scrollTop = 0;
    el("mem-title").focus();
    el("mem-title").select();
  }
  on("add-note", () => editor());
  on("cancel-memory", async () => {
    if (pending) {
      return;
    }
    await mem("discard");
    closeEditor();
    await refresh(selected?.id);
  });
  async function addImage(input, title = "") {
    if (pending || !form.hidden) {
      return;
    }
    busy(true);
    try {
      const staged = await mem("stage", input);
      if (staged && modal.open) {
        await editor(null, staged, title);
      }
    } finally {
      busy(false);
    }
  }
  on("capture", () => addImage("window"));
  on("import-image", () => el("choose-image").click());
  async function loadFile(file) {
    if (!file) {
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      throw new Error("Choose a screenshot up to 20 MB.");
    }
    const data = new Uint8Array(await file.arrayBuffer());
    await addImage(data, file.name.replace(/\.[^.]+$/, "").slice(0, 150));
  }
  el("choose-image").addEventListener(
    "change",
    attempt(async (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      await loadFile(file);
    }),
  );
  document.addEventListener(
    "paste",
    attempt(async (e) => {
      const file = Array.from(e.clipboardData.files).find((f) =>
        f.type.startsWith("image/"),
      );
      if (
        !file ||
        document.querySelector("dialog[open]:not(#memories)") ||
        !form.hidden
      ) {
        return;
      }
      e.preventDefault();
      if (!modal.open) {
        await openMemory();
      }
      await loadFile(file);
    }),
  );
  form.addEventListener(
    "submit",
    attempt(async (e) => {
      e.preventDefault();
      if (pending) {
        return;
      }
      const prior = editing?.createdAt || Date.now();
      const date = el("mem-date").value;
      const timestamp =
        date === localDate(prior)
          ? prior
          : date === localDate(Date.now())
            ? Date.now()
            : new Date(date + "T12:00:00").getTime();
      const data = {
        id: editing?.id,
        updatedAt: editing?.updatedAt,
        createdAt: timestamp,
        session: el("mem-session").checked ? current.key : "",
      };
      for (const key of [
        "project",
        "version",
        "title",
        "notes",
        "tags",
        "status",
      ]) {
        data[key] = el("mem-" + key).value;
      }
      busy(true);
      notice(
        draft ? "Saving locally and checking for readable text…" : "Saving…",
      );
      try {
        const saved = await mem("save", { data, token: draft?.token });
        localStorage.setItem("last-memory-project", saved.project);
        closeEditor();
        query.value = "";
        similar = "";
        if (
          !Array.from(filter.options).some((opt) => opt.value === saved.project)
        ) {
          filter.add(new Option(saved.project, saved.project));
        }
        filter.value = saved.project;
        await refresh(saved.id);
      } finally {
        busy(false);
      }
    }),
  );
  function addText(where, heading, text) {
    if (!text) {
      return;
    }
    where.append(node("h3", "", heading), node("p", "mem-text", text));
  }
  function attach(n, blog = false) {
    if (!connected()) {
      notice("Sign in with ChatGPT to use memories in a conversation.");
      return;
    }
    if (
      sample() ||
      (blog && (el("prompt").value.trim() || current.refs.length))
    ) {
      newObjective();
    }
    if (current.run) {
      notice("Wait for this run to finish or start a new objective.");
      return;
    }
    if (current.refs.length >= 2 && !current.refs.some((r) => r.id === n.id)) {
      notice("Up to two memories can be attached per message.");
      return;
    }
    current.refs = current.refs.filter((r) => r.id !== n.id);
    current.refs.push({ id: n.id, updatedAt: n.updatedAt, title: n.title });
    current.memoryProject = n.project;
    if (blog) {
      el("prompt").value =
        "Draft a developer blog entry from the attached milestone. Explain what changed and why. Suggest a caption for each screenshot. Separate prototypes and tests from verified releases, flag any missing evidence, and omit private details. Keep this as a draft.";
      current.draft = el("prompt").value;
      showControls();
    }
    modal.close();
    renderRefs();
    el("prompt").focus();
  }
  function linkEditor(item, box) {
    const group = node("div", "link-editor");
    const term = node("input"),
      options = node("select"),
      reason = node("input");
    term.placeholder = "Find another memory in " + item.project;
    term.maxLength = 500;
    reason.placeholder = "Why is it relevant?";
    reason.maxLength = 300;
    options.setAttribute("aria-label", "Link to");
    let seq = 0;
    const reload = attempt(async () => {
      const token = ++seq;
      const p = await mem("browse", {
        project: item.project,
        query: term.value,
      });
      if (token !== seq) {
        return;
      }
      const choices = p.rows.filter(
        (x) => x.id !== item.id && !item.links.some((l) => l.id === x.id),
      );
      options.replaceChildren(
        ...choices.map(
          (x) =>
            new Option(
              [x.title, x.version, niceDate(x.createdAt)]
                .filter(Boolean)
                .join(" · "),
              x.id,
            ),
        ),
      );
      if (!choices.length) {
        options.add(new Option("No other matching memories", ""));
      }
    });
    term.addEventListener("input", reload);
    group.append(
      term,
      options,
      reason,
      button(
        "Save link",
        async () => {
          if (!options.value || !reason.value.trim()) {
            notice("Select another memory and describe the link.");
            return;
          }
          await mem("link", {
            id: item.id,
            target: options.value,
            reason: reason.value,
          });
          await view(item.id);
        },
        "primary",
      ),
    );
    box.replaceChildren(group);
    term.focus();
    void reload();
  }
  async function view(id) {
    const ticket = ++look;
    const n = await mem("get", id);
    if (ticket !== look || !modal.open) {
      return;
    }
    selected = n;
    notice();
    for (const b of list.querySelectorAll(".mem-row")) {
      b.setAttribute("aria-current", String(b.dataset.id === id));
    }
    const top = node("div", "detail-top");
    const meta = node("div", "meta");
    meta.append(
      node("span", "project", n.project),
      node("span", "status", n.status),
      node("span", "", niceDate(n.createdAt)),
    );
    top.append(
      meta,
      button("Edit", () => editor(n), "plain"),
    );
    const body = node("div", "detail-scroll");
    body.append(top, node("h2", "", n.title));
    if (n.version) {
      body.append(node("span", "version", n.version));
    }
    if (n.frames) {
      let pos = 0;
      const src = await frame(n.id);
      if (ticket !== look) {
        return;
      }
      const picture = image(src, n.title);
      const gallery = button(
        "",
        () => showImage(picture.src, n.title),
        "artwork",
      );
      gallery.title = "View full size";
      gallery.append(picture);
      body.append(gallery);
      const tools = node("div", "image-tools");
      tools.append(
        node("span", "", n.source),
        button(
          "Similar",
          async () => {
            filter.value = n.project;
            query.value = "";
            similar = n.id;
            await refresh();
          },
          "plain",
        ),
      );
      if (n.frames > 1) {
        const change = button(
          "Frame 1 / 2",
          async () => {
            pos = 1 - pos;
            picture.src = await frame(n.id, pos);
            change.textContent = "Frame " + (pos + 1) + " / 2";
          },
          "plain",
        );
        tools.append(change);
      }
      tools.append(
        button(
          "Save original",
          async () => {
            if (await mem("export", { id: n.id, pos })) {
              notice("Screenshot exported.");
            }
          },
          "plain",
        ),
      );
      body.append(tools);
    }
    addText(body, "Notes & feedback", n.notes);
    if (n.tags) {
      body.append(node("p", "mem-tags", n.tags));
    }
    addText(body, "Visual details", n.description);
    if (n.ocr) {
      const d = node("details");
      d.append(
        node("summary", "", "Detected text"),
        node("p", "mem-text", n.ocr),
      );
      body.append(d);
    }
    if (n.session) {
      body.append(
        button(
          "Open linked objective",
          () => {
            const s = sessions.get(n.session) || make(n.session, n.title);
            sessions.set(n.session, s);
            modal.close();
            select(s);
          },
          "plain",
        ),
      );
    }
    const area = node("div", "link-area");
    area.append(button("+ Link a memory", () => linkEditor(n, area), "plain"));
    body.append(node("h3", "", "Connections"), area);
    for (const link of n.links) {
      const line = node("div", "connection");
      const target = button("", () => view(link.id), "go-link");
      target.append(
        node("strong", "", (link.outgoing ? "→ " : "← ") + link.title),
        node("span", "", link.reason),
      );
      line.append(
        target,
        button(
          "Unlink",
          async () => {
            await mem("link", { id: n.id, target: link.id, remove: true });
            await view(n.id);
          },
          "plain",
        ),
      );
      body.append(line);
    }
    const bottom = node("div", "detail-bottom");
    const sendButton = button("Attach to chat", () => attach(n), "primary");
    sendButton.title =
      "Your message will share this memory's details, notes and images with your configured model.";
    bottom.append(
      button(
        "Forget",
        async () => {
          if (await mem("remove", n.id)) {
            for (const s of [...sessions.values(), current]) {
              s.refs = s.refs.filter((r) => r.id !== n.id);
            }
            renderRefs();
            similar = "";
            await refresh();
          }
        },
        "danger",
      ),
      node(
        "span",
        "",
        connected()
          ? "Sent only with your next message"
          : "Sign in to attach to chat",
      ),
      button("Draft devblog", () => attach(n, true), "outline draft-blog"),
      sendButton,
    );
    sendButton.disabled = !connected() || Boolean(current.run);
    detail.replaceChildren(body, bottom);
    window.mountMedia(body, n.id);
    availability();
  }
  function renderRefs() {
    const refs = el("references");
    refs.replaceChildren(
      ...current.refs.map((r) =>
        button(
          r.title + " ×",
          () => {
            current.refs = current.refs.filter((x) => x.id !== r.id);
            renderRefs();
          },
          "chip",
        ),
      ),
    );
    if (current.refs.length) {
      refs.append(
        node(
          "small",
          "",
          "These memories and images will be sent to the model.",
        ),
      );
    }
    if (current.autoRecall) {
      refs.prepend(
        button(
          "Auto recall · " + current.autoRecall + " ×",
          () => {
            current.autoRecall = "";
            renderRefs();
          },
          "chip",
        ),
      );
    }
    refs.hidden = !current.refs.length && !current.autoRecall;
    el("recall-hint").hidden = true;
    clearTimeout(hintTimer);
  }
  document.addEventListener("objective-changed", renderRefs);
  const hint = el("recall-hint");
  el("prompt").addEventListener("input", () => {
    clearTimeout(hintTimer);
    hint.hidden = true;
    const q = el("prompt").value.trim().slice(0, 500);
    if (
      !/\b(remember|recall|screenshot|earlier|used to|old hud|previous|last month|flashing|pulsing)\b/i.test(
        q,
      )
    ) {
      return;
    }
    const s = current;
    hintTimer = setTimeout(async () => {
      try {
        const result = await mem("browse", {
          query: q,
          project:
            s.autoRecall ||
            s.memoryProject ||
            (s.continuity?.enabled ? s.continuity.project : ""),
        });
        const match = result.rows[0];
        if (
          !match ||
          current !== s ||
          el("prompt").value.trim().slice(0, 500) !== q
        ) {
          return;
        }
        hint.textContent = "View memory · " + match.title;
        hint.hidden = false;
      } catch {
        hint.hidden = true;
      }
    }, 300);
  });
  on("recall-hint", () => openMemory(el("prompt").value.trim()));
  function availability() {
    if (!modal.open) {
      return;
    }
    const can = connected() && !current.run && !sample();
    el("auto-box").hidden = !filter.value || !can;
    el("auto-recall").checked =
      Boolean(filter.value) && filter.value === current.autoRecall;
    for (const b of detail.querySelectorAll(
      ".detail-bottom .primary,.draft-blog",
    )) {
      b.disabled = !connected() || Boolean(current.run);
    }
    const label = detail.querySelector(".detail-bottom span");
    if (label) {
      label.textContent = connected()
        ? "Review before sending"
        : "Sign in to attach";
    }
  }
  document.addEventListener("chat-availability", availability);
  el("auto-recall").addEventListener("change", () => {
    current.autoRecall = el("auto-recall").checked ? filter.value : "";
    renderRefs();
    availability();
  });
})();
