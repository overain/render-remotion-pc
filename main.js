// Render Remotion PC — versi Windows dari Render Remotion Mobile.
// Mesin render (engine/engine.js) sama dengan versi Android: Babel + @remotion/web-renderer (WebCodecs).
// Jendela Chromium tersembunyi:
//   - "inspect"           : membuka ZIP di halaman Proyek untuk membaca daftar komposisi
//   - "render0".."renderN": jalur render. Satu komposisi dibagi per rentang frame ke beberapa jalur
//                           (render paralel), audio dirender sekali, lalu digabung tanpa encode ulang (merge.js).
// Inspect dan render punya server lokal sendiri, jadi memeriksa proyek baru tidak mengganggu render yang berjalan.
const { app, BrowserWindow, ipcMain, dialog, shell, session, powerSaveBlocker, Menu } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const crypto = require("node:crypto");
const os = require("node:os");
const yauzl = require("yauzl");
const { mergeSegments } = require("./merge");
const updater = require("./updater");

app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-zero-copy");

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const SKIP_DIRS = new Set(["node_modules", ".git", "__MACOSX", ".cache", ".github"]);
const MAX_BYTES = 4 * 1024 * 1024 * 1024;
const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);
const ACTIVE = new Set(["memuat", "merender", "menggabung"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ui = null;
let blocker = null;
let job = null;                 // berkas keluaran yang sedang ditulis
let queue = [];
let running = false;
let paused = false;
let qSeq = 0;
let cur = null;
let inspectBusy = false;

// ---------- Pengaturan ----------
const inboxDir = () => path.join(app.getPath("documents"), "Render Remotion PC", "Antrean");
const sub = (n) => path.join(inboxDir(), n);
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
const defaults = () => ({
  outDir: path.join(app.getPath("videos"), "Render Remotion PC"),
  queueOutDir: "",            // kosong = Antrean\Hasil
  queueComps: "first",        // komposisi bawaan untuk ZIP yang masuk antrean: first | all
  quality: "high", scale: 1, light: false, muted: false, licenseKey: "", showEngine: false,
  parallel: 0,                // 0 = otomatis sesuai CPU/RAM
  folders: [],                // folder favorit: [{ name, path }]
  autoUpdate: true,
});
function readSettings() { try { return { ...defaults(), ...JSON.parse(fs.readFileSync(settingsFile(), "utf8")) }; } catch { return defaults(); } }
function writeSettings(s) { try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch { /* abaikan */ } }
const queueOutDir = (s = readSettings()) => s.queueOutDir || sub("Hasil");

// ---------- Log ----------
const logFile = () => path.join(app.getPath("userData"), "render.log");
let logStream = null;
function writeLog(line) {
  try {
    if (!logStream) { fs.mkdirSync(path.dirname(logFile()), { recursive: true }); logStream = fs.createWriteStream(logFile(), { flags: "w" }); }
    logStream.write(`[${new Date().toISOString().slice(11, 19)}] ${line}\n`);
  } catch { /* abaikan */ }
}
const send = (ch, data) => { if (ui && !ui.isDestroyed()) ui.webContents.send(ch, data); };
function uiLog(level, message) { writeLog(`${level}: ${message}`); send("log", { level, message }); }

// ---------- Server lokal ----------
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
const inside = (root, file) => path.resolve(file).startsWith(path.resolve(root) + path.sep);

function sendFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, CORS); res.end("Not Found"); return; }
    const size = st.size, type = mime(file);
    const m = req.headers.range && /^bytes=(\d*)-(\d*)/.exec(req.headers.range);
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
  const file = path.join(fontCacheDir(), crypto.createHash("sha1").update(u.href).digest("hex"));
  try {
    if (!fs.existsSync(file)) {
      const r = await fetch(u.href, { headers: { "User-Agent": app.userAgentFallback } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      fs.writeFileSync(file + ".tmp", Buffer.from(await r.arrayBuffer()));
      fs.writeFileSync(file + ".type", r.headers.get("content-type") || "application/octet-stream");
      fs.renameSync(file + ".tmp", file);
    }
    const type = fs.existsSync(file + ".type") ? fs.readFileSync(file + ".type", "utf8") : "font/woff2";
    const body = fs.readFileSync(file);
    res.writeHead(200, { ...CORS, "Content-Type": type, "Content-Length": body.length });
    res.end(body);
  } catch (e) {
    writeLog("font gagal: " + u.href + " · " + e.message);
    res.writeHead(502, CORS); res.end("font unavailable");
  }
}

function startServer(getDir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      try {
        const u = new URL(req.url, "http://127.0.0.1");
        const p = decodeURIComponent(u.pathname);
        if (p.startsWith("/engine/")) {
          const f = path.join(engineDir(), p.slice(8));
          if (!inside(engineDir(), f)) { res.writeHead(403, CORS); res.end(); return; }
          return sendFile(req, res, f);
        }
        if (p.startsWith("/project/")) {
          const dir = getDir();
          if (!dir) { res.writeHead(404, CORS); res.end("No project"); return; }
          const f = path.join(dir, p.slice(9));
          if (!inside(dir, f)) { res.writeHead(403, CORS); res.end(); return; }
          return sendFile(req, res, f);
        }
        if (p === "/fontproxy") return void serveFont(res, u.searchParams.get("u") || "");
        res.writeHead(404, CORS); res.end("Not Found");
      } catch { res.writeHead(500, CORS); res.end(); }
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv.address().port));
  });
}

// ---------- Mesin ----------
// Satu jendela "inspect" + beberapa jalur render (render0, render1, …) yang berbagi satu server proyek.
const mkEngine = (kind) => ({ kind, win: null, ready: false, pending: [], dir: null, port: 0, handler: null, job: null, fresh: false });
const engines = { inspect: mkEngine("inspect") };
const lanes = [];
let renderPort = 0, renderDir = null;
let activeLanes = [];
function lane(i) { while (lanes.length <= i) { const E = mkEngine("render" + lanes.length); E.port = renderPort; lanes.push(E); } return lanes[i]; }
const allEngines = () => [engines.inspect, ...lanes];

function kill(E, reason = "Dihentikan") {
  const h = E.handler; E.handler = null;
  if (E.win && !E.win.isDestroyed()) E.win.destroy();
  E.win = null; E.ready = false; E.pending = []; E.fresh = false;
  if (h) h({ type: "crash", message: reason });
}
const killLanes = (reason) => { for (const E of lanes) kill(E, reason); };

function spawnEngine(E) {
  kill(E);
  const w = new BrowserWindow({
    show: false, width: 1280, height: 720, title: `Mesin ${E.kind} (debug)`, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload-engine.js"), backgroundThrottling: false, contextIsolation: true, sandbox: false },
  });
  E.win = w;
  w.on("close", (e) => { if (!app.isQuitting) { e.preventDefault(); w.hide(); } });
  w.webContents.on("render-process-gone", (_e, d) => {
    if (E.win !== w) return;
    writeLog(`RENDERER ${E.kind} MATI: ${d.reason}`);
    E.win = null; E.ready = false; E.pending = []; E.fresh = false;
    try { w.destroy(); } catch { /* sudah */ }
    const h = E.handler; E.handler = null;
    if (h) h({ type: "crash", message: `Mesin render berhenti (${d.reason}). Coba resolusi 75% atau 50%, kurangi jalur paralel, atau tutup aplikasi lain yang memakai GPU/RAM.` });
  });
  w.webContents.on("console-message", (ev) => { if (ev.level === "error") writeLog(`CONSOLE ${E.kind}: ${ev.message}`); });
  w.loadURL(`http://127.0.0.1:${E.port}/engine/index.html`);
  if (readSettings().showEngine) w.showInactive();
}

function run(E, js) {
  if (E.ready && E.win && !E.win.isDestroyed()) E.win.webContents.executeJavaScript(js).catch((e) => writeLog("JS gagal: " + e.message));
  else E.pending.push(js);
}

const engineFor = (sender) => allEngines().find((x) => x.win && !x.win.isDestroyed() && x.win.webContents === sender);
ipcMain.on("engine:event", (e, json) => {
  const E = engineFor(e.sender);
  if (!E) return;
  let o; try { o = JSON.parse(json); } catch { return; }
  if (o.type === "ready") {
    E.ready = true;
    const q = E.pending; E.pending = [];
    for (const js of q) E.win.webContents.executeJavaScript(js).catch(() => {});
    return;
  }
  if (o.type === "log") { writeLog(`[${E.kind}] ${o.level}: ${o.message}`); if (o.level === "error" || o.level === "warn") send("log", { level: o.level, message: `[${E.kind}] ${o.message}` }); }
  if (E.handler) E.handler(o);
});
ipcMain.on("engine:chunk", (e, position, b64) => {
  const E = engineFor(e.sender);
  if (!E || !E.job || E.job.failed) return;
  try { const buf = Buffer.from(b64, "base64"); fs.writeSync(E.job.fd, buf, 0, buf.length, Number(position)); }
  catch (err) { E.job.failed = "Gagal menulis file: " + err.message; run(E, "RRM.cancel()"); }
});

function loadIn(E, dir, files) {
  return new Promise((resolve, reject) => {
    spawnEngine(E);
    E.dir = dir;
    const timer = setTimeout(() => { if (E.handler === h) { E.handler = null; reject(new Error("Memuat proyek terlalu lama (lebih dari 5 menit).")); } }, 300000);
    const h = (o) => {
      if (o.type === "loaded") { clearTimeout(timer); E.handler = null; E.fresh = true; resolve(o); }
      else if ((o.type === "error" && o.stage === "load") || o.type === "crash") { clearTimeout(timer); E.handler = null; reject(new Error(o.message)); }
    };
    E.handler = h;
    run(E, `RRM.load(${JSON.stringify(JSON.stringify({ files }))})`);
  });
}

function renderIn(E, opts, final, onEv) {
  return new Promise((resolve) => {
    const tmp = final + ".part";
    let fd;
    try { fd = fs.openSync(tmp, "w+"); } catch (e) { resolve({ type: "error", message: "Tidak bisa membuat file hasil: " + e.message }); return; }
    E.job = { fd, tmp, failed: null };
    E.fresh = false;
    if (blocker === null) blocker = powerSaveBlocker.start("prevent-app-suspension");
    E.handler = (o) => {
      if (o.type === "started" || o.type === "progress") { onEv(o); return; }
      if (!(o.type === "done" || o.type === "cancelled" || o.type === "crash" || (o.type === "error" && o.stage === "render"))) return;
      E.handler = null;
      const j = E.job; E.job = null;
      try { fs.fsyncSync(j.fd); } catch { /* abaikan */ }
      try { fs.closeSync(j.fd); } catch { /* abaikan */ }
      if (o.type === "done" && !j.failed) {
        try {
          fs.rmSync(final, { force: true });
          fs.renameSync(j.tmp, final);
          resolve({ type: "done", file: final, size: fs.statSync(final).size, ms: o.ms });
        } catch (e) { resolve({ type: "error", message: "Gagal menyimpan: " + e.message }); }
        return;
      }
      try { fs.unlinkSync(j.tmp); } catch { /* abaikan */ }
      if (j.failed) resolve({ type: "error", message: j.failed });
      else if (o.type === "cancelled") resolve(o);
      else resolve({ type: "error", message: o.message || "Render gagal" });
    };
    run(E, `RRM.render(${JSON.stringify(JSON.stringify(opts))})`);
  });
}

// ---------- ZIP ----------
function extractZip(zipPath, dest, onProgress) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return reject(new Error("ZIP rusak atau tidak bisa dibuka: " + err.message));
      const root = path.resolve(dest) + path.sep;
      let total = 0, last = 0;
      zip.on("error", (e) => reject(new Error("ZIP rusak atau tidak lengkap: " + e.message)));
      zip.on("end", () => resolve());
      zip.on("entry", (entry) => {
        const name = entry.fileName.replace(/\\/g, "/");
        const parts = name.split("/").filter(Boolean);
        if (!parts.length || parts.some((p) => SKIP_DIRS.has(p)) || parts[parts.length - 1] === ".DS_Store") return zip.readEntry();
        const out = path.resolve(dest, ...parts);
        if (!out.startsWith(root)) return reject(new Error("ZIP berisi path tidak aman: " + name));
        if (/\/$/.test(entry.fileName)) { fs.mkdirSync(out, { recursive: true }); return zip.readEntry(); }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        zip.openReadStream(entry, (e2, rs) => {
          if (e2) return reject(e2);
          const ws = fs.createWriteStream(out);
          rs.on("data", (c) => {
            total += c.length;
            if (total > MAX_BYTES) { rs.destroy(new Error("Isi ZIP lebih dari 4 GB")); return; }
            const now = Date.now();
            if (onProgress && now - last > 150) { last = now; onProgress(total); }
          });
          rs.on("error", reject);
          ws.on("error", reject);
          ws.on("close", () => zip.readEntry());
          rs.pipe(ws);
        });
      });
      zip.readEntry();
    });
  });
}
function walk(dir, base, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), base, out); }
    else if (e.isFile()) out.push(path.relative(base, path.join(dir, e.name)).split(path.sep).join("/"));
  }
  return out;
}
function dirsUnder(dir, maxDepth) {
  const res = [dir];
  const rec = (d, depth) => {
    if (depth >= maxDepth) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && !SKIP_DIRS.has(e.name)) { const p = path.join(d, e.name); res.push(p); rec(p, depth + 1); }
  };
  rec(dir, 0);
  return res;
}
function findRoot(dir) {
  const cands = dirsUnder(dir, 4).sort((a, b) => a.length - b.length);
  const entries = ["index.ts", "index.tsx", "index.js", "index.jsx"];
  return cands.find((d) => entries.some((n) => fs.existsSync(path.join(d, "src", n))) || fs.existsSync(path.join(d, "remotion.config.ts")))
    || cands.find((d) => fs.existsSync(path.join(d, "package.json"))) || null;
}
function projectName(root, fallback) {
  try { const n = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).name; if (n && String(n).trim()) return String(n); } catch { /* lanjut */ }
  return (fallback || "").replace(/\.zip$/i, "") || path.basename(root);
}
async function prepareProject(zipPath, baseName, onProgress) {
  if (!fs.existsSync(zipPath)) throw new Error("File ZIP tidak ditemukan: " + zipPath);
  const base = path.join(app.getPath("userData"), "work-" + baseName);
  fs.rmSync(base, { recursive: true, force: true });
  const dest = path.join(base, String(Date.now()));
  fs.mkdirSync(dest, { recursive: true });
  await extractZip(zipPath, dest, onProgress);
  const root = findRoot(dest);
  if (!root) throw new Error("Ini bukan proyek Remotion: tidak ada src/index.ts atau package.json");
  const files = walk(root, root, []);
  if (!files.length) throw new Error("ZIP kosong atau rusak.");
  return { root, files, name: projectName(root, path.basename(zipPath)) };
}

// ---------- Halaman Proyek (inspect) ----------
ipcMain.handle("project-open", async (_e, zip) => {
  if (inspectBusy) return { ok: false, message: "Masih memuat proyek lain, tunggu sebentar." };
  inspectBusy = true;
  const E = engines.inspect;
  try {
    kill(E);
    const p = await prepareProject(zip, "inspect", (bytes) => send("import-progress", { stage: "extract", bytes }));
    send("import-progress", { stage: "load" });
    const o = await loadIn(E, p.root, p.files);
    writeLog(`Proyek dibuka: ${p.name} · ${p.files.length} berkas · ${o.compositions.length} komposisi`);
    return { ok: true, zip, name: p.name, fileCount: p.files.length, entry: o.entry, compositions: o.compositions, ms: o.ms };
  } catch (e) {
    writeLog("buka proyek gagal: " + e.message);
    return { ok: false, message: e.message };
  } finally {
    kill(E); E.dir = null;
    inspectBusy = false;
  }
});
ipcMain.handle("project-close", () => {
  kill(engines.inspect); engines.inspect.dir = null;
  try { fs.rmSync(path.join(app.getPath("userData"), "work-inspect"), { recursive: true, force: true }); } catch { /* abaikan */ }
});

// ---------- Folder favorit ----------
const favorites = (s = readSettings()) => (Array.isArray(s.folders) ? s.folders : []).filter((f) => f && f.path);
function resolveFolder(v, s = readSettings()) {
  if (!v || typeof v !== "string") return null;
  const f = favorites(s).find((x) => x.name.toLowerCase() === v.trim().toLowerCase());
  return f ? f.path : v;
}

// ---------- Paralel ----------
const MIN_SEG_FRAMES = 45;
const autoLanes = () => {
  const cores = os.cpus().length || 4, memGb = os.totalmem() / 2 ** 30;
  return Math.max(1, Math.min(4, Math.floor(cores / 3), Math.floor(memGb / 3)));
};
function laneCount(o, s, frames) {
  let n = Number(o.parallel) > 0 ? Number(o.parallel) : Number(s.parallel) > 0 ? Number(s.parallel) : autoLanes();
  n = Math.min(Math.floor(n), 8, Math.floor(frames / MIN_SEG_FRAMES));
  return Math.max(1, n);
}

// ---------- Antrean ----------
const evenScaleFor = (w, h, s) => {
  const ok = (x) => { const a = Math.round(w * x), b = Math.round(h * x); return a >= 2 && b >= 2 && a % 2 === 0 && b % 2 === 0; };
  if (ok(s)) return s;
  for (let d = 0.0005; d < 0.1; d += 0.0005) { if (ok(s - d)) return s - d; if (ok(s + d)) return s + d; }
  return s;
};
const safeName = (s) => String(s).replace(/[^\p{L}\p{N} ._-]+/gu, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "video";
const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
function uniquePath(dir, name) {
  let f = path.join(dir, name), i = 2;
  while (fs.existsSync(f) || fs.existsSync(f + ".part")) f = path.join(dir, name.replace(/\.mp4$/, `-${i++}.mp4`));
  return f;
}
const defaultOutFor = (q, s) => (q.source === "project" ? s.outDir : queueOutDir(s));

const publicItem = (q, s) => ({
  id: q.id, name: q.name, zip: q.zip, source: q.source, status: q.status, hold: !!q.hold, compositions: q.compositions,
  current: q.current || "", progress: q.progress || 0, rendered: q.rendered || 0, total: q.total || 0,
  fps: q.fps || 0, eta: q.eta || 0, elapsed: q.elapsed || 0, encoder: q.encoder || "", size: q.size || "", lanes: q.lanes || 0,
  files: (q.files || []).map((f) => ({ path: f, exists: fs.existsSync(f) })), error: q.error || "", note: q.note || "",
  comps: q.compsDone || 0, compsAll: q.compsAll || 0,
  outDir: q.outDir || null, outDirEffective: q.outDir || defaultOutFor(q, s),
  seconds: q.startedAt && q.finishedAt ? Math.round((q.finishedAt - q.startedAt) / 1000) : 0, finishedAt: q.finishedAt || 0,
});
const snapshot = () => { const s = readSettings(); return { running, paused, current: cur ? cur.id : null, items: queue.map((q) => publicItem(q, s)) }; };

// Antrean disimpan supaya riwayat hasil dan item yang menunggu tetap ada setelah aplikasi ditutup.
const queueFile = () => path.join(app.getPath("userData"), "queue.json");
let saveTimer = null;
function saveQueue() {
  saveTimer = null;
  const keep = ["id", "zip", "name", "source", "status", "hold", "compositions", "opts", "outDir", "files", "error", "startedAt", "finishedAt", "compsDone", "compsAll"];
  const data = queue.slice(-300).map((q) => {
    const o = {}; for (const k of keep) o[k] = q[k];
    if (ACTIVE.has(o.status)) { o.status = "menunggu"; o.hold = true; }
    return o;
  });
  try { fs.writeFileSync(queueFile(), JSON.stringify({ seq: qSeq, items: data })); } catch { /* abaikan */ }
}
function loadQueue() {
  try {
    const j = JSON.parse(fs.readFileSync(queueFile(), "utf8"));
    qSeq = Number(j.seq) || 0;
    queue = (j.items || []).filter((q) => q && q.zip).map((q) => ({ ...q, files: q.files || [], hold: q.status === "menunggu" ? true : !!q.hold }));
  } catch { queue = []; }
}

let lastStatusWrite = 0, statusTimer = null;
function writeStatus() {
  statusTimer = null; lastStatusWrite = Date.now();
  try {
    fs.mkdirSync(inboxDir(), { recursive: true });
    const snap = snapshot();
    fs.writeFileSync(path.join(inboxDir(), "status.json"), JSON.stringify({ updated: new Date().toISOString(), running: snap.running, paused: snap.paused, queue: snap.items }, null, 2));
  } catch { /* abaikan */ }
}
function push() {
  send("queue", snapshot());
  if (Date.now() - lastStatusWrite > 1000) writeStatus(); else if (!statusTimer) statusTimer = setTimeout(writeStatus, 1000);
  if (!saveTimer) saveTimer = setTimeout(saveQueue, 1500);
}

function normComps(v, fallback) {
  if (Array.isArray(v)) { const a = v.map(String).filter(Boolean); return a.length ? a : fallback; }
  if (typeof v === "string" && v.trim()) return v.trim();
  return fallback;
}
function pickOpts(o = {}) {
  const r = {};
  if (["low", "medium", "high", "very-high"].includes(o.quality)) r.quality = o.quality;
  if (Number(o.scale) > 0) r.scale = Number(o.scale);
  if (typeof o.light === "boolean") r.light = o.light;
  if (typeof o.muted === "boolean") r.muted = o.muted;
  if (Number.isInteger(Number(o.parallel)) && Number(o.parallel) > 0) r.parallel = Number(o.parallel);
  if (Array.isArray(o.frameRange) && o.frameRange.length === 2) r.frameRange = o.frameRange.map((x) => parseInt(x, 10));
  return r;
}

function enqueue(zip, source, extra = {}) {
  if (!/\.zip$/i.test(zip || "") || !fs.existsSync(zip)) return null;
  const s = readSettings();
  const item = {
    id: ++qSeq, zip, name: path.basename(zip), source, status: "menunggu", hold: !!extra.hold,
    compositions: normComps(extra.compositions, s.queueComps || "first"),
    opts: pickOpts(extra.opts), outDir: resolveFolder(extra.outDir, s) || null, files: [],
  };
  if (extra.front) {
    const i = queue.findIndex((q) => q.status === "menunggu");
    if (i < 0) queue.push(item); else queue.splice(i, 0, item);
  } else queue.push(item);
  writeLog(`Antrean + ${item.name} (${source}${item.hold ? ", tunggu Mulai" : ""})`);
  push();
  processQueue();
  return item;
}

async function freshLanes(n, p) {
  renderDir = p.root;
  const need = [];
  for (let i = 0; i < n; i++) { const E = lane(i); if (!(E.fresh && E.ready && E.win && E.dir === p.root)) need.push(E); }
  for (let i = n; i < lanes.length; i++) kill(lanes[i]);
  const res = await Promise.all(need.map((E) => loadIn(E, p.root, p.files)));
  return res[0] || null;
}

function trackProgress(item) {
  let pausedMs = 0, pausedAt = 0;
  return (rendered, total, elapsed) => {
    if (paused && !pausedAt) pausedAt = Date.now();
    if (!paused && pausedAt) { pausedMs += Date.now() - pausedAt; pausedAt = 0; }
    const sec = Math.max(0, elapsed - pausedMs) / 1000;
    Object.assign(item, { progress: total ? rendered / total : 0, rendered, total, elapsed });
    item.fps = sec > 0.5 ? rendered / sec : 0;
    item.eta = item.fps > 0 ? (total - rendered) / item.fps : 0;
    push();
  };
}

async function renderSingle(item, base, range, final) {
  const E = lane(0);
  activeLanes = [E];
  const upd = trackProgress(item);
  const r = await renderIn(E, { ...base, muted: !!base.muted, frameRange: range, container: "mp4" }, final, (ev) => {
    if (ev.type === "started") { item.encoder = ev.encoder; item.total = ev.total; push(); }
    else upd(ev.rendered, ev.total, ev.elapsed);
  });
  activeLanes = [];
  return r;
}

async function renderParallel(item, c, base, range, final, n) {
  const [a, b] = range || [0, c.durationInFrames - 1];
  const total = b - a + 1;
  const withAudio = !base.muted;
  const size = Math.ceil(total / n);
  const partsDir = final + ".parts";
  fs.rmSync(partsDir, { recursive: true, force: true });
  fs.mkdirSync(partsDir, { recursive: true });
  const segs = [];
  for (let i = 0; i < n; i++) {
    const from = a + i * size, to = Math.min(b, from + size - 1);
    if (from > to) break;
    segs.push({ from, to, file: path.join(partsDir, `bagian-${i}.mp4`), startSec: (from - a) / c.fps });
  }
  const audioFile = path.join(partsDir, "audio.aac");
  const done = new Array(segs.length).fill(0);
  const t0 = Date.now();
  const upd = trackProgress(item);
  const used = segs.map((_, i) => lane(i));
  const aLane = withAudio ? lane(segs.length) : null;
  activeLanes = aLane ? [...used, aLane] : used;
  let failed = null;
  const stopOthers = () => { for (const E of activeLanes) run(E, "RRM.cancel()"); };
  const watch = (pr) => pr.then((r) => { if (r.type !== "done" && !failed) { failed = r; if (!item.cancel) stopOthers(); } return r; });
  const jobs = segs.map((g, i) => watch(renderIn(used[i], { ...base, muted: true, frameRange: [g.from, g.to], container: "mp4" }, g.file, (ev) => {
    if (ev.type === "started") { if (ev.encoder) item.encoder = ev.encoder; return; }
    done[i] = ev.rendered;
    upd(done.reduce((x, y) => x + y, 0), total, Date.now() - t0);
  })));
  if (aLane) jobs.push(watch(renderIn(aLane, { ...base, muted: false, frameRange: [a, b], container: "aac" }, audioFile, () => {})));
  const results = await Promise.all(jobs);
  activeLanes = [];
  const cleanup = () => { try { fs.rmSync(partsDir, { recursive: true, force: true }); } catch { /* abaikan */ } };
  if (item.cancel || results.some((r) => r.type === "cancelled" && !failed)) { cleanup(); return { type: "cancelled" }; }
  if (failed || results.some((r) => r.type !== "done")) { cleanup(); return { type: "error", message: (failed && failed.message) || "Salah satu jalur gagal", parallel: true }; }

  item.status = "menggabung"; push();
  const tmp = final + ".part";
  try {
    await mergeSegments({ segments: segs.map((g) => ({ file: g.file, startSec: g.startSec })), audio: aLane ? audioFile : null, out: tmp, fps: c.fps, isCancelled: () => !!item.cancel });
    fs.rmSync(final, { force: true });
    fs.renameSync(tmp, final);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* abaikan */ }
    cleanup();
    if (item.cancel) return { type: "cancelled" };
    return { type: "error", message: "Menggabungkan potongan gagal: " + e.message, parallel: true };
  }
  cleanup();
  return { type: "done", file: final };
}

async function runItem(item) {
  const s = readSettings();
  const o = { quality: s.quality, scale: s.scale, light: s.light, muted: s.muted, frameRange: null, ...item.opts };
  const outDir = item.outDir || defaultOutFor(item, s);
  Object.assign(item, { status: "memuat", startedAt: Date.now(), finishedAt: 0, files: [], error: "", note: "", progress: 0, rendered: 0, total: 0, fps: 0, eta: 0, current: "", compsDone: 0, compsAll: 0, encoder: "", size: "", lanes: 0 });
  push();
  fs.mkdirSync(outDir, { recursive: true });
  killLanes();
  const p = await prepareProject(item.zip, "render");
  if (item.cancel) throw new Error("dibatalkan");
  const loaded = await freshLanes(1, p);
  const comps = loaded.compositions;
  const available = comps.map((c) => c.id);
  let ids;
  const want = item.compositions;
  if (Array.isArray(want)) {
    const miss = want.filter((id) => !available.includes(id));
    if (miss.length) throw new Error(`Komposisi tidak ada: ${miss.join(", ")}. Yang ada: ${available.join(", ")}`);
    ids = want;
  } else if (want === "all") ids = available;
  else if (want && want !== "first") {
    if (!available.includes(want)) throw new Error(`Komposisi "${want}" tidak ada. Yang ada: ${available.join(", ")}`);
    ids = [want];
  } else ids = available.slice(0, 1);
  item.compsAll = ids.length;

  for (let i = 0; i < ids.length; i++) {
    while (paused && !item.cancel) await sleep(250);
    if (item.cancel) throw new Error("dibatalkan");
    const c = comps.find((x) => x.id === ids[i]);
    const scale = evenScaleFor(c.width, c.height, Math.min(1, Math.max(0.1, Number(o.scale) || 1)));
    let range = null;
    if (Array.isArray(o.frameRange) && ids.length === 1 && Number.isInteger(o.frameRange[0]) && Number.isInteger(o.frameRange[1])) {
      const a = Math.max(0, o.frameRange[0]), b = Math.min(c.durationInFrames - 1, o.frameRange[1]);
      if (a > b) throw new Error("Rentang frame tidak valid.");
      range = [a, b];
    }
    const frames = range ? range[1] - range[0] + 1 : c.durationInFrames;
    let n = laneCount(o, s, frames);
    const final = uniquePath(outDir, `${safeName(p.name)}_${safeName(c.id)}_${stamp()}.mp4`);
    const base = { compositionId: c.id, quality: o.quality, scale, licenseKey: s.licenseKey || "", light: !!o.light, muted: !!o.muted };
    Object.assign(item, { current: c.id, progress: 0, rendered: 0, fps: 0, eta: 0, total: frames, size: `${Math.round(c.width * scale)}×${Math.round(c.height * scale)}`, lanes: n });

    let r;
    if (n > 1) {
      item.status = "memuat"; push();
      try { await freshLanes(n + (o.muted ? 0 : 1), p); }
      catch (e) { writeLog("menyiapkan jalur paralel gagal: " + e.message); n = 1; item.lanes = 1; }
      if (n > 1) {
        if (item.cancel) throw new Error("dibatalkan");
        item.status = "merender"; push();
        writeLog(`Render ${item.name} › ${c.id}: ${item.size}, ${c.fps} fps, ${frames} frame, ${n} jalur, kualitas ${o.quality}`);
        r = await renderParallel(item, c, base, range, final, n);
        if (r.type === "error" && r.parallel && !item.cancel) {
          uiLog("warn", `${item.name}: render paralel gagal (${r.message}). Mengulang dengan 1 jalur…`);
          item.note = "Diulang dengan 1 jalur"; n = 1; item.lanes = 1;
          killLanes();
          r = null;
        }
      }
    }
    if (!r) {
      item.status = "memuat"; push();
      await freshLanes(1, p);
      if (item.cancel) throw new Error("dibatalkan");
      item.status = "merender"; push();
      writeLog(`Render ${item.name} › ${c.id}: ${item.size}, ${c.fps} fps, ${frames} frame, 1 jalur, kualitas ${o.quality}`);
      r = await renderSingle(item, base, range, final);
    }
    if (r.type === "done") { item.files.push(r.file); item.compsDone++; uiLog("info", `Selesai: ${r.file}`); }
    else if (r.type === "cancelled" || item.cancel) throw new Error("dibatalkan");
    else throw new Error(r.message || "Render gagal");
  }
  item.status = "selesai"; item.progress = 1;
}

function finalizeItem(item) {
  if (item.source !== "inbox") return;
  try {
    fs.mkdirSync(sub("Hasil"), { recursive: true });
    const base = item.name.replace(/\.zip$/i, "");
    const result = { status: item.status, zip: item.name, files: item.files, error: item.error || undefined, seconds: item.startedAt ? Math.round(((item.finishedAt || Date.now()) - item.startedAt) / 1000) : 0, finished: new Date().toISOString() };
    fs.writeFileSync(path.join(sub("Hasil"), base + ".result.json"), JSON.stringify(result, null, 2));
    const folder = sub(item.status === "selesai" ? "Selesai" : "Gagal");
    fs.mkdirSync(folder, { recursive: true });
    const dest = path.join(folder, item.name);
    if (path.resolve(dest) !== path.resolve(item.zip) && fs.existsSync(item.zip)) {
      const sideFrom = item.zip.replace(/\.zip$/i, ".json");
      fs.rmSync(dest, { force: true });
      fs.renameSync(item.zip, dest);
      if (fs.existsSync(sideFrom)) { const sd = dest.replace(/\.zip$/i, ".json"); fs.rmSync(sd, { force: true }); fs.renameSync(sideFrom, sd); }
      item.zip = dest;
    }
  } catch (e) { writeLog("finalisasi antrean: " + e.message); }
}

const nextItem = () => queue.find((q) => q.status === "menunggu" && !q.hold);
async function processQueue() {
  if (running || !nextItem()) { push(); return; }
  running = true;
  push();
  try {
    for (;;) {
      while (paused && nextItem()) await sleep(300);
      const item = nextItem();
      if (!item) break;
      cur = item;
      try { await runItem(item); }
      catch (e) {
        if (item.cancel) item.status = "dibatalkan";
        else { item.status = "gagal"; item.error = e.message; uiLog("error", `${item.name}: ${e.message}`); }
      }
      item.finishedAt = Date.now();
      item.cancel = false;
      cur = null;
      finalizeItem(item);
      if (item.removeAfter) queue = queue.filter((q) => q !== item);
      push();
    }
  } finally {
    running = false; cur = null; activeLanes = [];
    killLanes(); renderDir = null;
    if (blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
    push(); writeStatus();
  }
}

function cancelItem(q, remove) {
  if (q === cur) {
    q.cancel = true; if (remove) q.removeAfter = true;
    if (q.status === "merender" && activeLanes.length) for (const E of activeLanes) run(E, "RRM.cancel()");
    else if (q.status !== "menggabung") killLanes("dibatalkan");
  } else if (q.status === "menunggu") {
    q.status = "dibatalkan"; finalizeItem(q);
    if (remove) queue = queue.filter((x) => x !== q);
  } else if (remove) queue = queue.filter((x) => x !== q);
  push();
}

const findItem = (id) => queue.find((q) => q.id === id);
ipcMain.handle("queue-get", () => snapshot());
ipcMain.handle("queue-add", (_e, paths, extra) => { let n = 0; for (const p of paths || []) if (enqueue(p, "ui", { hold: true, ...(extra || {}) })) n++; return n; });
ipcMain.handle("queue-render", (_e, o) => {
  if (!o || !o.zip) return { ok: false, message: "Tidak ada proyek." };
  if (o.now && paused) { paused = false; for (const E of activeLanes) run(E, "RRM.setPaused(false)"); }
  const it = enqueue(o.zip, o.now ? "project" : "ui", { compositions: o.compositions, opts: o.opts, outDir: o.outDir, front: !!o.now, hold: !o.now });
  return it ? { ok: true, id: it.id } : { ok: false, message: "File ZIP tidak ditemukan lagi: " + o.zip };
});
ipcMain.handle("queue-start", (_e, id) => {
  let n = 0;
  for (const q of queue) if (q.status === "menunggu" && q.hold && (id == null || q.id === id)) { q.hold = false; n++; }
  if (id == null && paused) { paused = false; for (const E of activeLanes) run(E, "RRM.setPaused(false)"); }
  push(); processQueue();
  return n;
});
ipcMain.handle("queue-hold", (_e, id) => { const q = findItem(id); if (q && q.status === "menunggu") { q.hold = true; push(); } });
ipcMain.handle("queue-cancel", (_e, id) => { const q = findItem(id); if (q) cancelItem(q, false); });
ipcMain.handle("queue-remove", async (_e, id) => {
  const q = findItem(id);
  if (!q) return;
  const files = (q.files || []).filter((f) => fs.existsSync(f));
  if (files.length && q !== cur) {
    const r = await dialog.showMessageBox(ui, {
      type: "question", title: "Hapus", noLink: true, defaultId: 0, cancelId: 2,
      message: `Hapus "${q.name}" dari daftar?`,
      detail: `Ada ${files.length} video hasil render:\n${files.map((f) => path.basename(f)).join("\n")}`,
      buttons: ["Hapus dari daftar saja", "Hapus + buang video ke Recycle Bin", "Batal"],
    });
    if (r.response === 2) return;
    if (r.response === 1) for (const f of files) { try { await shell.trashItem(f); } catch (e) { uiLog("warn", "Gagal membuang " + f + ": " + e.message); } }
  }
  cancelItem(q, true);
});
ipcMain.handle("queue-retry", (_e, id) => {
  const q = findItem(id);
  if (!q || ACTIVE.has(q.status) || q.status === "menunggu") return;
  if (!fs.existsSync(q.zip)) { uiLog("error", "ZIP sudah tidak ada: " + q.zip); return; }
  Object.assign(q, { status: "menunggu", hold: false, error: "", note: "", progress: 0, cancel: false, removeAfter: false });
  push(); processQueue();
});
ipcMain.handle("queue-set-outdir", (_e, id, dir) => { const q = findItem(id); if (q && q !== cur) { q.outDir = dir || null; push(); } });
ipcMain.handle("queue-set-comps", (_e, id, v) => { const q = findItem(id); if (q && q.status === "menunggu") { q.compositions = normComps(v, "first"); push(); } });
ipcMain.handle("queue-move", (_e, id, beforeId) => {
  const q = findItem(id);
  if (!q || q.status !== "menunggu" || id === beforeId) return;
  queue = queue.filter((x) => x !== q);
  const i = beforeId == null ? -1 : queue.findIndex((x) => x.id === beforeId);
  if (i < 0) queue.push(q); else queue.splice(i, 0, q);
  push();
});
ipcMain.handle("queue-clear-done", (_e, source) => {
  queue = queue.filter((q) => q.status === "menunggu" || ACTIVE.has(q.status) || (source === "project" ? q.source !== "project" : source === "queue" ? q.source === "project" : false));
  push();
});
ipcMain.handle("queue-pause", (_e, p) => {
  paused = !!p;
  for (const E of activeLanes) run(E, `RRM.setPaused(${paused})`);
  writeLog(paused ? "Antrean dijeda" : "Antrean dilanjutkan");
  push();
});

// ---------- Folder pantau ----------
function ensureInbox() { for (const n of ["", "Diproses", "Hasil", "Selesai", "Gagal"]) { try { fs.mkdirSync(sub(n), { recursive: true }); } catch { /* abaikan */ } } }
function readSidecar(zip) { try { return JSON.parse(fs.readFileSync(zip.replace(/\.zip$/i, ".json"), "utf8")); } catch { return {}; } }
const seenSize = new Map();
function scanInbox() {
  let names;
  try { names = fs.readdirSync(inboxDir()); } catch { return; }
  for (const n of names) {
    if (!/\.zip$/i.test(n)) continue;
    const p = path.join(inboxDir(), n);
    let st; try { st = fs.statSync(p); } catch { continue; }
    if (!st.isFile() || st.size === 0) continue;
    if (seenSize.get(p) !== st.size) { seenSize.set(p, st.size); continue; } // tunggu sampai ukurannya tetap
    seenSize.delete(p);
    const dest = path.join(sub("Diproses"), n);
    const side = readSidecar(p);
    try {
      fs.rmSync(dest, { force: true });
      fs.renameSync(p, dest);
      const sc = p.replace(/\.zip$/i, ".json");
      if (fs.existsSync(sc)) fs.renameSync(sc, dest.replace(/\.zip$/i, ".json"));
    } catch { continue; }
    // ZIP dari folder pantau (mis. dikirim Claude) langsung dirender tanpa menunggu tombol Mulai
    enqueue(dest, "inbox", { compositions: side.compositionId ?? side.compositions, opts: side, outDir: side.outDir || side.folder, hold: false });
  }
}

// ---------- Pembaruan ----------
let updBusy = false;
ipcMain.handle("update-check", async () => { try { return { ok: true, ...(await updater.check()) }; } catch (e) { return { ok: false, message: e.message }; } });
ipcMain.handle("update-install", async (_e, asset) => {
  if (updBusy) return { ok: false, message: "Pembaruan sedang berjalan." };
  if (running) return { ok: false, message: "Tunggu render selesai atau jeda dulu sebelum memperbarui." };
  if (!asset || !/^https:\/\/github\.com\/overain\/render-remotion-pc\/releases\/download\//.test(asset.url || "")) return { ok: false, message: "Alamat unduhan tidak valid." };
  updBusy = true;
  try {
    const file = await updater.download(asset, (got, total) => send("update-progress", { got, total }));
    saveQueue();
    writeLog("Memasang pembaruan: " + asset.name);
    updater.install(file);
    return { ok: true };
  } catch (e) { return { ok: false, message: e.message }; }
  finally { updBusy = false; }
});
ipcMain.handle("update-page", () => updater.openReleases());

// ---------- IPC lain ----------
ipcMain.handle("pick-zip", async (_e, multi) => {
  const r = await dialog.showOpenDialog(ui, { title: "Pilih ZIP proyek Remotion", properties: multi ? ["openFile", "multiSelections"] : ["openFile"], filters: [{ name: "ZIP", extensions: ["zip"] }] });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle("pick-folder", async (_e, def) => {
  const r = await dialog.showOpenDialog(ui, { title: "Pilih folder hasil", defaultPath: def || undefined, properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
const settingsOut = (n) => ({ ...n, folders: favorites(n), inbox: inboxDir(), queueOutDirEffective: queueOutDir(n), logFile: logFile(), autoLanes: autoLanes(), cores: os.cpus().length, memGb: Math.round(os.totalmem() / 2 ** 30), version: app.getVersion(), portable: updater.isPortable() });
ipcMain.handle("settings-get", () => settingsOut(readSettings()));
ipcMain.handle("settings-set", (_e, patch) => {
  const n = { ...readSettings(), ...patch };
  for (const k of ["inbox", "queueOutDirEffective", "logFile", "autoLanes", "cores", "memGb", "version", "portable"]) delete n[k];
  if ("folders" in patch) n.folders = (Array.isArray(patch.folders) ? patch.folders : []).filter((f) => f && f.path).map((f) => ({ name: String(f.name || path.basename(f.path)).slice(0, 60), path: String(f.path) }));
  writeSettings(n);
  if ("showEngine" in patch) for (const E of allEngines()) if (E.win && !E.win.isDestroyed()) { if (n.showEngine) E.win.showInactive(); else E.win.hide(); }
  if ("queueOutDir" in patch || "outDir" in patch || "folders" in patch) push();
  return settingsOut(n);
});
ipcMain.handle("show-in-folder", (_e, p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); else if (p) shell.openPath(path.dirname(p)); });
ipcMain.handle("open-path", (_e, p) => { if (p) { if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true }); return shell.openPath(p); } });
ipcMain.handle("open-file", (_e, p) => { if (p && fs.existsSync(p)) return shell.openPath(p); });
ipcMain.handle("open-inbox", () => { ensureInbox(); return shell.openPath(inboxDir()); });
ipcMain.handle("open-log", () => { if (fs.existsSync(logFile())) shell.showItemInFolder(logFile()); });
ipcMain.handle("get-log", () => { try { return fs.readFileSync(logFile(), "utf8"); } catch { return ""; } });

// ---------- Jendela ----------
function createUi() {
  ui = new BrowserWindow({
    width: 1360, height: 860, minWidth: 1040, minHeight: 640, show: false,
    backgroundColor: "#0b0b10", title: "Render Remotion PC",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#0b0b10", symbolColor: "#a1a1b5", height: 44 },
    webPreferences: { preload: path.join(__dirname, "preload-ui.js"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  ui.loadFile(path.join(__dirname, "ui", "index.html"));
  ui.once("ready-to-show", () => { ui.maximize(); ui.show(); });
  ui.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  ui.webContents.on("will-navigate", (e) => e.preventDefault());
  ui.on("closed", () => { ui = null; app.quit(); });
}

const zipsFromArgs = (argv) => argv.slice(1).filter((a) => /\.zip$/i.test(a) && fs.existsSync(a)).map((a) => path.resolve(a));
app.on("second-instance", (_e, argv) => {
  if (ui) { if (ui.isMinimized()) ui.restore(); ui.focus(); }
  for (const z of zipsFromArgs(argv)) enqueue(z, "cli");
});
app.on("before-quit", () => { app.isQuitting = true; if (saveTimer) { clearTimeout(saveTimer); } saveQueue(); });
app.on("window-all-closed", () => app.quit());

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  engines.inspect.port = await startServer(() => engines.inspect.dir);
  renderPort = await startServer(() => renderDir);
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["https://fonts.googleapis.com/*", "https://fonts.gstatic.com/*"] }, (d, cb) => {
    cb({ redirectURL: `http://127.0.0.1:${renderPort}/fontproxy?u=${encodeURIComponent(d.url)}` });
  });
  loadQueue();
  createUi();
  ensureInbox();
  writeStatus();
  setInterval(scanInbox, 3000);
  for (const z of zipsFromArgs(process.argv)) enqueue(z, "cli");
});
