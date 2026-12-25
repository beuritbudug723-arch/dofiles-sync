# DOFILES Sync

Sinkronisasi metadata katalog dari API/feed resmi yang diizinkan ke Cloudflare Worker dan D1 melalui GitHub Actions.

## File

- `sync.js`: mengambil feed, memeriksa kelayakan data, lalu mengirimkannya ke Worker.
- `.github/workflows/sync.yml`: menjalankan proses manual atau terjadwal setiap 6 jam.
- `worker.js`: kode lengkap Worker katalog dengan endpoint penerima `POST /sync`.

## Status

Workflow masih **DRY RUN**. Artinya data baru hanya divalidasi dan belum dikirim ke D1 sampai Worker dipasang dan konfigurasi rahasia selesai.

## 1. Pasang Worker

1. Buka Cloudflare Dashboard → Workers & Pages.
2. Pilih Worker katalog yang memakai domain `plain-butterfly-d717.facebookmp4.workers.dev`.
3. Buka **Edit code**.
4. Ganti seluruh kode Worker dengan isi file [worker.js](./worker.js), lalu Deploy.
5. Pastikan binding D1 yang sudah digunakan tetap bernama `DB` dan mengarah ke database katalog yang sama.

Kode baru mempertahankan endpoint GET `/`, `/catalog`, `/categories`, dan `/video`. Endpoint baru `POST /sync` dilindungi token rahasia.

## 2. Atur secret di Cloudflare

Di pengaturan Worker, buka **Settings → Variables and Secrets** lalu tambahkan secret:

- Nama: `SYNC_SECRET`
- Nilai: buat token acak panjang yang hanya digunakan untuk sinkronisasi.

Jangan masukkan token ke kode atau repository. Simpan nilai yang sama untuk langkah GitHub berikutnya.

## 3. Atur GitHub Actions Secrets

Buka repository → **Settings → Secrets and variables → Actions → New repository secret**. Tambahkan:

- `SOURCE_API_URL`: URL HTTPS API/feed metadata yang memang diizinkan untuk digunakan.
- `SOURCE_API_TOKEN`: token API sumber jika diperlukan (opsional untuk feed publik).
- `WORKER_INGEST_URL`: `https://plain-butterfly-d717.facebookmp4.workers.dev/sync`
- `WORKER_SYNC_TOKEN`: isi sama persis dengan secret `SYNC_SECRET` di Cloudflare.

## 4. Format data dari API sumber

API sumber mengembalikan JSON seperti:

```json
{
  "videos": [
    {
      "id": "video-id",
      "title": "Judul video",
      "thumbnail": "https://example.com/thumb.jpg",
      "embed_url": "https://example.com/embed/video-id",
      "duration": "702",
      "category": "Kategori",
      "tags": "tag1,tag2",
      "embedding_allowed": true,
      "publication_allowed": true
    }
  ]
}
```

Record hanya diproses jika `embedding_allowed` dan `publication_allowed` bernilai true/1. ID, judul, dan URL embed HTTPS juga wajib valid. Thumbnail HTTPS boleh kosong.

Gunakan hanya API/feed yang sumbernya mengizinkan pengambilan dan publikasi metadata tersebut. Proyek ini tidak melakukan scraping atau melewati pembatasan akses.

## 5. Aktifkan pengiriman

Setelah Worker baru berhasil di-Deploy, secret Cloudflare dan GitHub terpasang, serta `SOURCE_API_URL` mengarah ke feed yang benar:

1. Buka `.github/workflows/sync.yml`.
2. Ubah `SYNC_DRY_RUN: "true"` menjadi `SYNC_DRY_RUN: "false"`.
3. Commit perubahan.
4. Buka tab **Actions → DOFILES Sync → Run workflow** untuk uji pertama.

Jangan aktifkan pengiriman sebelum feed sumber benar-benar dikonfigurasi.

## Perlindungan data

- Sinkronisasi menggunakan upsert berdasarkan `id`; record lama yang tidak ada di feed tidak dihapus.
- Hanya data yang lolos pemeriksaan izin publikasi dan embedding yang dapat ditulis.
- Endpoint sinkronisasi memerlukan `Authorization: Bearer <token>`.
- Maksimal 500 record per permintaan dan ditulis ke D1 dalam batch.
- Endpoint katalog tetap menyaring `embedding_allowed = 1` dan `publication_allowed = 1`.
