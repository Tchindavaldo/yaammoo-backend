// Vidéo envoyée par un super-administrateur sur WhatsApp : téléchargée depuis le module,
// rangée dans le storage Supabase (dossier installVideos), adresse ajoutée au journal
// (« [video https://…] »), puis l'agent admin lui répond et l'enregistre avec save_install_video
// (table wa_install_videos). Utilisé par admin/adminAgent.service.js et admin/adminTools.js.
// Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const wa = require('../whatsappModule.client');
const { uploadFileToSupabase } = require('../../storage/uploadFile.service');

const FOLDER = 'installVideos';
const DOWNLOAD_TIMEOUT_MS = 60000; // une vidéo est bien plus lourde qu'une photo
const VIDEO_RE = /\[(?:video|document) (https?:\/\/[^\s\]]+)\]/g;

/** Média reçu qui est une vidéo (vidéo WhatsApp, ou fichier vidéo envoyé en document). */
exports.isVideo = event => event.type === 'video' || (event.type === 'document' && /^video\//.test(String(event.media?.mimeType || '')));

/** Adresses de vidéos rangées, contenues dans le journal. */
exports.videosIn = body => [...String(body || '').matchAll(VIDEO_RE)].map(m => m[1]);

/** Adresse publique d'un fichier du dossier installVideos (garde-fou de save_install_video). */
exports.isStoredUrl = url => String(url || '').startsWith(`${process.env.SUPABASE_URL}/storage/v1/object/public/`) && String(url).includes(`/${FOLDER}/`);

// Travaux en cours par numéro, l'un après l'autre (mémoire de la machine) : CHAQUE vidéo reçue
// est rangée, même quand plusieurs arrivent d'affilée (la file de l'agent, elle, ne répond
// qu'au dernier message). Vécu le 22/12/2026 : 2 vidéos rangées sur 5 envoyées.
const chains = new Map();
const inChain = (phone, job) => {
  const next = (chains.get(phone) || Promise.resolve()).then(job).catch(e => {
    console.error(`❌ [WHATSAPP] vidéo de ${phone} : ${e.message}`);
    return null;
  });
  chains.set(phone, next);
  next.finally(() => {
    if (chains.get(phone) === next) chains.delete(phone);
  });
  return next;
};

/** Range la vidéo à son tour, sans dépendre de la réponse de l'agent. Promesse : url ou null. */
exports.queueVideo = event => inChain(event.from, () => storeVideo(event));

/** Attend les vidéos de ce numéro encore en cours de rangement. */
exports.waitVideos = phone => chains.get(phone) || Promise.resolve();

/**
 * Message qui cite une vidéo encore en cours de rangement : le journal a copié « [video] » sans
 * adresse. L'adresse y est ajoutée une fois la vidéo rangée, pour que l'agent sache laquelle.
 */
exports.completeQuote = event => {
  const quotedId = event.replyTo?.messageId;
  if (!quotedId || !chains.has(event.from)) return;
  inChain(event.from, async () => {
    const [quoted, row] = await Promise.all([repos.waConversations.getByMessageId(quotedId), repos.waConversations.getByMessageId(event.messageId)]);
    const [url] = exports.videosIn(quoted?.body);
    if (url && row) await repos.waConversations.setBodyByMessageId(event.messageId, row.body.replace(/^\(en réponse à : \[(video|document)\]/, `(en réponse à : [$1 ${url}]`));
  });
};

/** Télécharge la vidéo, la range dans le storage et complète la ligne du journal. Renvoie l'url ou null. */
const storeVideo = async event => {
  const dl = await wa.downloadMedia(event.media?.id, DOWNLOAD_TIMEOUT_MS);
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
