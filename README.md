# DOFILES Sync

Automasi sinkronisasi metadata katalog ke Cloudflare Worker/D1 melalui GitHub Actions.

## Status saat ini

- Workflow terjadwal setiap 6 jam dan bisa dijalankan manual.
- `sync.js` membaca JSON dari API/feed yang memang boleh digunakan.
- Hanya record dengan `embedding_allowed=true` dan `publication_allowed=true` yang lolos.
- Mode saat ini **DRY RUN**: data divalidasi, tetapi belum dikirim atau ditulis ke D1.
- Data D1 lama tidak dihapus oleh script ini.

## Format feed sumber

API sumber harus mengembalikan JSON seperti:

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

Gunakan hanya API/feed yang sumbernya mengizinkan pengambilan dan publikasi metadata tersebut. Script tidak melakukan scraping atau melewati pembatasan akses.

## GitHub Actions Secrets

Tambahkan di **Settings → Secrets and variables → Actions → New repository secret**:

- `SOURCE_API_URL`: URL HTTPS API/feed sumber.
- `SOURCE_API_TOKEN`: token sumber jika diwajibkan (opsional jika feed publik).
- `WORKER_INGEST_URL`: URL HTTPS endpoint penerima pada Cloudflare Worker.
- `WORKER_SYNC_TOKEN`: token rahasia untuk autentikasi dari GitHub Actions ke Worker.

Jangan menaruh token di file repository.

## Yang masih diperlukan sebelum sinkronisasi aktif

Worker harus memiliki endpoint ingestion yang:
1. Memeriksa header `Authorization: Bearer <WORKER_SYNC_TOKEN>` dengan secret Worker.
2. Menolak record tanpa izin embedding dan publikasi.
3. Memvalidasi field dan URL.
4. Melakukan upsert berdasarkan `id` ke D1, tanpa menghapus record lain.
5. Mengembalikan ringkasan jumlah record yang ditambahkan/diperbarui/ditolak.

Setelah endpoint Worker siap dan secrets terisi, ubah `SYNC_DRY_RUN` dari `true` menjadi `false` pada workflow. Jangan ubah sebelum endpoint dan autentikasinya benar-benar siap.

## Menjalankan

Buka tab **Actions → DOFILES Sync → Run workflow**. Saat ini hasilnya hanya validasi dry-run.
