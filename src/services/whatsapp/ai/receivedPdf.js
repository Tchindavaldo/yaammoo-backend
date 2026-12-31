// PDF reçus sur WhatsApp (menu d'un restaurant) : gardés dans le storage, car WhatsApp efface un
// fichier reçu après 7 jours, puis lus une fois. Le texte lu est écrit au journal, sous le nom du
// fichier : tous les agents le voient, même ceux dont le modèle ne lit pas les PDF.
// Appelé par merchantImages.storeImage ; le menu d'une boutique relais est relu page par page
// depuis l'adresse gardée (relay/receivedMenu.service). Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { chat } = require('../../ai/openrouter.client');
const { getAiSettings } = require('../../settings/settings.service');
const { uploadDiskFileToSupabase } = require('../../storage/uploadFile.service');
const { removeTemp } = require('../../storage/diskTransfer');
const wa = require('../whatsappModule.client');

const DOWNLOAD_MS = 90000;
const FOLDER = 'whatsappPdfs';
const READ_TIMEOUT_MS = 90000;
const MAX_TEXT = 12000;
const PDF_RE = /\[document (https?:\/\/[^\s\]]+\.pdf)\]/g;
const OPEN = '[contenu du PDF]';
const CLOSE = '[fin du PDF]';

const PROMPT = `Recopie le contenu de ce PDF en texte simple, dans l'ordre des pages : titres, noms, quantités, prix, adresse, téléphone, horaires. Un plat par ligne avec son prix. N'invente rien : passage illisible = [illisible]. Réponds seulement par ce texte.`;

/** Adresses des PDF gardés, contenues dans un texte du journal. */
exports.pdfsIn = body => [...String(body || '').matchAll(PDF_RE)].map(m => m[1]);

/** Texte du journal sans le contenu lu d'un PDF (compte rendu de l'administrateur). */
exports.withoutPdfText = body => {
  const s = String(body || '');
  const i = s.indexOf(OPEN);
  return i < 0 ? s : s.slice(0, i).trim();
};

/** Texte du PDF déjà lu dans cette ligne du journal ? */
exports.isRead = body => String(body || '').includes(OPEN);

/** Cet événement est-il un document PDF ? */
exports.isPdf = event => event.type === 'document' && !!event.media?.id && (/^application\/pdf/i.test(event.media.mimeType || '') || /\.pdf$/i.test(event.media.filename || ''));

/**
 * Modèles qui lisent un PDF directement : les Gemini de `ai_audio_models`. Les modèles des agents
 * (`ai_models`) ne le font pas : OpenRouter passerait par un service de lecture payé à la page.
 */
exports.pdfModels = ai => (ai.audioModels || []).filter(m => m.startsWith('google/gemini'));

/** Morceau de message « fichier » d'OpenRouter. */
exports.pdfPart = url => ({ type: 'file', file: { filename: 'document.pdf', file_data: url } });

// Rangements en cours, par message : la transmission à l'administrateur et la lecture du menu
// demandent le même PDF au même moment, il n'est téléchargé qu'une fois.
const storing = new Map();

const store = async event => {
  const row = await repos.waConversations.getByMessageId(event.messageId);
  const known = exports.pdfsIn(row?.body)[0];
  if (known) return known;
  // Chargés ici : merchantChannel charge des fichiers qui chargent celui-ci.
  const { channel } = await require('../merchantChannel').outreachOf(event.from);
  const file = await wa.downloadToDisk(event.media.id, DOWNLOAD_MS, channel);
  if (!file.ok) return null;
  try {
    const url = await uploadDiskFileToSupabase({ path: file.path, mimetype: 'application/pdf', originalname: `wa_${event.messageId}.pdf` }, FOLDER);
    if (row) await repos.waConversations.setBodyByMessageId(event.messageId, row.body.replace('[document]', () => `[document ${url}]`));
    return url;
  } finally {
    await removeTemp(file.path);
  }
};

/** Range un PDF reçu dans le storage (une seule fois) et complète la ligne du journal. Son adresse, ou null. */
exports.storePdf = event => {
  const running = storing.get(event.messageId);
  if (running) return running;
  const p = store(event)
    .catch(e => {
      console.error(`❌ [AI] PDF ${event.messageId} de ${event.from} : ${e.message}`);
      return null;
    })
    .finally(() => storing.delete(event.messageId));
  storing.set(event.messageId, p);
  return p;
};

/** Range le PDF, puis ajoute au journal le texte lu par le modèle. Renvoie son adresse, ou null. */
exports.keep = async event => {
  const url = await exports.storePdf(event);
  if (!url) return null;
  const row = await repos.waConversations.getByMessageId(event.messageId);
  if (!row || row.body.includes(OPEN)) return url;
  const models = exports.pdfModels(await getAiSettings());
  if (!models.length) return url;
  const r = await chat({ models, messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, exports.pdfPart(url)] }], timeoutMs: READ_TIMEOUT_MS });
  const text = r.ok ? String(r.message.content || '').trim() : '';
  if (!text) console.warn(`⚠️ [AI] PDF ${event.messageId} de ${event.from} gardé mais non lu : ${r.error || 'réponse vide'}`);
  else await repos.waConversations.setBodyByMessageId(event.messageId, `${row.body}\n${OPEN}\n${text.slice(0, MAX_TEXT)}${text.length > MAX_TEXT ? '\n(suite non recopiée)' : ''}\n${CLOSE}`);
  return url;
};
