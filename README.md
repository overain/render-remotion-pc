# Render Remotion PC

Versi Windows dari [Render Remotion Mobile](https://github.com/overain/Render-Remotion-Mobile).
Pilih ZIP proyek Remotion → render → MP4 (H.264 + AAC) di PC. ZIP yang dipakai **sama persis** dengan versi HP
(Remotion 4.0.541, paket yang sama), jadi skill/aturan `remotion-mobile`, `roblox-remotion`, dan `sejarah-video` tetap berlaku.

## Cara kerja

Mesin render (`engine/engine.js`) disalin dari versi Android: Babel + `@remotion/web-renderer` (WebCodecs).
Di PC ia berjalan di jendela Chromium tersembunyi (Electron). Node.js menggantikan peran Kotlin:
ekstrak ZIP, menyajikan berkas proyek lewat server lokal `127.0.0.1`, menulis MP4 bertahap ke disk, dan menyimpan cache font Google.
Tidak perlu memasang Node, Chrome, atau FFmpeg untuk memakai .exe.

## Membuat .exe lewat GitHub (tanpa memasang apa pun)

1. Buat repo baru (mis. `Render-Remotion-PC`) dan unggah seluruh isi folder ini.
2. Tab **Actions** → workflow **Build EXE** berjalan otomatis (atau *Run workflow*).
3. Setelah ±5 menit unduh artefak **RenderRemotionPC-exe**:
   - `RenderRemotionPC-1.0.0-portable.exe` — satu file, langsung jalan (tanpa instalasi)
   - `RenderRemotionPC-1.0.0-nsis.exe` — installer (startup lebih cepat)

Untuk melampirkan ke Release: buat tag `v1.0.0` (atau publish release), .exe ikut terunggah.

## Build lokal (opsional)

```
npm install
npm start        # jalankan langsung
npm run dist     # hasil di dist/ (jalankan di Windows)
```


## Antrean dan perintah lewat Claude

Aplikasi punya **folder pantau**: `Dokumen\Render Remotion PC\Antrean`. ZIP apa pun yang masuk ke sana otomatis diantrekan dan dirender satu per satu (selama aplikasi terbuka).

```
Antrean\
├── nama.zip            ← taruh ZIP di sini (opsional: nama.json di sebelahnya)
├── Hasil\              ← MP4 hasil + nama.result.json (status, daftar file, error)
├── Selesai\            ← ZIP yang berhasil
├── Gagal\              ← ZIP yang gagal
└── status.json         ← keadaan antrean terkini
```

`nama.json` (opsional) mengatur satu ZIP. Semua kunci boleh dihilangkan; bawaannya komposisi pertama dengan pengaturan terakhir di aplikasi:

```json
{ "compositionId": "Hello", "scale": 0.75, "quality": "high", "light": false, "muted": false, "frameRange": [0, 299] }
```

`"compositionId": "all"` merender semua komposisi, `["A","B"]` merender beberapa, `"outDir"` mengganti folder hasil untuk ZIP itu. Cara lain memasukkan ke antrean: tombol **Tambah ZIP** di aplikasi, atau menjalankan `RenderRemotionPC.exe "C:\path\video.zip"` (jika aplikasi sudah terbuka, ZIP ditambahkan ke antrean yang sama).

Agar Claude bisa memerintahkan render: di aplikasi desktop Claude, pilih **Add folder** dan hubungkan folder `Antrean` di atas. Setelah itu cukup bilang "render di RemotionPC" — Claude menaruh ZIP ke folder itu, lalu membaca `status.json` dan `Hasil\*.result.json`.

## Memperbarui mesin render

Setelah `engine/` di repo HP diperbarui:

```
npm run sync-engine -- ../Render-Remotion-Mobile
```

## Memakai aplikasi

- **Proyek**: seret ZIP ke jendela atau pilih file. Pilih satu atau beberapa komposisi, resolusi, kualitas, efek ringan, audio, dan folder hasil, lalu **Render sekarang** atau **Tambah ke antrean**. Proyek bisa ditutup atau diganti kapan saja.
- **Antrean**: seret beberapa ZIP sekaligus, ubah urutan dengan menyeret baris, ubah folder hasil per item, hapus, batalkan, atau ulangi. Folder hasil antrean dan komposisi bawaan (pertama/semua) diatur di atas tabel.
- **Status bar** di bawah selalu menampilkan render yang berjalan dengan tombol **Jeda/Lanjutkan** dan **Batalkan**.
- **Log** dan **Pengaturan** ada di sidebar. Log lengkap: `%APPDATA%\Render Remotion PC\render.log`.

Hal yang berbeda dari versi HP: render satu kali jalan (tanpa segmen), audio langsung digabung ke MP4,
tidak ada penjaga suhu/layar overlay. Encoder memakai hardware bila PC mendukung (GPU Intel/NVIDIA/AMD), jika tidak memakai software.

## Persyaratan

Windows 10/11 64-bit. RAM 8 GB cukup untuk Shorts 1080×1920; untuk video panjang atau adegan three.js berat, pakai skala 75%/50% bila mesin berhenti mendadak.
