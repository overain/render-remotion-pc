"use strict";
const $ = (id) => document.getElementById(id);
const show = (id, v) => $(id).classList.toggle("hidden", !v);
let comps = [];
let curComp = null;
let settings = {};
let lastFile = null;
let paused = false;
let startedAt = 0;
let view = "drop";

function setView(v) {
  view = v;
  show("drop", v === "drop");
  show("setup", v === "setup");
  show("run", v === "run");
  show("result", v === "result");
}

// ---------- Log ----------
const logEl = $("log");
const logLines = [];
function addLog(level, msg) {
  const t = new Date().toTimeString().slice(0, 8);
  logLines.push(`[${t}] ${level}: ${msg}`);
  if (logLines.length > 600) logLines.shift();
  const div = document.createElement("div");
  div.textContent = `[${t}] ${msg}`;
  if (level === "error") div.className = "e"; else if (level === "warn") div.className = "w";
  logEl.appendChild(div);
  while (logEl.childNodes.length > 400) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
}

// ---------- Util ----------
const fmtT = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); const m = Math.floor(s / 60); return `${m}:${String(s % 60).padStart(2, "0")}`; };
const fmtB = (b) => b > 1e9 ? (b / 1e9).toFixed(2) + " GB" : b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.round(b / 1e3) + " KB";
const evenFor = (w, h, s) => {
  const ok = (x) => { const a = Math.round(w * x), b = Math.round(h * x); return a >= 2 && b >= 2 && a % 2 === 0 && b % 2 === 0; };
  if (ok(s)) return s;
  for (let d = 0.0005; d < 0.1; d += 0.0005) { if (ok(s - d)) return s - d; if (ok(s + d)) return s + d; }
  return s;
};

// ---------- Impor ZIP ----------
async function importZip(p) {
  if (!p) return;
  const msg = $("importMsg");
  msg.className = "msg";
  msg.textContent = "Mengekstrak ZIP…";
  addLog("info", "Membuka " + p);
  const r = await window.rrm.importZip(p);
  if (!r.ok) { msg.className = "msg err"; msg.textContent = r.message; addLog("error", r.message); return; }
  msg.textContent = `Memuat proyek "${r.name}" (${r.fileCount} berkas)…`;
}
window.rrm.onImportProgress((p) => { if (view === "drop") $("importMsg").textContent = `Mengekstrak… ${fmtB(p.bytes)}`; });

$("pick").onclick = async () => importZip(await window.rrm.pickZip());
$("change").onclick = () => { comps = []; $("importMsg").textContent = ""; $("importMsg").className = "msg"; setView("drop"); };
const drop = $("drop");
for (const ev of ["dragenter", "dragover"]) document.addEventListener(ev, (e) => { e.preventDefault(); if (view === "drop") drop.classList.add("over"); });
for (const ev of ["dragleave", "drop"]) document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); });
document.addEventListener("drop", (e) => {
  e.preventDefault();
  if (view !== "drop" && view !== "setup") return;
  const f = e.dataTransfer.files[0];
  if (!f) return;
  if (!/\.zip$/i.test(f.name)) { $("importMsg").className = "msg err"; $("importMsg").textContent = "Pilih file berekstensi .zip"; return; }
  setView("drop");
  importZip(window.rrm.pathForFile(f));
});

// ---------- Pengaturan ----------
function updateInfo() {
  curComp = comps.find((c) => c.id === $("comp").value) || null;
  if (!curComp) return;
  const dur = curComp.durationInFrames / curComp.fps;
  $("compInfo").textContent = `${curComp.width}×${curComp.height} · ${curComp.fps} fps · ${curComp.durationInFrames} frame (${dur.toFixed(1)} dtk)`;
  const s = evenFor(curComp.width, curComp.height, Number($("scale").value));
  $("outInfo").textContent = `Keluaran ${Math.round(curComp.width * s)}×${Math.round(curComp.height * s)}`;
}
$("comp").onchange = updateInfo;
$("scale").onchange = () => { updateInfo(); save(); };
function save() {
  settings = { ...settings, quality: $("quality").value, scale: Number($("scale").value), light: $("light").checked, muted: $("muted").checked, licenseKey: $("license").value.trim() };
  window.rrm.setSettings(settings);
}
for (const id of ["quality", "light", "muted", "license"]) $(id).onchange = save;
$("pickOut").onclick = async () => {
  const d = await window.rrm.pickOutDir();
  if (d) { $("outDir").value = d; settings.outDir = d; window.rrm.setSettings({ outDir: d }); }
};
$("dbg").onchange = () => window.rrm.toggleEngineWindow($("dbg").checked);
$("openLog").onclick = () => window.rrm.openLog();
$("copyLog").onclick = async () => {
  const text = (await window.rrm.getLog()) || logLines.join("\n");
  try { await navigator.clipboard.writeText(text); addLog("info", "Log disalin ke clipboard"); } catch { addLog("warn", "Tidak bisa menyalin; pakai tombol Buka file log"); }
};

// ---------- Render ----------
$("start").onclick = async () => {
  if (!curComp) return;
  save();
  const a = $("fFrom").value, b = $("fTo").value;
  const range = a !== "" || b !== "" ? [a === "" ? 0 : parseInt(a, 10), b === "" ? curComp.durationInFrames - 1 : parseInt(b, 10)] : null;
  const r = await window.rrm.startRender({
    compositionId: curComp.id, quality: $("quality").value, scale: Number($("scale").value),
    light: $("light").checked, muted: $("muted").checked, licenseKey: $("license").value.trim(),
    frameRange: range, outDir: $("outDir").value,
  });
  if (!r.ok) { addLog("error", r.message); alert(r.message); return; }
  lastFile = r.file;
  paused = false;
  $("pause").textContent = "Jeda";
  startedAt = Date.now();
  $("runLabel").textContent = "Merender…";
  $("runTitle").textContent = `${curComp.id} · ${r.outW}×${r.outH}`;
  setBar(0); $("sPct").textContent = "0%"; $("sFrames").textContent = "0 / " + (range ? range[1] - range[0] + 1 : curComp.durationInFrames);
  $("sSpeed").textContent = "–"; $("sElapsed").textContent = "0:00"; $("sEta").textContent = "–"; $("sEnc").textContent = "–";
  setView("run");
};
$("cancel").onclick = () => { $("runLabel").textContent = "Membatalkan…"; window.rrm.cancel(); };
$("pause").onclick = () => { paused = !paused; window.rrm.setPaused(paused); $("pause").textContent = paused ? "Lanjutkan" : "Jeda"; $("runLabel").textContent = paused ? "Dijeda" : "Merender…"; };
const setBar = (p) => { $("barFill").style.width = Math.max(0, Math.min(100, p * 100)) + "%"; };

function showResult(label, title, sub, canOpen) {
  $("resLabel").textContent = label;
  $("resTitle").textContent = title;
  $("resSub").textContent = sub;
  show("openVideo", canOpen); show("showVideo", canOpen);
  setView("result");
}
$("openVideo").onclick = () => window.rrm.openFile(lastFile);
$("showVideo").onclick = () => window.rrm.showInFolder(lastFile);
$("again").onclick = () => setView("setup");

// ---------- Peristiwa dari mesin ----------
window.rrm.onEvent((o) => {
  switch (o.type) {
    case "engine-ready": $("engineState").textContent = "Mesin: siap"; break;
    case "log": addLog(o.level, o.message); break;
    case "loaded": {
      comps = o.compositions;
      $("engineState").textContent = "Mesin: siap";
      addLog("info", `Proyek dimuat (${o.ms} ms): ${comps.length} komposisi · encoder H.264: ${o.codecs && o.codecs.length ? "ada" : "TIDAK ADA"}`);
      $("projName").textContent = $("importMsg").textContent.match(/"(.+)"/)?.[1] || "Proyek";
      $("comp").innerHTML = "";
      for (const c of comps) { const op = document.createElement("option"); op.value = c.id; op.textContent = c.id; $("comp").appendChild(op); }
      $("start").disabled = !comps.length;
      updateInfo();
      setView("setup");
      break;
    }
    case "started":
      $("sEnc").textContent = o.encoder === "hardware" ? "Hardware" : "Software";
      $("sFrames").textContent = `0 / ${o.total}`;
      addLog("info", `Render dimulai ${o.width}×${o.height} · ${o.total} frame · encoder ${o.encoder}`);
      break;
    case "progress": {
      setBar(o.progress);
      $("sPct").textContent = Math.floor(o.progress * 100) + "%";
      $("sFrames").textContent = `${o.rendered} / ${o.total}`;
      const sec = o.elapsed / 1000;
      if (sec > 1 && o.rendered > 0) {
        const fps = o.rendered / sec;
        $("sSpeed").textContent = fps.toFixed(1) + " fps";
        $("sEta").textContent = fmtT(((o.total - o.rendered) / fps) * 1000);
      }
      $("sElapsed").textContent = fmtT(o.elapsed);
      break;
    }
    case "done":
      if (o.saveError) { showResult("Gagal menyimpan", o.saveError, "", false); break; }
      lastFile = o.file || lastFile;
      showResult("Selesai", lastFile ? lastFile.split(/[\\/]/).pop() : "Video selesai", `${fmtB(o.size || o.bytes || 0)} · ${fmtT(o.ms)} · ${o.total} frame`, true);
      break;
    case "cancelled": showResult("Dibatalkan", "Render dibatalkan", "File sementara dihapus.", false); break;
    case "error":
      addLog("error", o.message);
      if (o.stage === "load") {
        $("importMsg").className = "msg err";
        $("importMsg").textContent = o.message;
        setView("drop");
      } else if (view === "run") {
        showResult("Render gagal", o.message, "Salin log (di bawah) bila perlu dilaporkan.", false);
      } else {
        $("importMsg").className = "msg err";
        $("importMsg").textContent = o.message;
      }
      break;
  }
});

// ---------- Antrean ----------
const stLabel = { menunggu: "Menunggu", memuat: "Memuat…", merender: "Merender", selesai: "Selesai", gagal: "Gagal", dibatalkan: "Dibatalkan" };
function renderQueue(list) {
  const box = $("qList");
  box.innerHTML = "";
  if (!list.length) { const d = document.createElement("div"); d.className = "sub"; d.textContent = "Belum ada. ZIP yang dimasukkan ke folder antrean otomatis dirender."; box.appendChild(d); return; }
  for (const q of list) {
    const it = document.createElement("div"); it.className = "qitem";
    const nm = document.createElement("div"); nm.className = "nm"; nm.textContent = q.name;
    const st = document.createElement("div");
    st.className = "st " + (q.status === "selesai" ? "ok" : q.status === "gagal" ? "bad" : q.status === "merender" || q.status === "memuat" ? "run" : "");
    let t = stLabel[q.status] || q.status;
    if (q.status === "merender") t += ` ${q.current} · ${Math.floor(q.progress * 100)}%` + (q.compsAll > 1 ? ` (${q.comps + 1}/${q.compsAll})` : "");
    st.textContent = t;
    it.appendChild(nm); it.appendChild(st);
    if (q.status === "merender") { const b = document.createElement("div"); b.className = "qb"; const f = document.createElement("div"); f.style.width = q.progress * 100 + "%"; b.appendChild(f); it.appendChild(b); }
    if (q.error) { const e = document.createElement("div"); e.className = "sub"; e.style.color = "var(--bad)"; e.textContent = q.error; it.appendChild(e); }
    if (q.files && q.files.length) { const e = document.createElement("div"); e.className = "sub"; e.textContent = q.files.join("\n"); e.style.whiteSpace = "pre-wrap"; it.appendChild(e); }
    box.appendChild(it);
  }
}
window.rrm.onQueue(renderQueue);
$("qAdd").onclick = async () => { const p = await window.rrm.queuePick(); if (p.length) window.rrm.queueAdd(p); };
$("qInbox").onclick = () => window.rrm.openInbox();
$("qClear").onclick = () => window.rrm.queueClear();

// ---------- Mulai ----------
(async () => {
  settings = await window.rrm.getSettings();
  $("quality").value = settings.quality;
  $("scale").value = String(settings.scale);
  $("light").checked = !!settings.light;
  $("muted").checked = !!settings.muted;
  $("license").value = settings.licenseKey || "";
  $("outDir").value = settings.outDir;
  setView("drop");
  $("inboxInfo").textContent = "Folder pantau: " + (await window.rrm.inboxPath());
  renderQueue(await window.rrm.queueGet());
})();
