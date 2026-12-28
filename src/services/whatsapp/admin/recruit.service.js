// Recrutement de marchands par WhatsApp (migration 106) : premier contact d'un marchand sans
// boutique (message libre, ou template yam_marchand_invitation hors fenêtre de 24 h) et envoi
// des vidéos d'installation (wa_install_videos) comme VIDÉO WhatsApp, pas comme lien.
// Utilisé par admin/adminTools.js (recruit_*, send_install_video) et admin/recruitAgent.service.js.
// Enregistré par recruitAgent.registerRecruitAgent. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { onSendFailed } = require('../webhookEvents.service');
const { send } = require('../merchantChannel');
const { shopsOfPhone, outreachOf } = require('../merchantChannel');
const wa = require('../whatsappModule.client');
const { getOtpSettings } = require('../../settings/settings.service');
const { normalizePhoneNumber } = require('../../../utils/validator/validatePhoneNumber');
const { isReservedPhone, MESSAGE: RESERVED } = require('../reservedPhones');
const { isAdminPhone } = require('./adminAlerts.service');

// Erreur Meta « message hors fenêtre de 24 h » : seul un template passe.
const OUT_OF_WINDOW = 131047;
const STATUSES = ['invited', 'replied', 'trying', 'shop_created', 'wants_whatsapp', 'declined'];
exports.STATUSES = STATUSES;

const intro = name => `Bonjour${name ? ` ${name}` : ''}, c'est Yaammoo, l'application de commande de repas au Cameroun. Nous aimerions vous aider à vendre vos plats sur l'app : c'est simple et je peux vous guider pas à pas. Êtes-vous disponible pour que je vous explique ?`;

/** Numéro tel que saisi -> E.164, null s'il est invalide. */
const toE164 = async raw => normalizePhoneNumber(String(raw || ''), (await getOtpSettings()).defaultCountryCode);

/**
 * Contrôle d'un premier contact : refuse un numéro invalide, réservé, administrateur ou qui a
 * déjà une boutique WhatsApp. Renvoie { phone, name, text } (message exact) ou { error }.
 */
exports.checkInvite = async ({ phone: raw, name }) => {
  const phone = await toE164(raw);
  if (!phone) return { error: 'Numéro invalide.' };
  if (await isReservedPhone(phone)) return { error: RESERVED };
  if (await isAdminPhone(phone)) return { error: "C'est un numéro d'administrateur." };
  if ((await shopsOfPhone(phone)).length) return { error: 'Ce numéro a déjà une boutique WhatsApp.' };
  // Restaurant démarché (migration 115) : cette invitation est une présentation commerciale.
  const outreach = await repos.waOutreach.get(phone).catch(() => null);
  if (outreach?.stoppedAt) return { error: `${outreach.name} a demandé l'arrêt des messages.` };
  if (outreach && !outreach.appConsentAt) return { error: `${outreach.name} est dans la liste du démarchage et n'a pas encore accepté qu'on lui présente l'application : passe par outreach_send ou outreach_reply.` };
  const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : null;
  return { phone, name: cleanName, text: intro(cleanName) };
};

/** Premier message, après Confirmer (action recruit_invite). Renvoie { ok, phone } ou { error }. */
exports.invite = async ({ phone: raw, name, adminPhone }) => {
  const checked = await exports.checkInvite({ phone: raw, name });
  if (checked.error) return checked;
  const { phone } = checked;
  await repos.waRecruits.upsert({ phone, name: checked.name, status: 'invited', invitedBy: adminPhone });
  const r = await send({ to: phone, type: 'text', reference: `recruit_${phone}`, text: { body: checked.text } }, 'Invitation marchand', 'ai');
  return r.ok ? { ok: true, phone, info: 'Premier message envoyé (hors fenêtre de 24 h, un modèle prend le relais si Meta refuse).' } : { error: `Envoi refusé : ${r.data?.message || r.status}` };
};

/** Invitation refusée hors fenêtre de 24 h : template yam_marchand_invitation. */
const onFailed = async event => {
  if (Number(event.error?.code) !== OUT_OF_WINDOW || !event.reference?.startsWith('recruit_')) return false;
  const phone = event.reference.slice('recruit_'.length);
  const recruit = await repos.waRecruits.get(phone);
  if (!recruit) return false;
  await send({ to: phone, type: 'template', reference: `recruittpl_${phone}`, template: { name: 'yam_marchand_invitation', language: 'fr', bodyParams: [recruit.name || 'cher marchand'] } }, 'Invitation marchand (modèle)', 'ai');
  return true;
};
exports.registerFailedFlow = () => onSendFailed(onFailed);

exports.toE164 = toE164;

/** Vidéos d'installation disponibles (clé, titre, quand l'envoyer). */
exports.listVideos = async () => (await repos.waInstallVideos.listActive()).map(v => ({ key: v.key, titre: v.title, quandEnvoyer: v.description }));

// Id Meta des vidéos déjà téléchargées puis envoyées au module, par url (valable 30 j chez Meta : 1 jour ici).
const mediaIds = new Map();
// WhatsApp : une VIDÉO fait 16 Mo max ; au-delà, envoi en DOCUMENT (100 Mo max, lisible dans WhatsApp).
const VIDEO_MAX = 16 * 1024 * 1024;
const DOCUMENT_MAX = 100 * 1024 * 1024;

/** Télécharge la vidéo depuis son url et l'envoie au module : id du média, ou { error }. */
const videoMediaId = async (video, channel) => {
  const cacheKey = `${channel}|${video.url}`;
  const hit = mediaIds.get(cacheKey);
  if (hit && Date.now() - hit.at < 864e5) return { id: hit.id, asDocument: hit.asDocument };
  let res;
  try {
    res = await fetch(video.url, { signal: AbortSignal.timeout(60000) });
  } catch (e) {
    return { error: `Téléchargement de la vidéo impossible : ${e.message}` };
  }
  if (!res.ok) return { error: `Téléchargement de la vidéo impossible : HTTP ${res.status}` };
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > DOCUMENT_MAX) return { error: 'Vidéo trop lourde pour WhatsApp (100 Mo max).' };
  const mimeType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const up = await wa.uploadMedia(buffer, /^video\//.test(mimeType) ? mimeType : 'video/mp4', `${video.key}.mp4`, channel);
  if (!up.ok || !up.mediaId) return { error: `Envoi de la vidéo au module refusé : ${up.message || 'erreur'}` };
  const asDocument = buffer.length > VIDEO_MAX;
  mediaIds.set(cacheKey, { id: up.mediaId, asDocument, at: Date.now() });
  return { id: up.mediaId, asDocument };
};

/**
 * Envoie une vidéo d'installation à ce numéro, comme vraie vidéo WhatsApp : le backend la
 * télécharge lui-même, la dépose chez Meta (id de média) puis l'envoie. La fenêtre de 24 h
 * doit être ouverte (le marchand a écrit).
 */
exports.sendVideo = async ({ phone: raw, key }) => {
  const phone = await toE164(raw);
  if (!phone) return { error: 'Numéro invalide.' };
  const video = await repos.waInstallVideos.getActive(key);
  if (!video) return { error: `Vidéo « ${key} » introuvable : appelle list_install_videos.` };
  const media = await videoMediaId({ ...video }, (await outreachOf(phone)).channel);
  if (media.error) return { error: media.error };
  const caption = video.title.slice(0, 1000);
  const body = media.asDocument ? { type: 'document', document: { id: media.id, caption, filename: `${key}.mp4` } } : { type: 'video', video: { id: media.id, caption } };
  const r = await send({ to: phone, reference: `recruitvid_${key}`, ...body }, `Vidéo ${key}`, 'ai');
  return r.ok ? { ok: true, info: `Vidéo « ${video.title} » envoyée.` } : { error: `Envoi refusé : ${r.data?.message || r.status}. Si le marchand n'a pas écrit depuis 24 h, invite-le d'abord.` };
};
