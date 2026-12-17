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
   - `RenderRemotionPC-<versi>-portable.exe` — satu file, langsung jalan (tanpa instalasi)
   - `RenderRemotionPC-<versi>-setup.exe` — installer (startup lebih cepat)

Untuk rilis: naikkan `version` di `package.json`, lalu buat tag `v<versi>` (mis. `v1.1.0`). Workflow membuat GitHub Release dan melampirkan kedua .exe.

## Pembaruan langsung dari aplikasi (sejak 1.1.0)

Aplikasi memeriksa GitHub Release terbaru saat dibuka (bisa dimatikan di **Pengaturan › Pembaruan**). Jika ada versi baru, muncul banner **Perbarui sekarang**:
- **Portable**: file .exe baru diunduh lalu menggantikan .exe lama di tempat yang sama, kemudian aplikasi terbuka lagi.
- **Installer**: installer baru diunduh dan dipasang diam-diam di folder yang sama, kemudian aplikasi terbuka lagi.

Pembaruan ditolak selama render berjalan. Antrean dan riwayat hasil tetap tersimpan.
Versi 1.0.0 belum punya fitur ini, jadi dari 1.0.0 cukup unduh 1.1.0 sekali secara manual (installer 1.1.0 menimpa instalasi lama).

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
{ "compositionId": "Hello", "scale": 0.75, "quality": "high", "light": false, "muted": false, "frameRange": [0, 299], "parallel": 3, "folder": "Roblox" }
```

`"parallel"` mengatur jumlah jalur render paralel untuk ZIP itu (`1` = cara lama, satu jalur). `"folder"` memakai nama folder favorit dari Pengaturan (atau path lengkap).

`"compositionId": "all"` merender semua komposisi, `["A","B"]` merender beberapa, `"outDir"` mengganti folder hasil untuk ZIP itu. Cara lain memasukkan ke antrean: tombol **Tambah ZIP** di aplikasi, atau menjalankan `RenderRemotionPC.exe "C:\path\video.zip"` (jika aplikasi sudah terbuka, ZIP ditambahkan ke antrean yang sama).

ZIP dari folder pantau langsung dirender. ZIP yang diseret ke aplikasi atau lewat **Tambah ZIP** menunggu sampai tombol **Mulai** ditekan.

Agar Claude bisa memerintahkan render: di aplikasi desktop Claude, pilih **Add folder** dan hubungkan folder `Antrean` di atas. Setelah itu cukup bilang "render di RemotionPC" — Claude menaruh ZIP ke folder itu, lalu membaca `status.json` dan `Hasil\*.result.json`.

## Memperbarui mesin render

Setelah `engine/` di repo HP diperbarui:

```
npm run sync-engine -- ../Render-Remotion-Mobile
```

## Memakai aplikasi

- **Proyek**: seret ZIP ke jendela atau pilih file. Pilih komposisi, resolusi, kualitas, jalur paralel, efek ringan, audio, dan **Simpan ke**, lalu **Render sekarang** atau **Tambah ke antrean**. Hasil dari Render sekarang tampil di **Hasil render satuan** dengan tombol Putar, Tampilkan di folder, Render ulang, dan Hapus.
- **Antrean**: seret beberapa ZIP sekaligus. ZIP menunggu (status *Siap*) sampai **Mulai** ditekan, atau tekan ▶ di satu item. Urutan bisa diubah dengan menyeret, folder hasil dipilih per item dari daftar folder favorit.
- **Hapus** menawarkan dua pilihan: hapus dari daftar saja, atau sekaligus membuang video ke Recycle Bin.
- **Folder favorit** (Pengaturan): simpan beberapa folder bernama (mis. Roblox, Sejarah, Bola). Semua menu *Simpan ke* menampilkannya; bisa diubah nama/direktorinya atau dihapus.
- **Status bar** selalu menampilkan render yang berjalan dengan **Jeda/Lanjutkan** dan **Batalkan**.
- Log lengkap: `%APPDATA%\Render Remotion PC\render.log` (atau `%APPDATA%\render-remotion-pc`).

## Render paralel

Satu komposisi dibagi per rentang frame ke beberapa mesin render sekaligus (bawaan: otomatis sesuai jumlah core dan RAM, maks. 4; bisa diatur 1–8). Video tiap jalur dirender tanpa suara, audio dirender sekali untuk seluruh video, lalu semuanya digabung tanpa encode ulang (`merge.js`, mediabunny). Format ZIP tidak berubah.

Jika satu jalur gagal/crash atau potongan tidak cocok, komposisi itu otomatis dirender ulang dengan 1 jalur. Proyek yang menghitung keadaan dari frame sebelumnya (simulasi bertahap, `Math.random()` tanpa seed) sebaiknya diberi `"parallel": 1`.

Encoder memakai hardware bila PC mendukung (GPU Intel/NVIDIA/AMD), jika tidak memakai software.

## Persyaratan

Windows 10/11 64-bit. RAM 8 GB cukup untuk Shorts 1080×1920 (setiap jalur paralel butuh RAM sendiri, jadi kurangi jalur jika mesin sering berhenti); untuk video panjang atau adegan three.js berat, pakai skala 75%/50% bila mesin berhenti mendadak.
