const { contextBridge, ipcRenderer, webUtils } = require("electron");
const on = (ch, cb) => { const h = (_e, ...a) => cb(...a); ipcRenderer.on(ch, h); return () => ipcRenderer.removeListener(ch, h); };
contextBridge.exposeInMainWorld("rrm", {
  pathForFile: (f) => webUtils.getPathForFile(f),
  pickZip: () => ipcRenderer.invoke("pick-zip"),
  importZip: (p) => ipcRenderer.invoke("import-zip", p),
  startRender: (o) => ipcRenderer.invoke("render-start", o),
  cancel: () => ipcRenderer.invoke("render-cancel"),
  setPaused: (p) => ipcRenderer.invoke("render-pause", !!p),
  pickOutDir: () => ipcRenderer.invoke("pick-outdir"),
  getSettings: () => ipcRenderer.invoke("settings-get"),
  setSettings: (s) => ipcRenderer.invoke("settings-set", s),
  showInFolder: (p) => ipcRenderer.invoke("show-in-folder", p),
  openFile: (p) => ipcRenderer.invoke("open-file", p),
  openLog: () => ipcRenderer.invoke("open-log"),
  getLog: () => ipcRenderer.invoke("get-log"),
  toggleEngineWindow: (v) => ipcRenderer.invoke("engine-window", !!v),
  onEvent: (cb) => on("engine-event", cb),
  onImportProgress: (cb) => on("import-progress", cb),
});
