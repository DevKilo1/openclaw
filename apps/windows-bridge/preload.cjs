const { contextBridge, ipcRenderer } = require("electron");
function subscribe(topic, callback) {
  const listener = (_event, ...args) => callback(...args);
  ipcRenderer.on(topic, listener);
  return () => ipcRenderer.off(topic, listener);
}
contextBridge.exposeInMainWorld("bridge", {
  connect: (token, port) => ipcRenderer.invoke("connect", token, port),
  disconnect: () => ipcRenderer.invoke("disconnect"),
  request: (action, key, value, id) =>
    ipcRenderer.invoke("request", action, key, value, id),
  onState: (callback) => subscribe("state", callback),
  onEvent: (callback) => subscribe("event", callback),
});
