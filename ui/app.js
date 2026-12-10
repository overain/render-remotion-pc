"use strict";
const $ = (id) => document.getElementById(id);
const api = window.rrm;
const svg = (name) => `<svg><use href="#i-${name}"/></svg>`;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let settings = {};
let project = null;
let selected = new Set();
let qs = { running: false, paused: false, current: null, items: [] };
let page = "project";
let projBusy = false;

// ---------- Format ----------
const fmtT = (sec) => { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`; };
const fmtB = (b) => b > 1e9 ? (b / 1e9).toFixed(2) + " GB" : b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1e3)) + " KB";
const baseName = (p) => (p || "").split(/[\\/]/).pop();
const evenFor = (w, h, s) => {
  const ok = (x) => { const a = Math.round(w * x), b = Math.round(h * x); return a >= 2 && b >= 2 && a % 2 === 0 && b % 2 === 0; };
  if (ok(s)) return s;
  for (let d = 0.0005; d < 0.1; d += 0.0005) { if (ok(s - d)) return s - d; if (ok(s + d)) return s + d; }
  return s;
};
const setPath = (node, p) => { node.textContent = p || "—"; node.title = p || ""; };

// ---------- Toast ----------
function toast(msg, err) {
  const t = el("div", "toast" + (err ? " err" : ""));
  t.innerHTML = svg(err ? "x" : "check");
  t.appendChild(el("span", null, msg));
  $("toasts").appendChild(t);
  setTimeout(() => t.remove(), err ? 6000 : 3000);
}

// ---------- Navigasi ----------
function go(p) {
  page = p;
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.page === p));
  document.querySelectorAll(".page").forEach((s) => s.classList.toggle("hidden", s.id !== "page-" + p));
  if (p === "log") { logUnread = 0; updateLogBadge(); renderLog(); }
}
document.querySelectorAll(".nav-item").forEach((b) => (b.onclick = () => go(b.dataset.page)));

function seg(node, value, onChange) {
  node.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("on", b.dataset.v === String(value));
    b.onclick = () => { seg(node, b.dataset.v, onChange); onChange(b.dataset.v); };
  });
}

// ---------- Proyek ----------
function showProject(v) { $("projEmpty").classList.toggle("hidden", v); $("projView").classList.toggle("hidden", !v); }
function projStatus(text, kind) { const s = $("projStatus"); s.textContent = text || ""; s.className = "empty-status" + (kind ? " " + kind : ""); }

async function openProject(p) {
  if (!p || projBusy) return;
  projBusy = true;
  showProject(false);
  $("projPick").disabled = true; $("projPickQueue").disabled = true;
  projStatus("Mengekstrak " + baseName(p) + "…", "busy");
  const r = await api.projectOpen(p);
  projBusy = false;
  $("projPick").disabled = false; $("projPickQueue").disabled = false;
  if (!r.ok) {
    project = null;
    projStatus(r.message, "err");
    addLog("error", `Buka ${baseName(p)}: ${r.message}`);
    return;
  }
  project = r;
  selected = new Set([r.compositions[0].id]);
  $("fFrom").value = ""; $("fTo").value = "";
  projStatus("");
  renderProject();
  showProject(true);
  addLog("info", `Proyek dibuka: ${r.name} (${r.compositions.length} komposisi, ${r.ms} ms)`);
}
api.onImport((p) => {
  if (!projBusy) return;
  if (p.stage === "load") projStatus("Membaca komposisi…", "busy");
  else projStatus("Mengekstrak… " + fmtB(p.bytes), "busy");
});

function renderProject() {
  $("projName").textContent = project.name;
  $("projMeta").textContent = `${project.zip}  ·  ${project.fileCount} berkas  ·  entry ${project.entry}`;
  $("projMeta").title = project.zip;
  const tb = $("compTable").tBodies[0];
  tb.innerHTML = "";
  for (const c of project.compositions) {
    const tr = el("tr");
    if (selected.has(c.id)) tr.classList.add("sel");
    const cb = el("input", "cb"); cb.type = "checkbox"; cb.checked = selected.has(c.id);
    const td0 = el("td", "c-check"); td0.appendChild(cb); tr.appendChild(td0);
    tr.appendChild(el("td", null, c.id));
    tr.appendChild(el("td", null, `${c.width} × ${c.height}`));
    tr.appendChild(el("td", "num", String(c.fps)));
    tr.appendChild(el("td", "num", fmtT(c.durationInFrames / c.fps)));
    tr.appendChild(el("td", "num", String(c.durationInFrames)));
    tr.onclick = (e) => {
      if (e.target === cb || e.ctrlKey || e.metaKey) { if (selected.has(c.id)) selected.delete(c.id); else selected.add(c.id); }
      else selected = new Set([c.id]);
      renderProject();
    };
    tb.appendChild(tr);
  }
  const all = $("compAll");
  all.checked = selected.size === project.compositions.length;
  all.indeterminate = selected.size > 0 && !all.checked;
  updateInspector();
}
$("compAll").onchange = () => {
  if (!project) return;
  selected = $("compAll").checked ? new Set(project.compositions.map((c) => c.id)) : new Set();
  renderProject();
};

function selectedComps() { return project ? project.compositions.filter((c) => selected.has(c.id)) : []; }
function updateInspector() {
  const comps = selectedComps();
  const scale = Number(settings.scale) || 1;
  if (comps.length === 1) {
    const c = comps[0], s = evenFor(c.width, c.height, scale);
    $("outSize").textContent = `Hasil ${Math.round(c.width * s)} × ${Math.round(c.height * s)}`;
  } else $("outSize").textContent = comps.length ? `${comps.length} komposisi dipilih` : "";
  const single = comps.length === 1;
  $("rangeField").classList.toggle("disabled", !single);
  $("rangeHint").textContent = single ? `Kosongkan untuk semua frame (0–${comps[0].durationInFrames - 1})` : "Hanya bisa untuk satu komposisi";
  $("renderNow").disabled = !comps.length;
  $("addQueue").disabled = !comps.length;
  $("renderNow").querySelector("span").textContent = comps.length > 1 ? `Render ${comps.length} komposisi` : "Render sekarang";
}

function collectRender(now) {
  const comps = selectedComps();
  let frameRange = null;
  if (comps.length === 1) {
    const a = $("fFrom").value.trim(), b = $("fTo").value.trim();
    if (a !== "" || b !== "") frameRange = [a === "" ? 0 : parseInt(a, 10), b === "" ? comps[0].durationInFrames - 1 : parseInt(b, 10)];
  }
  return {
    zip: project.zip, now,
    compositions: comps.map((c) => c.id),
    opts: { quality: settings.quality, scale: Number(settings.scale), light: !!settings.light, muted: !!settings.muted, frameRange },
    outDir: settings.outDir,
  };
}
$("renderNow").onclick = async () => {
  const r = await api.queueRender(collectRender(true));
  if (!r.ok) return toast(r.message, true);
  toast(qs.running && qs.current ? "Dirender setelah item yang sedang berjalan" : "Render dimulai");
};
$("addQueue").onclick = async () => {
  const r = await api.queueRender(collectRender(false));
  if (!r.ok) return toast(r.message, true);
  toast("Ditambahkan ke antrean");
};

$("projPick").onclick = async () => { const p = await api.pickZip(false); if (p[0]) openProject(p[0]); };
$("projPickQueue").onclick = async () => { const p = await api.pickZip(true); if (p.length) addToQueue(p); };
$("projReplace").onclick = async () => { const p = await api.pickZip(false); if (p[0]) openProject(p[0]); };
$("projClose").onclick = async () => { await api.projectClose(); project = null; selected.clear(); projStatus(""); showProject(false); };

seg($("segScale"), 1, (v) => saveSettings({ scale: Number(v) }).then(updateInspector));
$("quality").onchange = () => saveSettings({ quality: $("quality").value });
$("light").onchange = () => saveSettings({ light: $("light").checked });
$("muted").onchange = () => saveSettings({ muted: $("muted").checked });
$("projOutPick").onclick = () => pickOut("outDir");

// ---------- Pengaturan ----------
async function saveSettings(patch) { settings = await api.settingsSet(patch); applySettings(); }
function applySettings() {
  seg($("segScale"), String(Number(settings.scale) || 1), (v) => saveSettings({ scale: Number(v) }).then(updateInspector));
  $("quality").value = settings.quality;
  $("light").checked = !!settings.light;
  $("muted").checked = !!settings.muted;
  setPath($("projOut"), settings.outDir);
  setPath($("setOut"), settings.outDir);
  setPath($("qOut"), settings.queueOutDirEffective);
  setPath($("setQOut"), settings.queueOutDirEffective);
  $("qOutReset").classList.toggle("hidden", !settings.queueOutDir);
  $("setQOutReset").classList.toggle("hidden", !settings.queueOutDir);
  setPath($("setInbox"), settings.inbox);
  seg($("segQComps"), settings.queueComps || "first", (v) => saveSettings({ queueComps: v }));
  if (document.activeElement !== $("setLicense")) $("setLicense").value = settings.licenseKey || "";
  $("setEngine").checked = !!settings.showEngine;
  $("logPath").textContent = settings.logFile || "";
}
async function pickOut(key) {
  const cur = key === "queueOutDir" ? settings.queueOutDirEffective : settings[key];
  const d = await api.pickFolder(cur);
  if (d) saveSettings({ [key]: d });
}
$("setOutPick").onclick = () => pickOut("outDir");
$("setQOutPick").onclick = () => pickOut("queueOutDir");
$("qOutPick").onclick = () => pickOut("queueOutDir");
$("qOutReset").onclick = () => saveSettings({ queueOutDir: "" });
$("setQOutReset").onclick = () => saveSettings({ queueOutDir: "" });
$("setInboxOpen").onclick = () => api.openInbox();
$("qInbox").onclick = () => api.openInbox();
$("setLicense").onchange = () => saveSettings({ licenseKey: $("setLicense").value.trim() });
$("setEngine").onchange = () => saveSettings({ showEngine: $("setEngine").checked });

// ---------- Antrean ----------
async function addToQueue(paths) {
  const n = await api.queueAdd(paths);
  if (n) toast(`${n} ZIP ditambahkan ke antrean`); else toast("Tidak ada file .zip yang valid", true);
  if (n && page !== "queue") go("queue");
}
$("qAdd").onclick = async () => { const p = await api.pickZip(true); if (p.length) addToQueue(p); };
$("qPause").onclick = () => api.queuePause(!qs.paused);
$("qClear").onclick = () => api.queueClearDone();

const ST = { menunggu: ["Menunggu", ""], memuat: ["Memuat", "run"], merender: ["Merender", "run"], selesai: ["Selesai", "ok"], gagal: ["Gagal", "bad"], dibatalkan: ["Dibatalkan", ""] };
const compText = (q) => Array.isArray(q.compositions) ? q.compositions.join(", ") : q.compositions === "all" ? "Semua komposisi" : q.compositions === "first" ? "Komposisi pertama" : q.compositions;
const SRC = { inbox: "Folder pantau", cli: "Baris perintah" };

let qSig = "";
const rowRefs = new Map();
let dragId = null;

function progressCell(q, td) {
  td.innerHTML = "";
  if (q.status === "merender" || q.status === "memuat") {
    const box = el("div", "prog");
    const line = el("div", "prog-line");
    if (q.status === "memuat") { line.appendChild(el("span", null, "Menyiapkan proyek…")); }
    else {
      line.appendChild(el("span", "mono", `${Math.floor(q.progress * 100)}%`));
      const parts = [`${q.rendered}/${q.total}`];
      if (q.fps) parts.push(`${q.fps.toFixed(1)} fps`);
      if (q.eta && !qs.paused) parts.push(`sisa ${fmtT(q.eta)}`);
      line.appendChild(el("span", null, parts.join(" · ")));
    }
    const bar = el("div", "bar" + (q.status === "memuat" ? " indet" : ""));
    const fill = el("div", "fill"); if (q.status === "merender") fill.style.width = q.progress * 100 + "%";
    bar.appendChild(fill);
    box.appendChild(line); box.appendChild(bar);
    td.appendChild(box);
  } else if (q.status === "selesai") {
    td.appendChild(el("span", "muted", `${q.files.length} video · ${fmtT(q.seconds)}`));
  } else td.appendChild(el("span", "muted", "—"));
}

function renderQueue() {
  const items = qs.items;
  const sig = JSON.stringify(items.map((q) => [q.id, q.status, q.outDir, q.outDirEffective, q.compositions, q.comps, q.current, q.error, q.files.length])) + qs.paused;
  const waiting = items.filter((q) => q.status === "menunggu").length;
  const active = items.find((q) => q.id === qs.current);
  $("qBadge").textContent = String(waiting + (active ? 1 : 0));
  $("qBadge").classList.toggle("hidden", !(waiting + (active ? 1 : 0)));
  const done = items.filter((q) => q.status === "selesai").length, failed = items.filter((q) => q.status === "gagal").length;
  $("qSummary").textContent = items.length ? `${waiting} menunggu · ${done} selesai${failed ? ` · ${failed} gagal` : ""}${qs.paused ? " · dijeda" : ""}` : "Kosong";
  $("qPause").querySelector("span").textContent = qs.paused ? "Lanjutkan antrean" : "Jeda antrean";
  $("qPause").querySelector("use").setAttribute("href", qs.paused ? "#i-play" : "#i-pause");
  $("qEmpty").classList.toggle("hidden", items.length > 0);
  updateStatusBar(active, waiting);

  if (sig === qSig) { // hanya progres yang berubah
    if (active && rowRefs.has(active.id)) progressCell(active, rowRefs.get(active.id));
    return;
  }
  qSig = sig;
  rowRefs.clear();
  const tb = $("qTable").tBodies[0];
  tb.innerHTML = "";
  items.forEach((q) => {
    const tr = el("tr");
    tr.dataset.id = q.id;
    const isCur = q.id === qs.current;
    const canEdit = !isCur && q.status !== "memuat" && q.status !== "merender";

    const tdGrip = el("td");
    if (q.status === "menunggu") {
      const g = el("span", "grip"); g.innerHTML = svg("grip"); g.title = "Seret untuk mengubah urutan"; tdGrip.appendChild(g);
      tr.draggable = true;
      tr.addEventListener("dragstart", (e) => { dragId = q.id; tr.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("application/x-rrm-row", String(q.id)); });
      tr.addEventListener("dragend", () => { dragId = null; tr.classList.remove("dragging"); document.querySelectorAll(".drag-over").forEach((x) => x.classList.remove("drag-over")); });
    }
    tr.appendChild(tdGrip);

    const tdName = el("td");
    tdName.appendChild(el("div", "q-name", q.name)).title = q.zip;
    const subl = el("div", "q-sub");
    if (q.status === "menunggu" && (q.compositions === "first" || q.compositions === "all")) {
      const s = el("select", "mini");
      s.innerHTML = '<option value="first">Komposisi pertama</option><option value="all">Semua komposisi</option>';
      s.value = q.compositions;
      s.onchange = () => api.queueSetComps(q.id, s.value);
      subl.appendChild(s);
    } else {
      const t = isCur && q.current ? q.current + (q.compsAll > 1 ? ` (${Math.min(q.comps + 1, q.compsAll)}/${q.compsAll})` : "") : compText(q);
      subl.appendChild(el("span", null, t + (q.size && isCur ? ` · ${q.size}` : "")));
    }
    if (SRC[q.source]) subl.appendChild(el("span", "tag", SRC[q.source]));
    tdName.appendChild(subl);
    if (q.error) { const e = el("div", "q-err", q.error); e.title = q.error; tdName.appendChild(e); }
    tr.appendChild(tdName);

    const tdSt = el("td");
    let [label, cls] = ST[q.status] || [q.status, ""];
    if (isCur && qs.paused && q.status === "merender") { label = "Dijeda"; cls = "pause"; }
    tdSt.appendChild(el("span", "pill " + cls, label));
    tr.appendChild(tdSt);

    const tdProg = el("td");
    progressCell(q, tdProg);
    rowRefs.set(q.id, tdProg);
    tr.appendChild(tdProg);

    const tdOut = el("td");
    const oc = el("div", "out-cell");
    const pth = el("span", "path"); setPath(pth, q.outDirEffective); oc.appendChild(pth);
    if (!q.outDir) oc.appendChild(el("span", "def", "bawaan"));
    tdOut.appendChild(oc);
    tr.appendChild(tdOut);

    const tdAct = el("td");
    const acts = el("div", "acts");
    const btn = (icon, title, fn, danger) => { const b = el("button", "icon-btn" + (danger ? " danger" : "")); b.innerHTML = svg(icon); b.title = title; b.onclick = (e) => { e.stopPropagation(); fn(); }; acts.appendChild(b); };
    if (q.status === "selesai" && q.files.length) {
      btn("play", "Putar video", () => api.openFile(q.files[q.files.length - 1]));
      btn("folder", "Tampilkan di folder", () => api.showInFolder(q.files[q.files.length - 1]));
    }
    if (canEdit && q.status !== "selesai") btn("folder", "Ubah folder hasil untuk item ini", async () => { const d = await api.pickFolder(q.outDirEffective); if (d) api.queueSetOutDir(q.id, d); });
    if (q.status === "gagal" || q.status === "dibatalkan" || q.status === "selesai") btn("retry", q.status === "selesai" ? "Render ulang" : "Coba lagi", () => api.queueRetry(q.id));
    if (isCur) btn("stop", "Batalkan render", () => api.queueCancel(q.id), true);
    btn("trash", isCur ? "Batalkan dan hapus dari antrean" : "Hapus dari antrean", () => api.queueRemove(q.id), true);
    tdAct.appendChild(acts);
    tr.appendChild(tdAct);

    // urutan: lepas baris lain di atas baris yang menunggu
    tr.addEventListener("dragover", (e) => {
      if (dragId == null || !e.dataTransfer.types.includes("application/x-rrm-row")) return;
      if (q.status !== "menunggu" || q.id === dragId) return;
      e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "move";
      tr.classList.add("drag-over");
    });
    tr.addEventListener("dragleave", () => tr.classList.remove("drag-over"));
    tr.addEventListener("drop", (e) => {
      if (dragId == null) return;
      e.preventDefault(); e.stopPropagation();
      tr.classList.remove("drag-over");
      api.queueMove(dragId, q.id);
    });
    tb.appendChild(tr);
  });
}
// lepas di area kosong = pindah ke akhir
$("qWrap").addEventListener("dragover", (e) => { if (dragId != null) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } });
$("qWrap").addEventListener("drop", (e) => { if (dragId != null) { e.preventDefault(); api.queueMove(dragId, null); } });

api.onQueue((s) => { qs = s; renderQueue(); });

// ---------- Status bar ----------
function updateStatusBar(active, waiting) {
  const dot = $("sbDot"), text = $("sbText");
  const showProg = !!active;
  $("sbProg").classList.toggle("hidden", !showProg);
  $("sbCancel").classList.toggle("hidden", !active);
  $("sbPause").classList.toggle("hidden", !active && !waiting);
  $("sbPause").querySelector("span").textContent = qs.paused ? "Lanjutkan" : "Jeda";
  $("sbPause").querySelector("use").setAttribute("href", qs.paused ? "#i-play" : "#i-pause");
  if (active) {
    dot.className = "dot " + (qs.paused ? "pause" : "run");
    text.innerHTML = "";
    text.appendChild(el("b", null, active.name));
    if (active.current) text.appendChild(document.createTextNode("  ›  " + active.current));
    if (active.status === "memuat") text.appendChild(document.createTextNode("  ·  menyiapkan"));
    if (qs.paused) text.appendChild(document.createTextNode("  ·  dijeda"));
    $("sbFill").style.width = (active.status === "merender" ? active.progress * 100 : 0) + "%";
    $("sbPct").textContent = active.status === "merender" ? Math.floor(active.progress * 100) + "%" : "…";
    const st = [];
    if (active.status === "merender") {
      st.push(`frame ${active.rendered}/${active.total}`);
      if (active.fps) st.push(`${active.fps.toFixed(1)} fps`);
      if (active.eta && !qs.paused) st.push(`sisa ${fmtT(active.eta)}`);
      if (active.encoder) st.push(active.encoder === "hardware" ? "encoder hardware" : "encoder software");
    }
    if (waiting) st.push(`${waiting} menunggu`);
    $("sbStats").textContent = st.join("   ·   ");
  } else {
    dot.className = "dot" + (qs.paused && waiting ? " pause" : "");
    text.textContent = qs.paused && waiting ? `Antrean dijeda · ${waiting} menunggu` : waiting ? `${waiting} menunggu` : "Siap";
    $("sbStats").textContent = "";
  }
}
$("sbPause").onclick = () => api.queuePause(!qs.paused);
$("sbCancel").onclick = () => { if (qs.current != null) api.queueCancel(qs.current); };

// ---------- Log ----------
const logs = [];
let logFilter = "all", logUnread = 0;
function addLog(level, message) {
  logs.push({ t: new Date().toTimeString().slice(0, 8), level, message });
  if (logs.length > 2000) logs.shift();
  if (level === "error" && page !== "log") { logUnread++; updateLogBadge(); }
  if (page === "log") appendLogLine(logs[logs.length - 1]);
}
function updateLogBadge() { $("logBadge").textContent = String(logUnread); $("logBadge").classList.toggle("hidden", !logUnread); }
const passes = (l) => logFilter === "all" || (logFilter === "warn" ? l.level === "warn" || l.level === "error" : l.level === "error");
function appendLogLine(l) {
  if (!passes(l)) return;
  const v = $("log");
  const atBottom = v.scrollTop + v.clientHeight >= v.scrollHeight - 20;
  const ln = el("div", "ln " + l.level);
  ln.appendChild(el("span", "t", l.t));
  ln.appendChild(el("span", "m", l.message));
  v.appendChild(ln);
  if (atBottom) v.scrollTop = v.scrollHeight;
}
function renderLog() { $("log").innerHTML = ""; logs.forEach(appendLogLine); $("log").scrollTop = $("log").scrollHeight; }
seg($("segLog"), "all", (v) => { logFilter = v; renderLog(); });
api.onLog((o) => addLog(o.level, o.message));
$("logCopy").onclick = async () => {
  const text = (await api.getLog()) || logs.map((l) => `[${l.t}] ${l.level}: ${l.message}`).join("\n");
  try { await navigator.clipboard.writeText(text); toast("Log disalin"); } catch { toast("Gagal menyalin, pakai Buka file", true); }
};
$("logOpen").onclick = () => api.openLog();

// ---------- Seret & lepas ZIP ----------
let dropTimer = null;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
function dropLabel() { return page === "queue" ? "Lepaskan untuk menambah ke antrean" : project ? "Lepaskan untuk mengganti proyek (lebih dari satu ZIP: ke antrean)" : "Lepaskan untuk membuka proyek (lebih dari satu ZIP: ke antrean)"; }
document.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  $("dropText").textContent = dropLabel();
  $("dropOverlay").classList.remove("hidden");
  clearTimeout(dropTimer);
  dropTimer = setTimeout(() => $("dropOverlay").classList.add("hidden"), 180);
});
document.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $("dropOverlay").classList.add("hidden");
  const all = [...e.dataTransfer.files];
  const zips = all.filter((f) => /\.zip$/i.test(f.name)).map((f) => api.pathForFile(f)).filter(Boolean);
  if (!zips.length) return toast("Hanya file .zip yang bisa dipakai", true);
  if (page === "queue" || zips.length > 1) addToQueue(zips);
  else { go("project"); openProject(zips[0]); }
});

// ---------- Mulai ----------
(async () => {
  settings = await api.settingsGet();
  applySettings();
  qs = await api.queueGet();
  renderQueue();
  addLog("info", "Render Remotion PC siap. Folder pantau: " + settings.inbox);
})();
