// Appels sortants vers le module WhatsApp de rauval-backend (envoi, accusé de lecture, média reçu, numéro).
// Utilisé par services/whatsapp/merchantOrders.service.js et services/order/deliveryLink.service.js.
// Ne lève jamais : renvoie { ok, status, data } ; un échec est journalisé.
const config = require('../../config/whatsapp');
const { getWhatsappTimeoutMs } = require('../settings/settings.service');

// `channel` (dernier paramètre des appels) : 'main' = numéro de Yaammoo ; 'dedicated' = numéro à part
// du démarchage (architecture/whatsapp-outreach.md), une autre appli du module avec sa propre clé.
async function call(method, path, body, channel = 'main') {
  const base = config.moduleUrl();
  const key = config.apiKey(channel);
  if (!base || !key) {
    console.error('❌ [WHATSAPP] WHATSAPP_MODULE_URL ou WHATSAPP_API_KEY manquant');
    return { ok: false, status: 0, data: { message: 'Module WhatsApp non configuré' } };
  }
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(await getWhatsappTimeoutMs()),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) console.warn(`⚠️ [WHATSAPP] ${method} ${path} : HTTP ${res.status} ${data.message || ''}`);
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    console.error(`❌ [WHATSAPP] ${method} ${path} : ${e.message}`);
    return { ok: false, status: 0, data: { message: e.message } };
  }
}

/**
 * Envoi d'un message (même corps que POST /whatsapp/messages du module) :
 * { to, type, reference?, replyTo?, sensitive?, text | template | image | interactive | ... }
 * `sensitive: true` : le module envoie le message sans en archiver le contenu (code de connexion).
 * Réponse du module : { success, messageId, wamid, status }.
 */
exports.sendMessage = (body, channel) => call('POST', '/messages', body, channel);

/**
 * Fixe ces numéros (E.164) sur la clé de CE backend (PUT /contact-routes du module,
 * migration 007 de rauval-backend) : leurs messages sans citation lui arrivent toujours,
 * même si l'autre backend (prod / test, même numéro WhatsApp) leur a écrit en dernier.
 */
exports.setContactRoutes = contacts => call('PUT', '/contact-routes', { contacts });

/** Numéros fixés sur la clé de CE backend (GET /contact-routes du module). */
exports.listContactRoutes = () => call('GET', '/contact-routes');

/** Fixe ce numéro sur une AUTRE clé de l'appli, par son nom (bascule prod <-> test, migration 104). */
exports.handoverContact = (contact, to) => call('POST', '/contact-routes/handover', { contact, to });

/** Crée un template chez Meta (POST /templates du module, format Meta) : { name, language, category, components }. */
exports.createTemplate = (body, channel) => call('POST', '/templates', body, channel);

/** Une page des modèles du compte WhatsApp de l'appli : { templates, next }. `query` : name, status, limit, after (= `next`). */
exports.listTemplates = (query = {}, channel) => call('GET', `/templates?${new URLSearchParams(query)}`, undefined, channel);

/** Historique de l'appli (GET /messages du module) : { messages }, récents d'abord. `query` : direction, contact, since, before, limit. */
exports.listMessages = (query = {}, channel) => call('GET', `/messages?${new URLSearchParams(query)}`, undefined, channel);

/** Coches bleues sur un message reçu (id Rauval ou wamid), `typing` = indicateur de saisie. */
exports.markRead = (messageId, typing = false, channel = 'main') => call('POST', `/messages/${encodeURIComponent(messageId)}/read`, { typing }, channel);

/**
 * Télécharge un média reçu par l'appli (GET /media/:id du module) : photo envoyée par un
 * marchand (carte du menu, photo d'un plat). Ne lève jamais : { ok, buffer, mimeType }.
 * `timeoutMs` : délai propre à l'appelant (vidéo, plus lourde), sinon celui du module.
 */
exports.downloadMedia = async (mediaId, timeoutMs = null, channel = 'main') => {
  const base = config.moduleUrl();
  const key = config.apiKey(channel);
  if (!base || !key) return { ok: false, buffer: null, mimeType: null };
  try {
    const res = await fetch(`${base}/media/${encodeURIComponent(mediaId)}`, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(timeoutMs || (await getWhatsappTimeoutMs())) });
    if (!res.ok) {
      console.warn(`⚠️ [WHATSAPP] GET /media/${mediaId} : HTTP ${res.status}`);
      return { ok: false, buffer: null, mimeType: null };
    }
    return { ok: true, buffer: Buffer.from(await res.arrayBuffer()), mimeType: res.headers.get('content-type') || 'application/octet-stream' };
  } catch (e) {
    console.error(`❌ [WHATSAPP] GET /media/${mediaId} : ${e.message}`);
    return { ok: false, buffer: null, mimeType: null };
  }
};

/**
 * Envoie un fichier au module (POST /media, corps brut) : id réutilisable dans un message
 * (vidéo d'installation téléchargée par le backend). Ne lève jamais : { ok, mediaId, message }.
 */
exports.uploadMedia = async (buffer, mimeType, filename, channel = 'main') => {
  const base = config.moduleUrl();
  const key = config.apiKey(channel);
  if (!base || !key) return { ok: false, message: 'Module WhatsApp non configuré' };
  try {
    const res = await fetch(`${base}/media?filename=${encodeURIComponent(filename || 'file')}`, { method: 'POST', headers: { 'x-api-key': key, 'Content-Type': mimeType }, body: buffer, signal: AbortSignal.timeout(60000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) console.warn(`⚠️ [WHATSAPP] POST /media : HTTP ${res.status} ${data.message || ''}`);
    return { ok: res.ok, mediaId: data.mediaId || null, message: data.message };
  } catch (e) {
    console.error(`❌ [WHATSAPP] POST /media : ${e.message}`);
    return { ok: false, message: e.message };
  }
};

// Numéro WhatsApp de l'appli, par canal, gardé 1 h : il change seulement quand le module en attribue un autre.
const myNumbers = new Map();
/** Numéro E.164 de l'appli dans le module (ex. +15557624938), null si indisponible. */
exports.myPhone = async (channel = 'main') => {
  const hit = myNumbers.get(channel);
  if (hit && Date.now() - hit.at < 3600e3) return hit.phone;
  const r = await call('GET', '/me', undefined, channel);
  const phone = (r.ok && r.data?.number?.phone) || null;
  if (phone) myNumbers.set(channel, { phone, at: Date.now() });
  return phone || hit?.phone || null;
};
