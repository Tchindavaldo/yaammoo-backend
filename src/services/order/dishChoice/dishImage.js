// ============================================================================
// dishChoice/dishImage — Une seule image avec les photos des plats proposés, côte à côte
// ============================================================================
// Une notification iPhone ou Android ne montre qu'UNE image : les photos sont donc assemblées
// ici (1200 × 600), puis gardées dans le stockage. La machine de prod n'a que 256 Mo : une
// photo à la fois, cache désactivé, un seul fil. En cas d'échec : photo du premier plat.
// Utilisé par dishNotify.
// ============================================================================
const axios = require('axios');
const { uploadImageToSupabase } = require('../../images/uploadImage.service');

const WIDTH = 1200;
const HEIGHT = 600;
const GAP = 12;
const MAX_BYTES = 6 * 1024 * 1024;

let queue = Promise.resolve();

async function compose(urls) {
  const sharp = require('sharp');
  sharp.cache(false);
  sharp.concurrency(1);
  const tile = Math.floor((WIDTH - GAP * (urls.length - 1)) / urls.length);
  const parts = [];
  for (const [i, url] of urls.entries()) {
    const { data } = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000, maxContentLength: MAX_BYTES });
    const input = await sharp(Buffer.from(data), { limitInputPixels: 40e6 }).rotate().resize(tile, HEIGHT, { fit: 'cover' }).flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
    parts.push({ input, left: i * (tile + GAP), top: 0 });
  }
  return sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: '#ffffff' } }).composite(parts).jpeg({ quality: 82 }).toBuffer();
}

/** URL publique de l'image assemblée ; la première photo si l'assemblage échoue ; null sans photo. */
exports.dishesImage = async (choiceId, urls) => {
  const list = (urls || []).filter(u => /^https:\/\//.test(String(u || ''))).slice(0, 3);
  if (list.length < 2) return list[0] || null;
  // Une image à la fois, même si deux commandes tombent ensemble.
  const job = queue.then(() => compose(list));
  queue = job.catch(() => {});
  try {
    const buffer = await job;
    const saved = await uploadImageToSupabase({ originalname: `choix-${choiceId}.jpg`, mimetype: 'image/jpeg', buffer });
    return (typeof saved === 'string' ? saved : saved?.url || saved?.publicUrl) || list[0];
  } catch (e) {
    console.error(`❌ [dishChoice] image de ${choiceId} : ${e.message}`);
    return list[0];
  }
};
