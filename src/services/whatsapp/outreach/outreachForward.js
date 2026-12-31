// Transmet à l'administrateur les fichiers ORIGINAUX d'un restaurant démarché : photo, note
// vocale, vidéo, document, autocollant, position. Le compte rendu (outreach.report) suit avec le
// texte et les réponses proposées. Enregistré par outreachAgent.registerOutreachStop.
// Doc : architecture/whatsapp-outreach.md.
const wa = require('../whatsappModule.client');
const { send, sendText, outreachOf } = require('../merchantChannel');
const { isAdminPhone, windowOpen } = require('../admin/adminAlerts.service');
const { isReadable, storeImage, imagesIn } = require('../ai/merchantImages');
const { pdfsIn, withoutPdfText } = require('../ai/receivedPdf');
const repos = require('../../../repositories');

const DOWNLOAD_MS = 60000; // vidéo ou document lourd
const WHAT = { image: 'une photo', audio: 'une note vocale', voice: 'une note vocale', video: 'une vidéo', document: 'un document', sticker: 'un autocollant' };
// WhatsApp n'accepte pas de légende sur ces types : un texte dit d'abord de qui vient le fichier.
const NO_CAPTION = ['audio', 'sticker'];

const RESEND_DAYS = 7; // Meta n'efface pas un fichier reçu avant ce délai
const RESEND_MAX = 10;

/**
 * Un fichier reçu d'un restaurant, renvoyé tel quel à l'administrateur qui a lancé son
 * démarchage (`contact.sentBy`). Fenêtre de 24 h fermée : WhatsApp refuse tout fichier, seule l'alerte du compte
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

/** Photos et PDF reçus avant `beforeIso`, effacés chez WhatsApp mais gardés chez nous (adresse au journal, 30 jours). */
const keptBefore = async (phone, beforeIso, wanted) => {
  const sinceIso = new Date(Date.now() - 90 * 864e5).toISOString();
  const rows = (await repos.waConversations.listByPhone(phone, { sinceIso, limit: 200 })).filter(m => m.direction === 'in' && new Date(m.createdAt) < new Date(beforeIso));
  const files = rows.flatMap(m => [
    ...imagesIn(m.body).map(link => ({ type: 'image', link })),
    ...pdfsIn(m.body).map(link => ({ type: 'document', link, filename: withoutPdfText(m.body).split('] ').pop().slice(0, 200) || 'document.pdf' })),
  ]);
  return files.filter(f => !wanted || f.type === wanted);
};

/**
 * Renvoie à l'administrateur `to` les fichiers déjà reçus d'un restaurant démarché (outil
 * outreach_files) : ceux des 7 derniers jours depuis l'historique du module, les photos et PDF
 * plus anciens depuis notre copie. Un vocal ou une vidéo de plus de 7 jours est perdu.
 * Renvoie { envoyes, echecs, plusAnciens } ou { error }.
 */
exports.resend = async (contact, to, wanted = null) => {
  if (!(await isAdminPhone(to))) return { error: 'Réservé à un administrateur.' };
  const { channel } = await outreachOf(contact.phone);
  const since = new Date(Date.now() - RESEND_DAYS * 864e5).toISOString();
  const r = await wa.listMessages({ direction: 'in', contact: contact.phone, since, limit: 200 }, channel);
  if (!r.ok) return { error: "L'historique WhatsApp ne répond pas : réessayez dans un instant." };
  // Le filtre par numéro est redit ici : jamais le fichier d'un autre contact.
  const found = (r.data.messages || []).filter(m => m.contact === contact.phone && m.direction === 'in' && WHAT[m.type] && m.mediaId && (!wanted || m.type === wanted)).reverse();
  const kept = await keptBefore(contact.phone, since, wanted);
  if (!found.length && !kept.length) return { error: `Aucun fichier de ${contact.name} à renvoyer. Un vocal ou une vidéo de plus de ${RESEND_DAYS} jours est effacé par WhatsApp.` };
  const envoyes = [];
  const echecs = [];
  for (const m of found.slice(-RESEND_MAX)) {
    const { filename, caption } = m.content?.[m.type] || {};
    const event = { type: m.type, from: contact.phone, messageId: m.id, media: { id: m.mediaId, mimeType: m.content?.[m.type]?.mime_type, filename, caption } };
    const ok = await exports.forward(event, { ...contact, sentBy: to });
    (ok ? envoyes : echecs).push(filename || WHAT[m.type]);
    // Menu PDF reçu avant que les PDF soient gardés : rangé et lu maintenant, en arrière-plan.
    const row = m.type === 'document' ? await repos.waConversations.getByMessageId(m.id).catch(() => null) : null;
    if (isReadable(event) && row?.body.includes('[document]')) storeImage(event);
  }
  const room = Math.max(0, RESEND_MAX - found.length);
  for (const f of room ? kept.slice(-room) : []) {
    const media = { link: f.link, caption: contact.name, ...(f.filename ? { filename: f.filename } : {}) };
    const sent = await send({ to, type: f.type, [f.type]: media }, 'Fichier gardé transmis');
    (sent.ok ? envoyes : echecs).push(f.filename || WHAT[f.type]);
  }
  return { envoyes, echecs, plusAnciens: Math.max(0, found.length + kept.length - RESEND_MAX) };
};
