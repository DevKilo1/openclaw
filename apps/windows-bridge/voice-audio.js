"use strict";
(() => {
  const workletUrl = new URL("voice-worklet.js", document.currentScript.src)
    .href;
  const supportedRate = (rate) =>
    Number.isInteger(rate) && rate >= 8000 && rate <= 96000;

  function micError(error) {
    return new Error(
      error?.name === "NotAllowedError"
        ? "Microphone access was denied. Check Windows privacy settings for desktop apps."
        : "Could not open a microphone. Check the default input device.",
    );
  }
  function createVoiceAudio({
    onAudio,
    onInterrupt,
    onLevel,
    onError,
    onSpeaking,
  }) {
    let state = "idle",
      track,
      context,
      source,
      processor,
      outputRate;
    let generation = 0,
      muted = false,
      level = 0,
      meterAt = -1,
      voiced = 0,
      quiet = 0,
      speaking = false;
    const pending = new Map();
    let tail,
      playhead = 0,
      marks = 0;

    let audible,
      release,
      lastCue = -1;
    function setAudible(node) {
      clearTimeout(release);
      const changed = Boolean(node) !== Boolean(audible);
      audible = node;
      if (changed) {
        onSpeaking?.(Boolean(audible));
      }
    }
    function clear() {
      for (const node of pending.keys()) {
        node.stop();
        node.disconnect();
      }
      pending.clear();
      tail = null;
      playhead = 0;
      marks = 0;
      setAudible(null);
    }
    function close() {
      if (state === "closed") {
        return;
      }
      state = "closed";
      track?.stop();
      processor?.port.close();
      processor?.disconnect();
      source?.disconnect();
      clear();
      void context?.close().catch(() => {});
      onLevel?.(0);
    }
    function fail(message) {
      if (state === "closed") {
        return;
      }
      close();
      onError?.(new Error(message));
    }
    async function open() {
      if (state !== "idle") {
        throw new Error("Start a new call to reopen the microphone.");
      }
      state = "opening";
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            autoGainControl: true,
            noiseSuppression: true,
          },
          video: false,
        });
        if (
          state === "closed" ||
          stream.getTracks().length !== 1 ||
          stream.getAudioTracks()[0]?.readyState !== "live"
        ) {
          throw new Error("No live microphone.");
        }
        track = stream.getAudioTracks()[0];
        track.enabled = false;
        track.addEventListener(
          "ended",
          () => fail("Microphone disconnected. Reconnect it and call again."),
          { once: true },
        );
        state = "open";
      } catch (error) {
        for (const item of stream?.getTracks() ?? []) {
          item.stop();
        }
        close();
        throw micError(error);
      }
    }

    function detect({ rms, peak, timestamp }) {
      const target = Math.min(
        1,
        Math.sqrt(Math.max(0, 0.65 * rms + 0.35 * peak - 0.015) / 0.18),
      );
      level += (target - level) * (target > level ? 0.65 : 0.18);
      if (timestamp - meterAt >= 40) {
        meterAt = timestamp;
        onLevel?.(level < 0.01 ? 0 : level);
      }
      if (rms >= 0.02 && peak >= 0.065) {
        quiet = 0;
        voiced++;
        if (!speaking && voiced >= 3) {
          speaking = true;
          if (audible) {
            clear();
            return onInterrupt?.();
          }
        }
      } else {
        voiced = 0;
        if (++quiet >= 6) {
          speaking = false;
        }
      }
    }

    async function input({ data }) {
      if (state !== "running") {
        return;
      }
      if (data === "overflow") {
        fail("Voice input fell behind. Please reconnect.");
        return;
      }
      try {
        if (muted || data.generation !== generation) {
          return;
        }
        const interrupt = detect(data);
        if (interrupt) {
          void Promise.resolve(interrupt).catch(() =>
            fail("Could not interrupt the current reply."),
          );
        }
        if (state === "running" && !muted) {
          await onAudio({
            audioBase64: new Uint8Array(data.bytes).toBase64(),
            timestamp: data.timestamp,
          });
        }
      } catch {
        fail("Microphone streaming stopped. Reconnect to try again.");
      } finally {
        if (state === "running") {
          processor.port.postMessage("ack", []);
        }
      }
    }
    async function start({ inputSampleRateHz, outputSampleRateHz }) {
      if (state !== "open") {
        throw new Error("Open the microphone before streaming.");
      }
      if (
        !supportedRate(inputSampleRateHz) ||
        !supportedRate(outputSampleRateHz)
      ) {
        close();
        throw new Error("Unsupported live audio format.");
      }
      state = "starting";
      try {
        context = new AudioContext({
          sampleRate: inputSampleRateHz,
          latencyHint: "interactive",
        });
        outputRate = outputSampleRateHz;
        await Promise.all([
          context.resume(),
          context.audioWorklet.addModule(workletUrl),
        ]);
        if (
          state === "closed" ||
          context.sampleRate !== inputSampleRateHz ||
          context.state !== "running" ||
          track.readyState !== "live"
        ) {
          throw new Error("Audio device unavailable.");
        }
        source = context.createMediaStreamSource(new MediaStream([track]));
        processor = new AudioWorkletNode(context, "bridge-voice-capture", {
          channelCount: 1,
          channelCountMode: "explicit",
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        });
        processor.addEventListener(
          "processorerror",
          () => fail("Live audio processing stopped."),
          { once: true },
        );
        processor.port.addEventListener("message", input);
        processor.port.start();
        processor.port.postMessage({ muted, generation }, []);
        source.connect(processor);
        processor.connect(context.destination);
        track.enabled = !muted;
        state = "running";
      } catch {
        close();
        throw new Error(
          "Could not start live audio. Check your microphone and speakers.",
        );
      }
    }
    function mute(flag) {
      if (state === "closed" || muted === flag) {
        return;
      }
      muted = Boolean(flag);
      generation++;
      voiced = 0;
      quiet = 0;
      speaking = false;
      level = 0;
      if (track) {
        track.enabled = state === "running" && !muted;
      }
      processor?.port.postMessage({ muted, generation }, []);
      onLevel?.(0);
    }
    function played(callback) {
      try {
        void Promise.resolve(callback()).catch(() =>
          fail("Voice playback acknowledgement failed."),
        );
      } catch {
        fail("Voice playback acknowledgement failed.");
      }
    }
    function mark(callback) {
      if (state !== "running") {
        return;
      }
      if (!pending.has(tail)) {
        played(callback);
        return;
      }
      if (marks >= 1024) {
        fail("Too many pending voice acknowledgements.");
        return;
      }
      pending.get(tail).push(callback);
      marks++;
    }

    function play(audioBase64) {
      if (state !== "running") {
        return;
      }
      try {
        if (
          typeof audioBase64 !== "string" ||
          !audioBase64.length ||
          audioBase64.length > 1024 * 1024 ||
          pending.size >= 2048
        ) {
          throw new Error("Invalid output frame.");
        }
        const bytes = Uint8Array.fromBase64(audioBase64);
        if (!bytes.length || bytes.length % 2 !== 0) {
          throw new Error("Invalid output samples.");
        }
        const pcm = new Int16Array(
          bytes.buffer,
          bytes.byteOffset,
          bytes.length / 2,
        );
        const now = context.currentTime;
        const startAt = playhead > now ? playhead : now + 0.035;
        const endAt = startAt + pcm.length / outputRate;
        if (endAt - now > 30) {
          throw new Error("Playback backlog.");
        }
        const buffer = context.createBuffer(1, pcm.length, outputRate);
        const channel = buffer.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < pcm.length; i++) {
          peak = Math.max(peak, Math.abs(pcm[i]));
          channel[i] = pcm[i] / 32768;
        }
        const node = context.createBufferSource();
        node.buffer = buffer;
        node.addEventListener(
          "ended",
          () => {
            const callbacks = pending.get(node);
            if (!callbacks) {
              return;
            }
            node.disconnect();
            pending.delete(node);
            marks -= callbacks.length;
            if (node === tail) {
              tail = null;
            }
            if (node === audible) {
              release = setTimeout(() => setAudible(null), 120);
            }
            for (const callback of callbacks) {
              if (state === "running") {
                played(callback);
              }
            }
          },
          { once: true },
        );
        node.connect(context.destination);
        node.start(startAt);
        playhead = endAt;
        tail = node;
        pending.set(node, []);
        if (peak > 128) {
          setAudible(node);
        }
      } catch {
        fail("Live playback lost sync. Please reconnect.");
      }
    }
    function cue() {
      if (state !== "running" || context.currentTime - lastCue < 1) {
        return;
      }
      lastCue = context.currentTime;
      for (const [hz, offset] of [
        [523.25, 0],
        [659.25, 0.078],
      ]) {
        const tone = context.createOscillator();
        const gain = context.createGain();
        const at = lastCue + offset;
        tone.frequency.value = hz;
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(0.035, at + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.105);
        tone.connect(gain).connect(context.destination);
        tone.start(at);
        tone.stop(at + 0.11);
      }
    }
    return { open, start, play, mark, clear, mute, cue, close };
  }
  window.createVoiceAudio = createVoiceAudio;
})();
