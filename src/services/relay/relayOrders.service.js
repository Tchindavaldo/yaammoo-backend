// ============================================================================
// relayOrders.service — Commandes passées par l'agent relais (migration 110)
// ============================================================================
// Décisions du 22/12/2026 (doc : architecture/relay-shops.md, « Commandes ») :
//  - Une commande payée d'une boutique relais n'est PAS envoyée tout de suite : à l'heure
//    limite du créneau (heure du créneau - délai de la boutique), UN message au marchand
//    avec toutes les commandes du créneau, chacune avec son numéro Yaammoo, et « notre
//    livreur passe récupérer à la boutique avec ce numéro ». Express : tout de suite.
//  - Sans réponse : relance à +5 min ; à +10 min, annulation chez lui et envoi à une autre
//    boutique relais (même zone, même créneau, même plat dans notre marge) ; à +15 min
//    (depuis le premier envoi) sans confirmation : annulation et remboursement du client.
//    Boutique à plusieurs points de vente : l'autre point à +10 min, une autre boutique à
//    +15 min, annulation à +20 min (décision du 31/12/2026).
//    Jamais deux marchands en attente pour une commande ; le premier qui confirme gagne.
//  - Confirmation de la disponibilité : numéro de paiement confirmé, marchand payé tout
//    de suite (relayPayout.service), commande « en cours ».
//  - Prix plus cher ou plat indisponible : on paie si l'écart tient dans la marge de la
//    commande ; sinon autre boutique relais ; sinon annulation et remboursement.
//  - Suivi toutes les 10 min jusqu'à « prête » : la commande passe « terminée » et le
//    livreur de la plateforme prend la suite (« Scanner » au QR du client).
// Délais réglables (settings_app relay_*_minutes). Le job (utils/relayOrdersJob.js) appelle
// tick() chaque minute. Les réponses du marchand passent par l'agent relais
// (relayAgentTools.js : confirmAvailable, reportPrice, reportUnavailable, markReady).
// ============================================================================
const { isPackaging, shopPackaging, checkedPackaging, packagingRaw, forShop, setPackagingRaw } = require('./packaging');
const repos = require('../../repositories');
const { send, sendText } = require('../whatsapp/merchantChannel');
const { onSendFailed } = require('../whatsapp/webhookEvents.service');
const { getRelaySettings, getOtpSettings } = require('../settings/settings.service');
const { normalizePhoneNumber } = require('../../utils/validator/validatePhoneNumber');
const msg = require('../whatsapp/merchantMessages');
const { phoneForZone, otherPhone } = require('./relayOutlets.service');

const MIN = 60000;
const OUT_OF_WINDOW = 131047;
const REF = 'relayorder_';
const TEMPLATE = 'yam_relais_commande';
exports.TEMPLATE = TEMPLATE;
// Texte du template (une variable : la liste des commandes sur une ligne).
exports.TEMPLATE_TEXT = 'Bonjour, je voudrais commander : {{1}}. Notre livreur passera récupérer la commande à votre boutique avec ce numéro. Est-ce disponible ?';

const norm = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
const toNum = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = ms => new Date(ms).toISOString();

/** Heure du créneau (Cameroun, UTC+1) en ms, null si absente. */
const slotMs = d => {
  if (!d?.date || !/^\d{2}:\d{2}$/.test(String(d.time || ''))) return null;
  const t = Date.parse(`${d.date}T${d.time}:00+01:00`);
  return Number.isFinite(t) ? t : null;
};

/** Prix brut unitaire figé à l'achat (même lecture que settleDelivery). */
const rawUnitOf = order => {
  const prices = order?.menu?.prices;
  const idx = Math.max(0, toNum(order?.selectedPriceIndex) - 1);
  return Array.isArray(prices) ? toNum(prices[idx]?.rawPrice ?? prices[idx]?.price) : 0;
};
const qtyOf = order => Math.max(1, toNum(order?.quantity) || 1);
/** Extras choisis par le client, hors emballage (coché d'avance sur chaque plat relais). */
const hasExtras = order => (order.extra || []).some(e => e?.status === true && !isPackaging(e.name)) || (order.drink || []).some(d => d?.status === true);

/** Ligne d'une commande dans un message au marchand. */
const line = order => `Commande n°${msg.ref(order)} : ${msg.plats(forShop(order))}`;

// ── 1. Mise en file à la commande payée ─────────────────────────────────────

/**
 * Commandes payées (`pending`) d'une boutique relais : mises en attente de l'heure limite
 * (express : envoi au prochain passage du job). Appelé par merchantOrders.notifyNewOrders.
 */
exports.enqueue = async (fastFood, orders) => {
  const relay = await repos.relayShops.getByFastFood(fastFood.id).catch(() => null);
  if (!relay || relay.status !== 'alias') return;
  const { defaultLeadMinutes } = await getRelaySettings();
  const lead = toNum(fastFood.orderLeadTime) > 0 ? toNum(fastFood.orderLeadTime) : defaultLeadMinutes;
  let express = false;
  for (const o of orders) {
    const order = await repos.orders.getById(o.id);
    if (!order || order.status !== 'pending') continue;
    const d = order.delivery || {};
    const slot = d.type === 'express' ? null : slotMs(d);
    const due = slot ? Math.max(Date.now(), slot - lead * MIN) : Date.now();
    if (!slot) express = true;
    // Un message par créneau ET par point de vente (relayOutlets.service).
    const merchantPhone = await phoneForZone(relay, d.zone);
    const batchKey = slot ? `${fastFood.id}|${d.date}|${d.time}|${merchantPhone}` : `${fastFood.id}|x|${order.id}`;
    await repos.relayOrders.create({ orderId: order.id, fastFoodId: fastFood.id, merchantPhone, batchKey, dueAt: iso(due) });
  }
  // Express (ou heure limite déjà passée) : pas d'attente du prochain passage.
  if (express) setImmediate(() => exports.tick().catch(e => console.error(`❌ [RELAIS] tick : ${e.message}`)));
};

// ── 2. Envoi groupé au marchand ─────────────────────────────────────────────

/** Un message par créneau : les commandes encore payées et non prises de ce lot. */
/** `relaySentAt` sur la commande + commande à jour poussée au client (bouton Annuler caché). */
const markSentForClient = async (orderId, at) => {
  try {
    const updated = await repos.orders.update(orderId, { relaySentAt: at }, { expectedStatus: 'pending' });
    if (!updated) return;
    const { getIO } = require('../../socket');
    const { reliableEmit } = require('../../utils/reliableEmit');
    await reliableEmit(getIO(), updated.userId, 'userOrderUpdated', { data: updated });
  } catch (e) {
    console.warn(`[relayOrders] relaySentAt ${orderId} : ${e.message}`);
  }
};

const sendBatch = async rows => {
  const orders = [];
  for (const r of rows) {
    const order = await repos.orders.getById(r.orderId);
    // Annulée par le client entre-temps : la demande se ferme sans message.
    if (!order || order.status !== 'pending') {
      await repos.relayOrders.update(r.id, { state: 'cancelled', note: 'commande plus en attente avant envoi' }, ['waiting']);
      continue;
    }
    orders.push({ r, order });
  }
  if (!orders.length) return;
  const to = rows[0].merchantPhone;
  const text = `Bonjour, je voudrais commander :\n${orders.map(x => `- ${line(x.order)}`).join('\n')}\nNotre livreur passera récupérer à votre boutique avec ${orders.length > 1 ? 'ces numéros' : 'ce numéro'} de commande. C'est disponible ?`;
  // Prise en base AVANT l'envoi : une autre machine qui passe en même temps n'envoie rien.
  const now = iso(Date.now());
  const taken = [];
  for (const x of orders) if (await repos.relayOrders.update(x.r.id, { state: 'sent', sentAt: now }, ['waiting'])) taken.push(x);
  if (!taken.length) return;
  // Le client voit que la commande est passée au restaurant : plus d'annulation (relayCancel).
  for (const x of taken) await markSentForClient(x.order.id, now);
  const body = taken.length === orders.length ? text : `Bonjour, je voudrais commander :\n${taken.map(x => `- ${line(x.order)}`).join('\n')}\nNotre livreur passera récupérer à votre boutique avec ${taken.length > 1 ? 'ces numéros' : 'ce numéro'} de commande. C'est disponible ?`;
  await send({ to, type: 'text', reference: `${REF}${taken[0].r.id}`, text: { body } }, 'Commande (relais)', 'relay');
};

/** Message libre refusé hors fenêtre : template avec la liste sur une ligne (une fois). */
const onFailed = async event => {
  if (Number(event.error?.code) !== OUT_OF_WINDOW || !event.reference?.startsWith(REF)) return false;
  const first = (await repos.relayOrders.listByState('sent', { limit: 500 })).find(r => r.id === event.reference.slice(REF.length));
  if (!first) return false;
  const batch = (await repos.relayOrders.listByPhone(first.merchantPhone, ['sent'])).filter(r => r.batchKey === first.batchKey);
  const orders = (await Promise.all(batch.map(r => repos.orders.getById(r.orderId)))).filter(Boolean);
  const list = orders.map(line).join(' ; ').slice(0, 900);
  await send({ to: first.merchantPhone, type: 'template', reference: `relayordertpl_${first.id}`, template: { name: TEMPLATE, language: 'fr', bodyParams: [list] } }, 'Commande (relais, modèle)', 'relay');
  return true;
};
exports.registerRelayOrderFlows = () => onSendFailed(onFailed);

/** Message libre si la fenêtre de 24 h est ouverte (relances, annulations, suivis). */
const sayIfOpen = async (phone, text) => {
  const { windowOpen } = require('../whatsapp/admin/adminAlerts.service');
  if (!(await windowOpen(phone))) return false;
  const r = await sendText(phone, text, 'relay');
  return r.ok;
};

// ── 3. Annulation, remboursement, bascule ───────────────────────────────────

/** Annule la commande (client remboursé en entier, même chemin que le refus d'une boutique). */
const cancelAndRefund = async (order, reason) => {
  const fastFood = await repos.fastfoods.getById(order.fastFoodId);
  const { updateOrders } = require('../order/updateOrders.service');
  const r = await updateOrders([{ id: order.id, fastFoodId: order.fastFoodId, status: 'cancelByFastFood' }], fastFood?.userId);
  const open = await repos.relayOrders.getOpenByOrder(order.id);
  if (open) await repos.relayOrders.update(open.id, { state: 'cancelled', note: reason });
  if (!r?.success) {
    await repos.appErrors.record({ scope: 'relay_order', code: 'cancel_failed', message: `Commande relais ${order.id} : annulation impossible (${r?.message || 'erreur'}). À annuler à la main.`, orderId: order.id, fastFoodId: order.fastFoodId });
  }
  console.log(`[RELAIS] Commande ${order.id} annulée (${reason})`);
  return !!r?.success;
};
exports.cancelAndRefund = cancelAndRefund;

/** Zone et créneau de la commande desservis par cette boutique (zones plateforme). */
const servesSlot = (shop, order) => {
  const d = order.delivery || {};
  const zone = norm(d.zone);
  if (!zone) return false;
  if (d.type === 'express') return (shop.platformExpressZones || []).some(z => norm(z.lieu) === zone);
  return (shop.platformDeliveryZones || []).some(h => h && h.hour === d.time && (h.periodicZones || []).some(z => norm(z.lieu) === zone));
};

/** Prix brut du plat équivalent chez une autre boutique (même nom, même taille si plusieurs). */
const priceAt = (menu, order) => {
  const prices = Array.isArray(menu?.prices) ? menu.prices : [];
  if (!prices.length) return null;
  const wanted = norm(order.menu?.prices?.[Math.max(0, toNum(order.selectedPriceIndex) - 1)]?.description);
  const p = (wanted && prices.find(x => norm(x.description) === wanted)) || (prices.length === 1 ? prices[0] : null);
  return p ? { price: toNum(p.rawPrice ?? p.price), index: prices.indexOf(p) + 1 } : null;
};

/**
 * Autre boutique relais pour cette commande : même zone et même créneau, même plat
 * disponible, écart (brut × quantité, emballage compris) dans la marge. Pas d'autres extras ni de
 * boissons (la boutique de remplacement ne les a pas forcément). null sinon.
 */
const findAlternative = async (order, excludeIds) => {
  if (hasExtras(order)) return null;
  const settlement = await repos.orderSettlements.getByOrder(order.id);
  const margin = Math.max(0, toNum(settlement?.platformMargin));
  const dish = norm(order.menu?.name || order.menu?.titre);
  let best = null;
  for (const relay of await repos.relayShops.list(200)) {
    if (relay.status !== 'alias' || relay.menuState !== 'menu_created' || excludeIds.includes(relay.fastFoodId)) continue;
    const shop = await repos.fastfoods.getById(relay.fastFoodId).catch(() => null);
    if (!shop || !servesSlot(shop, order)) continue;
    const menu = (await repos.menus.getByFastFood(shop.id)).find(m => norm(m.name || m.titre) === dish && m.status !== 'unavailable');
    const at = menu && priceAt(menu, order);
    if (!at || at.price <= 0) continue;
    const pack = checkedPackaging(order).length ? toNum(shopPackaging(menu.extra)?.prix) : null;
    const delta = (at.price - rawUnitOf(order)) * qtyOf(order) + (pack === null ? 0 : pack - packagingRaw(order));
    if (delta > margin) continue;
    if (!best || delta < best.delta) best = { relay, shop, menu, at, pack, delta };
  }
  return best;
};

/**
 * Bascule la commande vers une autre boutique relais : crédit marchand déplacé (reprise
 * `merchant_debit` sur la première boutique, `merchant_credit` du même montant sur la
 * seconde, même réseau), commande rattachée à la nouvelle boutique et à son plat, nouvelle
 * demande envoyée tout de suite. Renvoie true si la bascule est faite.
 */
const switchTo = async (order, alt, attempt) => {
  const credit = await repos.transactions.findMerchantCreditByOrder(order.id);
  const from = await repos.fastfoods.getById(order.fastFoodId);
  if (credit && credit.amount > 0 && from?.userId && alt.shop.userId) {
    const base = { amount: credit.amount, payBy: 'platform', aggregator: credit.aggregator, network: credit.network, mwTransactionId: credit.mwTransactionId, relatedOrderId: order.id, reason: 'relay_switch' };
    await repos.transactions.create({ ...base, type: 'merchant_debit', userId: from.userId, name: 'Commande passée à une autre boutique', fastFoodId: from.id });
    await repos.transactions.create({ ...base, type: 'merchant_credit', userId: alt.shop.userId, name: 'Commande reçue d’une autre boutique', fastFoodId: alt.shop.id, kioskFee: credit.kioskFee, grossAmount: credit.amount });
  }
  const prices = (order.menu?.prices || []).slice();
  const idx = Math.max(0, toNum(order.selectedPriceIndex) - 1);
  if (prices[idx]) prices[idx] = { ...prices[idx], rawPrice: alt.at.price };
  await repos.orders.update(order.id, { fastFoodId: alt.shop.id, menu: { ...order.menu, id: alt.menu.id, prices }, ...(alt.pack === null ? {} : { extra: setPackagingRaw(order, alt.pack) }), relaySwitchedFrom: order.fastFoodId });
  await repos.relayOrders.create({ orderId: order.id, fastFoodId: alt.shop.id, merchantPhone: alt.relay.merchantPhone, batchKey: `${alt.shop.id}|s|${order.id}`, dueAt: iso(Date.now()), attempt, priceDelta: alt.delta });
  console.log(`[RELAIS] Commande ${order.id} basculée de ${order.fastFoodId} vers ${alt.shop.id} (écart ${alt.delta} F)`);
  // Envoi à la nouvelle boutique sans attendre le prochain passage du job.
  setImmediate(() => exports.tick().catch(e => console.error(`❌ [RELAIS] tick : ${e.message}`)));
  return true;
};

/** Autre point de vente de la même boutique : mêmes plats, mêmes prix, le crédit ne bouge pas. */
const switchOutlet = async (order, request, phone) => {
  await repos.relayOrders.create({ orderId: order.id, fastFoodId: order.fastFoodId, merchantPhone: phone, batchKey: `${order.fastFoodId}|p|${order.id}`, dueAt: iso(Date.now()), attempt: request.attempt + 1, priceDelta: request.priceDelta });
  console.log(`[RELAIS] Commande ${order.id} : autre point de vente`);
  setImmediate(() => exports.tick().catch(e => console.error(`❌ [RELAIS] tick : ${e.message}`)));
  return true;
};

/**
 * Suite possible pour une commande : les autres points de vente (`outlets`) un par un, puis
 * une autre boutique relais (une seule fois). Renvoie la fonction qui fait la bascule, ou null.
 */
const findNext = async (order, request, { outlets }) => {
  const rows = await repos.relayOrders.listByOrder(order.id);
  // Déjà passée à une autre boutique : plus de bascule.
  if (rows.some(r => r.fastFoodId !== request.fastFoodId)) return null;
  const phone = outlets && (await otherPhone(order.fastFoodId, rows.map(r => r.merchantPhone)));
  if (phone) return () => switchOutlet(order, request, phone);
  const alt = await findAlternative(order, rows.map(r => r.fastFoodId));
  return alt && (() => switchTo(order, alt, request.attempt + 1));
};

/**
 * Le marchand actuel ne peut pas (plat indisponible, prix hors marge) : autre point de vente
 * (`outlets`, inutile pour un prix), puis autre boutique relais, sinon annulation.
 */
const switchOrCancel = async (order, request, reason, { outlets = false } = {}) => {
  await repos.relayOrders.update(request.id, { state: 'switched', note: reason }, ['sent', 'waiting']);
  const next = await findNext(order, request, { outlets });
  if (next && (await next())) return 'switched';
  await cancelAndRefund(order, `${reason} ; aucune autre boutique`);
  return 'cancelled';
};
exports.switchOrCancel = switchOrCancel;

// ── 4. Passage du job (chaque minute) ───────────────────────────────────────

exports.tick = async () => {
  const s = await getRelaySettings();
  const now = Date.now();

  // Heure limite atteinte : un message par créneau et par marchand.
  const due = await repos.relayOrders.listByState('waiting', { dueBefore: iso(now) });
  const batches = new Map();
  for (const r of due) batches.set(r.batchKey, [...(batches.get(r.batchKey) || []), r]);
  for (const rows of batches.values()) await sendBatch(rows).catch(e => console.error(`❌ [RELAIS] envoi ${rows[0].batchKey} : ${e.message}`));

  // Sans réponse : relance, bascule, annulation.
  for (const r of await repos.relayOrders.listByState('sent')) {
    try {
      const elapsed = now - new Date(r.sentAt).getTime();
      const order = await repos.orders.getById(r.orderId);
      if (!order || order.status !== 'pending') {
        await repos.relayOrders.update(r.id, { state: 'cancelled', note: 'commande plus en attente' }, ['sent']);
        continue;
      }
      // Après une bascule, chaque marchand a (annulation - bascule) minutes depuis son propre envoi.
      const step = Math.max(1, s.cancelMinutes - s.switchMinutes);
      const switchAfter = r.attempt >= 2 ? step : s.switchMinutes;
      const cancelAfter = r.attempt >= 2 ? step : s.cancelMinutes;
      const canSwitch = elapsed >= switchAfter * MIN && elapsed < (switchAfter + step) * MIN;
      const next = canSwitch ? await findNext(order, r, { outlets: true }) : null;
      if (next) {
        const closed = await repos.relayOrders.update(r.id, { state: 'switched', note: 'sans réponse : bascule' }, ['sent']);
        if (closed) {
          await sayIfOpen(r.merchantPhone, `Désolé, j'annule la commande n°${msg.ref(order)}. Merci.`);
          await next();
        }
      } else if (elapsed >= cancelAfter * MIN) {
        await repos.relayOrders.update(r.id, { state: 'cancelled', note: 'sans confirmation' }, ['sent']);
        await sayIfOpen(r.merchantPhone, `Désolé, j'annule la commande n°${msg.ref(order)}. Merci.`);
        await cancelAndRefund(order, 'aucune confirmation du marchand');
      } else if (!r.remindedAt && elapsed >= s.reminderMinutes * MIN) {
        await repos.relayOrders.update(r.id, { remindedAt: iso(now) }, ['sent']);
        await sayIfOpen(r.merchantPhone, `Bonjour, avez-vous vu ma commande n°${msg.ref(order)} (${msg.plats(forShop(order))}) ? C'est disponible ?`);
      }
    } catch (e) {
      console.error(`❌ [RELAIS] suivi ${r.id} : ${e.message}`);
    }
  }

  // Confirmées : suivi jusqu'à « prête ».
  for (const r of await repos.relayOrders.listByState('confirmed')) {
    const last = new Date(r.lastFollowupAt || r.confirmedAt).getTime();
    if (now - last < s.followupMinutes * MIN) continue;
    const order = await repos.orders.getById(r.orderId).catch(() => null);
    if (!order || ['cancelByUser', 'cancelByFastFood', 'awaitingChoice', 'delivered'].includes(order.status)) {
      await repos.relayOrders.update(r.id, { state: order?.status === 'delivered' ? 'ready' : 'cancelled', note: 'commande close' }, ['confirmed']);
      continue;
    }
    await repos.relayOrders.update(r.id, { lastFollowupAt: iso(now) }, ['confirmed']);
    await sayIfOpen(r.merchantPhone, `La commande n°${msg.ref(order)} est prête ?`);
  }
};

// ── 5. Réponses du marchand (outils de l'agent relais) ──────────────────────

/** Demandes ouvertes d'un marchand, avec leur commande (état montré à l'agent). */
exports.openForPhone = async phone => {
  const rows = await repos.relayOrders.listByPhone(phone, ['sent', 'confirmed'], 30);
  const out = [];
  for (const r of rows) {
    const order = await repos.orders.getById(r.orderId).catch(() => null);
    if (order) out.push({ r, order });
  }
  return out;
};

/** Dernières demandes closes (réponse tardive : « commande annulée »). */
exports.recentClosedForPhone = async phone => {
  const rows = await repos.relayOrders.listByPhone(phone, ['switched', 'cancelled', 'ready'], 10);
  const out = [];
  for (const r of rows) {
    const order = await repos.orders.getById(r.orderId).catch(() => null);
    if (order) out.push({ r, order });
  }
  return out;
};

/** Demande ouverte de ce marchand pour un numéro de commande (n°, ou fin de l'id). */
const findOpen = (exports.findOpen = async (phone, ref, states) => {
  const wanted = String(ref || '').replace(/^n°\s*/i, '').trim().toUpperCase();
  for (const x of await exports.openForPhone(phone)) {
    if (!states.includes(x.r.state)) continue;
    if (msg.ref(x.order).toUpperCase() === wanted || msg.shortRef(x.order) === wanted) return x;
  }
  return null;
});

/** Numéro de paiement : E.164, ajouté aux numéros de la boutique s'il est nouveau. */
const payoutNumberOf = async (fastFood, raw) => {
  const { defaultCountryCode } = await getOtpSettings();
  const known = await repos.payoutNumbers.listByUser(fastFood.userId);
  const phone = raw ? normalizePhoneNumber(String(raw), defaultCountryCode) : known[0]?.phoneNumber || null;
  if (!phone) return { error: raw ? `Numéro invalide : ${raw}` : 'Aucun numéro de paiement enregistré : demande-le au marchand.' };
  if (!known.some(n => n.phoneNumber === phone)) await repos.payoutNumbers.markVerified(fastFood.userId, phone);
  return { phone, known: known.map(n => n.phoneNumber) };
};
exports.payoutNumbersOf = async fastFoodId => {
  const shop = await repos.fastfoods.getById(fastFoodId);
  return shop?.userId ? (await repos.payoutNumbers.listByUser(shop.userId)).map(n => n.phoneNumber) : [];
};

/**
 * Le marchand confirme la disponibilité : numéro de paiement confirmé, versement, commande
 * « en cours ». Le premier qui confirme gagne (demande relue dans l'état `sent`).
 */
exports.confirmAvailable = async (phone, ref, payoutPhone) => {
  const x = await findOpen(phone, ref, ['sent']);
  if (!x) return { error: `Aucune commande n°${ref} en attente chez ce marchand (déjà annulée ou passée ailleurs : dis-lui qu'elle est annulée).` };
  const fastFood = await repos.fastfoods.getById(x.order.fastFoodId);
  const num = await payoutNumberOf(fastFood, payoutPhone);
  if (num.error) return { error: num.error };
  const won = await repos.relayOrders.update(x.r.id, { state: 'confirmed', confirmedAt: iso(Date.now()), payoutPhone: num.phone }, ['sent']);
  if (!won) return { error: `La commande n°${ref} n'est plus en attente.` };
  const { advance } = require('../whatsapp/ai/pendingActions.service');
  const err = x.order.status === 'pending' ? await advance(x.order, 'processing', fastFood) : null;
  const { payRelayMerchant } = require('./relayPayout.service');
  const payout = await payRelayMerchant(x.order, fastFood, { phone: num.phone, priceDelta: x.r.priceDelta });
  return { ok: true, commande: msg.ref(x.order), statut: err ? `non avancée (${err})` : 'en cours', versement: payout.status === 'pending' ? `${payout.sentAmount} F envoyés au ${payout.phone}` : payout.message };
};

/**
 * Le marchand annonce un prix plus cher pour le plat d'une commande. Écart dans la marge de
 * la commande : accepté (versé en plus à la confirmation, prix du plat mis à jour) ; sinon
 * autre boutique ou annulation.
 */
exports.reportPrice = async (phone, ref, newUnitPrice) => {
  const x = await findOpen(phone, ref, ['sent']);
  if (!x) return { error: `Aucune commande n°${ref} en attente chez ce marchand.` };
  const unit = Math.round(toNum(newUnitPrice));
  if (unit <= 0) return { error: 'Prix invalide.' };
  const delta = (unit - rawUnitOf(x.order)) * qtyOf(x.order);
  if (delta <= 0) return { ok: true, info: 'Prix égal ou plus bas : rien ne change pour ce client, demande-lui de confirmer.' };
  const settlement = await repos.orderSettlements.getByOrder(x.order.id);
  const margin = Math.max(0, toNum(settlement?.platformMargin));
  if (x.r.priceDelta + delta <= margin) {
    await repos.relayOrders.update(x.r.id, { priceDelta: x.r.priceDelta + delta, note: `prix ${unit} F accepté` }, ['sent']);
    // Prix dû figé sur la commande : le même prix annoncé deux fois n'est compté qu'une fois.
    const idx = Math.max(0, toNum(x.order.selectedPriceIndex) - 1);
    const prices = (x.order.menu?.prices || []).map((p, i) => (i === idx ? { ...p, rawPrice: unit } : p));
    await repos.orders.update(x.order.id, { menu: { ...x.order.menu, prices } });
    await updateMenuPrice(x.order, unit);
    return { ok: true, accepte: true, info: 'Supplément accepté. Demande-lui de confirmer la disponibilité et son numéro de paiement.' };
  }
  const outcome = await switchOrCancel(x.order, x.r, `prix ${unit} F hors marge`);
  return { ok: true, accepte: false, resultat: outcome, info: "Dis-lui simplement que tu n'en prends pas cette fois-ci, merci." };
};

/** Prix du plat de la boutique relais mis à jour (prochaines commandes). Ne lève jamais. */
const updateMenuPrice = async (order, unit) => {
  try {
    const menu = await repos.menus.getById(order.menu?.id);
    if (!menu || menu.fastFoodId !== order.fastFoodId) return;
    const idx = Math.max(0, toNum(order.selectedPriceIndex) - 1);
    const prices = (menu.prices || []).map((p, i) => (i === idx ? { ...p, price: unit } : p));
    const { updateMenuService } = require('../menu/updateMenu.service');
    await updateMenuService(menu.id, { prices });
  } catch (e) {
    console.warn(`⚠️ [RELAIS] prix du plat non mis à jour (${order.id}) : ${e.message}`);
  }
};

/** Plat indisponible : autre point de vente, autre boutique ou annulation. */
exports.reportUnavailable = async (phone, ref) => {
  const x = await findOpen(phone, ref, ['sent']);
  if (!x) return { error: `Aucune commande n°${ref} en attente chez ce marchand.` };
  const outcome = await switchOrCancel(x.order, x.r, 'plat indisponible', { outlets: true });
  return { ok: true, resultat: outcome, info: 'Remercie-le simplement.' };
};

/** Commande prête : « terminée », le livreur de la plateforme prend la suite. */
exports.markReady = async (phone, ref) => {
  const x = await findOpen(phone, ref, ['confirmed']);
  if (!x) return { error: `Aucune commande n°${ref} confirmée chez ce marchand.` };
  const fastFood = await repos.fastfoods.getById(x.order.fastFoodId);
  const { advance } = require('../whatsapp/ai/pendingActions.service');
  const err = ['pending', 'processing'].includes(x.order.status) ? await advance(x.order, 'finished', fastFood) : null;
  if (err) return { error: `Statut non mis à jour : ${err}` };
  await repos.relayOrders.update(x.r.id, { state: 'ready', readyAt: iso(Date.now()) }, ['confirmed']);
  return { ok: true, commande: msg.ref(x.order), info: 'Remercie-le : notre livreur passe la récupérer avec ce numéro.' };
};
