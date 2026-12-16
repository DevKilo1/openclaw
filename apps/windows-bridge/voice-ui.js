"use strict";
(() => {
  const panel = el("voice-panel"),
    start = el("voice-start"),
    choice = el("voice-choice");
  const journal = window.bridgeContinuity,
    captions = el("voice-captions");
  const muted = el("voice-mute"),
    clock = el("voice-timer");
  let active,
    selected,
    frame,
    lastDraw = 0;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const canvas = el("voice-art"),
    ctx = canvas.getContext("2d");
  function draw(t = 0) {
    cancelAnimationFrame(frame);
    if (!panel.open) {
      return;
    }
    if (t && active && !reduce.matches && t - lastDraw < 32) {
      frame = requestAnimationFrame(draw);
      return;
    }
    lastDraw = t;
    const energy = active?.speaking ? 0.55 : active?.level || 0;
    const phase = reduce.matches ? 0 : t * 0.001;
    const scale = 1 + energy * 0.12;
    ctx.clearRect(0, 0, 800, 360);
    ctx.save();
    ctx.translate(400, 180);

    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 180);
    glow.addColorStop(0, "#fb774742");
    glow.addColorStop(0.52, "#fa754327");
    glow.addColorStop(1, "#fd835200");
    ctx.fillStyle = glow;
    ctx.fillRect(-230, -230, 460, 460);
    ctx.scale(scale, scale);
    const stroke = ctx.createLinearGradient(-105, -70, 100, 90);
    stroke.addColorStop(0, "#ff9264");
    stroke.addColorStop(0.34, "#ffdbaf");
    stroke.addColorStop(0.65, "#ff834f");
    stroke.addColorStop(1, "#fb587d");
    ctx.strokeStyle = stroke;
    ctx.rotate(-0.42);
    ctx.lineWidth = 1.55;
    for (let i = 0; i < 48; i++) {
      const lat = (i / 47 - 0.5) * Math.PI,
        y = Math.sin(lat),
        span = Math.cos(lat);
      ctx.globalAlpha = 0.45 + 0.33 * span;
      ctx.beginPath();
      for (let j = 0; j <= 90; j++) {
        const a = (j * Math.PI) / 45,
          x = Math.cos(a) * span,
          z = Math.sin(a) * span;
        const wave =
          Math.sin(4 * x + 3 * y + phase * 2.1) *
          Math.cos(3 * z + phase) *
          (0.18 + 0.15 * energy);
        const radius = 122 * (1 + wave * 0.65);
        ctx.lineTo(x * radius, (y * 0.845 + z * 0.53 + wave * span) * radius);
      }
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
    if (!reduce.matches && active) {
      frame = requestAnimationFrame(draw);
    }
  }
  function availability() {
    const locked =
      !current ||
      sample() ||
      !connected() ||
      Boolean(current.run || current.loading);
    el("voice-open").disabled = locked;
    start.disabled = locked || !choice.value || Boolean(active);
  }
  function status() {
    const c = active;
    el("voice-state").textContent = !c
      ? "Ready to talk"
      : !c.ready
        ? "Connecting…"
        : c.speaking
          ? "Speaking"
          : c.muted
            ? "Microphone muted"
            : "Listening";
    muted.disabled = !c?.ready;
    muted.setAttribute("aria-pressed", String(Boolean(c?.muted)));
    muted.querySelector("span").textContent = c?.muted ? "Unmute" : "Mute";
    el("voice-setup").hidden = Boolean(c);
    el("voice-live").hidden = !c;
    clock.hidden = !c?.ready;
    availability();
  }
  function error(text = "") {
    el("voice-error").hidden = !text;
    el("voice-error").textContent = text;
  }
  function stopCue(c) {
    if (c.utterance) {
      c.utterance = null;
      window.speechSynthesis.cancel();
    }
  }
  function end(c, message) {
    if (!c || active !== c) {
      return;
    }
    active = null;
    clearTimeout(c.timeout);
    clearInterval(c.clock);
    clearTimeout(c.pending);
    stopCue(c);
    c.audio.close();
    void api.voice("stop", c.id ? { callId: c.id } : {}).catch(() => {});
    captions.replaceChildren();
    el("voice-reminder").hidden = true;
    el("voice-quote").textContent = "";
    status();
    draw();
    if (message) {
      error(message);
      start.focus();
    } else {
      panel.close();
    }
    if (c.s === current && c.saved) {
      paint();
    }
  }
  function close() {
    if (active) {
      end(active);
    } else {
      panel.close();
    }
  }
  function speakCue(c, reason) {
    if (!el("voice-cues").checked || c.speaking) {
      return;
    }
    try {
      const synth = window.speechSynthesis;
      const voice = synth
        ?.getVoices()
        .find((v) => v.localService && /^en(-|_)/i.test(v.lang));
      if (voice) {
        const line = new SpeechSynthesisUtterance(reason);
        line.voice = voice;
        line.lang = voice.lang;
        c.utterance = line;
        line.addEventListener("end", () => {
          if (c.utterance === line) {
            c.utterance = null;
          }
        });
        line.addEventListener("error", () => {
          if (active === c && c.utterance === line) {
            c.utterance = null;
            c.audio.cue();
          }
        });
        synth.speak(line);
        return;
      }
    } catch {
      c.utterance = null;
    }
    c.audio.cue();
  }
  async function advise(c, text) {
    if (active !== c || c.reminder) {
      return;
    }
    c.lastCheck = performance.now();
    try {
      const info = await journal.voiceAdvice(c.s, text);
      if (!info || active !== c || c.reminder || c.seen.has(info.id)) {
        return;
      }
      c.reminder = info.id;
      c.seen.add(info.id);
      el("voice-quote").textContent = info.text;
      el("voice-reason").textContent = info.reason;
      el("voice-reminder").hidden = false;
      speakCue(c, info.reason);
    } catch {
      journal.warning(c.s);
    }
  }
  function renderCaptions(c) {
    const follow =
      captions.scrollHeight - captions.clientHeight - captions.scrollTop < 50;
    const rows = c.text.rows();
    const children = rows.map((row) => {
      const line = node("div", row.role + (row.final ? "" : " partial"));
      line.append(
        node("strong", "", row.role === "user" ? "You" : "Bridge"),
        node("span", "", row.text),
      );
      return line;
    });
    captions.replaceChildren(...children);
    if (follow) {
      captions.scrollTop = captions.scrollHeight;
    }
  }
  function transcript(c, event) {
    const row = c.text.push(event);
    if (!row) {
      return;
    }
    renderCaptions(c);
    const s = c.s;
    if (
      row.role === "user" &&
      s.continuity?.enabled &&
      s.continuity.interrupt
    ) {
      clearTimeout(c.pending);
      const delay = 200 - (performance.now() - c.lastCheck);
      if (row.final || delay <= 0) {
        void advise(c, row.text);
      } else {
        c.pending = setTimeout(() => advise(c, row.text), delay);
      }
    }
    if (!row.final) {
      return;
    }
    if (!sessions.has(s.key)) {
      s.title =
        "Voice · " +
        new Date().toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });
      sessions.set(s.key, s);
      save();
      el("voice-objective").textContent = s.title;
    }
    c.saved = true;
    s.messages.push({ role: row.role, content: row.text });
    void journal.voiceTurn(s, row, c.id + ":" + row.id);
  }
  function ready(c) {
    if (c.ready) {
      return;
    }
    clearTimeout(c.timeout);
    c.ready = true;
    const began = performance.now();
    const tick = () => {
      const seconds = Math.floor((performance.now() - began) / 1000);
      clock.textContent = [Math.floor(seconds / 60), seconds % 60]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
    };
    tick();
    c.clock = setInterval(tick, 1000);
    status();
  }
  api.onVoice((event) => {
    const c = active;
    if (!c) {
      return;
    }
    if (event.type === "shutdown") {
      end(c);
      return;
    }
    if (!c.id || event.callId !== c.id) {
      return;
    }
    switch (event.type) {
      case "ready":
        ready(c);
        break;
      case "audio":
        // The provider owns turn-taking and can reuse the same output turn.
        // Discard only the short tail already in transit when the user cuts in.
        if (event.turnId === c.cut && performance.now() < c.until) {
          return;
        }
        c.turn = event.turnId;
        c.audio.play(event.audioBase64);
        break;
      case "mark":
        c.audio.mark(
          () =>
            active === c &&
            api.voice("mark", { callId: c.id, name: event.name }),
        );
        break;
      case "clear":
        c.cut = c.turn = null;
        c.audio.clear();
        c.text.clear(event.turnId);
        renderCaptions(c);
        break;
      case "transcript":
        transcript(c, event);
        break;
      case "error":
        end(c, event.message);
        break;
      case "close":
        end(c, "The live session ended. Start another call to continue.");
        break;
    }
  });
  async function begin() {
    if (active || start.disabled || current !== selected) {
      return;
    }
    const c = {
      s: selected,
      text: window.createCaptions(),
      seen: new Set(),
      lastCheck: -Infinity,
    };
    active = c;
    c.audio = window.createVoiceAudio({
      onAudio: (chunk) =>
        active === c &&
        c.ready &&
        !c.muted &&
        api.voice("audio", { ...chunk, callId: c.id }),
      onLevel: (level) => {
        c.level = level;
      },
      onSpeaking: (speaking) => {
        if (active !== c) {
          return;
        }
        if (speaking) {
          stopCue(c);
        }
        c.speaking = speaking;
        status();
      },
      onInterrupt: () => {
        if (active !== c || !c.ready || !c.turn) {
          return;
        }
        c.cut = c.turn;
        c.until = performance.now() + 220;
        c.text.clear(c.turn);
        renderCaptions(c);
        return api.voice("interrupt", { callId: c.id, turnId: c.turn });
      },
      onError: (err) => end(c, err.message),
    });
    try {
      const grant = api.voice("arm");
      error();
      status();
      draw();
      el("voice-end").focus();
      c.timeout = setTimeout(
        () => end(c, "Voice timed out. Check the connection and try again."),
        45000,
      );
      if (!(await grant)) {
        throw new Error("Keep Bridge in focus and select Start voice again.");
      }
      if (active !== c) {
        return;
      }
      await c.audio.open();
      if (active !== c) {
        return;
      }
      try {
        await journal.prepareJournal(c.s);
      } catch {
        journal.warning(c.s);
        throw new Error(
          "Couldn’t prepare the local journal. Check memory diagnostics or pause Continuity and try again.",
        );
      }
      if (active !== c) {
        return;
      }
      const result = await api.voice("start", {
        sessionKey: c.s.key,
        voice: choice.value,
      });
      if (active !== c) {
        void api.voice("stop", { callId: result.callId }).catch(() => {});
        return;
      }
      c.id = result.callId;
      await c.audio.start(result.audio);
      if (active === c) {
        await api.voice("activate", { callId: c.id });
      }
    } catch (e) {
      end(c, failure(e));
    }
  }
  el("voice-open").addEventListener("click", async () => {
    if (active || panel.open || el("voice-open").disabled) {
      return;
    }
    const s = current;
    selected = s;
    error();
    choice.replaceChildren();
    el("voice-objective").textContent = s.title;
    el("voice-cue-box").hidden = true;
    el("voice-privacy").textContent = "";
    status();
    panel.showModal();
    draw();
    try {
      const [names, config] = await Promise.all([
        api.voice("voices"),
        journal.settingsFor(s),
      ]);
      if (current !== s || !panel.open) {
        return;
      }
      const preferred = localStorage.getItem("bridge.voice") || "juniper";
      for (const name of names) {
        choice.add(
          new Option(
            name[0].toUpperCase() + name.slice(1),
            name,
            false,
            name === preferred,
          ),
        );
      }
      el("voice-cue-box").hidden = !(config?.enabled && config.interrupt);
      el("voice-privacy").textContent = !config
        ? "Continuity unavailable. Check memory diagnostics."
        : config.enabled
          ? "Continuity saves final captions in " + config.project + "."
          : "Local Continuity journal off.";
      status();
      start.focus();
    } catch {
      error("Couldn’t load voice settings. Reopen voice to try again.");
    }
  });
  choice.addEventListener("change", () =>
    localStorage.setItem("bridge.voice", choice.value),
  );
  muted.addEventListener("click", () => {
    const c = active;
    if (!c?.ready) {
      return;
    }
    c.muted = !c.muted;
    c.audio.mute(c.muted);
    status();
  });
  el("voice-dismiss").addEventListener("click", () => {
    const c = active;
    if (!c?.reminder) {
      return;
    }
    stopCue(c);
    void journal
      .voiceDismiss(c.s, c.reminder)
      .catch(() => journal.warning(c.s));
    c.reminder = null;
    el("voice-reminder").hidden = true;
  });
  start.addEventListener("click", begin);
  el("voice-end").addEventListener("click", close);
  el("voice-close").addEventListener("click", close);
  panel.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  panel.addEventListener("close", () => {
    if (!panel.open) {
      cancelAnimationFrame(frame);
      end(active);
    }
  });
  document.addEventListener("objective-changed", () => {
    if (panel.open && current !== selected) {
      close();
    }
    availability();
  });
  document.addEventListener("chat-availability", availability);
  availability();
})();
