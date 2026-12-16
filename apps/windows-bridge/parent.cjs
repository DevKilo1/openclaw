"use strict";
if (process.connected) {
  process.once("disconnect", () => {
    const deadline = setTimeout(() => process.exit(0), 7500);
    deadline.unref();
    if (!process.emit("SIGTERM", "SIGTERM")) {
      process.exit(0);
    }
  });
}
