// Menggabungkan potongan video hasil render paralel (+ audio yang dirender sekali) jadi satu MP4.
// Tanpa encode ulang: paket H.264/AAC disalin apa adanya, cap waktunya digeser.
const fs = require("node:fs");
const MB = require("mediabunny");

function sameBytes(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const x = new Uint8Array(a.buffer ?? a, a.byteOffset ?? 0, a.byteLength);
  const y = new Uint8Array(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

const openInput = (file) => new MB.Input({ source: new MB.FilePathSource(file), formats: MB.ALL_FORMATS });

/**
 * segments: [{ file, startSec }] berurutan; audio: path file audio (ADTS/MP4) atau null.
 * Hasil ditulis ke out. Melempar error bila potongan tidak cocok (pemanggil lalu memakai 1 jalur).
 */
async function mergeSegments({ segments, audio, out, fps, isCancelled }) {
  const inputs = [];
  let output = null;
  try {
    // periksa semua potongan dulu
    const vids = [];
    let codec = null, config = null;
    for (const s of segments) {
      const inp = openInput(s.file); inputs.push(inp);
      const t = await inp.getPrimaryVideoTrack();
      if (!t) throw new Error("Potongan tanpa video: " + s.file);
      const c = await t.getDecoderConfig();
      if (!c) throw new Error("Konfigurasi video tidak terbaca");
      if (!codec) { codec = t.codec; config = c; }
      else if (t.codec !== codec || c.codec !== config.codec || !sameBytes(c.description, config.description) || c.codedWidth !== config.codedWidth || c.codedHeight !== config.codedHeight) {
        throw new Error("Pengaturan encoder antar potongan berbeda");
      }
      vids.push({ track: t, startSec: s.startSec });
    }
    let aTrack = null, aConfig = null;
    if (audio && fs.existsSync(audio) && fs.statSync(audio).size > 0) {
      const ai = openInput(audio); inputs.push(ai);
      try { aTrack = await ai.getPrimaryAudioTrack(); } catch { aTrack = null; }
      if (aTrack) aConfig = await aTrack.getDecoderConfig();
      if (!aConfig) aTrack = null;
    }

    output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: false }), target: new MB.FilePathTarget(out) });
    const vSrc = new MB.EncodedVideoPacketSource(codec);
    output.addVideoTrack(vSrc, fps ? { frameRate: fps } : {});
    let aSrc = null;
    if (aTrack) { aSrc = new MB.EncodedAudioPacketSource(aTrack.codec); output.addAudioTrack(aSrc); }
    await output.start();

    let first = true;
    for (const v of vids) {
      const sink = new MB.EncodedPacketSink(v.track);
      let base = null;
      for await (const p of sink.packets()) {
        if (isCancelled && isCancelled()) throw new Error("dibatalkan");
        if (base === null) base = p.timestamp;
        const q = p.clone({ timestamp: Math.max(0, p.timestamp - base + v.startSec) });
        if (first) { await vSrc.add(q, { decoderConfig: config }); first = false; }
        else await vSrc.add(q);
      }
    }
    if (aSrc) {
      const sink = new MB.EncodedPacketSink(aTrack);
      let firstA = true;
      for await (const p of sink.packets()) {
        if (isCancelled && isCancelled()) throw new Error("dibatalkan");
        if (firstA) { await aSrc.add(p, { decoderConfig: aConfig }); firstA = false; }
        else await aSrc.add(p);
      }
    }
    await output.finalize();
    output = null;
  } finally {
    if (output) { try { await output.cancel(); } catch { /* abaikan */ } }
    for (const i of inputs) { try { i.dispose?.(); } catch { /* abaikan */ } }
  }
}

module.exports = { mergeSegments };
