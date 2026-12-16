"use strict";
(() => {
  const make = (tag, cls = "", text = "") => {
    const n = document.createElement(tag);
    n.className = cls;
    n.textContent = text;
    return n;
  };
  window.mountMedia = (body, id) => {
    const section = make("section", "evidence");
    const heading = make("div", "evidence-heading");
    const picker = make("input");
    picker.type = "file";
    picker.hidden = true;
    picker.accept =
      ".wav,.mp3,.ogg,.opus,.flac,.m4a,.mp4,.webm,.txt,.md,.csv,.json,.yaml,.yml,.toml,.ini,.srt,.vtt,.log,.js,.jsx,.ts,.tsx,.css,.html,.cs,.cpp,.h,.py,.lua,.sql,.diff,.patch";
    const stage = make("div", "evidence-draft");
    const message = make("div", "evidence-message");
    message.setAttribute("role", "status");
    const rows = make("div");
    const viewer = make("div", "evidence-preview");
    const dialog = document.getElementById("memories");
    const panel = document.getElementById("mem-body");
    const mount = document.getElementById("mem-detail");
    const live = () => section.isConnected && dialog.open && !panel.hidden;
    let seq = 0,
      current = "",
      url,
      version = 0;
    const request = (action, args) =>
      window.bridge.memory(action, { id, ...args });
    function button(text, onClick, cls = "plain") {
      const b = make("button", cls, text);
      b.type = "button";
      b.addEventListener("click", async () => {
        if (!live()) {
          return;
        }
        b.disabled = true;
        message.textContent = "";
        try {
          await onClick();
        } catch (err) {
          if (live() && b.isConnected) {
            message.textContent =
              err.message || "The file could not be opened.";
          }
        } finally {
          b.disabled = false;
        }
      });
      return b;
    }
    function stop() {
      seq++;
      current = "";
      const player = viewer.querySelector("audio,video");
      if (player) {
        player.pause();
        player.removeAttribute("src");
        player.load();
      }
      if (url) {
        URL.revokeObjectURL(url);
        url = null;
      }
      viewer.replaceChildren();
      rows
        .querySelectorAll("[aria-expanded=true]")
        .forEach((b) => b.setAttribute("aria-expanded", "false"));
    }
    const observer = new MutationObserver(() => {
      if (!live()) {
        stop();
      }
      if (!section.isConnected || !dialog.open) {
        observer.disconnect();
      }
    });
    observer.observe(mount, { childList: true });
    observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
    observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
    async function preview(item, toggle) {
      const hide = current === item.mediaId;
      stop();
      if (hide) {
        return;
      }
      const ticket = seq;
      const f = await request("mediaRead", { mediaId: item.mediaId });
      if (seq !== ticket || !live()) {
        return;
      }
      current = item.mediaId;
      toggle.setAttribute("aria-expanded", "true");
      const cap = make("div", "evidence-line");
      cap.append(make("strong", "", f.name), button("Close file", stop));
      viewer.append(cap);
      if (f.type === "text/plain") {
        const text = new TextDecoder().decode(f.bytes);
        viewer.append(make("pre", "", text.slice(0, 64000)));
        if (text.length > 64000) {
          viewer.append(
            make("small", "", "Showing the first 64,000 characters."),
          );
        }
      } else {
        const player = make(f.type.startsWith("audio/") ? "audio" : "video");
        player.controls = true;
        player.disablePictureInPicture = true;
        player.disableRemotePlayback = true;
        player.controlsList.add("nodownload", "noremoteplayback");
        player.preload = "metadata";
        player.setAttribute("aria-label", f.name);
        player.addEventListener(
          "error",
          () => {
            if (viewer.contains(player)) {
              player.replaceWith(
                make(
                  "small",
                  "",
                  "This clip cannot play here. Check the file and its codec.",
                ),
              );
            }
          },
          { once: true },
        );
        url = URL.createObjectURL(new Blob([f.bytes], { type: f.type }));
        player.src = url;
        viewer.append(player);
      }
      if (f.transcript) {
        viewer.append(make("p", "mem-text", f.transcript));
      }
    }
    function lineFor(item) {
      const row = make("div", "evidence-line");
      const open = button(
        item.name,
        () => preview(item, open),
        "evidence-open",
      );
      open.setAttribute("aria-expanded", "false");
      open.title = "Preview " + item.name;
      const remove = button("Remove", () => {
        const cancel = button("Cancel", () => row.replaceWith(lineFor(item)));
        const confirm = button(
          "Forget file",
          async () => {
            cancel.disabled = true;
            try {
              await request("mediaForget", { mediaId: item.mediaId });
              await reload();
            } finally {
              cancel.disabled = false;
            }
          },
          "evidence-forget",
        );
        stop();
        row.replaceChildren(
          make("span", "", "Remove " + item.name + " from this memory?"),
          cancel,
          confirm,
        );
        cancel.focus();
      });
      const units =
        item.size < 1024 ** 2
          ? Math.ceil(item.size / 1024) + " KiB"
          : (item.size / 1024 ** 2).toFixed(1) + " MiB";
      row.append(open, make("small", "", units), remove);
      return row;
    }
    async function reload() {
      const ticket = ++version;
      const list = await request("mediaList");
      if (ticket !== version || !section.isConnected) {
        return;
      }
      stop();
      rows.replaceChildren(...list.map(lineFor));
      add.hidden = stage.childElementCount > 0 || list.length >= 6;
    }
    const add = button("+ Add file", () => picker.click());
    add.title =
      "Audio, video, text documents or code. Stored locally and never attached to chat.";
    picker.addEventListener("change", () => {
      const file = picker.files[0];
      picker.value = "";
      if (!file || !live()) {
        return;
      }
      if (!file.size || file.size > 24 * 1024 ** 2) {
        message.textContent = "Choose a nonempty file up to 24 MiB.";
        return;
      }
      stop();
      add.hidden = true;
      const text = make("textarea");
      text.maxLength = 4096;
      text.rows = 2;
      text.placeholder = "Caption or transcript for local search (optional)";
      text.setAttribute("aria-label", "Caption or transcript");
      const actions = make("div", "evidence-line");
      const clear = () => {
        stage.replaceChildren();
        add.hidden = false;
      };
      const cancel = button("Cancel", clear);
      const save = button(
        "Save file",
        async () => {
          cancel.disabled = text.disabled = true;
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            if (!live() || !stage.contains(save)) {
              return;
            }
            await request("mediaSave", {
              name: file.name,
              bytes,
              transcript: text.value,
            });
            clear();
            await reload();
          } finally {
            cancel.disabled = text.disabled = false;
          }
        },
        "outline",
      );
      actions.append(
        make("small", "", "Files and transcripts stay on this PC."),
        cancel,
        save,
      );
      stage.replaceChildren(make("span", "", file.name), text, actions);
      text.focus();
    });
    heading.append(make("h3", "", "Local files"), add);
    section.append(heading, picker, stage, message, rows, viewer);
    body.append(section);
    void reload().catch(() => {
      message.textContent =
        "Could not list local files. Reopen the memory to retry.";
    });
  };
})();
