/**
 * handler.js — fitur "img2mesh" untuk bot WA (Baileys-style).
 * User kirim foto (caption ".mesh" atau reply ke foto dengan ".mesh"), bot:
 *   1. Download media foto
 *   2. Proses lewat imageToMesh() (port Node.js dari algoritma browser)
 *   3. Kirim balik file .obj + .mtl ke chat
 *
 * Sesuaikan import downloadMediaMessage/sock.sendMessage dengan versi Baileys-mu.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { downloadMediaMessage } = require('@whiskeysockets/baileys'); // sesuaikan kalau beda lib
const { imageToMesh } = require('./imageToMesh');

const COMMAND = '.mesh';

/**
 * Panggil ini dari message handler utama bot kamu, contoh:
 *   sock.ev.on('messages.upsert', async ({ messages }) => {
 *     const msg = messages[0];
 *     await handleMeshCommand(sock, msg);
 *   });
 */
async function handleMeshCommand(sock, msg) {
  const chatId = msg.key.remoteJid;
  const body =
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    msg.message?.imageMessage?.caption ||
    '';

  if (!body.toLowerCase().trim().startsWith(COMMAND)) return;

  // Ambil pesan yang mengandung gambar: bisa dari pesan ini sendiri (caption)
  // atau dari pesan yang di-reply (quoted message)
  const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  const imageMsg = msg.message?.imageMessage
    ? msg
    : quoted?.imageMessage
      ? { message: quoted, key: msg.key } // bungkus supaya downloadMediaMessage bisa pakai
      : null;

  if (!imageMsg) {
    return sock.sendMessage(chatId, {
      text: `❌ Kirim/reply foto dengan caption *${COMMAND}*.\n\nOpsi tambahan:\n${COMMAND} tipis   → mesh lebih tipis\n${COMMAND} halus  → mesh lebih halus (lebih banyak segmen)`
    });
  }

  // Parsing opsi sederhana dari teks command
  const wantsTipis = /tipis/i.test(body);
  const wantsHalus = /halus/i.test(body);

  const opts = {
    removeBg: true,
    tolerance: 30,
    budget: 12000,
    size: 10,
    depth: wantsTipis ? 0.35 : 0.6,
    smoothness: wantsHalus ? 1.0 : 0.85,
    bevelSegments: wantsHalus ? 16 : 12
  };

  let processingNotice;
  try {
    processingNotice = await sock.sendMessage(chatId, { text: '⏳ Memproses foto jadi mesh 3D...' });

    const buffer = await downloadMediaMessage(imageMsg, 'buffer', {});
    const result = await imageToMesh(buffer, opts);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-'));
    const objPath = path.join(tmpDir, 'model.obj');
    const mtlPath = path.join(tmpDir, 'model.mtl');
    fs.writeFileSync(objPath, result.obj);
    fs.writeFileSync(mtlPath, result.mtl);

    await sock.sendMessage(chatId, {
      document: fs.readFileSync(objPath),
      fileName: 'model.obj',
      mimetype: 'text/plain',
      caption:
        `✅ Mesh selesai!\n` +
        `• Grid: ${result.stats.gridWidth}x${result.stats.gridHeight}\n` +
        `• Vertices: ${result.stats.vertexCount}\n` +
        `• Triangles: ${result.stats.triangleCount}\n` +
        `• Mode: ${wantsTipis ? 'tipis' : 'normal'} / ${wantsHalus ? 'extra halus' : 'halus'}\n\n` +
        `File .mtl menyusul (satu paket material, taruh di folder yang sama saat import).`
    });

    await sock.sendMessage(chatId, {
      document: fs.readFileSync(mtlPath),
      fileName: 'model.mtl',
      mimetype: 'text/plain'
    });

    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (err) {
    console.error('[mesh] error:', err);
    await sock.sendMessage(chatId, {
      text: `❌ Gagal membuat mesh: ${err.message || 'terjadi kesalahan tak dikenal'}`
    });
  }
}

module.exports = { handleMeshCommand, COMMAND };
