# IT Asset Maintenance V2.1.5 Report Fix

Situs statis untuk Cloudflare Pages. Folder `public/` berisi frontend web.

## Konfigurasi

Isi `url` dan `key` di `public/workspace-config.js` dengan Project URL dan Publishable Key dari proyek Supabase yang dipakai EXE. Aplikasi juga menyediakan Pengaturan koneksi jika keduanya kosong. File konfigurasi web dapat dibaca pengunjung. Simpan secret key dan service-role key di Supabase.

## Deploy dari GitHub

1. Ekstrak paket lalu commit folder `public/` dan README ke repo GitHub.
2. Di Cloudflare Dashboard buka Workers & Pages, buat proyek Pages, dan hubungkan repo GitHub.
3. Pilih branch `main`, preset None, kosongkan Build command dan Root directory, lalu isi Build output directory dengan `public`.
4. Jalankan deploy, buka alamat `pages.dev`, dan login dengan akun Supabase yang sama seperti di EXE.
5. Untuk QR dari EXE, isi `publicUrl` di workspace-config.js milik EXE dengan URL website Cloudflare yang sudah aktif. Cetak ulang label jika URL di QR lama berbeda.

Data workspace di Supabase dapat diakses dari kedua aplikasi sesuai hak akun. Sesi dan penyimpanan lokal browser terpisah dari EXE.
