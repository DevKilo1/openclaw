"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { once } = require("node:events");
const { fork } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");
const {
  profile,
  environment,
  signedIn,
  checkAccount,
  startEngine,
} = require("./engine.cjs");
const { createGateway } = require("./gateway.cjs");
const { runModel } = require("./model-run.cjs");
const { MODEL, VOICES } = require("./voice-relay.cjs");

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "Bridge test & data-"));
  t.after(() =>
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
  );
  return root;
}
test("first launch creates a local workspace and preserves later profile edits", (t) => {
  const root = temporary(t);
  const p = profile(root);
  const config = JSON.parse(fs.readFileSync(p.config, "utf8"));
  assert.equal(config.gateway.bind, "loopback");
  assert.equal(config.gateway.auth.mode, "token");
  assert.equal(config.gateway.auth.token, undefined);
  assert.equal(config.tools.fs.workspaceOnly, true);
  assert.equal(config.tools.exec.mode, "deny");
  assert.equal(config.agents.defaults.workspace, p.workspace);
  assert.ok(fs.statSync(p.workspace).isDirectory());
  fs.writeFileSync(p.config, "{}\n");
  assert.deepEqual(profile(root), p);
  assert.equal(fs.readFileSync(p.config, "utf8"), "{}\n");
});
test("engine only inherits selected environment keys", (t) => {
  const root = temporary(t);
  const env = environment(root, path.dirname(process.execPath));
  for (const name of [
    "NODE_OPTIONS",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "OPENCLAW_GATEWAY_TOKEN",
    "ELECTRON_RUN_AS_NODE",
  ]) {
    assert.equal(name in env, false);
  }
  assert.equal(env.OPENCLAW_STATE_DIR, path.join(root, "profile"));
  assert.equal(env.OPENCLAW_PROFILE, "bridge");
  assert.equal(env.CODEX_HOME, path.join(root, "profile", "codex"));
});
function model(status, extra = {}) {
  return {
    providers: [
      { provider: "openai", profiles: [{ type: "oauth", status, ...extra }] },
    ],
  };
}
test("only usable OpenAI account profiles enable objectives", () => {
  for (const state of ["ok", "expiring"]) {
    assert.equal(signedIn(model(state)), true);
  }
  for (const state of ["expired", "missing", "static", undefined]) {
    assert.equal(signedIn(model(state)), false);
  }
  for (const extra of [
    { type: "api_key" },
    { disabledUntil: Date.now() + 50000 },
    { reconnectRequired: true },
  ]) {
    assert.equal(signedIn(model("ok", extra)), false);
  }
  assert.equal(signedIn({ providers: [] }), false);
});
test("an unavailable account snapshot gets a fresh check before showing sign-in", async () => {
  const seen = [];
  const gateway = {
    request: async (name, p) => {
      assert.equal(name, "models.authStatus");
      seen.push(p.refresh);
      return p.refresh
        ? model("ok")
        : {
            providers: [],
            unavailable: { code: "PREPARED_MODEL_AUTH_UNAVAILABLE" },
          };
    },
  };
  assert.equal(await checkAccount(gateway), true);
  assert.deepEqual(seen, [false, true]);
  await assert.rejects(
    checkAccount({ request: async () => ({ unavailable: {} }) }),
    /saved sign-in/,
  );
});
test(
  "closing the parent connection signals the engine to exit",
  { timeout: 12000 },
  async (t) => {
    const script = path.join(temporary(t), "child.cjs");
    fs.writeFileSync(
      script,
      'process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000);process.send("ready");',
    );
    const proc = fork(script, [], {
      execArgv: ["--require", require.resolve("./parent.cjs")],
      silent: true,
    });
    t.after(() => {
      if (proc.exitCode === null) {
        proc.kill();
      }
    });
    const result = once(proc, "exit");
    await once(proc, "message");
    proc.disconnect();
    assert.deepEqual(await result, [0, null]);
  },
);
async function checkSignedOutVoice(gateway, hello, sessionKey) {
  for (const method of [
    "talk.catalog",
    "talk.session.create",
    "talk.session.appendAudio",
    "talk.session.acknowledgeMark",
    "talk.session.cancelOutput",
    "talk.session.close",
  ]) {
    assert.ok(hello.features.methods.includes(method), method);
  }
  assert.ok(hello.features.events.includes("talk.event"));
  const catalog = await gateway.request("talk.catalog").catch(async (error) => {
    if (!error.message.includes("(UNAVAILABLE)")) {
      throw error;
    }
    await wait(500);
    return gateway.request("talk.catalog");
  });
  const provider = catalog.realtime.providers.find((p) => p.id === "openai");
  assert.ok(provider);
  assert.equal(provider.configured, false);
  assert.ok(provider.models.includes(MODEL));
  assert.ok(provider.transports.includes("gateway-relay"));
  assert.ok(provider.brains.includes("agent-consult"));
  for (const voice of VOICES) {
    assert.ok(provider.voicesByModel[MODEL].includes(voice), voice);
  }
  for (const formats of [
    provider.inputAudioFormats,
    provider.outputAudioFormats,
  ]) {
    assert.ok(
      formats.some(
        (f) =>
          f.encoding === "pcm16" &&
          f.sampleRateHz === 24000 &&
          f.channels === 1,
      ),
    );
  }
  await assert.rejects(
    gateway.request("talk.session.create", {
      sessionKey,
      provider: "openai",
      model: MODEL,
      mode: "realtime",
      transport: "gateway-relay",
      brain: "agent-consult",
      voice: "juniper",
    }),
    /\(UNAVAILABLE\)/,
  );
}

test(
  "built OpenClaw handles Bridge startup, signed-out voice, session requests, reconnect and shutdown",
  { skip: process.env.BRIDGE_TEST_ENGINE !== "1", timeout: 235000 },
  async (t) => {
    const root = temporary(t);
    const params = {
      src: path.resolve(__dirname, "../.."),
      root,
      runtime: path.dirname(process.execPath),
    };
    const gateway = createGateway({ userData: path.join(root, "identity") });
    const engine = await startEngine(params);
    try {
      const hello = await gateway.connect(engine.token, engine.port);
      assert.equal(hello.protocol, 4);
      assert.equal(await checkAccount(gateway), false);
      const key = "agent:main:bridge-" + require("node:crypto").randomUUID();
      assert.ok(
        (await gateway.request("sessions.messages.subscribe", { key }))
          .subscribed,
      );
      await checkSignedOutVoice(gateway, hello, key);
      assert.ok(hello.features.methods.includes("agent"));
      let failedCode;
      await assert.rejects(
        runModel({
          gateway: {
            async request(...args) {
              try {
                return await gateway.request(...args);
              } catch (e) {
                failedCode = e.message;
                throw e;
              }
            },
          },
          prompt: "Reply OK.",
        }),
        /Objective inference failed/,
      );
      assert.match(failedCode, /\(UNAVAILABLE\)/);
      assert.equal(
        (await gateway.request("chat.history", { sessionKey: key, limit: 50 }))
          .messages.length,
        0,
      );
      assert.equal(
        (await gateway.request("progressCard.get", { sessionKey: key })).card,
        null,
      );
      gateway.close();
      await gateway.connect(engine.token, engine.port);
    } finally {
      gateway.close();
      await engine.stop();
    }
    assert.equal(engine.isAlive(), false);
  },
);

test("Autopilot refuses paid credentials, model fallbacks and custom model endpoints", async (t) => {
  const { objectiveAccount } = require("./engine.cjs");
  const root = temporary(t);
  const { config } = profile(root);
  const gateway = { request: async () => model("ok") };
  assert.equal(await objectiveAccount(gateway, root), true);
  const mixed = model("ok");
  mixed.providers[0].profiles.push({ type: "api_key", status: "ok" });
  assert.equal(
    await objectiveAccount({ request: async () => mixed }, root),
    false,
  );
  const original = JSON.parse(fs.readFileSync(config, "utf8"));
  for (const patch of [
    {
      agents: {
        defaults: {
          model: { primary: "openai/test", fallbacks: ["provider/test"] },
        },
      },
    },
    { agents: { list: [{ id: "main", model: "custom/test" }] } },
    { models: { providers: { other: {} } } },
  ]) {
    fs.writeFileSync(config, JSON.stringify({ ...original, ...patch }));
    assert.equal(await objectiveAccount(gateway, root), false);
  }
});
