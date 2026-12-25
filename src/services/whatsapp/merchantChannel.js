// Envoi WhatsApp commun aux flux marchands (boutique WhatsApp) : numéro de la boutique, envoi
// au module, étape suivante par bouton, récapitulatif après un changement de statut.
// Utilisé par merchantOrders.service.js, merchantTemplates.service.js et l'agent IA (ai/).
// Chaque envoi réussi est journalisé (conversationLog.js). Doc : architecture/whatsapp.md.
const repos = require('../../repositories');
const wa = require('./whatsappModule.client');
const { getOtpSettings } = require('../settings/settings.service');
const { normalizePhoneNumber } = require('../../utils/validator/validatePhoneNumber');
const msg = require('./merchantMessages');
const { logOutbound } = require('./conversationLog');

// Étape suivante proposée après chaque statut, une seule (la machine à états avance d'un cran).
// « Livrée » ne passe pas par un bouton : c'est le scan du QR code du client qui la valide.
const NEXT = {
  processing: { action: 'finished', title: 'Terminée' },
  finished: { action: 'delivering', title: 'En livraison' },
};

const QR_HINT = "\n\nÀ la remise, scannez avec l'appareil photo le QR code affiché dans l'app du client, puis envoyez le message qui s'ouvre : la livraison sera validée.";

/** Numéro WhatsApp E.164 de la boutique (null si absent ou invalide). */
const shopNumber = async fastFood => {
  if (!fastFood?.whatsappNumber) return null;
  const { defaultCountryCode } = await getOtpSettings();
  return normalizePhoneNumber(fastFood.whatsappNumber, defaultCountryCode);
};
/** Idem, seulement si la boutique est en mode WhatsApp. */
const shopPhone = async fastFood => (fastFood?.whatsappOrders ? shopNumber(fastFood) : null);

// Numéro E.164 -> boutiques WhatsApp qui l'utilisent (agent IA, journal). Gardé 1 min.
let directory = { byPhone: null, at: 0 };
/** Boutiques en mode WhatsApp dont le numéro est `phone` (un marchand peut en avoir plusieurs). */
const shopsOfPhone = async phone => {
  if (!directory.byPhone || Date.now() - directory.at > 60000) {
    const byPhone = new Map();
    for (const ff of await repos.fastfoods.listWhatsappShops()) {
      const n = await shopNumber(ff);
      if (n) byPhone.set(n, [...(byPhone.get(n) || []), ff]);
    }
    directory = { byPhone, at: Date.now() };
  }
  return directory.byPhone.get(phone) || [];
};

// Numéros en mode « app seule » (migration 102, channelMode.service) : plus aucun envoi,
// sauf les messages du choix de mode (`force`). Gardé 1 min.
let appOnly = { phones: null, at: 0 };
const isAppOnlyPhone = async phone => {
  if (!appOnly.phones || Date.now() - appOnly.at > 60000) appOnly = { phones: new Set(await repos.waAppOnly.listPhones()), at: Date.now() };
  return appOnly.phones.has(phone);
};
const forgetAppOnly = () => {
  appOnly = { phones: null, at: 0 };
};

/**
 * Restaurant démarché (migration 115) : STOP = plus aucun message, même forcé, sauf s'il a
 * depuis une boutique WhatsApp ; sinon le numéro d'envoi (`channel`) de sa conversation.
 */
const outreachOf = async phone => {
  const c = await repos.waOutreach.get(phone).catch(() => null);
  if (!c) return { channel: 'main', stopped: false };
  return { channel: c.channel, stopped: !!c.stoppedAt && !(await shopsOfPhone(phone)).length };
};

/** Envoi au module + journal de la conversation (`author` : 'system' ou 'ai'). */
const send = async (body, what, author = 'system', { force = false } = {}) => {
  if (!force && (await isAppOnlyPhone(body.to).catch(() => false))) {
    console.log(`[WHATSAPP] ${what} vers ${body.to} non envoyé : mode app seule`);
    return { ok: false, status: 0, data: { message: 'mode app seule' } };
  }
  const { channel, stopped } = await outreachOf(body.to);
  if (stopped) {
    console.log(`[WHATSAPP] ${what} vers ${body.to} non envoyé : ce restaurant a demandé STOP`);
    return { ok: false, status: 0, data: { message: "ce restaurant a demandé l'arrêt des messages" } };
  }
  const r = await wa.sendMessage(body, channel);
  if (!r.ok) console.error(`❌ [WHATSAPP] ${what} vers ${body.to} : ${r.data?.message || `HTTP ${r.status}`}`);
  else await logOutbound(body, { author, messageId: r.data?.messageId || null });
  return r;
};
const sendText = (to, body, author = 'system') => send({ to, type: 'text', text: { body } }, 'Message', author);

/** Message libre + bouton(s) de la suite : Accepter / Refuser (pending) ou l'étape suivante. */
const sendStep = (to, body, order) => {
  const buttons =
    order.status === 'pending'
      ? [{ id: `${order.id}:accept`, title: 'Accepter' }, { id: `${order.id}:refuse`, title: 'Refuser' }]
      : NEXT[order.status] && [{ id: `${order.id}:${NEXT[order.status].action}`, title: NEXT[order.status].title }];
  if (!buttons) return sendText(to, body);
  return send({ to, type: 'interactive', reference: `order_${order.id}`, interactive: { kind: 'buttons', body, buttons } }, `Suivi ${order.id}`);
};

/** Un panier (`groupId`) = un seul message : clé `g:<groupId>:<fastFoodId>`, sinon l'id de la commande. */
const batchesOf = orders => {
  const groups = new Map();
  for (const o of orders) {
    const k = o.groupId ? `g:${o.groupId}:${o.fastFoodId}` : o.id;
    groups.set(k, [...(groups.get(k) || []), o]);
  }
  return new Map([...groups].map(([k, list]) => [list.length > 1 ? k : list[0].id, list]));
};

/** Récapitulatif (vue marchand) + statut + bouton de la suite, relu en base, par commande. */
const replyRecap = async (to, orders) => {
  const { toMerchantView } = require('../order/toMerchantView');
  const fresh = await toMerchantView(await Promise.all(orders.map(o => repos.orders.getById(o.id))));
  for (const o of fresh) {
    const body = `${msg.recap(o, o.total)}\nStatut : ${msg.statusLabel(o.status)}${o.status === 'delivering' ? QR_HINT : ''}`;
    await sendStep(to, body, o);
  }
};

module.exports = { NEXT, QR_HINT, shopNumber, shopPhone, shopsOfPhone, isAppOnlyPhone, forgetAppOnly, outreachOf, send, sendText, sendStep, batchesOf, replyRecap };
