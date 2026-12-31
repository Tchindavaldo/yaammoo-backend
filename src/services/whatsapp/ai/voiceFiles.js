// Copie des notes vocales reçues sur WhatsApp (migration 126) : WhatsApp efface un fichier reçu
// après 7 jours. Gardées `ai_conversation_retention_days` jours (settings_app), comme la
// conversation, puis ligne ET fichier effacés (utils/whatsappAiPurgeJob).
// Appelé par voiceNotes (réception) et outreach/outreachForward (renvoi à l'administrateur).
// Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { uploadFileToSupabase } = require('../../storage/uploadFile.service');
const { deleteImageFromSupabase } = require('../../images/uploadImage.service');

const FOLDER = 'whatsappVoices';
const EXT = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr' };

/** Garde une note déjà téléchargée. Ne lève jamais. */
exports.keep = async (event, buffer, mimeType) => {
  try {
    if (await repos.waVoiceFiles.get(event.messageId)) return;
    const row = await repos.waConversations.getByMessageId(event.messageId);
    const mime = String(mimeType).split(';')[0].trim();
    const url = await uploadFileToSupabase({ buffer, mimetype: mime, originalname: `wa_voice.${EXT[mime] || 'ogg'}` }, FOLDER);
    const added = await repos.waVoiceFiles.add({ messageId: event.messageId, phone: event.from, url, mimeType: mime, createdAt: row?.createdAt }).catch(async e => {
      await deleteImageFromSupabase(url).catch(() => {});
      throw e;
    });
    // Copiée au même moment par un autre appel : un seul fichier reste.
    if (!added) await deleteImageFromSupabase(url);
  } catch (e) {
    console.error(`❌ [AI] note vocale ${event.messageId} de ${event.from} non gardée : ${e.message}`);
  }
};

/** Contenu d'une note gardée, null si illisible. */
exports.read = async file => {
  try {
    const res = await fetch(file.url, { signal: AbortSignal.timeout(30000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
};

/** Efface les notes reçues avant `beforeIso`. Fichier non effacé : la ligne reste, réessayée au passage suivant. */
exports.purgeBefore = async beforeIso => {
  let removed = 0;
  for (const f of await repos.waVoiceFiles.listBefore(beforeIso)) {
    try {
      await deleteImageFromSupabase(f.url);
      await repos.waVoiceFiles.remove(f.messageId);
      removed++;
    } catch (e) {
      console.warn(`⚠️ [whatsappAiPurge] note vocale ${f.messageId} : ${e.message}`);
    }
  }
  return removed;
};
