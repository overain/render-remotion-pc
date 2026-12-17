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
let update = null;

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
const setPath = (node, p) => { node.textContent = p ? "\u200E" + p + "\u200E" : "—"; node.title = p || ""; };
const samePath = (a, b) => !!a && !!b && a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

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

// ---------- Modal folder favorit ----------
let modalCb = null, modalPath = "";
function favModal(title, fav, cb) {
  $("mTitle").textContent = title;
  $("mName").value = fav ? fav.name : "";
  modalPath = fav ? fav.path : "";
  setPath($("mPath"), modalPath || "Belum dipilih");
  modalCb = cb;
  $("modal").classList.remove("hidden");
  setTimeout(() => $("mName").focus(), 30);
  if (!fav) $("mPick").click();
}
$("mPick").onclick = async () => {
  const d = await api.pickFolder(modalPath || undefined);
  if (!d) return;
  modalPath = d; setPath($("mPath"), d);
  if (!$("mName").value.trim()) $("mName").value = baseName(d);
};
$("mCancel").onclick = () => { $("modal").classList.add("hidden"); modalCb = null; };
$("mOk").onclick = () => {
  const name = $("mName").value.trim() || baseName(modalPath);
  if (!modalPath) return toast("Pilih foldernya dulu", true);
  $("modal").classList.add("hidden");
  const cb = modalCb; modalCb = null;
  if (cb) cb({ name, path: modalPath });
};
$("mName").addEventListener("keydown", (e) => { if (e.key === "Enter") $("mOk").click(); if (e.key === "Escape") $("mCancel").click(); });

const favs = () => settings.folders || [];
async function addFavorite(pathPreset) {
  return new Promise((resolve) => {
    favModal("Tambah folder favorit", pathPreset ? { name: baseName(pathPreset), path: pathPreset } : null, async (f) => {
      const list = favs().filter((x) => !samePath(x.path, f.path));
      list.push(f);
      await saveSettings({ folders: list });
      toast(`Favorit "${f.name}" disimpan`);
      resolve(f);
    });
  });
}

/**
 * Menu "Simpan ke": bawaan, folder favorit, folder lain.
 * current: path terpilih (null = bawaan). defLabel: teks bawaan (null = tidak ada pilihan bawaan).
 */
function folderSelect(current, defPath, defLabel, onPick) {
  const wrap = el("div", "folder-sel");
  const s = el("select");
  const add = (v, t) => { const o = el("option", null, t); o.value = v; s.appendChild(o); return o; };
  if (defLabel) add("", `${defLabel} · ${baseName(defPath) || "—"}`);
  let matched = !current && !!defLabel;
  for (const f of favs()) { const o = add("fav:" + f.path, "★ " + f.name); if (current && samePath(current, f.path)) { o.selected = true; matched = true; } }
  if (current && !matched) { const o = add("cur:" + current, baseName(current) || current); o.selected = true; }
  else if (!current && !defLabel) add("", "—").selected = true;
  add("__pick", "Pilih folder lain…");
  add("__fav", "+ Tambah folder favorit…");
  if (!current && defLabel) s.value = "";
  s.title = current || defPath || "";
  let prev = s.value;
  s.onchange = async () => {
    const v = s.value;
    if (v === "__pick") { s.value = prev; const d = await api.pickFolder(current || defPath); if (d) onPick(d); return; }
    if (v === "__fav") { s.value = prev; const f = await addFavorite(); if (f) onPick(f.path); return; }
    prev = v;
    onPick(v === "" ? null : v.replace(/^(fav|cur):/, ""));
  };
  wrap.appendChild(s);
  const open = el("button", "icon-btn"); open.innerHTML = svg("folder"); open.title = "Buka folder";
  open.onclick = () => api.openPath(current || defPath);
  wrap.appendChild(open);
  return wrap;
}
const mount = (node, child) => { node.innerHTML = ""; node.appendChild(child); };

// ---------- Proyek ----------
function showProject(v) { $("projEmpty").classList.toggle("hidden", v); $("projView").classList.toggle("hidden", !v); }
function projStatus(text, kind) { const s = $("projStatus"); s.textContent = text || ""; s.className = "hero-status" + (kind ? " " + kind : ""); }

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
  $("projMeta").textContent = `${baseName(project.zip)}  ·  ${project.fileCount} berkas  ·  ${project.compositions.length} komposisi`;
  $("projMeta").title = project.zip;
  const list = $("compList");
  list.innerHTML = "";
  for (const c of project.compositions) {
    const row = el("div", "comp" + (selected.has(c.id) ? " sel" : ""));
    const cb = el("span", "cbx" + (selected.has(c.id) ? " on" : ""));
    row.appendChild(cb);
    row.appendChild(el("span", "id", c.id)).title = c.id;
    row.appendChild(el("span", "chip", `${c.width}×${c.height}`));
    row.appendChild(el("span", "chip", `${c.fps} fps`));
    row.appendChild(el("span", "chip", `${fmtT(c.durationInFrames / c.fps)} · ${c.durationInFrames} f`));
    row.onclick = (e) => {
      if (e.target === cb || e.ctrlKey || e.metaKey) { if (selected.has(c.id)) selected.delete(c.id); else selected.add(c.id); }
      else selected = new Set([c.id]);
      renderProject();
    };
    list.appendChild(row);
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
  if (!project) return;
  const comps = selectedComps();
  const scale = Number(settings.scale) || 1;
  if (comps.length === 1) {
    const c = comps[0], s = evenFor(c.width, c.height, scale);
    $("outSize").textContent = `Hasil ${Math.round(c.width * s)} × ${Math.round(c.height * s)}`;
  } else $("outSize").textContent = comps.length ? `${comps.length} komposisi dipilih` : "";
  const single = comps.length === 1;
  $("rangeField").classList.toggle("disabled", !single);
  $("rangeHint").textContent = single ? `Kosongkan untuk semua frame (0–${comps[0].durationInFrames - 1})` : "Hanya untuk satu komposisi";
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
  toast("Ditambahkan · tekan Mulai di Antrean untuk merender");
};

$("projPick").onclick = async () => { const p = await api.pickZip(false); if (p[0]) openProject(p[0]); };
$("projPickQueue").onclick = async () => { const p = await api.pickZip(true); if (p.length) addToQueue(p); };
$("projReplace").onclick = async () => { const p = await api.pickZip(false); if (p[0]) openProject(p[0]); };
$("projClose").onclick = async () => { await api.projectClose(); project = null; selected.clear(); projStatus(""); showProject(false); };

$("quality").onchange = () => saveSettings({ quality: $("quality").value });
$("light").onchange = () => saveSettings({ light: $("light").checked });
$("muted").onchange = () => saveSettings({ muted: $("muted").checked });
$("parallel").onchange = () => saveSettings({ parallel: Number($("parallel").value) });
$("setParallel").onchange = () => saveSettings({ parallel: Number($("setParallel").value) });
$("resClear").onclick = () => api.queueClearDone("project");

// ---------- Pengaturan ----------
async function saveSettings(patch) { settings = await api.settingsSet(patch); applySettings(); }
function fillParallel(sel) {
  sel.innerHTML = "";
  const add = (v, t) => { const o = el("option", null, t); o.value = String(v); sel.appendChild(o); };
  add(0, `Otomatis (${settings.autoLanes})`);
  for (let i = 1; i <= 8; i++) add(i, i === 1 ? "1 (tanpa paralel)" : String(i));
  sel.value = String(Number(settings.parallel) || 0);
}
function applySettings() {
  seg($("segScale"), String(Number(settings.scale) || 1), (v) => saveSettings({ scale: Number(v) }).then(updateInspector));
  $("quality").value = settings.quality;
  $("light").checked = !!settings.light;
  $("muted").checked = !!settings.muted;
  fillParallel($("parallel")); fillParallel($("setParallel"));
  const lanes = Number(settings.parallel) || settings.autoLanes;
  $("sideLanesN").textContent = String(lanes);
  $("setParHint").textContent = `Komposisi dibagi per rentang frame ke beberapa mesin sekaligus lalu digabung tanpa encode ulang. PC ini: ${settings.cores} core, ${settings.memGb} GB RAM → otomatis ${settings.autoLanes} jalur. Kalau sering crash, kurangi.`;

  mount($("projOutSel"), folderSelect(settings.outDir, settings.outDir, null, (d) => d && saveSettings({ outDir: d })));
  mount($("setOutSel"), folderSelect(settings.outDir, settings.outDir, null, (d) => d && saveSettings({ outDir: d })));
  const qDef = settings.queueOutDir || null;
  mount($("qOutSel"), folderSelect(qDef, settings.queueOutDirEffective, "Bawaan", (d) => saveSettings({ queueOutDir: d || "" })));
  mount($("setQOutSel"), folderSelect(qDef, settings.queueOutDirEffective, "Bawaan", (d) => saveSettings({ queueOutDir: d || "" })));
  setPath($("setInbox"), settings.inbox);
  seg($("segQComps"), settings.queueComps || "first", (v) => saveSettings({ queueComps: v }));
  if (document.activeElement !== $("setLicense")) $("setLicense").value = settings.licenseKey || "";
  $("setEngine").checked = !!settings.showEngine;
  $("setAutoUpd").checked = settings.autoUpdate !== false;
  $("logPath").textContent = settings.logFile || "";
  $("tbVer").textContent = "v" + settings.version;
  $("setVer").textContent = `${settings.version} · ${settings.portable ? "portable" : "terpasang"}`;
  renderFavs();
  qSig = ""; renderQueue();
}
function renderFavs() {
  const box = $("favList");
  box.innerHTML = "";
  if (!favs().length) { box.appendChild(el("div", "fav-empty", "Belum ada. Contoh: \"Roblox\", \"Sejarah\", \"Bola\" — tiap proyek punya folder sendiri.")); return; }
  favs().forEach((f, i) => {
    const row = el("div", "fav");
    const st = el("span", "star"); st.innerHTML = svg("star"); row.appendChild(st);
    row.appendChild(el("span", "name", f.name));
    const p = el("span", "path"); setPath(p, f.path); row.appendChild(p);
    const acts = el("div", "it-acts");
    const b = (icon, title, fn, danger) => { const x = el("button", "icon-btn" + (danger ? " danger" : "")); x.innerHTML = svg(icon); x.title = title; x.onclick = fn; acts.appendChild(x); };
    b("folder", "Buka folder", () => api.openPath(f.path));
    b("edit", "Ubah nama / direktori", () => favModal("Ubah folder favorit", f, async (n) => { const list = favs().slice(); list[i] = n; await saveSettings({ folders: list }); toast("Favorit diperbarui"); }));
    b("trash", "Hapus dari favorit (foldernya tidak dihapus)", async () => { const list = favs().filter((_, j) => j !== i); await saveSettings({ folders: list }); toast(`"${f.name}" dihapus dari favorit`); }, true);
    row.appendChild(acts);
    box.appendChild(row);
  });
}
$("favAdd").onclick = () => addFavorite();
$("setInboxOpen").onclick = () => api.openInbox();
$("qInbox").onclick = () => api.openInbox();
$("setLicense").onchange = () => saveSettings({ licenseKey: $("setLicense").value.trim() });
$("setEngine").onchange = () => saveSettings({ showEngine: $("setEngine").checked });
$("setAutoUpd").onchange = () => saveSettings({ autoUpdate: $("setAutoUpd").checked });

// ---------- Pembaruan ----------
function showUpdate(u) {
  update = u;
  const has = !!(u && u.newer);
  $("setBadge").classList.toggle("hidden", !has);
  $("setUpdGo").classList.toggle("hidden", !has || !u.asset);
  if (!u) return;
  $("setUpdState").textContent = has ? `Versi ${u.latest} tersedia${u.asset ? "" : " (file untuk versi ini belum ada di rilis)"}` : u.message || `Sudah versi terbaru (${u.latest || u.current})`;
  if (has && !sessionStorage.getItem("hideUpd" + u.latest)) {
    $("updTitle").textContent = `Versi ${u.latest} tersedia`;
    $("updSub").textContent = `Kamu memakai ${u.current} (${u.portable ? "portable" : "terpasang"}). Aplikasi akan ditutup sebentar lalu terbuka lagi.`;
    $("updBanner").classList.remove("hidden");
  }
}
async function checkUpdate(manual) {
  if (manual) $("setUpdState").textContent = "Memeriksa…";
  const r = await api.updateCheck();
  if (!r.ok) { if (manual) { $("setUpdState").textContent = "Gagal memeriksa: " + r.message; toast("Gagal memeriksa pembaruan", true); } return; }
  showUpdate(r);
  if (manual && !r.newer) toast("Sudah versi terbaru");
}
async function installUpdate() {
  if (!update || !update.asset) return api.updatePage();
  $("updGo").disabled = true; $("setUpdGo").disabled = true;
  $("updBanner").classList.remove("hidden");
  $("updProg").classList.remove("hidden");
  $("updSub").textContent = "Mengunduh " + update.asset.name + "…";
  const r = await api.updateInstall(update.asset);
  if (!r.ok) {
    $("updGo").disabled = false; $("setUpdGo").disabled = false; $("updProg").classList.add("hidden");
    $("updSub").textContent = r.message;
    toast(r.message, true);
  } else $("updSub").textContent = "Memasang… aplikasi akan terbuka lagi.";
}
api.onUpdateProgress(({ got, total }) => {
  $("updFill").style.width = (total ? (got / total) * 100 : 0) + "%";
  $("updSub").textContent = `Mengunduh ${fmtB(got)}${total ? " / " + fmtB(total) : ""}`;
});
$("updGo").onclick = installUpdate;
$("setUpdGo").onclick = installUpdate;
$("setUpdCheck").onclick = () => checkUpdate(true);
$("updHide").onclick = () => { if (update) sessionStorage.setItem("hideUpd" + update.latest, "1"); $("updBanner").classList.add("hidden"); };

// ---------- Antrean + hasil ----------
async function addToQueue(paths) {
  const n = await api.queueAdd(paths);
  if (n) toast(`${n} ZIP ditambahkan · tekan Mulai untuk merender`); else toast("Tidak ada file .zip yang valid", true);
  if (n && page !== "queue") go("queue");
}
$("qAdd").onclick = async () => { const p = await api.pickZip(true); if (p.length) addToQueue(p); };
$("qPause").onclick = () => api.queuePause(!qs.paused);
$("qClear").onclick = () => api.queueClearDone("queue");
$("qStart").onclick = async () => { const n = await api.queueStart(null); if (!n && !qs.running) toast("Tidak ada ZIP yang menunggu", true); };

const ST = { menunggu: ["Menunggu", ""], memuat: ["Menyiapkan", "run"], merender: ["Merender", "run"], menggabung: ["Menggabung", "run"], selesai: ["Selesai", "ok"], gagal: ["Gagal", "bad"], dibatalkan: ["Dibatalkan", ""] };
const ICON = { selesai: ["check", "ok"], gagal: ["x", "bad"], dibatalkan: ["stop", ""], memuat: ["film", "run"], merender: ["film", "run"], menggabung: ["layers", "run"] };
const compText = (q) => Array.isArray(q.compositions) ? q.compositions.join(", ") : q.compositions === "all" ? "Semua komposisi" : q.compositions === "first" ? "Komposisi pertama" : q.compositions;
const SRC = { inbox: "Folder pantau", cli: "Baris perintah", project: "Proyek" };
const isActive = (q) => q.status === "memuat" || q.status === "merender" || q.status === "menggabung";

let qSig = "";
const progRefs = new Map();
let dragId = null;

function progressCell(q, box) {
  box.innerHTML = "";
  if (isActive(q)) {
    const line = el("div", "prog-line");
    if (q.status === "memuat") line.appendChild(el("span", null, q.lanes > 1 ? `Menyiapkan ${q.lanes} jalur…` : "Menyiapkan proyek…"));
    else if (q.status === "menggabung") line.appendChild(el("span", null, "Menggabungkan potongan…"));
    else {
      line.appendChild(el("span", "mono", `${Math.floor(q.progress * 100)}%`));
      const parts = [`${q.rendered}/${q.total}`];
      if (q.fps) parts.push(`${q.fps.toFixed(1)} fps`);
      if (q.eta && !qs.paused) parts.push(`sisa ${fmtT(q.eta)}`);
      line.appendChild(el("span", null, parts.join(" · ")));
    }
    const bar = el("div", "bar" + (q.status !== "merender" ? " indet" : ""));
    const fill = el("div", "fill"); if (q.status === "merender") fill.style.width = q.progress * 100 + "%";
    bar.appendChild(fill);
    box.appendChild(line); box.appendChild(bar);
  } else if (q.status === "selesai") {
    box.appendChild(el("span", "muted sm", `${q.files.length} video · ${fmtT(q.seconds)}${q.lanes > 1 ? ` · ${q.lanes} jalur` : ""}`));
  } else if (q.status === "menunggu") {
    box.appendChild(el("span", "muted sm", q.hold ? "Menunggu tombol Mulai" : "Berikutnya"));
  } else box.appendChild(el("span", "muted sm", "—"));
}

function itemRow(q, kind) {
  const isCur = q.id === qs.current;
  const row = el("div", "item" + (isCur ? " active" : ""));
  row.dataset.id = q.id;

  if (kind === "queue") {
    const g = el("span", "grip" + (q.status === "menunggu" ? "" : " none")); g.innerHTML = svg("grip"); g.title = "Seret untuk mengubah urutan"; row.appendChild(g);
    if (q.status === "menunggu") {
      row.draggable = true;
      row.addEventListener("dragstart", (e) => { dragId = q.id; row.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("application/x-rrm-row", String(q.id)); });
      row.addEventListener("dragend", () => { dragId = null; row.classList.remove("dragging"); document.querySelectorAll(".drag-over").forEach((x) => x.classList.remove("drag-over")); });
      row.addEventListener("dragover", (e) => {
        if (dragId == null || q.id === dragId) return;
        e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "move"; row.classList.add("drag-over");
      });
      row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
      row.addEventListener("drop", (e) => { if (dragId == null) return; e.preventDefault(); e.stopPropagation(); row.classList.remove("drag-over"); api.queueMove(dragId, q.id); });
    }
  }

  let [ic, icc] = ICON[q.status] || ["zip", ""];
  if (q.status === "menunggu" && q.hold) { ic = "hold"; icc = "hold"; }
  const icon = el("div", "it-icon " + icc); icon.innerHTML = svg(ic); row.appendChild(icon);

  const main = el("div", "it-main");
  const nm = el("div", "it-name", q.name); nm.title = q.zip; main.appendChild(nm);
  const sub = el("div", "it-sub");
  let [label, cls] = ST[q.status] || [q.status, ""];
  if (isCur && qs.paused && q.status === "merender") { label = "Dijeda"; cls = "pause"; }
  if (q.status === "menunggu" && q.hold) { label = "Siap"; cls = "hold"; }
  sub.appendChild(el("span", "pill " + cls, label));
  if (q.status === "menunggu" && (q.compositions === "first" || q.compositions === "all")) {
    const s = el("select", "mini");
    s.innerHTML = '<option value="first">Komposisi pertama</option><option value="all">Semua komposisi</option>';
    s.value = q.compositions;
    s.onchange = () => api.queueSetComps(q.id, s.value);
    sub.appendChild(s);
  } else {
    const t = isCur && q.current ? q.current + (q.compsAll > 1 ? ` (${Math.min(q.comps + 1, q.compsAll)}/${q.compsAll})` : "") : compText(q);
    sub.appendChild(el("span", null, t + (q.size && isCur ? ` · ${q.size}` : "") + (isCur && q.lanes > 1 ? ` · ${q.lanes} jalur` : "")));
  }
  if (kind === "queue" && SRC[q.source]) sub.appendChild(el("span", "tag", SRC[q.source]));
  main.appendChild(sub);
  if (q.error) { const e = el("div", "it-err", q.error); e.title = q.error; main.appendChild(e); }
  if (q.note) main.appendChild(el("div", "it-note", q.note));
  if (kind === "results" && q.files.length) {
    const fl = el("div", "it-files");
    for (const f of q.files) {
      const r = el("div", "it-file" + (f.exists ? "" : " gone"));
      const p = el("span", "path"); setPath(p, f.path); r.appendChild(p);
      if (q.files.length > 1 && f.exists) {
        const b = el("button", "icon-btn"); b.innerHTML = svg("play"); b.title = "Putar"; b.onclick = () => api.openFile(f.path); r.appendChild(b);
      }
      fl.appendChild(r);
    }
    main.appendChild(fl);
  }
  row.appendChild(main);

  const prog = el("div", "it-prog");
  progressCell(q, prog);
  progRefs.set(q.id, prog);
  row.appendChild(prog);

  if (kind === "queue") {
    const out = el("div", "it-out");
    if (!isActive(q) && q.status !== "selesai") {
      out.appendChild(folderSelect(q.outDir, q.outDirEffective, "Bawaan", (d) => api.queueSetOutDir(q.id, d)));
    } else { const p = el("span", "path"); setPath(p, q.outDirEffective); out.appendChild(p); }
    row.appendChild(out);
  }

  const acts = el("div", "it-acts");
  const btn = (icon, title, fn, extra) => { const b = el("button", "icon-btn" + (extra ? " " + extra : "")); b.innerHTML = svg(icon); b.title = title; b.onclick = (e) => { e.stopPropagation(); fn(); }; acts.appendChild(b); };
  const last = [...q.files].reverse().find((f) => f.exists);
  if (q.status === "menunggu" && q.hold) btn("play", "Mulai item ini", () => api.queueStart(q.id), "good");
  if (q.status === "menunggu" && !q.hold && !isCur) btn("hold", "Tahan (jangan dirender dulu)", () => api.queueHold(q.id));
  if (last) {
    btn("play", "Putar video", () => api.openFile(last.path), "good");
    btn("folder", "Tampilkan di folder", () => api.showInFolder(last.path));
  }
  if (q.status === "gagal" || q.status === "dibatalkan" || q.status === "selesai") btn("retry", q.status === "selesai" ? "Render ulang" : "Coba lagi", () => api.queueRetry(q.id));
  if (isCur) btn("stop", "Batalkan render", () => api.queueCancel(q.id), "danger");
  btn("trash", isCur ? "Batalkan dan hapus" : "Hapus", () => api.queueRemove(q.id), "danger");
  row.appendChild(acts);
  return row;
}

function renderQueue() {
  const all = qs.items;
  const qItems = all.filter((q) => q.source !== "project");
  const rItems = all.filter((q) => q.source === "project").slice().reverse();
  const sig = JSON.stringify(all.map((q) => [q.id, q.status, q.hold, q.outDir, q.outDirEffective, q.compositions, q.comps, q.current, q.error, q.note, q.lanes, q.files])) + qs.paused + qs.current + JSON.stringify(favs());

  const waiting = qItems.filter((q) => q.status === "menunggu");
  const held = waiting.filter((q) => q.hold).length;
  const active = all.find((q) => q.id === qs.current);
  const qActive = qItems.filter(isActive).length;
  $("qBadge").textContent = String(waiting.length + qActive);
  $("qBadge").classList.toggle("hidden", !(waiting.length + qActive));
  const rRun = rItems.filter((q) => isActive(q) || q.status === "menunggu").length;
  $("pBadge").textContent = String(rRun); $("pBadge").classList.toggle("hidden", !rRun);
  const done = qItems.filter((q) => q.status === "selesai").length, failed = qItems.filter((q) => q.status === "gagal").length;
  $("qSummary").textContent = qItems.length ? `${waiting.length} menunggu${held ? ` (${held} belum dimulai)` : ""} · ${done} selesai${failed ? ` · ${failed} gagal` : ""}${qs.paused ? " · dijeda" : ""}` : "Kosong";
  $("qStart").querySelector("span").textContent = held ? `Mulai (${held})` : "Mulai";
  $("qStart").disabled = !held && !(qs.paused && waiting.length);
  $("qPause").querySelector("span").textContent = qs.paused ? "Lanjutkan" : "Jeda";
  $("qPause").querySelector("use").setAttribute("href", qs.paused ? "#i-play" : "#i-pause");
  $("qEmpty").classList.toggle("hidden", qItems.length > 0);
  const rDone = rItems.filter((q) => q.status === "selesai").length;
  $("resSummary").textContent = rItems.length ? `${rDone} selesai` : "";
  $("resEmpty").classList.toggle("hidden", rItems.length > 0);
  updateStatusBar(active, waiting.filter((q) => !q.hold).length + all.filter((q) => q.source === "project" && q.status === "menunggu" && !q.hold).length);

  if (sig === qSig) { if (active && progRefs.has(active.id)) progressCell(active, progRefs.get(active.id)); return; }
  qSig = sig;
  progRefs.clear();
  const ql = $("qList"); ql.innerHTML = "";
  qItems.forEach((q) => ql.appendChild(itemRow(q, "queue")));
  const rl = $("resList"); rl.innerHTML = "";
  rItems.forEach((q) => rl.appendChild(itemRow(q, "results")));
}
// lepas di area kosong = pindah ke akhir
$("qList").addEventListener("dragover", (e) => { if (dragId != null) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } });
$("qList").addEventListener("drop", (e) => { if (dragId != null) { e.preventDefault(); api.queueMove(dragId, null); } });

api.onQueue((s) => { qs = s; renderQueue(); });

// ---------- Status bar ----------
function updateStatusBar(active, waiting) {
  const dot = $("sbDot"), text = $("sbText");
  $("sbProg").classList.toggle("hidden", !active);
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
    if (active.status === "menggabung") text.appendChild(document.createTextNode("  ·  menggabungkan"));
    if (qs.paused) text.appendChild(document.createTextNode("  ·  dijeda"));
    $("sbFill").style.width = (active.status === "merender" ? active.progress * 100 : active.status === "menggabung" ? 100 : 0) + "%";
    $("sbPct").textContent = active.status === "merender" ? Math.floor(active.progress * 100) + "%" : "…";
    const st = [];
    if (active.status === "merender") {
      st.push(`frame ${active.rendered}/${active.total}`);
      if (active.fps) st.push(`${active.fps.toFixed(1)} fps`);
      if (active.eta && !qs.paused) st.push(`sisa ${fmtT(active.eta)}`);
      if (active.lanes > 1) st.push(`${active.lanes} jalur`);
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
function dropLabel() { return page === "queue" ? "Lepaskan untuk menambah ke antrean (dirender setelah klik Mulai)" : project ? "Lepaskan untuk mengganti proyek (lebih dari satu ZIP: ke antrean)" : "Lepaskan untuk membuka proyek (lebih dari satu ZIP: ke antrean)"; }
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
  const zips = [...e.dataTransfer.files].filter((f) => /\.zip$/i.test(f.name)).map((f) => api.pathForFile(f)).filter(Boolean);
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
  addLog("info", `Render Remotion PC ${settings.version} siap. Folder pantau: ${settings.inbox}`);
  if (settings.autoUpdate !== false) setTimeout(() => checkUpdate(false), 2500);
})();
