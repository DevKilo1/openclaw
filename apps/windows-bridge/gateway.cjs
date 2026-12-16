"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const protocol = 4;
const scopes = ["operator.read", "operator.write"];
const client = {
  id: "gateway-client",
  displayName: "OpenClaw Bridge",
  version: require("./package.json").version,
  platform: "win32",
  mode: "ui",
};

function loadIdentity(userData) {
  const file = path.join(userData, "bridge-device.pem");
  fs.mkdirSync(userData, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) {
    const { privateKey } = crypto.generateKeyPairSync("ed25519");
    fs.writeFileSync(
      file,
      privateKey.export({ format: "pem", type: "pkcs8" }),
      {
        mode: 0o600,
        flag: "wx",
      },
    );
  }
  const key = crypto.createPrivateKey(fs.readFileSync(file));
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("Invalid desktop identity.");
  }
  const publicKey = crypto.createPublicKey(key).export({ format: "jwk" }).x;
  const id = crypto
    .createHash("sha256")
    .update(Buffer.from(publicKey, "base64url"))
    .digest("hex");
  return { id, key, publicKey };
}

function handshake(identity, challenge, token) {
  const { nonce, ts } = challenge ?? {};
  if (
    typeof nonce !== "string" ||
    !nonce.trim() ||
    !Number.isSafeInteger(ts) ||
    ts < 0
  ) {
    throw new Error("Invalid OpenClaw challenge.");
  }
  const payload = [
    "v3",
    identity.id,
    client.id,
    client.mode,
    "operator",
    scopes.join(","),
    ts,
    token,
    nonce,
    client.platform,
    "",
  ].join("|");
  const signature = crypto
    .sign(null, Buffer.from(payload), identity.key)
    .toString("base64url");
  return {
    minProtocol: protocol,
    maxProtocol: protocol,
    client,
    role: "operator",
    scopes,
    caps: [
      "session-scoped-events",
      "chat-only-assistant-text",
      "model-wait-status",
    ],
    auth: token ? { token } : undefined,
    device: {
      id: identity.id,
      publicKey: identity.publicKey,
      nonce,
      signedAt: ts,
      signature,
    },
  };
}

function rejection(error, connecting) {
  const detail = error?.details?.code;
  if (error?.code === "NOT_PAIRED" || detail === "PAIRING_REQUIRED") {
    const id = error?.details?.requestId;
    const suffix =
      typeof id === "string" && /^[a-zA-Z0-9-]{1,72}$/.test(id)
        ? " (" + id + ")"
        : "";
    return new Error(
      "Approve this desktop in OpenClaw Devices" + suffix + ", then reconnect.",
    );
  }
  if (detail === "PROTOCOL_MISMATCH") {
    return new Error(
      "This desktop needs an OpenClaw Gateway supporting protocol 4.",
    );
  }
  if (connecting) {
    return new Error(
      "OpenClaw rejected the connection. Check the token and device approval.",
    );
  }
  const code = error?.code;
  const label =
    typeof code === "string" && /^[A-Z_]{1,60}$/.test(code)
      ? " (" + code + ")"
      : "";
  return new Error("OpenClaw rejected the request" + label + ".");
}

function createGateway({ userData, onStatus = () => {}, onEvent = () => {} }) {
  let current;

  function close() {
    current?.retire(new Error("Gateway connection closed."));
  }

  async function connect(inputToken = "", port = 18789) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("Invalid local port.");
    }
    if (typeof inputToken !== "string") {
      throw new Error("Invalid gateway token.");
    }
    close();
    let token = inputToken.trim();
    const identity = loadIdentity(userData);
    const socket = new WebSocket("ws://127.0.0.1:" + port);
    const waiting = new Map();
    const hello = Promise.withResolvers();
    const connection = { ready: false, send, retire };
    current = connection;
    let connectId;
    let watchdog = setTimeout(
      () => retire(new Error("Gateway handshake timed out.")),
      30000,
    );

    function retire(reason) {
      if (current !== connection) {
        return;
      }
      current = undefined;
      clearTimeout(watchdog);
      if (!connection.ready) {
        hello.reject(reason);
      }
      for (const entry of waiting.values()) {
        entry.cleanup();
        entry.reject(reason);
      }
      waiting.clear();
      socket.close();
      onStatus("disconnected");
    }

    function send(method, params, { signal, timeoutMs = 30000 } = {}) {
      signal?.throwIfAborted();
      const id = crypto.randomUUID();
      const data = JSON.stringify({ type: "req", method, params, id });
      return new Promise((resolve, reject) => {
        function cleanup() {
          waiting.delete(id);
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        }
        function abort() {
          cleanup();
          reject(signal.reason);
        }
        const timer = setTimeout(() => {
          cleanup();
          reject(
            new Error(
              "No reply from OpenClaw. Check the session before retrying.",
            ),
          );
        }, timeoutMs);
        const expectFinal = method === "agent" && params.modelRun === true;
        waiting.set(id, { resolve, reject, cleanup, expectFinal });
        signal?.addEventListener("abort", abort, { once: true });
        try {
          socket.send(data);
        } catch (error) {
          cleanup();
          reject(error);
        }
      });
    }

    function receive(frame) {
      if (frame?.type === "event") {
        if (frame.event === "connect.challenge") {
          if (connectId) {
            throw new Error("Repeated gateway challenge.");
          }
          connectId = crypto.randomUUID();
          const params = handshake(identity, frame.payload, token);
          token = "";
          socket.send(
            JSON.stringify({
              type: "req",
              method: "connect",
              params,
              id: connectId,
            }),
          );
        } else if (connection.ready && typeof frame.event === "string") {
          if (frame.event === "tick") {
            watchdog.refresh();
          }
          onEvent(frame.event, frame.payload);
        }
        return;
      }
      if (frame?.type !== "res") {
        return;
      }
      if (!connection.ready) {
        if (!connectId || frame.id !== connectId) {
          throw new Error("Unexpected handshake response.");
        }
        if (frame.ok !== true) {
          throw rejection(frame.error, true);
        }
        const result = frame.payload;
        if (result?.type !== "hello-ok" || result.protocol !== protocol) {
          throw new Error(
            "Unexpected OpenClaw protocol. This desktop needs protocol 4.",
          );
        }
        if (
          result.auth?.role !== "operator" ||
          !Array.isArray(result.auth.scopes) ||
          !result.auth.scopes.includes("operator.write")
        ) {
          throw new Error(
            "This connection needs OpenClaw operator write access to send messages.",
          );
        }
        clearTimeout(watchdog);
        const interval = result.policy?.tickIntervalMs;
        const tick =
          Number.isSafeInteger(interval) && interval > 0 ? interval : 15000;
        watchdog = setTimeout(
          () => retire(new Error("Gateway stopped responding.")),
          tick * 3,
        );
        connection.ready = true;
        hello.resolve(result);
        onStatus("connected");
        return;
      }
      const entry = waiting.get(frame.id);
      if (!entry) {
        return;
      }
      if (
        entry.expectFinal &&
        frame.ok === true &&
        frame.payload?.status === "accepted"
      ) {
        return;
      }
      entry.cleanup();
      if (frame.ok === true) {
        entry.resolve(frame.payload);
      } else {
        entry.reject(rejection(frame.error, false));
      }
    }

    socket.addEventListener("message", ({ data }) => {
      if (current !== connection) {
        return;
      }
      try {
        receive(JSON.parse(data));
      } catch (error) {
        retire(
          error instanceof SyntaxError
            ? new Error("Malformed gateway response.")
            : error,
        );
      }
    });
    socket.addEventListener("error", () =>
      retire(new Error("Cannot reach OpenClaw on 127.0.0.1:" + port + ".")),
    );
    socket.addEventListener("close", () =>
      retire(new Error("OpenClaw closed the connection.")),
    );
    onStatus("connecting");
    return hello.promise;
  }

  async function request(method, params = {}, options = {}) {
    if (!current?.ready) {
      throw new Error("Connect to OpenClaw first.");
    }
    if (method === "connect") {
      throw new Error("Use connect to start a new session.");
    }
    return current.send(method, params, options);
  }

  return { connect, close, request };
}

module.exports = { createGateway };
