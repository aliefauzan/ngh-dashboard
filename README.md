# ngh-dashboard

Dashboard akun dan produksi video untuk kanal Stroll with Mitch dan Resmi Ngawur. Jalan di komputer sendiri, di http://localhost:4322.

## Mulai

Yang dibutuhkan: Node 20 ke atas, Python 3, dan Chromium untuk Playwright.

```bash
git clone https://github.com/aliefauzan/ngh-dashboard.git && cd ngh-dashboard
```
```bash
python3 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt && python3 -m playwright install chromium
```
```bash
npm start
```

Buka http://localhost:4322/akun. Angka pertama muncul sekitar setengah menit kemudian, dibaca dari halaman publik tanpa login. Riwayat hariannya mulai dari hari itu.

Jalankan `npm start` dari terminal yang `.venv`-nya aktif, karena server memanggil `python3`.

## Halaman

| Halaman | Isi | Yang dibutuhkan |
|---|---|---|
| `/akun` | Home: total, grafik harian, akun, video terakhir | tidak ada |
| `/analitik`, `/video` | angka per kanal dan per video | tidak ada; biaya, lama ditonton, dan jam kerja butuh sumber di bawah |
| `/jadwal` | kiriman tujuh hari ke depan | kunci Buffer dan folder ngh-vid |
| `/` | papan produksi tiap episode, dengan tombol Run | folder ngh-vid |
| `/alur` | riwayat pembuatan tiap episode | folder ngh-vid dan log Claude Code |

## Sambungkan ke ngh-vid

ngh-vid adalah repo privat berisi episode dan mesin videonya. Yang punya akses: taruh foldernya di sebelah folder ini, maka ditemukan sendiri. Kalau tempatnya lain:

```bash
NGH_VID=/path/ke/ngh-vid npm start
```

Papan dan Riwayat juga memakai `ffmpeg`. Tombol Run menjalankan skrip milik ngh-vid, jadi paket Python di README-nya harus terpasang juga.

## Sumber yang opsional

Tidak ada kunci di repo ini. Tanpa kunci, bagian itu kosong dan sisanya tetap jalan.

| Sumber | Dibaca dari |
|---|---|
| Jadwal dan angka Instagram dari Buffer | `BUFFER_API_KEY=...` di file yang ditulis di `dashboard/jadwal.json` |
| Biaya suara ElevenLabs | server `elevenlabs` di `~/.claude.json` |
| Biaya token dan jam kerja | log Claude Code di `~/.claude/projects` |
| Angka resmi YouTube | server Postiz lewat ssh; hanya di komputer pemilik kanal |

Daftar akun ada di `dashboard/akun.json`. Port lain: `PORT=5000 npm start`.

## Mengubah dashboard

Sumbernya ada di ngh-vid. Ubah di sana, lalu salin ke sini dengan `python3 tools/pack_dashboard.py` dari folder ngh-vid. Perubahan langsung di repo ini tertimpa saat disalin lagi.

`dashboard/state/` berisi riwayat angka dan hanya ada di komputer masing-masing. Jangan dihapus: riwayatnya tidak bisa diambil ulang.
