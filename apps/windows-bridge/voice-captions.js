"use strict";
(() => {
  const maxRows = 60;
  const maxText = 8000;
  const maxFinals = 1024;

  function bounded(text) {
    if (text.length <= maxText) {
      return text;
    }
    const prefix =
      text.slice(0, 256).replace(/[\uD800-\uDBFF]$/u, "") + "\n…\n";
    return (
      prefix +
      text.slice(prefix.length - maxText).replace(/^[\uDC00-\uDFFF]/u, "")
    );
  }

  function createCaptions() {
    const committed = new Set();
    let entries = [];
    let counter = 0;

    function push(event) {
      if (event?.type !== "transcript") {
        return null;
      }
      const { role, text, final, turnId, transcriptId, textMode } = event;
      if (
        (role !== "assistant" && role !== "user") ||
        typeof text !== "string" ||
        typeof final !== "boolean" ||
        !text.length ||
        (final && !text.trim()) ||
        (textMode !== undefined &&
          textMode !== "snapshot" &&
          textMode !== "verbatim") ||
        [turnId, transcriptId].some(
          (id) =>
            id !== undefined &&
            (typeof id !== "string" || !id.trim() || id.length > 256),
        ) ||
        (transcriptId && committed.has(transcriptId))
      ) {
        return null;
      }

      const index = entries.findLastIndex(
        (row) =>
          !row.final &&
          row.role === role &&
          (!turnId || !row.turnId || turnId === row.turnId),
      );
      const previous = entries[index];
      const append =
        previous &&
        textMode !== "snapshot" &&
        (!final || textMode === "verbatim");
      const key = turnId ?? previous?.turnId;
      const row = Object.freeze({
        id: previous?.id ?? "voice-" + ++counter,
        role,
        text: bounded(append ? previous.text + text : text),
        final,
        ...(key ? { turnId: key } : {}),
        ...(transcriptId ? { transcriptId } : {}),
      });

      if (final && transcriptId) {
        committed.add(transcriptId);
        if (committed.size > maxFinals) {
          committed.delete(committed.values().next().value);
        }
      }
      if (index >= 0) {
        entries[index] = row;
      } else {
        entries.push(row);
        if (entries.length > maxRows) {
          entries.shift();
        }
      }
      return row;
    }

    function clear(turnId) {
      entries = entries.filter(
        (row) =>
          row.role !== "assistant" ||
          row.final ||
          (turnId && row.turnId && row.turnId !== turnId),
      );
    }
    return { push, clear, rows: () => entries.slice() };
  }

  if (typeof window === "object") {
    window.createCaptions = createCaptions;
  } else if (typeof module === "object") {
    module.exports = { createCaptions };
  }
})();
