const { contextBridge, ipcRenderer } = require("electron");
function subscribe(topic, callback) {
  const listener = (_event, ...args) => callback(...args);
  ipcRenderer.on(topic, listener);
  return () => ipcRenderer.off(topic, listener);
}
contextBridge.exposeInMainWorld("bridge", {
  snapshot: () => ipcRenderer.invoke("snapshot"),
  retry: () => ipcRenderer.invoke("retry"),
  login: () => ipcRenderer.invoke("login"),
  folder: () => ipcRenderer.invoke("folder"),
  quit: () => ipcRenderer.invoke("quit"),
  request: (action, key, value, id) =>
    ipcRenderer.invoke("request", action, key, value, id),
  onProgress: (callback) => subscribe("progress", callback),
  onEvent: (callback) => subscribe("event", callback),
});
