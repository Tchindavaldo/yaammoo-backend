// ============================================================================
// receiptCheck.service — Livraison validée SANS scan (boutique WhatsApp)
// ============================================================================
// Cas (décision du 20/12/2026) : le livreur arrive, le téléphone du client est éteint, le QR
// ne peut pas être scanné. Le livreur repart, la commande reste `delivering`. Ensuite :
//   1. claim   : le marchand réclame, par l'agent de sa boutique WhatsApp (outil
//                claim_unscanned), des commandes d'un jour restées « en livraison » ->
//                `claimed` ; alerte aux super-admins avec la part de la boutique ;
//   2. ask     : le super-admin fait poser la question au client (action admin receipt_ask) ->
//                `asked` : message du support dans l'app (fil « Confirmation de réception »),
//                notification avec Oui / Non (page Notifications), template WhatsApp
//                (clientReceipt.service) ;
//   3. answer  : le client répond (Oui / Non de la notification : POST
//                /order/:orderId/receipt-check ; par écrit à l'agent du support : outil
//                confirm_receipt ; boutons WhatsApp) -> `confirmed` | `denied` ; super-admins
//                prévenus (alerte) ;
//   4. release : le super-admin libère (action admin receipt_release) les commandes
//                `confirmed` SEULEMENT -> `delivered` (updateOrders `viaClientConfirmation`)
//                puis versement comme après un scan (confirmDelivery.payoutOf) -> `released`.
//   `denied` ou sans réponse : rien ne bouge, le super-admin décide (order_cancel, ou relance).
// État dans `order.receiptCheck` (extra_data, aucune migration) :
//   { status: claimed | asked | confirmed | denied | released, claimedAt, claimedBy?,
//     askedAt?, threadId?, waPhone?, waSent?, answeredAt?, answeredVia?: app | chat | whatsapp,
//     releasedAt?, payout? }
// Un scan du QR entre-temps livre la commande normalement : la réclamation est alors ignorée.
// Doc : architecture/orders.md (« Livraison sans scan »).
// ============================================================================
const repos = require('../../repositories');
const { getIO } = require('../../socket');
const { reliableEmit } = require('../../utils/reliableEmit');
const msg = require('../whatsapp/merchantMessages');
const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');
const { askClient } = require('./receiptCheckNotify');

const OPEN = ['claimed', 'asked', 'confirmed', 'denied'];
const ASKABLE = ['claimed', 'asked'];
const ANSWERABLE = ['asked', 'confirmed', 'denied'];
const LABEL = {
  claimed: 'réclamée par la boutique, client pas encore interrogé',
  asked: 'question posée au client, sans réponse',
  confirmed: 'le client confirme l’avoir reçue : à libérer',
  denied: 'le client dit ne PAS l’avoir reçue',
};
const nowIso = () => new Date().toISOString();
const when = iso => (iso ? new Date(iso).toLocaleString('fr-FR', { timeZone: 'Africa/Douala', dateStyle: 'short', timeStyle: 'short' }) : null);

exports.OPEN = OPEN;

/** Commande à jour poussée au client et au marchand (donnée complète, R24). */
const emitOrder = async order => {
  try {
    const io = getIO();
    await reliableEmit(io, order.userId, 'userOrderUpdated', { data: order });
    const shop = await repos.fastfoods.getById(order.fastFoodId);
    if (shop?.userId) {
      const { toMerchantViewOne } = require('./toMerchantView');
      await reliableEmit(io, shop.userId, 'fastFoodOrderUpdated', { data: await toMerchantViewOne(order) });
    }
  } catch (e) {
    console.warn('[receiptCheck] emit :', e.message);
  }
};

/** Fusionne `patch` dans `receiptCheck`, seulement si la commande a encore le statut `expected`. */
const save = async (order, patch, expected = 'delivering') => {
  const updated = await repos.orders.update(order.id, { receiptCheck: { ...(order.receiptCheck || {}), ...patch } }, { expectedStatus: expected });
  if (updated) await emitOrder(updated);
  return updated;
};

/** Part de la boutique (vue marchand, `total`) par commande. */
const merchantAmounts = async orders => {
  const { toMerchantView } = require('./toMerchantView');
  const views = orders.length ? await toMerchantView(orders.map(o => ({ ...o }))) : [];
  return new Map(views.map(o => [o.id, Math.round(Number(o.total) || 0)]));
};

const shopNames = async orders => {
  const out = new Map();
  for (const id of new Set(orders.map(o => o.fastFoodId))) out.set(id, (await repos.fastfoods.getById(id).catch(() => null))?.name || id);
  return out;
};

/**
 * 1. Le marchand réclame des commandes livrées sans scan. `orderIds` : commandes des boutiques
 * `shops` (numéro WhatsApp `phone`). -> { claimed: [{ ref, partBoutiqueFcfa }], refused: [{ ref, raison }] }
 */
exports.claim = async ({ shops, orderIds, phone }) => {
  const shopIds = new Set((shops || []).map(s => s.id));
  const done = [];
  const refused = [];
  for (const id of orderIds || []) {
    const o = await repos.orders.getById(id).catch(() => null);
    if (!o || !shopIds.has(o.fastFoodId)) refused.push({ ref: id, raison: 'commande introuvable dans la boutique' });
    else if (o.status !== 'delivering') refused.push({ ref: msg.ref(o), raison: `commande ${msg.statusLabel(o.status)}, pas en livraison` });
    else if (OPEN.includes(o.receiptCheck?.status)) refused.push({ ref: msg.ref(o), raison: o.receiptCheck.status === 'denied' ? "le client dit ne pas l'avoir reçue : l'équipe Yaammoo décide" : 'déjà réclamée' });
    else {
      const saved = await repos.orders.update(o.id, { receiptCheck: { status: 'claimed', claimedAt: nowIso(), claimedBy: phone || null } }, { expectedStatus: 'delivering' });
      if (saved) {
        await emitOrder(saved);
        done.push(saved);
      } else refused.push({ ref: msg.ref(o), raison: 'statut changé entre-temps' });
    }
  }
  if (!done.length) return { claimed: [], refused };

  const amounts = await merchantAmounts(done);
  const names = await shopNames(done);
  const total = done.reduce((s, o) => s + (amounts.get(o.id) || 0), 0);
  const lines = done.map(o => `n°${msg.ref(o)} · ${names.get(o.fastFoodId)} · ${msg.plats(o)} · ${msg.livraison(o)} · part boutique ${amounts.get(o.id) ?? '?'} F`);
  await alertAdmins({
    source: 'merchant',
    sourcePhone: phone || null,
    fastFoodId: done[0].fastFoodId,
    who: `Boutique ${[...new Set(names.values())].join(', ')}`,
    summary: `réclame ${done.length} commande(s) livrée(s) sans scan du QR (client injoignable), ${total} F pour la boutique`,
    details: `${lines.join('\n')}\nÀ faire : faire confirmer la réception au client (receipt_ask), puis libérer les commandes confirmées (receipt_release).`,
  });
  return { claimed: done.map(o => ({ ref: msg.ref(o), partBoutiqueFcfa: amounts.get(o.id) ?? null })), refused };
};

/** Réclamations en cours (commandes encore « en livraison »), pour l'agent admin. */
exports.listOpen = async () => {
  const orders = (await repos.orders.listByReceiptCheck(OPEN)).filter(o => o.status === 'delivering');
  const amounts = await merchantAmounts(orders);
  const names = await shopNames(orders);
  return orders.map(o => ({
    orderId: o.id,
    numero: msg.ref(o),
    boutique: names.get(o.fastFoodId),
    plats: msg.plats(o),
    livraison: msg.livraison(o),
    partBoutiqueFcfa: amounts.get(o.id) ?? null,
    etat: LABEL[o.receiptCheck.status],
    reclameeLe: when(o.receiptCheck.claimedAt),
    questionPoseeLe: when(o.receiptCheck.askedAt),
    reponseLe: when(o.receiptCheck.answeredAt),
    reponseVia: o.receiptCheck.answeredVia || null,
  }));
};

/** Commandes `orderIds` relues, avec la raison de celles qu'on écarte (`ok(o)` -> null ou raison). */
const pick = async (orderIds, ok) => {
  const kept = [];
  const lines = [];
  for (const id of orderIds || []) {
    const o = await repos.orders.getById(id).catch(() => null);
    const why = !o ? 'introuvable' : ok(o);
    if (why) lines.push(`n°${o ? msg.ref(o) : id} : ${why}.`);
    else kept.push(o);
  }
  return { kept, lines };
};

/** Contrôle d'une proposition admin (avant les boutons Confirmer / Annuler). */
exports.checkAsk = async orderIds => pick(orderIds, o => (o.status !== 'delivering' ? `déjà ${msg.statusLabel(o.status)}` : !ASKABLE.includes(o.receiptCheck?.status) ? 'pas de réclamation en attente de question' : null));
exports.checkRelease = async orderIds => pick(orderIds, o => (o.status !== 'delivering' ? `déjà ${msg.statusLabel(o.status)}` : o.receiptCheck?.status !== 'confirmed' ? 'réception pas confirmée par le client' : null));

/** 2. Question au client (app, chat du support, WhatsApp). Renvoie le compte rendu. */
exports.ask = async orderIds => {
  const { kept, lines } = await exports.checkAsk(orderIds);
  const names = await shopNames(kept);
  const byClient = new Map();
  for (const o of kept) byClient.set(o.userId, [...(byClient.get(o.userId) || []), o]);
  for (const [, orders] of byClient) {
    const sent = await askClient(orders, names);
    for (const o of orders) {
      const r = sent.get(o.id) || {};
      await save(o, { status: 'asked', askedAt: nowIso(), threadId: r.threadId || null, waPhone: r.waPhone || null, waSent: !!r.waSent });
      lines.push(`n°${msg.ref(o)} : question envoyée au client (notification et chat de l'app${r.waSent ? ', WhatsApp' : ', WhatsApp non envoyé'}).`);
    }
  }
  return lines.join('\n') || 'Aucune commande.';
};

/**
 * 3. Réponse du client. `via` : app | chat (compte `userId`) ou whatsapp (numéro `phone`,
 * celui de la question). -> { ok, status } ou { error }
 */
exports.answer = async ({ orderId, received, via, userId, phone }) => {
  const o = await repos.orders.getById(orderId).catch(() => null);
  const mine = o && (via === 'whatsapp' ? !!phone && phone === o.receiptCheck?.waPhone : !!userId && userId === o.userId);
  if (!mine) return { error: 'Commande introuvable.', httpStatus: 404 };
  if (o.status === 'delivered') return { error: 'Cette commande est déjà marquée livrée, merci.', httpStatus: 409 };
  if (o.status !== 'delivering' || !ANSWERABLE.includes(o.receiptCheck?.status)) return { error: 'Aucune question de réception en cours pour cette commande.', httpStatus: 409 };
  const status = received ? 'confirmed' : 'denied';
  const saved = await save(o, { status, answeredAt: nowIso(), answeredVia: via });
  if (!saved) return { error: 'La commande a changé entre-temps.', httpStatus: 409 };
  const shop = (await shopNames([o])).get(o.fastFoodId);
  await alertAdmins({
    source: 'support',
    threadId: o.receiptCheck?.threadId || null,
    fastFoodId: o.fastFoodId,
    who: `Client de la commande n°${msg.ref(o)} (${shop})`,
    summary: received ? 'confirme avoir reçu sa commande livrée sans scan : à libérer (receipt_release)' : 'dit ne PAS avoir reçu sa commande livrée sans scan',
    details: `Commande n°${msg.ref(o)} · ${msg.plats(o)} · réponse par ${via}.`,
  });
  return { ok: true, status, order: saved };
};

/** 4. Libération par le super-admin : « livrée » puis versement, comme après un scan. Compte rendu. */
exports.release = async orderIds => {
  const { kept, lines } = await exports.checkRelease(orderIds);
  const { updateOrders } = require('./updateOrders.service');
  const { payoutOf } = require('./confirmDelivery.service');
  const { notifyDelivered } = require('../whatsapp/merchantTemplates.service');
  for (const o of kept) {
    const fastFood = await repos.fastfoods.getById(o.fastFoodId);
    const r = await updateOrders([{ id: o.id, fastFoodId: o.fastFoodId }], fastFood?.userId, null, { expectedStatus: 'delivering', viaClientConfirmation: true });
    if (!r?.success) {
      lines.push(`n°${msg.ref(o)} : échec (${r?.message || 'validation impossible'}).`);
      continue;
    }
    console.log(`✅ [LIVRAISON] Commande ${o.id} livrée (réception confirmée par le client, sans scan)`);
    const delivered = (await repos.orders.getById(o.id)) || o;
    if (fastFood?.whatsappOrders === true) notifyDelivered(delivered).catch(e => console.error(`❌ [WHATSAPP] yam_commande_livree ${o.id} : ${e.message}`));
    const payout = await payoutOf(delivered, fastFood);
    await save(delivered, { status: 'released', releasedAt: nowIso(), payout: payout?.status || null }, 'delivered');
    const p = !payout
      ? 'pas de versement automatique (boutique de l’app : la part est dans son portefeuille)'
      : payout.status === 'pending'
        ? `versement lancé : ${payout.sentAmount} F vers ${payout.phone}${payout.uncertain ? ' (issue incertaine, à vérifier)' : ''}`
        : payout.status === 'skipped'
          ? `rien versé (${payout.message})`
          : `versement NON fait (${payout.message}), à faire à la main`;
    lines.push(`n°${msg.ref(o)} : livrée, ${p}.`);
  }
  return lines.join('\n') || 'Aucune commande.';
};

/** Questions de réception en cours d'un client (état de l'agent du support). */
exports.pendingForUser = async userId => {
  const orders = ((await repos.orders.getByUser(userId)) || []).filter(o => o.status === 'delivering' && o.receiptCheck?.status === 'asked');
  const names = await shopNames(orders);
  return orders.map(o => ({ numero: msg.ref(o), boutique: names.get(o.fastFoodId), plats: msg.plats(o) }));
};

/** Commande du client par son n° (réponse écrite à l'agent du support). */
exports.findClientOrder = async (userId, ref) => {
  const clean = String(ref || '').replace(/^n°/i, '').trim().toUpperCase();
  const orders = (await repos.orders.getByUser(userId)) || [];
  return orders.find(o => o.id.toUpperCase() === clean || msg.ref(o).toUpperCase() === clean || msg.shortRef(o) === clean) || null;
};
