// Salin mesin render terbaru dari repo Render-Remotion-Mobile (folder app/src/main/assets/engine).
// Pakai: npm run sync-engine -- ../Render-Remotion-Mobile
import fs from "node:fs";
import path from "node:path";
const src = path.resolve(process.argv[2] ?? "../Render-Remotion-Mobile", "app/src/main/assets/engine");
const dst = path.resolve("engine");
if (!fs.existsSync(path.join(src, "engine.js"))) { console.error("Tidak menemukan engine.js di", src); process.exit(1); }
fs.mkdirSync(dst, { recursive: true });
for (const f of ["engine.js", "gf.json", "index.html"]) { fs.copyFileSync(path.join(src, f), path.join(dst, f)); console.log("disalin", f); }
