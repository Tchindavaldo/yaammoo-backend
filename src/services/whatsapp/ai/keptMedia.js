// Copie des notes vocales et vidéos reçues sur WhatsApp (migrations 126, 127, table
// wa_voice_files, type dans mime_type) : WhatsApp efface un fichier reçu
// après 7 jours. Gardées `ai_conversation_retention_days` jours (settings_app), comme la
// conversation, puis ligne ET fichier effacés (utils/whatsappAiPurgeJob).
// Appelé par voiceNotes (réception) et outreach/outreachForward (renvoi à l'administrateur).
// Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const wa = require('../whatsappModule.client');
const { uploadFileToSupabase } = require('../../storage/uploadFile.service');
const { deleteImageFromSupabase } = require('../../images/uploadImage.service');

const FOLDERS = { audio: 'whatsappVoices', video: 'whatsappVideos' };
const DOWNLOAD_MS = 60000;
const KEEP_DELAY_MS = 60000;
const EXT = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr', 'video/mp4': 'mp4', 'video/3gpp': '3gp' };

/** Type WhatsApp d'un fichier gardé : 'video' ou 'audio'. */
exports.typeOf = file => (String(file.mimeType).startsWith('video/') ? 'video' : 'audio');

/** Garde une note vocale ou une vidéo déjà téléchargée. Ne lève jamais. */
exports.keep = async (event, buffer, mimeType) => {
  try {
    if (await repos.waVoiceFiles.get(event.messageId)) return;
    const row = await repos.waConversations.getByMessageId(event.messageId);
    const mime = String(mimeType).split(';')[0].trim();
    const type = exports.typeOf({ mimeType: mime });
    const url = await uploadFileToSupabase({ buffer, mimetype: mime, originalname: `wa_${type}.${EXT[mime] || (type === 'video' ? 'mp4' : 'ogg')}` }, FOLDERS[type]);
    const added = await repos.waVoiceFiles.add({ messageId: event.messageId, phone: event.from, url, mimeType: mime, createdAt: row?.createdAt }).catch(async e => {
      await deleteImageFromSupabase(url).catch(() => {});
      throw e;
    });
    // Copiée au même moment par un autre appel : un seul fichier reste.
    if (!added) await deleteImageFromSupabase(url);
  } catch (e) {
    console.error(`❌ [AI] ${event.type} ${event.messageId} de ${event.from} non gardé : ${e.message}`);
  }
};

/**
 * Vidéo reçue d'un numéro connu : gardée après un délai, sauf si elle l'est déjà (transmise à
 * l'administrateur entre-temps, donc déjà téléchargée). Ne lève jamais.
 */
exports.keepLater = event => {
  const timer = setTimeout(async () => {
    try {
      if (await repos.waVoiceFiles.get(event.messageId)) return;
      const { channel } = await require('../merchantChannel').outreachOf(event.from);
      const dl = await wa.downloadMedia(event.media.id, DOWNLOAD_MS, channel);
      if (dl.ok) await exports.keep(event, dl.buffer, dl.mimeType);
      else console.warn(`⚠️ [AI] vidéo ${event.messageId} de ${event.from} : téléchargement impossible`);
    } catch (e) {
      console.error(`❌ [AI] vidéo ${event.messageId} de ${event.from} non gardée : ${e.message}`);
    }
  }, KEEP_DELAY_MS);
  timer.unref?.();
};

/** Contenu d'un fichier gardé, null si illisible. */
exports.read = async file => {
  try {
    const res = await fetch(file.url, { signal: AbortSignal.timeout(30000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
};

/** Efface les fichiers reçus avant `beforeIso`. Fichier non effacé : la ligne reste, réessayée au passage suivant. */
exports.purgeBefore = async beforeIso => {
  let removed = 0;
  for (const f of await repos.waVoiceFiles.listBefore(beforeIso)) {
    try {
      await deleteImageFromSupabase(f.url);
      await repos.waVoiceFiles.remove(f.messageId);
      removed++;
    } catch (e) {
      console.warn(`⚠️ [whatsappAiPurge] fichier ${f.messageId} : ${e.message}`);
    }
  }
  return removed;
};
