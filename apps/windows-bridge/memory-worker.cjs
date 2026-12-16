"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const { store } = require("./memory-store.cjs");
const db = store(workerData);
parentPort.on("message", ({ id, op, args }) => {
  try {
    const result = db[op](...args);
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
