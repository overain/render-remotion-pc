// Pembaruan langsung dari GitHub Release (portable dan installer).
const { app, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");

const REPO = "overain/render-remotion-pc";
const isPortable = () => !!process.env.PORTABLE_EXECUTABLE_FILE;

function cmpVer(a, b) {
  const pa = String(a).replace(/^v/i, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, "").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}

async function check() {
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { "User-Agent": "RenderRemotionPC", Accept: "application/vnd.github+json" } });
  if (r.status === 404) return { current: app.getVersion(), latest: null, newer: false, portable: isPortable(), message: "Belum ada rilis di GitHub." };
  if (!r.ok) throw new Error("GitHub menjawab HTTP " + r.status);
  const j = await r.json();
  const latest = String(j.tag_name || "").replace(/^v/i, "");
  const portable = isPortable();
  const want = portable ? /portable/i : /setup|nsis/i;
  const a = (j.assets || []).find((x) => /\.exe$/i.test(x.name) && want.test(x.name));
  return {
    current: app.getVersion(), latest, newer: !!latest && cmpVer(latest, app.getVersion()) > 0, portable,
    notes: j.body || "", page: j.html_url, published: j.published_at,
    asset: a ? { name: a.name, size: a.size, url: a.browser_download_url } : null,
  };
}

async function download(asset, onProgress) {
  const dir = path.join(os.tmpdir(), "RenderRemotionPC-update");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, asset.name.replace(/[^\w.-]+/g, "_"));
  const r = await fetch(asset.url, { headers: { "User-Agent": "RenderRemotionPC" } });
  if (!r.ok || !r.body) throw new Error("Unduhan gagal: HTTP " + r.status);
  const total = Number(r.headers.get("content-length")) || asset.size || 0;
  const fd = fs.openSync(file + ".part", "w");
  let got = 0, last = 0;
  try {
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      fs.writeSync(fd, value);
      got += value.length;
      const now = Date.now();
      if (onProgress && now - last > 200) { last = now; onProgress(got, total); }
    }
  } finally { fs.closeSync(fd); }
  if (asset.size && got !== asset.size) { fs.rmSync(file + ".part", { force: true }); throw new Error("Unduhan tidak lengkap, coba lagi."); }
  fs.rmSync(file, { force: true });
  fs.renameSync(file + ".part", file);
  onProgress && onProgress(got, total);
  return file;
}

// Menjalankan pemasangan lalu menutup aplikasi.
function install(file) {
  if (isPortable()) {
    const target = process.env.PORTABLE_EXECUTABLE_FILE;
    const script = path.join(path.dirname(file), "ganti-portable.cmd");
    // File .exe portable masih terkunci sampai aplikasi benar-benar tertutup, jadi coba pindahkan berulang kali.
    fs.writeFileSync(script, [
      "@echo off",
      "set n=0",
      ":ulang",
      `move /y "${file}" "${target}" >nul 2>&1 && goto jalan`,
      "set /a n+=1",
      "if %n% geq 90 goto gagal",
      "timeout /t 1 /nobreak >nul",
      "goto ulang",
      ":jalan",
      `start "" "${target}"`,
      "goto akhir",
      ":gagal",
      `start "" explorer /select,"${file}"`,
      ":akhir",
      'del "%~f0"',
      "",
    ].join("\r\n"));
    spawn("cmd.exe", ["/c", script], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } else {
    spawn(file, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore" }).unref();
  }
  setTimeout(() => { app.isQuitting = true; app.quit(); }, 300);
}

const openReleases = () => shell.openExternal(`https://github.com/${REPO}/releases/latest`);

module.exports = { check, download, install, isPortable, openReleases };
