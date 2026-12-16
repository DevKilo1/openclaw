"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function nativeTest() {
  const { app, BrowserWindow } = require("electron");
  if (!app.commandLine.hasSwitch("use-fake-device-for-media-stream")) {
    throw new Error("Run with --use-fake-device-for-media-stream");
  }
  await app.whenReady();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-mic-"));
  const w = new BrowserWindow({
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    const entry = path.join(folder, "voice.html");
    const script = pathToFileURL(path.join(__dirname, "voice-audio.js")).href;
    fs.writeFileSync(
      entry,
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'self'; worker-src 'self'\"><script src=\"" +
        script +
        '"></script>',
    );
    w.webContents.session.setPermissionRequestHandler(
      (web, perm, cb, options) =>
        cb(
          web === w.webContents &&
            perm === "media" &&
            options.mediaTypes?.join(",") === "audio",
        ),
    );
    await w.loadFile(entry);
    const result = await w.webContents.executeJavaScript(
      `(async()=>{
      let frames=0,loud=false,marked=false,dropped=false,spoke=false,silentOk=false,malformed=false,lastTime=-1;
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const voice=window.createVoiceAudio({
        onAudio:({audioBase64,timestamp})=>{
          frames++;
          const bytes=Uint8Array.fromBase64(audioBase64);
          if(bytes.length!==960||timestamp<=lastTime)malformed=true;
          if(bytes.some(b=>b))loud=true;
          lastTime=timestamp;
        },
        onSpeaking:value=>{spoke=spoke||value;},
        onError:()=>{dropped=true;}
      });
      await voice.open();
      voice.mute(true);
      await voice.start({inputSampleRateHz:24000,outputSampleRateHz:24000});
      const samples=new Int16Array(2400);
      voice.play(new Uint8Array(samples.buffer).toBase64());
      silentOk=!spoke;
      for(let i=0;i<samples.length;i++)samples[i]=Math.round(Math.sin(i/7)*1024);
      voice.play(new Uint8Array(samples.buffer).toBase64());
      voice.mark(()=>{marked=true;});
      voice.cue();
      await wait(700);
      const muted=frames===0;
      voice.mute(false);
      await wait(1300);
      voice.mute(true);
      const count=frames;
      await wait(160);
      const paused=count===frames;
      voice.close();
      await wait(100);
      return {loud,marked,dropped,spoke,silentOk,malformed,muted,paused,streamed:frames>15,stopped:frames===count};
    })()`,
      true,
    );
    assert.deepEqual(result, {
      loud: true,
      marked: true,
      dropped: false,
      spoke: true,
      silentOk: true,
      malformed: false,
      muted: true,
      paused: true,
      streamed: true,
      stopped: true,
    });
    // Feed a known, delayed 48 kHz tone into a 24 kHz call during a longer
    // response. Real Web Audio should resample it and interrupt playback.
    const bargeIn = await w.webContents.executeJavaScript(
      `(async()=>{
      const input=new AudioContext({sampleRate:48000});
      await input.resume();
      const destination=input.createMediaStreamDestination();
      const tone=input.createOscillator();
      const gain=input.createGain();
      gain.gain.value=0.1;
      tone.connect(gain).connect(destination);
      navigator.mediaDevices.getUserMedia=async()=>destination.stream;
      const events=[];
      let framesAfterCut=0;
      const duplex=window.createVoiceAudio({
        onAudio:()=>{if(events.includes("cut"))framesAfterCut++;},
        onSpeaking:value=>events.push(value?"begin":"end"),
        onInterrupt:()=>events.push("cut"),
        onError:()=>events.push("error")
      });
      await duplex.open();
      await duplex.start({inputSampleRateHz:24000,outputSampleRateHz:24000});
      const block=new Int16Array(480);
      for(let i=0;i<block.length;i++)block[i]=Math.round(Math.sin(i/7)*1024);
      const frame=new Uint8Array(block.buffer).toBase64();
      for(let i=0;i<64;i++)duplex.play(frame);
      duplex.mark(()=>events.push("marked"));
      tone.start(input.currentTime+0.12);
      tone.stop(input.currentTime+0.37);
      await new Promise(resolve=>setTimeout(resolve,760));
      duplex.close();
      await input.close();
      return {events,streamed:framesAfterCut>10};
    })()`,
      true,
    );
    assert.deepEqual(bargeIn, {
      events: ["begin", "end", "cut"],
      streamed: true,
    });
  } finally {
    w.destroy();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

if (process.type === "browser") {
  nativeTest()
    .then(() => {
      console.log("Live audio with a synthetic microphone passed.");
      require("electron").app.exit(0);
    })
    .catch((error) => {
      console.error(error);
      require("electron").app.exit(1);
    });
} else {
  const { test } = require("node:test");
  const { runInNewContext } = require("node:vm");
  const inputRate = 24000;
  const live = { inputSampleRateHz: inputRate, outputSampleRateHz: 48000 };
  const load = (file, scope) =>
    runInNewContext(fs.readFileSync(path.join(__dirname, file), "utf8"), scope);
  function worklet() {
    let Capture,
      listen,
      clock = 0;
    const results = [];
    const port = {
      start() {},
      addEventListener(event, cb) {
        listen = cb;
      },
      postMessage(data) {
        results.push(data);
      },
    };
    load("voice-worklet.js", {
      AudioWorkletProcessor: class {
        port = port;
      },
      registerProcessor(name, cls) {
        Capture = cls;
      },
      sampleRate: inputRate,
      get currentFrame() {
        return clock;
      },
    });
    const processor = new Capture();
    return {
      results,
      feed: (samples) => {
        const keep = processor.process([[samples]]);
        clock += samples.length;
        return keep;
      },
      command: (data) => listen({ data }),
    };
  }
  test("worklet joins input quanta into exact little-endian frames and erases partial speech at mute", () => {
    const { results, feed, command } = worklet();
    feed(new Float32Array(128).fill(1));
    feed(new Float32Array(352).fill(-1));
    assert.equal(results[0].timestamp, 20);
    assert.equal(results[0].bytes.byteLength, 960);
    const samples = Buffer.from(results[0].bytes);
    assert.equal(samples.readInt16LE(254), 32767);
    assert.equal(samples.readInt16LE(256), -32768);
    feed(new Float32Array(128).fill(0.7));
    command({ muted: true, generation: 1 });
    feed(new Float32Array(800).fill(0.2));
    command({ muted: false, generation: 2 });
    feed(new Float32Array(480));
    assert.equal(results.length, 2);
    assert.equal(results[1].generation, 2);
    assert.equal(results[1].peak, 0);
  });

  test("worklet bounds unacknowledged input and stops on a stalled consumer", () => {
    const { results, feed, command } = worklet();
    const frame = new Float32Array(480);
    for (let i = 0; i < 100; i++) {
      assert.ok(feed(frame));
      command("ack");
    }
    for (let i = 0; i < 50; i++) {
      assert.ok(feed(frame));
    }
    assert.equal(feed(frame), false);
    assert.equal(results.at(-1), "overflow");
  });

  function fixture(open) {
    const states = [],
      played = [],
      frames = [],
      events = [],
      errors = [],
      mic = new EventTarget();
    mic.readyState = "live";
    mic.stop = () => {
      mic.readyState = "ended";
    };
    const stream = { getTracks: () => [mic], getAudioTracks: () => [mic] };
    let deliver;
    class Bytes extends Uint8Array {
      static fromBase64(text) {
        return new Bytes(Buffer.from(text, "base64"));
      }
      toBase64() {
        return Buffer.from(this).toString("base64");
      }
    }
    class Context {
      constructor({ sampleRate }) {
        this.sampleRate = sampleRate;
      }
      currentTime = 0;
      state = "running";
      audioWorklet = { addModule: async () => {} };
      async resume() {}
      async close() {
        this.state = "closed";
      }
      createMediaStreamSource(media) {
        assert.equal(media.getTracks()[0], mic);
        return { connect() {}, disconnect() {} };
      }
      createBuffer(_, length, rate) {
        return { rate, getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() {
        const node = new EventTarget();
        node.start = (at) => {
          node.at = at;
          played.push(node);
        };
        node.stop = () => {
          node.stopped = true;
        };
        node.connect = () => {};
        node.disconnect = () => {};
        return node;
      }
    }
    const window = {};
    load("voice-audio.js", {
      URL,
      window,
      document: { currentScript: { src: "file:///test/voice-audio.js" } },
      setTimeout,
      clearTimeout,
      Uint8Array: Bytes,
      AudioContext: Context,
      MediaStream: class {
        constructor(tracks) {
          this.tracks = tracks;
        }
        getTracks() {
          return this.tracks;
        }
      },
      navigator: {
        mediaDevices: {
          getUserMedia: async (options) => {
            assert.equal(options.video, false);
            assert.ok(options.audio.echoCancellation);
            return open ? await open(stream) : stream;
          },
        },
      },
      AudioWorkletNode: class extends EventTarget {
        port = {
          addEventListener(name, fn) {
            deliver = fn;
          },
          start() {},
          close() {},
          postMessage() {},
        };
        connect() {}
        disconnect() {}
      },
    });
    const audio = window.createVoiceAudio({
      onAudio: (packet) => frames.push(packet),
      onError: (e) => errors.push(e.message),
      onInterrupt: () => events.push("cut"),
      onSpeaking: (v) => states.push(v),
    });
    const feed = (peak, generation = 0) =>
      deliver({
        data: {
          bytes: new ArrayBuffer(960),
          peak,
          rms: peak * 0.5,
          generation,
          timestamp: 20,
        },
      });
    const reply = (value = 0.1) =>
      audio.play(
        Buffer.from(new Int16Array(960).fill(32767 * value).buffer).toString(
          "base64",
        ),
      );
    return { states, played, frames, events, errors, mic, audio, feed, reply };
  }
  test("new speech stops queued playback, suppresses cancelled marks and continues to send the microphone", async () => {
    const { audio, played, frames, events, states, feed, reply, mic } =
      fixture();
    await audio.open();
    assert.equal(mic.enabled, false);
    await audio.start(live);
    assert.ok(mic.enabled);
    reply(0);
    assert.equal(states.length, 0);
    reply();
    audio.mark(() => events.push("marked"));
    reply();
    assert.equal(played[1].buffer.rate, 48000);
    assert.ok(Math.abs(played[2].at - played[1].at - 0.02) < 0.00001);
    await feed(0.4);
    await feed(0.4);
    await feed(0);
    assert.equal(events.length, 0);
    await feed(0.2);
    await feed(0.2);
    await feed(0.2);
    await feed(0.2);
    for (const item of played) {
      assert.ok(item.stopped);
      item.dispatchEvent(new Event("ended"));
    }
    assert.deepEqual(states, [true, false]);
    assert.deepEqual(events, ["cut"]);
    assert.equal(frames.length, 7);
    audio.mute(true);
    assert.ok(!mic.enabled);
    await feed(0.4);
    audio.mute(false);
    assert.ok(mic.enabled);
    await feed(0.4);
    assert.equal(frames.length, 7);
    await feed(0.4, 2);
    assert.equal(frames.length, 8);
    audio.close();
    await feed(0.4, 2);
    assert.equal(frames.length, 8);
    assert.equal(mic.readyState, "ended");
  });

  test("ongoing user speech permits a short interjection, marks follow the corresponding audio", async () => {
    const { audio, played, events, feed, reply } = fixture();
    await audio.open();
    await audio.start(live);
    for (let i = 0; i < 4; i++) {
      await feed(0.1);
    }
    reply();
    audio.mark(() => events.push("played"));
    reply();
    for (let i = 0; i < 5; i++) {
      await feed(0.1);
    }
    assert.deepEqual(events, []);
    played[0].dispatchEvent(new Event("ended"));
    assert.deepEqual(events, ["played"]);
    for (let i = 0; i < 6; i++) {
      await feed(0);
    }
    for (let i = 0; i < 3; i++) {
      await feed(0.1);
    }
    assert.deepEqual(events, ["played", "cut"]);
    audio.close();
  });

  test("a late microphone grant after hang-up is released and invalid devices never stream", async () => {
    const pending = Promise.withResolvers();
    const { audio, mic } = fixture(async (stream) => {
      await pending.promise;
      return stream;
    });
    const opening = audio.open();
    audio.close();
    pending.resolve();
    await assert.rejects(opening, /microphone/);
    assert.equal(mic.readyState, "ended");
    const invalid = fixture();
    await invalid.audio.open();
    await assert.rejects(
      invalid.audio.start({ ...live, inputSampleRateHz: 1 }),
      /format/,
    );
    assert.equal(invalid.mic.readyState, "ended");
    const denied = fixture(() => {
      throw new Error("my microphone identifier");
    });
    await assert.rejects(
      denied.audio.open(),
      (e) => !e.message.includes("identifier"),
    );
  });
  test("disconnects and malformed output terminate the call once", async () => {
    for (const reason of ["disconnected", "invalid"]) {
      const { audio, mic, errors } = fixture();
      await audio.open();
      await audio.start(live);
      if (reason === "invalid") {
        audio.play("AA==");
      } else {
        mic.dispatchEvent(new Event("ended"));
      }
      audio.play("AA==");
      audio.close();
      assert.equal(errors.length, 1);
      assert.equal(mic.readyState, "ended");
    }
  });
}
