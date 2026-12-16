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
  checkUpdate: () => ipcRenderer.invoke("desktop-update"),
  objectives: (op, args = {}) => ipcRenderer.invoke("objectives", op, args),
  onObjectives: (callback) => subscribe("objectives-event", callback),
  memory: (action, arg) => ipcRenderer.invoke("memory", action, arg),
  request: (action, key, value, id, refs, project) =>
    ipcRenderer.invoke("request", action, key, value, id, refs, project),
  voice: (op, args = {}) => {
    if (op === "arm" && !navigator.userActivation.isActive) {
      return Promise.resolve(false);
    }
    return ipcRenderer.invoke("voice", op, args);
  },
  onVoice: (callback) => subscribe("voice-event", callback),
  onProgress: (callback) => subscribe("progress", callback),
  onEvent: (callback) => subscribe("event", callback),
});
