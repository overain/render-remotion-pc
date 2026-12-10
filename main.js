// Render Remotion PC — versi Windows dari Render Remotion Mobile.
// Mesin render (engine/engine.js) sama persis dengan versi Android: Babel + @remotion/web-renderer (WebCodecs).
// Di sini ia berjalan di jendela Chromium tersembunyi (Electron); Node menggantikan peran Kotlin
// (ekstrak ZIP, server berkas proyek, penulisan MP4, cache font).
const { app, BrowserWindow, ipcMain, dialog, shell, session, powerSaveBlocker, Menu } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const crypto = require("node:crypto");
const yauzl = require("yauzl");

// ---------- Flag Chromium: render tidak boleh melambat saat jendela tersembunyi ----------
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-zero-copy");

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const SKIP_DIRS = new Set(["node_modules", ".git", "__MACOSX", ".cache", ".github"]);
const MAX_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB isi ZIP
const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

let ui = null;          // jendela antarmuka
let engine = null;      // jendela mesin (tersembunyi)
let port = 0;
let engineReady = false;
let pendingJs = [];
let projectDir = null;
let project = null;     // { name, files, comps }
let silentLoad = false; // muat ulang proyek di latar tanpa mengubah antarmuka
let job = null;         // { fd, tmp, final, comp, opts, startedAt }
let blocker = null;
let engineShown = false;
const waiters = { loaded: null, finished: null };
let queue = [];         // antrean render
let running = false;    // antrean sedang berjalan
let qSeq = 0;
let cur = null;         // item antrean yang sedang diproses

const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
const defaults = () => ({ outDir: path.join(app.getPath("videos"), "Render Remotion PC"), quality: "high", scale: 1, light: false, muted: false, licenseKey: "" });
function readSettings() {
  try { return { ...defaults(), ...JSON.parse(fs.readFileSync(settingsFile(), "utf8")) }; } catch { return defaults(); }
}
function writeSettings(s) {
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch { /* abaikan */ }
}

const logFile = () => path.join(app.getPath("userData"), "render.log");
let logStream = null;
function writeLog(line) {
  try {
    if (!logStream) { fs.mkdirSync(path.dirname(logFile()), { recursive: true }); logStream = fs.createWriteStream(logFile(), { flags: "w" }); }
    logStream.write(`[${new Date().toISOString().slice(11, 19)}] ${line}\n`);
  } catch { /* abaikan */ }
}

const toUi = (o) => { if (ui && !ui.isDestroyed()) ui.webContents.send("engine-event", o); };

// ---------- Server lokal: /engine, /project, /fontproxy ----------
const MIME = {
  html: "text/html", htm: "text/html", js: "text/javascript", mjs: "text/javascript", cjs: "text/javascript",
  ts: "text/plain", tsx: "text/plain", jsx: "text/plain", json: "application/json", css: "text/css", svg: "image/svg+xml",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/mp4", ogg: "audio/ogg", oga: "audio/ogg",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf",
  glb: "model/gltf-binary", gltf: "model/gltf+json", wasm: "application/wasm",
};
const mime = (name) => MIME[path.extname(name).slice(1).toLowerCase()] || "application/octet-stream";
const engineDir = () => (app.isPackaged ? path.join(process.resourcesPath, "engine") : path.join(__dirname, "engine"));
const CORS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-cache" };

function inside(root, file) {
  const r = path.resolve(root) + path.sep;
  const f = path.resolve(file);
  return f.startsWith(r);
}

function sendFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, CORS); res.end("Not Found"); return; }
    const size = st.size;
    const type = mime(file);
    const range = req.headers.range;
    const m = range && /^bytes=(\d*)-(\d*)/.exec(range);
    if (m && (m[1] || m[2])) {
      let start, end;
      if (m[1] === "") { start = Math.max(0, size - Number(m[2])); end = size - 1; }
      else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
      if (start >= size || start > end) { res.writeHead(416, { ...CORS, "Content-Range": `bytes */${size}` }); res.end(); return; }
      res.writeHead(206, { ...CORS, "Content-Type": type, "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
      if (req.method === "HEAD") { res.end(); return; }
      fs.createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
      return;
    }
    res.writeHead(200, { ...CORS, "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": size });
    if (req.method === "HEAD") { res.end(); return; }
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
  });
}

function fontCacheDir() { const d = path.join(app.getPath("userData"), "fonts"); fs.mkdirSync(d, { recursive: true }); return d; }
async function serveFont(res, url) {
  let u;
  try { u = new URL(url); } catch { res.writeHead(400, CORS); res.end("bad url"); return; }
  if (u.protocol !== "https:" || !FONT_HOSTS.has(u.hostname)) { res.writeHead(403, CORS); res.end("Forbidden"); return; }
  const key = crypto.createHash("sha1").update(u.href).digest("hex");
  const file = path.join(fontCacheDir(), key);
  const typeFile = file + ".type";
  try {
    if (!fs.existsSync(file)) {
      const r = await fetch(u.href, { headers: { "User-Agent": engine && !engine.isDestroyed() ? engine.webContents.userAgent : "Mozilla/5.0" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      fs.writeFileSync(file + ".tmp", buf);
      fs.writeFileSync(typeFile, r.headers.get("content-type") || "application/octet-stream");
      fs.renameSync(file + ".tmp", file);
    }
    const type = (fs.existsSync(typeFile) ? fs.readFileSync(typeFile, "utf8") : "font/woff2");
    const body = fs.readFileSync(file);
    res.writeHead(200, { ...CORS, "Content-Type": type, "Content-Length": body.length });
    res.end(body);
  } catch (e) {
    writeLog("font offline/gagal: " + u.href + " · " + e.message);
    res.writeHead(502, CORS); res.end("font unavailable");
  }
}

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      try {
        const u = new URL(req.url, "http://127.0.0.1");
        const p = decodeURIComponent(u.pathname);
        if (p.startsWith("/engine/")) {
          const rel = p.slice("/engine/".length);
          const f = path.join(engineDir(), rel);
          if (!inside(engineDir(), f)) { res.writeHead(403, CORS); res.end("Forbidden"); return; }
          return sendFile(req, res, f);
        }
        if (p.startsWith("/project/")) {
          if (!projectDir) { res.writeHead(404, CORS); res.end("No project"); return; }
          const f = path.join(projectDir, p.slice("/project/".length));
          if (!inside(projectDir, f)) { res.writeHead(403, CORS); res.end("Forbidden"); return; }
          return sendFile(req, res, f);
        }
        if (p === "/fontproxy") return void serveFont(res, u.searchParams.get("u") || "");
        res.writeHead(404, CORS); res.end("Not Found");
      } catch { res.writeHead(500, CORS); res.end("Internal error"); }
    });
    srv.listen(0, "127.0.0.1", () => { port = srv.address().port; resolve(); });
  });
}

// ---------- Mesin render ----------
function runJs(js) {
  if (engineReady && engine && !engine.isDestroyed()) engine.webContents.executeJavaScript(js).catch((e) => writeLog("JS gagal: " + e.message));
  else pendingJs.push(js);
}
const call = (fn, arg) => runJs(`RRM.${fn}(${arg === undefined ? "" : JSON.stringify(arg)})`);

function createEngine() {
  engineReady = false;
  pendingJs = [];
  if (engine && !engine.isDestroyed()) engine.destroy();
  engine = new BrowserWindow({
    show: false, width: 1280, height: 720, title: "Mesin render (debug)",
    webPreferences: { preload: path.join(__dirname, "preload-engine.js"), backgroundThrottling: false, contextIsolation: true, sandbox: false, webSecurity: true },
  });
  engine.setMenuBarVisibility(false);
  engine.on("close", (e) => { if (engineShown && !app.isQuitting) { e.preventDefault(); engine.hide(); engineShown = false; } });
  engine.webContents.on("render-process-gone", (_e, d) => {
    writeLog("RENDERER MATI: " + d.reason);
    const wasRendering = !!job;
    abortJob();
    if (waiters.loaded) { const w = waiters.loaded; waiters.loaded = null; w.reject(new Error(`Mesin render berhenti (${d.reason}).`)); }
    if (waiters.finished) { const w = waiters.finished; waiters.finished = null; w({ type: "error", message: `Mesin render berhenti (${d.reason}). Coba skala 75% atau 50%.` }); }
    if (!running) toUi({ type: "error", stage: "engine", message: `Mesin render berhenti (${d.reason}). Coba skala 75% atau 50%, atau tutup aplikasi lain yang memakai GPU/RAM.` });
    if (!wasRendering) toUi({ type: "log", level: "error", message: "Mesin dimulai ulang" });
    createEngine();
    if (project && !running) { silentLoad = true; loadProject(); }
  });
  engine.webContents.on("console-message", (ev) => { if (ev.level === "error" || ev.level === 3) writeLog("CONSOLE " + ev.message); });
  engine.loadURL(`http://127.0.0.1:${port}/engine/index.html`);
  if (engineShown) engine.show();
}

function loadProject() {
  if (!project) return;
  call("load", JSON.stringify({ files: project.files }));
}

// Muat ulang halaman mesin agar memori native/GPU bersih di antara render
function reloadEngineAndProject() {
  if (!project) return;
  engineReady = false;
  silentLoad = true;
  createEngine();
  loadProject();
}

function onEngineEvent(o) {
  if (o.type === "ready") {
    engineReady = true;
    const q = pendingJs; pendingJs = [];
    for (const js of q) engine.webContents.executeJavaScript(js).catch(() => {});
    if (!project) toUi({ type: "engine-ready" });
    return;
  }
  if (o.type === "log") writeLog(`${o.level}: ${o.message}`);
  if (o.type === "loaded") {
    if (project) project.comps = o.compositions;
    if (waiters.loaded) { const w = waiters.loaded; waiters.loaded = null; silentLoad = false; w.resolve(o); return; }
    if (silentLoad) { silentLoad = false; writeLog("Proyek dimuat ulang di latar (bersih)"); return; }
  }
  if (o.type === "error" && o.stage === "load") {
    silentLoad = false;
    if (waiters.loaded) { const w = waiters.loaded; waiters.loaded = null; w.reject(new Error(o.message)); return; }
  }
  if (o.type === "done" || o.type === "cancelled" || (o.type === "error" && o.stage === "render")) {
    const info = finishJob(o);
    if (info) o = { ...o, ...info };
    if (waiters.finished) { const w = waiters.finished; waiters.finished = null; w(o); return; }
  }
  if (running && cur) {
    // Render antrean: jangan ubah tampilan utama, cukup perbarui item
    if (o.type === "started") { cur.encoder = o.encoder; cur.total = o.total; cur.size = `${o.width}x${o.height}`; broadcastQueue(); }
    else if (o.type === "progress") { cur.progress = o.progress; cur.rendered = o.rendered; cur.total = o.total; cur.elapsed = o.elapsed; broadcastQueue(); }
    else if (o.type === "log") toUi(o);
    return;
  }
  toUi(o);
}

// ---------- Berkas keluaran ----------
function writeChunk(position, b64) {
  if (!job) return;
  const buf = Buffer.from(b64, "base64");
  fs.writeSync(job.fd, buf, 0, buf.length, position);
}
function abortJob() {
  if (!job) return;
  try { fs.closeSync(job.fd); } catch { /* sudah tertutup */ }
  try { fs.unlinkSync(job.tmp); } catch { /* sudah hilang */ }
  job = null;
  if (blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
}
function finishJob(o) {
  if (!job) return null;
  const j = job;
  job = null;
  if (blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
  try { fs.fsyncSync(j.fd); } catch { /* abaikan */ }
  try { fs.closeSync(j.fd); } catch { /* abaikan */ }
  let result = null;
  if (o.type === "done") {
    try {
      const size = fs.statSync(j.tmp).size;
      if (fs.existsSync(j.final)) fs.unlinkSync(j.final);
      fs.renameSync(j.tmp, j.final);
      result = { file: j.final, size, wrote: o.bytes };
      writeLog(`Selesai: ${j.final} (${size} byte) dalam ${o.ms} ms`);
    } catch (e) { result = { saveError: e.message }; }
  } else {
    try { fs.unlinkSync(j.tmp); } catch { /* abaikan */ }
  }
  if (!running) setTimeout(reloadEngineAndProject, 300);
  return result;
}

const evenScaleFor = (w, h, s) => {
  const ok = (x) => { const a = Math.round(w * x), b = Math.round(h * x); return a >= 2 && b >= 2 && a % 2 === 0 && b % 2 === 0; };
  if (ok(s)) return s;
  for (let d = 0.0005; d < 0.1; d += 0.0005) { if (ok(s - d)) return s - d; if (ok(s + d)) return s + d; }
  return s;
};
const safeName = (s) => String(s).replace(/[^\p{L}\p{N} ._-]+/gu, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "video";
const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

// ---------- Ekstrak ZIP ----------
function extractZip(zipPath, dest, onProgress) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return reject(new Error("ZIP rusak atau tidak bisa dibuka: " + err.message));
      const root = path.resolve(dest) + path.sep;
      let total = 0, lastEmit = 0;
      zip.on("error", (e) => reject(new Error("ZIP rusak atau tidak lengkap: " + e.message)));
      zip.on("end", resolve);
      zip.on("entry", (entry) => {
        const name = entry.fileName.replace(/\\/g, "/");
        const parts = name.split("/").filter(Boolean);
        if (!parts.length || parts.some((p) => SKIP_DIRS.has(p)) || parts[parts.length - 1] === ".DS_Store") return zip.readEntry();
        const out = path.resolve(dest, ...parts);
        if (!(out + path.sep).startsWith(root) && out !== path.resolve(dest)) return reject(new Error("ZIP berisi path tidak aman: " + name));
        if (/\/$/.test(entry.fileName)) { fs.mkdirSync(out, { recursive: true }); return zip.readEntry(); }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        zip.openReadStream(entry, (e2, rs) => {
          if (e2) return reject(e2);
          const ws = fs.createWriteStream(out);
          rs.on("data", (c) => {
            total += c.length;
            if (total > MAX_BYTES) { rs.destroy(new Error("Isi ZIP lebih dari 4 GB")); return; }
            const now = Date.now();
            if (now - lastEmit > 150) { lastEmit = now; onProgress(total, name); }
          });
          rs.on("error", reject);
          ws.on("error", reject);
          ws.on("close", () => zip.readEntry());
          rs.pipe(ws);
        });
      });
      zip.readEntry();
    });
  }).then(() => undefined);
}

function walk(dir, base, out, depthLimit = 99, depth = 0) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < depthLimit) walk(path.join(dir, e.name), base, out, depthLimit, depth + 1); }
    else if (e.isFile()) out.push(path.relative(base, path.join(dir, e.name)).split(path.sep).join("/"));
  }
  return out;
}
function dirsUnder(dir, maxDepth) {
  const res = [dir];
  const rec = (d, depth) => {
    if (depth >= maxDepth) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory() && !SKIP_DIRS.has(e.name)) { const p = path.join(d, e.name); res.push(p); rec(p, depth + 1); }
    }
  };
  rec(dir, 0);
  return res;
}
function findRoot(dir) {
  const cands = dirsUnder(dir, 4).sort((a, b) => a.length - b.length);
  const entries = ["index.ts", "index.tsx", "index.js", "index.jsx"];
  const a = cands.find((d) => entries.some((n) => fs.existsSync(path.join(d, "src", n))) || fs.existsSync(path.join(d, "remotion.config.ts")));
  if (a) return a;
  return cands.find((d) => fs.existsSync(path.join(d, "package.json"))) || null;
}
function projectName(root, fallback) {
  try {
    const n = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).name;
    if (n && String(n).trim()) return String(n);
  } catch { /* lanjut */ }
  return (fallback || "").replace(/\.zip$/i, "") || path.basename(root);
}

async function importZip(zipPath) {
  if (job) throw new Error("Tunggu render yang sedang berjalan selesai dulu.");
  const base = path.join(app.getPath("userData"), "projects");
  fs.rmSync(base, { recursive: true, force: true }); // simpan satu proyek saja
  const dest = path.join(base, String(Date.now()));
  fs.mkdirSync(dest, { recursive: true });
  await extractZip(zipPath, dest, (bytes, name) => { if (ui && !ui.isDestroyed()) ui.webContents.send("import-progress", { bytes, name }); });
  const root = findRoot(dest);
  if (!root) throw new Error("Ini bukan proyek Remotion: tidak ada src/index.ts / package.json");
  const files = walk(root, root, []);
  if (!files.length) throw new Error("ZIP kosong atau rusak. Coba ZIP lain.");
  projectDir = root;
  project = { name: projectName(root, path.basename(zipPath)), files, comps: [] };
  silentLoad = false;
  writeLog(`Proyek: ${project.name} · ${files.length} berkas · ${root}`);
  // Segarkan mesin supaya modul proyek sebelumnya tidak tersisa
  engineReady = false;
  createEngine();
  loadProject();
  return { name: project.name, fileCount: files.length };
}

// ---------- IPC ----------
ipcMain.on("engine:event", (e, json) => {
  if (!engine || e.sender !== engine.webContents) return;
  try { onEngineEvent(JSON.parse(json)); } catch (err) { writeLog("event rusak: " + err.message); }
});
ipcMain.on("engine:chunk", (e, position, b64) => {
  if (!engine || e.sender !== engine.webContents) return;
  try { writeChunk(position, b64); } catch (err) { writeLog("tulis gagal: " + err.message); toUi({ type: "error", stage: "render", message: "Gagal menulis file: " + err.message }); abortJob(); call("cancel"); }
});

ipcMain.handle("pick-zip", async () => {
  const r = await dialog.showOpenDialog(ui, { title: "Pilih ZIP proyek Remotion", properties: ["openFile"], filters: [{ name: "ZIP", extensions: ["zip"] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("import-zip", async (_e, p) => {
  if (running) return { ok: false, message: "Antrean sedang berjalan. Tunggu selesai dulu." };
  try { return { ok: true, ...(await importZip(p)) }; } catch (e) { writeLog("import gagal: " + e.message); return { ok: false, message: e.message }; }
});
ipcMain.handle("pick-outdir", async () => {
  const s = readSettings();
  const r = await dialog.showOpenDialog(ui, { title: "Folder hasil render", defaultPath: s.outDir, properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("settings-get", () => readSettings());
ipcMain.handle("settings-set", (_e, s) => { const n = { ...readSettings(), ...s }; writeSettings(n); return n; });
ipcMain.handle("show-in-folder", (_e, p) => { if (p) shell.showItemInFolder(p); });
ipcMain.handle("open-file", (_e, p) => { if (p) return shell.openPath(p); });
ipcMain.handle("open-log", () => { if (fs.existsSync(logFile())) shell.showItemInFolder(logFile()); });
ipcMain.handle("get-log", () => { try { return fs.readFileSync(logFile(), "utf8"); } catch { return ""; } });
ipcMain.handle("engine-window", (_e, v) => { engineShown = v; if (engine && !engine.isDestroyed()) { if (v) engine.show(); else engine.hide(); } });

function beginRender(o) {
  if (job) return { ok: false, message: "Render sedang berjalan." };
  if (!project || !engineReady) return { ok: false, message: "Mesin belum siap. Tunggu proyek selesai dimuat." };
  const c = (project.comps || []).find((x) => x.id === o.compositionId);
  if (!c) return { ok: false, message: "Komposisi tidak ditemukan." };
  const s = readSettings();
  const outDir = o.outDir || s.outDir;
  try { fs.mkdirSync(outDir, { recursive: true }); } catch (e) { return { ok: false, message: "Folder hasil tidak bisa dibuat: " + e.message }; }
  const scale = evenScaleFor(c.width, c.height, Math.min(1, Math.max(0.1, Number(o.scale) || 1)));
  const outW = Math.round(c.width * scale), outH = Math.round(c.height * scale);
  const final = path.join(outDir, `${safeName(project.name)}_${safeName(c.id)}_${stamp()}.mp4`);
  const tmp = final + ".part";
  let range = null;
  if (o.frameRange && Number.isInteger(o.frameRange[0]) && Number.isInteger(o.frameRange[1])) {
    const a = Math.max(0, o.frameRange[0]), b = Math.min(c.durationInFrames - 1, o.frameRange[1]);
    if (a > b) return { ok: false, message: "Rentang frame tidak valid." };
    range = [a, b];
  }
  let fd;
  try { fd = fs.openSync(tmp, "w+"); } catch (e) { return { ok: false, message: "Tidak bisa membuat file hasil: " + e.message }; }
  job = { fd, tmp, final, startedAt: Date.now() };
  blocker = powerSaveBlocker.start("prevent-app-suspension");
  const opts = { compositionId: c.id, quality: o.quality || "high", scale, licenseKey: o.licenseKey || "", light: !!o.light, muted: !!o.muted, frameRange: range, container: "mp4" };
  writeLog(`Mulai render ${c.id}: ${c.width}x${c.height} → ${outW}x${outH}, ${c.fps} fps, ${c.durationInFrames} frame, kualitas ${opts.quality}, ringan ${opts.light}, bisu ${opts.muted}`);
  call("render", JSON.stringify(opts));
  return { ok: true, outW, outH, file: final };
}
ipcMain.handle("render-start", (_e, o) => {
  if (running) return { ok: false, message: "Antrean sedang berjalan. Tunggu selesai atau kosongkan antrean." };
  return beginRender(o);
});
ipcMain.handle("render-cancel", () => { call("cancel"); });
ipcMain.handle("render-pause", (_e, p) => { runJs(`RRM.setPaused(${p ? "true" : "false"})`); });

// ---------- Antrean (batch) + folder pantau ----------
// Folder pantau: Dokumen\Render Remotion PC\Antrean
//   *.zip yang masuk otomatis diantrekan (opsional: nama.json di sebelahnya berisi pengaturan).
//   Hasil MP4 + nama.result.json ada di Hasil\, ZIP dipindah ke Selesai\ atau Gagal\.
//   status.json selalu berisi keadaan antrean terkini (untuk dibaca Claude).
const inboxDir = () => path.join(app.getPath("documents"), "Render Remotion PC", "Antrean");
const sub = (n) => path.join(inboxDir(), n);
function ensureInbox() { for (const n of ["", "Diproses", "Hasil", "Selesai", "Gagal"]) { try { fs.mkdirSync(sub(n), { recursive: true }); } catch { /* abaikan */ } } }

const publicItem = (q) => ({ id: q.id, name: q.name, status: q.status, source: q.source, current: q.current || "", progress: q.progress || 0, rendered: q.rendered || 0, total: q.total || 0, encoder: q.encoder || "", files: q.files, error: q.error || "", comps: q.compsDone || 0, compsAll: q.compsAll || 0 });
let lastStatusWrite = 0, statusTimer = null;
function writeStatus() {
  statusTimer = null; lastStatusWrite = Date.now();
  try {
    fs.writeFileSync(path.join(inboxDir(), "status.json"), JSON.stringify({ updated: new Date().toISOString(), running, queue: queue.map(publicItem) }, null, 2));
  } catch { /* abaikan */ }
}
function broadcastQueue() {
  if (ui && !ui.isDestroyed()) ui.webContents.send("queue-update", queue.map(publicItem));
  if (Date.now() - lastStatusWrite > 1000) writeStatus(); else if (!statusTimer) statusTimer = setTimeout(writeStatus, 1000);
}

function readSidecar(zip) {
  const j = zip.replace(/\.zip$/i, "") + ".json";
  try { return JSON.parse(fs.readFileSync(j, "utf8")); } catch { return {}; }
}

function enqueue(zip, source, extra = {}) {
  if (!/\.zip$/i.test(zip) || !fs.existsSync(zip)) return null;
  const item = { id: ++qSeq, zip, name: path.basename(zip), status: "menunggu", source, files: [], extra, startedAt: 0 };
  queue.push(item);
  writeLog(`Antrean + ${item.name} (${source})`);
  broadcastQueue();
  processQueue();
  return item;
}

function waitLoaded(start) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { if (waiters.loaded) { waiters.loaded = null; reject(new Error("Memuat proyek terlalu lama (lebih dari 5 menit).")); } }, 300000);
    waiters.loaded = { resolve: (o) => { clearTimeout(t); resolve(o); }, reject: (e) => { clearTimeout(t); reject(e); } };
    Promise.resolve().then(start).catch((e) => { clearTimeout(t); waiters.loaded = null; reject(e); });
  });
}
function waitRender(o) {
  return new Promise((resolve) => {
    waiters.finished = resolve;
    const r = beginRender(o);
    if (!r.ok) { waiters.finished = null; resolve({ type: "error", message: r.message }); }
  });
}

async function runItem(item) {
  cur = item;
  item.startedAt = Date.now();
  item.status = "memuat"; broadcastQueue();
  const side = item.extra.sidecar ?? readSidecar(item.zip);
  const s = { ...readSettings(), ...side };
  const outDir = item.extra.outDir || (side.outDir) || (item.source === "inbox" ? sub("Hasil") : s.outDir);
  const loaded = await waitLoaded(() => importZip(item.zip));
  let ids = loaded.compositions.map((c) => c.id);
  if (side.compositionId && side.compositionId !== "all") {
    if (!ids.includes(side.compositionId)) throw new Error(`Komposisi "${side.compositionId}" tidak ada. Yang ada: ${ids.join(", ")}`);
    ids = [side.compositionId];
  } else if (!side.compositionId) ids = ids.slice(0, 1); // bawaan: komposisi pertama
  item.compsAll = ids.length; item.compsDone = 0;
  for (let i = 0; i < ids.length; i++) {
    if (i > 0) { item.status = "memuat"; broadcastQueue(); await waitLoaded(() => { createEngine(); loadProject(); }); } // mesin bersih tiap komposisi
    item.current = ids[i]; item.status = "merender"; item.progress = 0; item.rendered = 0; item.total = 0; broadcastQueue();
    const r = await waitRender({ compositionId: ids[i], quality: s.quality, scale: s.scale, light: s.light, muted: s.muted, licenseKey: s.licenseKey, frameRange: side.frameRange || null, outDir });
    if (r.type === "done") { if (r.saveError) throw new Error(r.saveError); item.files.push(r.file); item.compsDone++; }
    else if (r.type === "cancelled") { item.status = "dibatalkan"; return; }
    else throw new Error(r.message || "Render gagal");
  }
  item.status = "selesai";
}

function finalizeItem(item) {
  const secs = Math.round((Date.now() - item.startedAt) / 1000);
  const result = { status: item.status, zip: item.name, files: item.files, error: item.error || undefined, seconds: secs, finished: new Date().toISOString() };
  try {
    const base = item.name.replace(/\.zip$/i, "");
    if (item.source === "inbox") {
      fs.writeFileSync(path.join(sub("Hasil"), base + ".result.json"), JSON.stringify(result, null, 2));
      const dest = path.join(sub(item.status === "selesai" ? "Selesai" : "Gagal"), item.name);
      fs.rmSync(dest, { force: true });
      fs.renameSync(item.zip, dest);
      for (const ext of [".json"]) { const sc = path.join(sub("Diproses"), base + ext); if (fs.existsSync(sc)) fs.renameSync(sc, path.join(sub(item.status === "selesai" ? "Selesai" : "Gagal"), base + ext)); }
    }
  } catch (e) { writeLog("finalisasi antrean: " + e.message); }
}

async function processQueue() {
  if (running) return;
  running = true;
  try {
    let item;
    while ((item = queue.find((q) => q.status === "menunggu"))) {
      try { await runItem(item); } catch (e) { item.status = "gagal"; item.error = e.message; writeLog(`Antrean gagal (${item.name}): ${e.message}`); }
      finalizeItem(item);
      cur = null;
      broadcastQueue();
    }
  } finally {
    running = false; cur = null;
    broadcastQueue(); writeStatus();
    if (project) setTimeout(reloadEngineAndProject, 300);
  }
}

// Pindai folder pantau: ZIP dianggap lengkap bila ukurannya tidak berubah antar dua pindaian
const seenSize = new Map();
function scanInbox() {
  let names;
  try { names = fs.readdirSync(inboxDir()); } catch { return; }
  for (const n of names) {
    if (!/\.zip$/i.test(n)) continue;
    const p = path.join(inboxDir(), n);
    let st; try { st = fs.statSync(p); } catch { continue; }
    if (!st.isFile() || st.size === 0) continue;
    if (seenSize.get(p) !== st.size) { seenSize.set(p, st.size); continue; }
    seenSize.delete(p);
    const dest = path.join(sub("Diproses"), n);
    try {
      fs.rmSync(dest, { force: true });
      fs.renameSync(p, dest);
      const sc = p.replace(/\.zip$/i, ".json");
      if (fs.existsSync(sc)) fs.renameSync(sc, dest.replace(/\.zip$/i, ".json"));
    } catch { continue; } // masih dipakai proses lain; coba lagi nanti
    enqueue(dest, "inbox");
  }
}

ipcMain.handle("queue-pick", async () => {
  const r = await dialog.showOpenDialog(ui, { title: "Tambah ZIP ke antrean", properties: ["openFile", "multiSelections"], filters: [{ name: "ZIP", extensions: ["zip"] }] });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle("queue-add", (_e, paths) => { let n = 0; for (const p of paths || []) if (enqueue(p, "ui")) n++; return n; });
ipcMain.handle("queue-get", () => queue.map(publicItem));
ipcMain.handle("queue-clear", () => { queue = queue.filter((q) => q.status === "menunggu" || q.status === "memuat" || q.status === "merender"); broadcastQueue(); });
ipcMain.handle("queue-cancel-item", (_e, id) => {
  const q = queue.find((x) => x.id === id);
  if (!q) return;
  if (q.status === "menunggu") { q.status = "dibatalkan"; broadcastQueue(); }
  else if (q.status === "merender") call("cancel");
});
ipcMain.handle("open-inbox", () => { ensureInbox(); return shell.openPath(inboxDir()); });
ipcMain.handle("inbox-path", () => inboxDir());

function zipsFromArgs(argv) { return argv.slice(1).filter((a) => /\.zip$/i.test(a) && fs.existsSync(a)).map((a) => path.resolve(a)); }

// ---------- Jendela ----------
function createUi() {
  ui = new BrowserWindow({
    width: 1000, height: 720, minWidth: 820, minHeight: 600, backgroundColor: "#0b0d12", title: "Render Remotion PC",
    webPreferences: { preload: path.join(__dirname, "preload-ui.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  ui.loadFile(path.join(__dirname, "ui", "index.html"));
  ui.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  ui.webContents.on("will-navigate", (e) => e.preventDefault());
  ui.on("closed", () => { ui = null; app.quit(); });
}

app.on("second-instance", (_e, argv) => {
  if (ui) { if (ui.isMinimized()) ui.restore(); ui.focus(); }
  for (const z of zipsFromArgs(argv.slice(0))) enqueue(z, "cli");
});
app.on("before-quit", () => { app.isQuitting = true; });
app.on("window-all-closed", () => app.quit());

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  await startServer();
  // Font Google lewat cache disk: bisa offline setelah sekali diunduh
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["https://fonts.googleapis.com/*", "https://fonts.gstatic.com/*"] }, (d, cb) => {
    cb({ redirectURL: `http://127.0.0.1:${port}/fontproxy?u=${encodeURIComponent(d.url)}` });
  });
  createUi();
  createEngine();
  ensureInbox();
  writeStatus();
  setInterval(scanInbox, 3000);
  for (const z of zipsFromArgs(process.argv)) enqueue(z, "cli");
});
