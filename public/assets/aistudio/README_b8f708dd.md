# Fitur Image-to-Mesh untuk Bot WA

Port Node.js murni dari algoritma "Image to Mesh" (asalnya browser-only, Canvas+Three.js).
Sekarang bisa jalan di server bot WA: user kirim foto -> bot balas file mesh (.obj + .mtl).

## Instalasi

```bash
npm install sharp @whiskeysockets/baileys
```

Copy `imageToMesh.js` dan `handler.js` ke folder bot kamu, lalu di file utama bot:

```js
const { handleMeshCommand } = require('./handler');

sock.ev.on('messages.upsert', async ({ messages }) => {
  const msg = messages[0];
  if (!msg.message) return;
  await handleMeshCommand(sock, msg);
});
```

## Cara pakai di WA

- Kirim foto dengan caption `.mesh`
- Atau reply foto yang sudah ada dengan `.mesh`
- Tambahan opsi:
  - `.mesh tipis` → mesh lebih tipis (depth lebih kecil)
  - `.mesh halus` → mesh lebih halus (lebih banyak segmen bevel + smoothing maksimal)
  - `.mesh tipis halus` → gabungan keduanya

## Alur proses (imageToMesh.js)

1. Decode & resize gambar (resolusi kerja disesuaikan `budget`)
2. Hapus background otomatis (ambil warna 4 sudut sebagai acuan, toleransi warna)
3. Crop ke bounding box siluet, buat mask biner dari alpha channel
4. Trace contour (edge-following di grid pixel) -> outer shape + holes
5. Simplify (Douglas-Peucker) + smoothing Chaikin (corner-cutting) -> ini sumber hasil "halus"
6. Triangulasi (ear-clipping, termasuk shape berlubang)
7. Extrude manual + bevel pinggiran (ketebalan diatur `depth` -> kecilkan untuk hasil "tipis")
8. Subdivisi adaptif permukaan depan/belakang supaya tidak kasar
9. Export ke OBJ + MTL

## Tuning "halus + tipis"

Di `handler.js`, parameter yang dikirim ke `imageToMesh()`:
- `depth: 0.35–0.6` → makin kecil makin tipis
- `smoothness: 0.85–1.0` → makin besar makin halus
- `bevelSegments: 12–16` → makin besar makin halus tapi makin berat (lebih banyak triangle)

## Catatan performa

- Budget 6000 = resolusi kerja 320px (cepat, cocok default bot WA)
- Budget 12000 = 448px (seimbang)
- Budget 20000+ = 640px (detail tinggi, lebih lambat & file lebih besar)
- Test lokal: gambar 300x300 -> ~56ms, ~5000 triangle untuk bentuk sederhana
