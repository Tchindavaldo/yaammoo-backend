// Transfert d'un gros fichier par le disque, sans le charger en mémoire (machine de 256 Mo).
// http / https natifs et non fetch : mesuré sur 90 Mo, +38 Mo de mémoire au lieu de +130.
// Utilisé par whatsapp/whatsappModule.client (downloadToDisk) et storage/uploadFile.service.
const { createReadStream, createWriteStream } = require('fs');
const { rm, stat } = require('fs/promises');
const { tmpdir } = require('os');
const { join } = require('path');
const { randomUUID } = require('crypto');
const { pipeline } = require('stream/promises');

const clientOf = url => (url.startsWith('https:') ? require('https') : require('http'));

/** Efface un fichier temporaire. Ne lève jamais. */
exports.removeTemp = path => rm(path, { force: true }).catch(() => {});

/** Télécharge `url` dans un fichier temporaire : { path, mimeType }. Lève si le statut n'est pas 200. */
exports.download = async (url, headers, timeoutMs) => {
  const path = join(tmpdir(), `yam_${randomUUID()}`);
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await new Promise((resolve, reject) => clientOf(url).get(url, { headers, signal }, resolve).on('error', reject));
    if (res.statusCode !== 200) {
      res.resume();
      throw new Error(`HTTP ${res.statusCode}`);
    }
    await pipeline(res, createWriteStream(path), { signal });
    return { path, mimeType: res.headers['content-type'] || 'application/octet-stream' };
  } catch (e) {
    await exports.removeTemp(path);
    throw e;
  }
};

/** Envoie le fichier `path` en POST. Lève si le statut n'est pas 2xx. */
exports.upload = async (url, headers, path, timeoutMs) => {
  const { size } = await stat(path);
  await new Promise((resolve, reject) => {
    const req = clientOf(url).request(url, { method: 'POST', headers: { ...headers, 'Content-Length': size }, signal: AbortSignal.timeout(timeoutMs) }, res => {
      let text = '';
      res.on('data', d => (text = (text + d).slice(0, 300)));
      res.on('error', reject);
      res.on('end', () => (res.statusCode >= 200 && res.statusCode < 300 ? resolve() : reject(new Error(`HTTP ${res.statusCode} ${text}`))));
    });
    req.on('error', reject);
    pipeline(createReadStream(path), req).catch(reject);
  });
};
