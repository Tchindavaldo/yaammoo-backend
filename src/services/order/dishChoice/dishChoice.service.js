// ============================================================================
// dishChoice.service — Le client choisit un autre plat, annule, ou ne répond pas
// ============================================================================
// Choisir : la commande déjà payée passe chez l'autre restaurant, sans nouveau paiement.
//   1. plat relu en direct (prix, stock, créneau, règlement simulé)
//   2. proposition prise en base (open -> chosen), puis commande déplacée (awaitingChoice -> pending)
//   3. différence rendue sur le numéro qui a payé ; crédit repris au premier restaurant
//      (`order_refunds` kind 'choice', unique par commande)
//   4. nouveau règlement et crédit du nouveau restaurant, puis envoi normal de la commande
// Annuler / délai passé / plus aucun plat : annulation habituelle, remboursement complet.
// Tout échec d'argent part dans `app_errors`. Doc : architecture/dish-choice.md.
// ============================================================================
const repos = require('../../../repositories');
const { getIO } = require('../../../socket');
const { reliableEmit } = require('../../../utils/reliableEmit');
const { getPricingSettings } = require('../../settings/settings.service');
const { realPaymentFeesOf } = require('../../pricing/paymentFees');
const { planCancel, executeRefund } = require('../orderCancel.service');
const { settleDeliveryService } = require('../settleDelivery.service');
const { creditMerchantForItem } = require('../../transaction/creditMerchant.service');
const { assignRank } = require('../rankQueue.service');
const { toMerchantView } = require('../toMerchantView');
const { buildTransitionNotif } = require('../orderTransitionNotif');
const { notifyOrderEvent } = require('../../notification/helpers/notifyOrderEvent');
const { rebuildOption } = require('./findDishes');
const { toView, emitChoice, visibleOptions } = require('./choiceView');
const { dropOption, closeAsks } = require('./dishAsks.service');
const { startChoice, notifyRefunded } = require('./dishNotify');

const fail = (status, message, extra = {}) => ({ ok: false, status, message, ...extra });
const viewOf = async choice => toView(choice, choice.trial ? [] : await repos.dishAsks.listByChoice(choice.id));

/** Proposition du client connecté. */
exports.getChoice = async (choiceId, userId) => {
  const choice = await repos.dishChoices.getById(choiceId);
  if (!choice || choice.userId !== userId) return fail(404, 'Proposition introuvable.');
  return { ok: true, choice: await viewOf(choice) };
};

const moneyError = (order, code, message, context = {}) =>
  repos.appErrors.record({ scope: 'dish_choice', code, message, orderId: order.id, userId: order.userId, fastFoodId: order.fastFoodId, context }).catch(e => console.error(`❌ [dishChoice] ${code} ${order.id} : ${message} (${e.message})`));

/** Différence rendue au client, crédit repris au restaurant qui a annulé. */
async function moveMoney({ oldOrder, newOrder, plan }) {
  const difference = Math.max(0, plan.base - newOrder.total);
  const pricing = await getPricingSettings();
  const payment = { aggregator: plan.credit.aggregator, network: plan.credit.network, mwTransactionId: plan.credit.mwTransactionId };
  // Le restaurant qui annule paie les frais du remboursement réellement fait, pas ceux de toute la commande.
  const fees = realPaymentFeesOf(difference, pricing, payment) ?? 0;
  try {
    await executeRefund({ order: oldOrder, plan: { ...plan, base: difference, amount: difference, fees, feesKept: 0, merchantDebit: Math.max(0, plan.merchantDebit - plan.fees + fees) }, kind: 'choice' });
  } catch (e) {
    await moneyError(oldOrder, 'difference_failed', `Autre plat choisi : différence de ${difference} F non rendue et crédit du premier restaurant non repris (${e.message}). À régulariser à la main.`, { difference });
  }
  const settled = await settleDeliveryService({ orders: [newOrder], payment, noOffer: true });
  if (settled.error || !settled.settlements.length) {
    // Sans nouveau règlement, l'ancien est encore en base : surtout pas de crédit.
    await moneyError(newOrder, 'settlement_failed', `Autre plat choisi : règlement non enregistré (${settled.error || 'aucune ligne'}), restaurant NON crédité. À régulariser à la main.`, { total: newOrder.total });
    return difference;
  }
  await creditMerchantForItem({ item: newOrder, clientUserId: newOrder.userId, payment, orderId: newOrder.id }).catch(e => moneyError(newOrder, 'credit_failed', `Autre plat choisi : restaurant NON crédité (${e.message}). À régulariser à la main.`));
  return difference;
}

/** Envoi au nouveau restaurant, comme une commande qui vient d'être payée. */
async function sendToShop(order) {
  const shop = await repos.fastfoods.getById(order.fastFoodId);
  const io = getIO();
  const orders = await toMerchantView([order]);
  await require('../../whatsapp/merchantOrders.service').notifyNewOrders(shop.id, orders);
  await reliableEmit(io, shop.userId, 'newFastFoodOrders', { message: 'Nouvelle commande', data: orders });
  const notif = buildTransitionNotif({ prevStatus: 'pendingToBuy', newStatus: 'pending', order: orders[0], merchantUserId: shop.userId });
  if (notif) await notifyOrderEvent({ ...notif, body: `${notif.body}. Vous pouvez préparer.`, audience: 'merchant' });
}

exports.choose = async (choiceId, userId, { key, drinks = [] } = {}) => {
  const choice = await repos.dishChoices.getById(choiceId);
  if (!choice || choice.userId !== userId) return fail(404, 'Proposition introuvable.');
  if (choice.trial) return fail(409, "Notification d'essai : aucune commande n'est passée.");
  if (choice.state !== 'open' || Date.parse(choice.expiresAt) <= Date.now()) return fail(409, 'Cette proposition est terminée.', { choice: await viewOf(choice) });
  const asks = await repos.dishAsks.listByChoice(choice.id);
  const option = visibleOptions(choice, asks).find(o => o.key === key);
  if (!option) return fail(409, "Ce plat n'est plus disponible. Choisissez-en un autre.", { choice: toView(choice, asks) });

  const oldOrder = await repos.orders.getById(choice.orderId);
  if (oldOrder?.status !== 'awaitingChoice') return fail(409, 'Cette commande ne peut plus être changée.');
  const plan = await planCancel(oldOrder, 'fastfood');
  if (plan.none || plan.manual) return fail(409, 'Cette commande ne peut plus être changée.');
  const payment = { aggregator: plan.credit.aggregator, network: plan.credit.network };
  const built = await rebuildOption({ order: oldOrder, option, budget: plan.base, payment, drinksPick: drinks });
  if (!built) {
    // Avec une autre boisson, c'est peut-être elle qui manque : le plat reste proposé.
    if (drinks.length && (await rebuildOption({ order: oldOrder, option, budget: plan.base, payment }))) return fail(409, "Cette boisson n'est plus disponible. Choisissez-en une autre, ou sans boisson.");
    await dropOption(choice, option);
    return fail(409, "Ce plat vient de ne plus être disponible. Choisissez-en un autre.", { choice: await viewOf(await repos.dishChoices.getById(choice.id)) });
  }

  // Une seule issue par proposition : choix, annulation et délai se disputent cette ligne.
  const closed = await repos.dishChoices.update(choice.id, { state: 'chosen', chosenKey: option.key, closedAt: new Date().toISOString() }, { fromState: 'open' });
  if (!closed) return fail(409, 'Cette proposition est terminée.');

  const { fastFoodId, menu, selectedPriceIndex, extra, drink, delivery, total, deliveryBy } = built.order;
  let moved = null;
  try {
    moved = await repos.orders.update(
      oldOrder.id,
      { fastFoodId, menu, selectedPriceIndex, extra, drink, delivery, total, deliveryBy, status: 'pending', needsReview: false, bonusCode: null, deliveryOffer: null, relaySentAt: null, driverId: null, replacedShopId: oldOrder.fastFoodId },
      { expectedStatus: 'awaitingChoice' }
    );
  } catch (e) {
    console.error(`❌ [dishChoice] déplacement ${oldOrder.id} : ${e.message}`);
  }
  if (!moved) {
    await repos.dishChoices.update(choice.id, { state: 'open', chosenKey: null }, { fromState: 'chosen' });
    return fail(409, "Le plat n'a pas pu être pris. Réessayez.");
  }

  const refund = await moveMoney({ oldOrder, newOrder: moved, plan });
  // L'argent est réglé : la suite ne doit plus faire échouer le choix du client.
  const step = (what, fn) => Promise.resolve().then(fn).catch(e => console.error(`❌ [dishChoice] ${what} ${moved.id} : ${e.message}`));
  await step('stock', async () => {
    const m = await repos.menus.getById(menu.id);
    if (typeof m?.stock === 'number') await repos.menus.updateStock(m.id, Math.max(0, m.stock - (Number(moved.quantity) || 1)));
  });
  await step('rang', () => assignRank({ fastFoodId, deliveryDate: delivery?.date || new Date().toISOString().split('T')[0], status: 'pending', orderRef: moved.id }));
  const fresh = await repos.orders.getById(moved.id);
  await step('envoi', () => sendToShop(fresh));
  await step('client', () => reliableEmit(getIO(), userId, 'userOrderUpdated', { data: fresh }));
  await step('demandes', () => closeAsks(closed, option.key));
  await step('paniers', () => require('../repriceCart.service').repriceCartsForShops([oldOrder.fastFoodId, fastFoodId]));
  const view = await emitChoice(closed);
  return { ok: true, message: "C'est commandé.", refund, order: fresh, choice: view };
};

/** Annulation et remboursement complet, livraison comprise. */
exports.closeWithRefund = async (choice, state, { noDish = false } = {}) => {
  const closed = await repos.dishChoices.update(choice.id, { state, closedAt: new Date().toISOString() }, { fromState: 'open' });
  if (!closed) return fail(409, 'Cette proposition est terminée.');
  if (!closed.trial) {
    const order = await repos.orders.getById(closed.orderId);
    const { updateOrders } = require('../updateOrders.service');
    const r = order?.status === 'awaitingChoice' ? await updateOrders([{ id: order.id, fastFoodId: order.fastFoodId, status: 'cancelByFastFood' }], order.userId, null, { noChoice: true, quiet: true }) : { success: false, message: `statut ${order?.status}` };
    if (!r.success) {
      await moneyError(order || { id: closed.orderId, userId: closed.userId, fastFoodId: closed.fastFoodId }, 'refund_failed', `Proposition terminée mais commande non annulée ni remboursée : ${r.message}. À régulariser à la main.`);
      return fail(500, "L'annulation n'a pas abouti. Notre équipe est prévenue.");
    }
    await closeAsks(closed).catch(e => console.error(`❌ [dishChoice] demandes ${closed.id} : ${e.message}`));
    if (state === 'expired') await notifyRefunded(closed, { noDish });
  }
  return { ok: true, message: 'Commande annulée. Vous êtes remboursé en entier.', choice: await emitChoice(closed) };
};

exports.cancel = async (choiceId, userId) => {
  const choice = await repos.dishChoices.getById(choiceId);
  if (!choice || choice.userId !== userId) return fail(404, 'Proposition introuvable.');
  if (choice.trial) return fail(409, "Notification d'essai : il n'y a rien à rembourser.");
  return exports.closeWithRefund(choice, 'cancelled');
};

/** Chaque minute (utils/relayOrdersJob) : notifications non parties, délais passés. */
exports.tick = async () => {
  for (const c of await repos.dishChoices.listOpen({ expiredAt: new Date().toISOString() })) {
    await exports.closeWithRefund(c, 'expired').catch(e => console.error(`❌ [dishChoice] délai ${c.id} : ${e.message}`));
  }
  for (const c of await repos.dishChoices.listOpen({ notNotified: true })) {
    await startChoice(c).catch(e => console.error(`❌ [dishChoice] reprise ${c.id} : ${e.message}`));
  }
};
