"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const { store } = require("./memory-store.cjs");
const db = store(workerData);

function run(op, args) {
  if (["close", "metrics", "healthCheck"].includes(op)) {
    return db[op](...args);
  }
  const start = performance.now();
  let result, failure;
  try {
    if (
      typeof op !== "string" ||
      !Object.hasOwn(db, op) ||
      typeof db[op] !== "function"
    ) {
      throw new Error("Unknown memory operation.");
    }
    result = db[op](...args);
    return result;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const count = Array.isArray(result)
      ? result.length
      : result === null
        ? 0
        : result?.rows?.length;
    db.event({
      op,
      ms: performance.now() - start,
      ok: !failure,
      code: failure?.errcode ?? failure?.code,
      count,
    });
  }
}

function maintain(background = false) {
  try {
    run("consolidate", [{}]);
  } catch {
    return db.healthCheck({ background });
  }
  return db.healthCheck({ background });
}
maintain();
const delayed = setTimeout(() => db.healthCheck({ background: true }), 30000);
const sweep = setInterval(() => maintain(true), 30 * 60000);
const flush = setInterval(db.flushHealth, 30000);

parentPort.on("message", ({ id, op, args }) => {
  try {
    if (op === "event" || op === "flushHealth") {
      throw new Error("Unknown memory operation.");
    }
    if (op === "close") {
      clearInterval(sweep);
      clearInterval(flush);
      clearTimeout(delayed);
      db.flushHealth();
    }
    const result = run(op, args);
    parentPort.postMessage({ id, result }, []);
    if (op === "close") {
      parentPort.close();
    }
  } catch (error) {
    parentPort.postMessage(
      {
        id,
        error: error.code
          ? "Cannot access the local memory database. Check disk space and folder permissions."
          : error.message,
      },
      [],
    );
  }
});
