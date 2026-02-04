const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("__vizIpc", {
  sendConsole: (entry) => ipcRenderer.send("console-message", entry),
});
