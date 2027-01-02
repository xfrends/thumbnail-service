# Thumbnail Generator

Membuat thumbnail artikel 1200×630 dari judul saja atau dengan gambar sendiri, lewat dashboard atau REST API.

- **17 template**: 12 dengan gambar, 5 hanya teks.
- **Ilustrasi AI atau gambar sendiri**: upload di dashboard, atau lampirkan filenya lewat API. Gambar sendiri tidak memakai AI.
- **Brand dari URL**: warna, font, dan logo dibaca dari situs Anda, lalu dipakai di semua template.
- **Revisi lewat komentar**: tulis yang perlu diubah. Versi lama tetap tersimpan.
- **REST API**: panggil dari n8n atau aplikasi lain, lalu ambil hasilnya sebagai WebP, PNG, atau JPEG.

Ilustrasi dibuat FLUX di Cloudflare Workers AI. Kartunya disusun Satori dan resvg di server Anda.

Situs: <https://xfrends.github.io/thumbnail-service/> ([English](https://xfrends.github.io/thumbnail-service/en/))

![Halaman thumbnail dengan tiga versi dan form revisi](docs/screenshots/revise.webp)

## Menjalankan

Di k3s, lihat [k3s](#k3s). Dengan Docker Compose:

```bash
docker compose pull && docker compose up -d
```

Image diambil dari `ghcr.io/xfrends/thumbnail-service:latest` (linux/amd64). Selama package-nya private, login sekali
di server dengan personal access token (classic) ber-scope `read:packages`:
`docker login ghcr.io -u xfrends`. Di server ARM, bangun sendiri: `docker compose up -d --build`.

Setiap push ke `main` menjalankan tes, membangun image, mencobanya, lalu mengirimnya ke GHCR
(`.github/workflows/image.yml`). Untuk memperbarui server, jalankan lagi perintah di atas. Untuk kembali ke
versi lama, ganti `latest` di `compose.yaml` dengan `sha-<commit>`.

Buka `http://<ip-server>:8787` dan buat akun (lihat di bawah). Tanpa Docker: Node.js 24, `npm ci`, `npm start`.

- Tidak ada yang wajib diisi sebelum deploy. Key platform diisi setelah login, di menu **Settings**, dan dicek dulu sebelum disimpan:
  - **Cloudflare**: account ID dan API token dengan izin Workers AI (Read dan Edit) saja. Tanpa ini Anda tetap bisa memakai gambar sendiri dan template teks.
- Key itu bisa juga lewat env (lihat `.env.example`). Yang disimpan di dashboard lebih diutamakan.
- Kunjungan pertama menampilkan form pendaftaran (email dan password). Setelah itu pendaftaran tertutup
  dan masuk selalu dengan akun itu. TOTP opsional, dinyalakan di **Profile** (tempat mengganti email dan password juga). **Daftar dulu sebelum membuka service ke internet**, karena siapa pun yang membukanya lebih dulu bisa mendaftar.
- Lupa password atau kehilangan aplikasi authenticator: `docker compose exec thumbnail-service node src/reset-account.ts`, lalu segera daftar lagi. Thumbnail tidak terhapus.
  Sesi berlaku 7 hari; 5 kali gagal dari satu alamat = tunggu 15 menit.
- API key per sistem dibuat dan dicabut di menu **Integrations**; yang tersimpan hanya hash-nya. `API_KEY` di env opsional dan juga berlaku. Keduanya hanya untuk API, tidak bisa dipakai login ke dashboard.
- Service ini memakai HTTP biasa. Untuk akses dari luar jaringan, pasang di belakang HTTPS, misalnya Cloudflare Tunnel.
- Data (SQLite dan gambar) ada di volume `thumbnails`; itu yang perlu di-backup. Key platform tersimpan di sana tanpa enkripsi (file hanya bisa dibaca pemiliknya), jadi simpan backup-nya di tempat aman.

## k3s

Manifest memakai namespace `apps`. Selama image-nya private, cluster butuh token GitHub (`read:packages`) untuk mengambilnya.
Gambar dan database disimpan di Cloudflare R2, jadi pod bisa pindah ke node mana pun: gambar ditulis langsung ke bucket,
SQLite disalin terus-menerus oleh [Litestream](https://litestream.io) dan dipulihkan saat pod mulai. Buat bucket private dan
R2 API token **Object Read & Write** khusus bucket itu. Database berisi key platform tanpa enkripsi, jadi jangan buka bucket-nya ke publik.

Script ini menyimpan kedua akses lewat SSH dari laptop (Node.js 24). Key lain diisi di dashboard.

```bash
npm ci && npm run setup:k3s -- <host ssh node>
kubectl apply -f k8s/thumbnail-service.yaml
kubectl -n apps rollout status deploy/thumbnail-service
```

- Dari n8n di cluster yang sama: `http://thumbnail-service.apps.svc.cluster.local:8787/api`.
- Daftarkan akun dashboard sebelum memasang Ingress: `kubectl -n apps port-forward svc/thumbnail-service 8787`, lalu buka `http://localhost:8787`.
  Reset akun: `kubectl -n apps exec deploy/thumbnail-service -- node src/reset-account.ts`. Menghapus isi bucket juga menghapus akunnya.
- Dashboard: `kubectl apply -f k8s/ingress.yaml` setelah mengganti host `thumbnail.example.com` dengan domain Anda, lalu tambahkan public hostname yang sama
  di Cloudflare Tunnel ke `http://traefik.kube-system.svc.cluster.local:80`. Tanpa Ingress: `kubectl -n apps port-forward svc/thumbnail-service 8787`.
- Pemasangan lama dengan secret `thumbnail-service` tetap berjalan; isinya dipakai sampai key diisi di dashboard.
- Memperbarui ke image terbaru: `kubectl -n apps rollout restart deploy/thumbnail-service`.
- Jangan menambah replika (SQLite). Menghapus isi bucket menghapus semua riwayat.
- Kalau node mati mendadak, perubahan pada detik-detik terakhir bisa hilang.
- **Pemasangan baru**: bucket masih kosong, jadi container `restore` sengaja gagal. Untuk pertama kali saja, tambahkan `-if-replica-exists` ke `args`-nya,
  daftarkan akun, lalu hapus lagi dan apply ulang.
- **Pindah dari PVC**: salin dulu isi `/data/images` ke `images/` di bucket, lalu
  `kubectl -n apps scale deploy/thumbnail-service --replicas=0`, apply ConfigMap dari `k8s/thumbnail-service.yaml`, jalankan `k8s/migrate-to-r2.yaml` sampai selesai,
  dan apply `k8s/thumbnail-service.yaml`. Hapus PVC lama setelah semuanya dicek.

## Brand

Brand adalah design system untuk kartu, diatur di dashboard (menu **Brands**) atau lewat API. Semua template mengikutinya.

**Add brand** dimulai dari URL: service membaca HTML dan CSS situsnya, lalu mengisi warna, font, sudut, nama, dan logo untuk dicek dan
diubah. Hasilnya perkiraan. Font yang tidak tersedia diganti dengan yang paling mirip, dan situs yang menolak akses otomatis harus diisi manual.
Demi keamanan hanya situs publik yang bisa dibaca, bukan alamat di jaringan lokal atau cluster.

| Field | Isi |
|---|---|
| `name`, `url` | Nama dan alamat yang tampil di kartu |
| `accent`, `dark`, `light` | Warna utama, latar gelap, latar terang (`#rrggbb`). Warna teks dihitung otomatis supaya terbaca |
| `heading_font`, `body_font` | `host-grotesk`, `inter`, `plus-jakarta-sans`, `space-grotesk`, `poppins`, `source-serif-4` |
| `radius` | Lengkung sudut, 0–40 |
| `logo`, `logo_dark` | Logo untuk latar terang dan gelap: PNG, JPEG, WebP, atau SVG dalam base64 |
| `mark` | Bila tidak ada logo untuk latar itu: `text` (nama saja) atau `code` (`<nama />`) |
| `illustration_style` | Gaya gambar untuk FLUX, dalam bahasa Inggris |
| `default_template` | Template bila request tidak menyebutnya |
| `is_default` | Dipakai bila request tidak menyebut brand |

Versi baru selalu memakai brand yang terkini; gambar versi lama tidak berubah.

## n8n

1. **HTTP Request** `POST /api/thumbnails`: `{"title": "...", "summary": "...", "category": "...", "brand": "frendi", "template": "split"}`
   Untuk memakai gambar sendiri, ubah body ke **Form-Data** dan isi `image` sebagai **n8n Binary File**.
2. **HTTP Request** dengan response format **File**: `GET http://<service>` + `{{ $json.data.versions.at(-1).images.jpeg }}`
3. Kirim untuk review. Bila ada komentar: `POST /api/thumbnails/{id}/versions` dengan `{"comment": "..."}`, lalu ulangi langkah 2.
4. Upload file itu dengan node apa pun: WordPress, S3/R2, Google Drive, dan lain-lain.

Pasang header `Authorization: Bearer <API_KEY>` di langkah 1–3 (credential **Header Auth**).

## Template

| ID | Nama di dashboard | Tampilan | Gambar |
|---|---|---|---|
| `split` | Split dark | Gelap, judul kiri, ilustrasi kanan (default) | ya |
| `cover` | Full cover | Ilustrasi memenuhi kartu | ya |
| `light` | Split light | Latar terang, ilustrasi dalam bingkai | ya |
| `spotlight` | Spotlight | Ilustrasi dan judul di tengah | ya |
| `banner` | Photo banner | Gambar memenuhi kartu, judul di bawah | ya |
| `panel` | Floating panel | Gambar memenuhi kartu, judul dalam panel terang | ya |
| `editorial` | Editorial | Gaya majalah: gambar tinggi di kiri | ya |
| `diagonal` | Diagonal | Panel miring warna brand | ya |
| `window` | App window | Jendela browser, cocok untuk screenshot | ya |
| `polaroid` | Polaroid | Cetakan foto miring | ya |
| `arch` | Arch | Gambar dalam lengkungan | ya |
| `strip` | Top strip | Gambar lebar di atas, judul di bawah | ya |
| `type` | Typography | Hanya teks, latar warna brand | tidak |
| `gradient` | Gradient | Hanya teks, di tengah gradasi warna | tidak |
| `grid` | Blueprint | Hanya teks, di atas garis kotak-kotak | tidak |
| `poster` | Poster | Hanya teks, judul sangat besar | tidak |
| `quote` | Quote | Hanya teks, tanda kutip besar | tidak |

Kolom Gambar: `ya` berarti template memakai ilustrasi AI atau gambar yang Anda kirim.

Tambah template: tambahkan satu objek ke `templates` di `src/templates.ts`. API, dashboard, dan preview mengikuti.
Ambil warna dan font dari `design`, supaya cocok untuk semua brand.

## API

Semua endpoint `/api/*` butuh header `Authorization: Bearer <API_KEY>`. Response: `{"data": ...}` atau `{"error": "..."}`.
`<API_KEY>` adalah key dari menu **Integrations** atau `API_KEY` dari env. Menu itu juga menyediakan dokumentasi lengkap (`GET /api/docs`, dari `src/docs.ts`) yang siap ditempel ke AI.

| Method | Path | Fungsi |
|---|---|---|
| GET | `/health` | Cek service (tanpa key) |
| GET | `/api/docs` | Dokumentasi API dalam Markdown |
| GET | `/api/templates` | Daftar template: nama, deskripsi, kegunaan, ukuran gambar, dan contoh. `?brand=ID` memakai warna brand itu; `?previews=true` menyertakan contoh sebagai data URL yang siap dipakai di `<img>` |
| GET | `/api/templates/{id}/preview` | Gambar contoh satu template (WebP), juga dengan `?brand=ID` |
| GET | `/api/fonts` | Daftar font |
| GET, POST | `/api/brands` | Daftar brand; buat brand: `{id, name, ...}` |
| POST | `/api/brands/extract` | `{url}`: baca warna, font, sudut, nama, dan logo sebuah situs. Tidak menyimpan apa pun |
| GET, PATCH, DELETE | `/api/brands/{id}` | Lihat, ubah sebagian, atau hapus brand |
| GET | `/api/thumbnails`, `/api/thumbnails/{id}` | Riwayat beserta semua versi |
| POST | `/api/thumbnails` | Buat baru: `{title, summary?, category?, tags?, template?, image?}`. Tambah `brand`: ID brand, atau objek seperti `{"name": "...", "accent": "#0f9d58"}` untuk sekali pakai |
| POST | `/api/thumbnails/{id}/versions` | Versi baru: `{comment?, headline?, template?, image?, generate?, from?}` (`from` default versi terakhir; `generate: true` menggambar ulang dengan AI) |
| GET | `/api/thumbnails/{id}/versions/{version}/image?format=webp` | File gambar: `webp` (default), `png`, atau `jpeg` |
| DELETE | `/api/thumbnails/{id}` | Hapus beserta versinya |

```bash
API=http://localhost:8787/api; AUTH="Authorization: Bearer $API_KEY"; JSON="Content-Type: application/json"
curl -X POST $API/thumbnails -H "$AUTH" -H "$JSON" -d '{"title":"Judul artikel","brand":"frendi","template":"split"}'
curl -X POST $API/thumbnails/1/versions -H "$AUTH" -H "$JSON" -d '{"comment":"objeknya warna oranye"}'
curl -X POST $API/thumbnails -H "$AUTH" -F title="Judul artikel" -F template=window -F image=@screenshot.png
curl "$API/thumbnails/1/versions/2/image?format=jpeg" -H "$AUTH" -o thumbnail.jpg
```

`image` adalah PNG, JPEG, atau WebP (maksimal 10 MB, minimal 300×300), dikirim sebagai file (`multipart/form-data`) atau base64 di JSON.
Gambar dipotong agar pas dengan template; `window` mempertahankan bagian atasnya. Versi berikutnya tetap memakai gambar itu, dan komentar hanya bisa mengubah judulnya.

Komentar memakai AI. Ganti `headline` saja tidak memakai AI, begitu juga ganti `template` selama latar gelap/terangnya sama.
Bila jatah harian Workers AI habis, API menjawab `429`; gambar sendiri dan template teks tetap bisa dipakai.

## Pengembangan

```bash
npm run dev      # restart otomatis
npm run check    # TypeScript
npm test         # memakai AI tiruan
```
