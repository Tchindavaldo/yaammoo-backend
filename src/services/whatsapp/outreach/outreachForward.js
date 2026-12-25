// Transmet à l'administrateur les fichiers ORIGINAUX d'un restaurant démarché : photo, note
// vocale, vidéo, document, autocollant, position. Le compte rendu (outreach.report) suit avec le
// texte et les réponses proposées. Enregistré par outreachAgent.registerOutreachStop.
// Doc : architecture/whatsapp-outreach.md.
const wa = require('../whatsappModule.client');
const { send, sendText, outreachOf } = require('../merchantChannel');
const { isAdminPhone, windowOpen } = require('../admin/adminAlerts.service');

const DOWNLOAD_MS = 60000; // vidéo ou document lourd
const WHAT = { image: 'une photo', audio: 'une note vocale', voice: 'une note vocale', video: 'une vidéo', document: 'un document', sticker: 'un autocollant' };
// WhatsApp n'accepte pas de légende sur ces types : un texte dit d'abord de qui vient le fichier.
const NO_CAPTION = ['audio', 'sticker'];

/**
 * Un fichier reçu d'un restaurant, renvoyé tel quel à l'administrateur qui a lancé son
 * démarchage. Fenêtre de 24 h fermée : WhatsApp refuse tout fichier, seule l'alerte du compte
 * rendu part. Ne lève jamais. Renvoie true si le fichier est parti.
 */
exports.forward = async (event, contact) => {
  try {
    const to = contact.sentBy;
    if (!to || !(await isAdminPhone(to)) || !(await windowOpen(to))) return false;
    const reference = `outreachfwd_${event.messageId}`;
    if (event.type === 'location' && event.location) {
      await sendText(to, `${contact.name} a envoyé sa position :`);
      const { latitude, longitude, name, address } = event.location;
      return (await send({ to, type: 'location', reference, location: { latitude, longitude, name, address } }, 'Position transmise')).ok;
    }
    if (!WHAT[event.type] || !event.media?.id) return false;

    const { channel } = await outreachOf(event.from);
    const failed = why => {
      console.error(`❌ [DEMARCHAGE] ${event.type} ${event.messageId} de ${event.from} non transmis : ${why}`);
      return sendText(to, `${contact.name} a envoyé ${WHAT[event.type]}, mais je n'ai pas pu vous transmettre le fichier.`).then(() => false);
    };
    const dl = await wa.downloadMedia(event.media.id, DOWNLOAD_MS, channel);
    if (!dl.ok) return failed('téléchargement impossible');
    // L'administrateur est sur le numéro principal, même si le démarchage part d'un autre.
    const mime = String(dl.mimeType).split(';')[0].trim();
    const up = await wa.uploadMedia(dl.buffer, mime, event.media.filename || `${event.type}_${event.messageId}`);
    if (!up.ok || !up.mediaId) return failed(up.message || 'dépôt refusé');

    const type = event.type === 'voice' ? 'audio' : event.type;
    const media = { id: up.mediaId };
    if (NO_CAPTION.includes(type)) await sendText(to, `${contact.name} a envoyé ${WHAT[type]} :`);
    else media.caption = `${contact.name}${event.media.caption ? ` : ${event.media.caption}` : ''}`.slice(0, 1024);
    if (type === 'document' && event.media.filename) media.filename = event.media.filename;
    const r = await send({ to, type, reference, [type]: media }, 'Fichier transmis');
    return r.ok || failed(r.data?.message || `HTTP ${r.status}`);
  } catch (e) {
    console.error(`❌ [DEMARCHAGE] ${event.type} ${event.messageId} de ${event.from} non transmis : ${e.message}`);
    return false;
  }
};
