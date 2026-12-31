// Transmet à l'administrateur les fichiers ORIGINAUX d'un restaurant démarché : photo, note
// vocale, vidéo, document, autocollant, position. Le compte rendu (outreach.report) suit avec le
// texte et les réponses proposées. Enregistré par outreachAgent.registerOutreachStop.
// Doc : architecture/whatsapp-outreach.md.
const wa = require('../whatsappModule.client');
const { send, sendText, outreachOf } = require('../merchantChannel');
const { isAdminPhone, windowOpen } = require('../admin/adminAlerts.service');
const { isReadable, storeImage, imagesIn } = require('../ai/merchantImages');
const { pdfsIn, withoutPdfText, isPdf, isRead, storePdf } = require('../ai/receivedPdf');
const keptMedia = require('../ai/keptMedia');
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
    const caption = `${contact.name}${event.media.caption ? ` : ${event.media.caption}` : ''}`.slice(0, 1024);
    // PDF : rangé dans le storage puis envoyé par son adresse, jamais chargé en mémoire (menu à imprimer).
    if (isPdf(event)) {
      const link = await storePdf(event);
      if (!link) return failed('rangement impossible');
      const r = await send({ to, type: 'document', reference, document: { link, caption, filename: event.media.filename || 'document.pdf' } }, 'Fichier transmis');
      return r.ok || failed(r.data?.message || `HTTP ${r.status}`);
    }
    const dl = await wa.downloadMedia(event.media.id, DOWNLOAD_MS, channel);
    if (!dl.ok) return failed(dl.tooLarge ? 'fichier trop lourd' : 'téléchargement impossible');
    if (['audio', 'voice', 'video'].includes(event.type)) keptMedia.keep(event, dl.buffer, dl.mimeType); // en arrière-plan
    // L'administrateur est sur le numéro principal, même si le démarchage part d'un autre.
    const mime = String(dl.mimeType).split(';')[0].trim();
    const up = await wa.uploadMedia(dl.buffer, mime, event.media.filename || `${event.type}_${event.messageId}`);
    if (!up.ok || !up.mediaId) return failed(up.message || 'dépôt refusé');

    const type = event.type === 'voice' ? 'audio' : event.type;
    const media = { id: up.mediaId };
    if (NO_CAPTION.includes(type)) await sendText(to, `${contact.name} a envoyé ${WHAT[type]} :`);
    else media.caption = caption;
    if (type === 'document' && event.media.filename) media.filename = event.media.filename;
    const r = await send({ to, type, reference, [type]: media }, 'Fichier transmis');
    return r.ok || failed(r.data?.message || `HTTP ${r.status}`);
  } catch (e) {
    console.error(`❌ [DEMARCHAGE] ${event.type} ${event.messageId} de ${event.from} non transmis : ${e.message}`);
    return false;
  }
};

/** Photos, PDF, notes vocales et vidéos reçus avant `beforeIso`, effacés chez WhatsApp mais gardés chez nous (ai_conversation_retention_days). */
const keptBefore = async (phone, beforeIso) => {
  const sinceIso = new Date(Date.now() - 90 * 864e5).toISOString();
  const rows = (await repos.waConversations.listByPhone(phone, { sinceIso, limit: 200 })).filter(m => m.direction === 'in' && new Date(m.createdAt) < new Date(beforeIso));
  const media = await repos.waVoiceFiles.listByPhone(phone, beforeIso);
  const files = rows.flatMap(m => [
    ...imagesIn(m.body).map(link => ({ type: 'image', link, at: m.createdAt })),
    ...pdfsIn(m.body).map(link => ({ type: 'document', link, at: m.createdAt, filename: withoutPdfText(m.body).split('] ').pop().slice(0, 200) || 'document.pdf' })),
  ]);
  files.push(...media.map(k => ({ type: keptMedia.typeOf(k), media: k, at: k.createdAt })));
  return files.sort((a, b) => new Date(a.at) - new Date(b.at));
};

/** Envoie à l'administrateur un fichier gardé chez nous. */
const sendKept = async (to, f, name) => {
  if (!f.media) return (await send({ to, type: f.type, [f.type]: { link: f.link, caption: name, ...(f.filename ? { filename: f.filename } : {}) } }, 'Fichier gardé transmis')).ok;
  const buffer = await keptMedia.read(f.media);
  const up = buffer ? await wa.uploadMedia(buffer, f.media.mimeType, `${f.type}_${f.media.messageId}`) : { ok: false };
  if (!up.ok || !up.mediaId) return false;
  if (NO_CAPTION.includes(f.type)) await sendText(to, `${name} a envoyé ${WHAT[f.type]} :`);
  return (await send({ to, type: f.type, [f.type]: { id: up.mediaId, ...(NO_CAPTION.includes(f.type) ? {} : { caption: name }) } }, 'Fichier gardé transmis')).ok;
};

/**
 * Renvoie à l'administrateur `to` les fichiers déjà reçus d'un restaurant démarché (outil
 * outreach_files) : ceux des 7 derniers jours depuis l'historique du module, les plus anciens
 * (photos, PDF, notes vocales, vidéos) depuis notre copie.
 * `types` : audio, image, document, video ; vide = tous. `already` : ids déjà renvoyés pendant ce
 * tour (jamais deux fois le même). Renvoie { envoyes, echecs, plusAnciens, autres } ou { error } ;
 * `autres` = fichiers reçus de lui, d'un type non demandé.
 */
exports.resend = async (contact, to, types = [], already = new Set()) => {
  if (!(await isAdminPhone(to))) return { error: 'Réservé à un administrateur.' };
  const { channel } = await outreachOf(contact.phone);
  const since = new Date(Date.now() - RESEND_DAYS * 864e5).toISOString();
  const r = await wa.listMessages({ direction: 'in', contact: contact.phone, since, limit: 200 }, channel);
  if (!r.ok) return { error: "L'historique WhatsApp ne répond pas : réessayez dans un instant." };
  // Le filtre par numéro est redit ici : jamais le fichier d'un autre contact.
  const all = (r.data.messages || []).filter(m => m.contact === contact.phone && m.direction === 'in' && WHAT[m.type] && m.mediaId).reverse();
  const older = await keptBefore(contact.phone, since);
  const typeOf = f => (f.type === 'voice' ? 'audio' : f.type);
  const wanted = f => !types.length || types.includes(typeOf(f));
  const idOf = f => f.id || f.link || f.media.messageId;
  const nameOf = f => f.filename || f.content?.[f.type]?.filename || WHAT[f.type];
  const others = [...older, ...all].filter(f => !wanted(f) && !already.has(idOf(f))).map(nameOf);
  const found = all.filter(f => wanted(f) && !already.has(idOf(f)));
  const kept = older.filter(f => wanted(f) && !already.has(idOf(f)));
  if (!found.length && !kept.length) return { envoyes: [], echecs: [], plusAnciens: 0, autres: others };
  const envoyes = [];
  const echecs = [];
  for (const m of found.slice(-RESEND_MAX)) {
    const { filename, caption } = m.content?.[m.type] || {};
    const event = { type: m.type, from: contact.phone, messageId: m.id, media: { id: m.mediaId, mimeType: m.content?.[m.type]?.mime_type, filename, caption } };
    const ok = await exports.forward(event, { ...contact, sentBy: to });
    if (ok) already.add(m.id);
    (ok ? envoyes : echecs).push(nameOf(m));
    // Menu PDF reçu avant que les PDF soient gardés : lu maintenant, en arrière-plan.
    const row = m.type === 'document' ? await repos.waConversations.getByMessageId(m.id).catch(() => null) : null;
    if (row && isReadable(event) && !isRead(row.body)) storeImage(event);
  }
  const room = Math.max(0, RESEND_MAX - found.length);
  for (const f of room ? kept.slice(-room) : []) {
    const ok = await sendKept(to, f, contact.name);
    if (ok) already.add(idOf(f));
    (ok ? envoyes : echecs).push(nameOf(f));
  }
  return { envoyes, echecs, plusAnciens: Math.max(0, found.length + kept.length - RESEND_MAX), autres: others };
};
