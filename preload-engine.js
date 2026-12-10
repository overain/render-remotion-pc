// Jembatan RRMHost untuk halaman mesin (sama seperti @JavascriptInterface di Android)
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("RRMHost", {
  onEvent: (json) => ipcRenderer.send("engine:event", String(json)),
  writeChunk: (position, base64) => ipcRenderer.send("engine:chunk", Number(position), String(base64)),
});
