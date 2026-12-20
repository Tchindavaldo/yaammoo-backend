// Vidéo envoyée par un super-administrateur sur WhatsApp : téléchargée depuis le module,
// rangée dans le storage Supabase (dossier installVideos), adresse ajoutée au journal
// (« [video https://…] »), puis l'agent admin lui répond et l'enregistre avec save_install_video
// (table wa_install_videos). Utilisé par admin/adminAgent.service.js et admin/adminTools.js.
// Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const wa = require('../whatsappModule.client');
const { uploadFileToSupabase } = require('../../storage/uploadFile.service');

const FOLDER = 'installVideos';
const VIDEO_RE = /\[(?:video|document) (https?:\/\/[^\s\]]+)\]/g;

/** Média reçu qui est une vidéo (vidéo WhatsApp, ou fichier vidéo envoyé en document). */
exports.isVideo = event => event.type === 'video' || (event.type === 'document' && /^video\//.test(String(event.media?.mimeType || '')));

/** Adresses de vidéos rangées, contenues dans le journal. */
exports.videosIn = body => [...String(body || '').matchAll(VIDEO_RE)].map(m => m[1]);

/** Adresse publique d'un fichier du dossier installVideos (garde-fou de save_install_video). */
exports.isStoredUrl = url => String(url || '').startsWith(`${process.env.SUPABASE_URL}/storage/v1/object/public/`) && String(url).includes(`/${FOLDER}/`);

/** Télécharge la vidéo, la range dans le storage et complète la ligne du journal. Renvoie l'url ou null. */
exports.storeVideo = async event => {
  const dl = await wa.downloadMedia(event.media?.id);
  const mime = String(dl.mimeType || '').split(';')[0];
  if (!dl.ok || !/^video\//.test(mime)) {
    console.warn(`⚠️ [WHATSAPP] vidéo ${event.messageId} de ${event.from} : téléchargement impossible ou fichier non vidéo`);
    return null;
  }
  try {
    const url = await uploadFileToSupabase({ buffer: dl.buffer, mimetype: mime, originalname: `wa_${event.messageId}.mp4` }, FOLDER);
    const row = await repos.waConversations.getByMessageId(event.messageId);
    if (row) await repos.waConversations.setBodyByMessageId(event.messageId, row.body.replace(`[${event.type}]`, `[${event.type} ${url}]`));
    return url;
  } catch (e) {
    console.error(`❌ [WHATSAPP] vidéo ${event.messageId} de ${event.from} : ${e.message}`);
    return null;
  }
};
