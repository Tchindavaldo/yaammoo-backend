// ============================================================================
// dishChoice/openChoice — Le restaurant annule : préparer puis ouvrir la proposition
// ============================================================================
// prepareChoice : lecture seule, AVANT la transition. Renvoie `{ plan, options }` si au moins un
//   plat proche existe ; null sinon (annulation et remboursement habituels). Ne lève jamais.
// openChoice : après la transition vers `awaitingChoice`. Crée la ligne, interroge les
//   restaurants, prévient le client. En cas d'échec, la commande est annulée et remboursée.
// Utilisé par updateOrders.service. Doc : architecture/dish-choice.md.
// ============================================================================
const repos = require('../../../repositories');
const { planCancel } = require('../orderCancel.service');
const { getRelaySettings } = require('../../settings/settings.service');
const { toNumber } = require('../../pricing/deliveryPricing');
const { findDishes, sizeOf, qtyOf } = require('./findDishes');

/** Rappel de la commande de départ, gardé avec la proposition. */
const previousOf = (order, shop) => {
  const price = toNumber(order.menu?.prices?.[Math.max(0, toNumber(order.selectedPriceIndex) - 1)]?.price);
  return {
    name: order.menu?.name || order.menu?.titre || 'Plat',
    image: order.menu?.coverImage || order.menu?.images?.[0] || null,
    size: sizeOf(order) || null,
    quantity: qtyOf(order.quantity),
    price: price * qtyOf(order.quantity),
    shopName: shop?.name || shop?.nom || 'Le restaurant',
    shopImage: shop?.image || null,
    delivery: { date: order.delivery?.date || null, time: order.delivery?.time || null, type: order.delivery?.type || null, zone: order.delivery?.zone || null, prix: toNumber(order.delivery?.prix) },
    items: [
      ...(order.extra || []).filter(e => e?.status === true).map(e => ({ kind: 'extra', name: e.name, quantity: 1, amount: toNumber(e.prix) })),
      ...(order.drink || []).filter(d => d?.status === true).map(d => ({ kind: 'drink', name: d.name, quantity: qtyOf(d.quantite), amount: toNumber(d.prix) * qtyOf(d.quantite) })),
    ],
  };
};

exports.prepareChoice = async order => {
  try {
    if (order.delivery?.status !== true || order.cancelRequest?.status === 'pending') return null;
    if (await repos.dishChoices.getByOrder(order.id)) return null; // une seule proposition par commande
    const plan = await planCancel(order, 'fastfood');
    // Course gardée pour un départ encore ouvert : l'argent est lié à d'autres commandes.
    if (plan.none || plan.manual || plan.base <= 0 || plan.courseKept > 0) return null;
    const tried = (await repos.relayOrders.listByOrder(order.id).catch(() => [])).map(r => r.fastFoodId);
    const payment = { aggregator: plan.credit.aggregator, network: plan.credit.network };
    const options = await findDishes({ order, budget: plan.base, payment, excludeShops: tried });
    return options.length ? { budget: plan.base, options } : null;
  } catch (e) {
    console.error(`❌ [dishChoice] recherche pour ${order?.id} : ${e.message}`);
    return null;
  }
};

exports.openChoice = async (order, prepared) => {
  const { choiceMinutes } = await getRelaySettings();
  try {
    const shop = await repos.fastfoods.getById(order.fastFoodId);
    const choice = await repos.dishChoices.create({
      orderId: order.id,
      userId: order.userId,
      fastFoodId: order.fastFoodId,
      budget: prepared.budget,
      options: prepared.options,
      previous: previousOf(order, shop),
      expiresAt: new Date(Date.now() + choiceMinutes * 60e3).toISOString(),
    });
    if (!choice) throw new Error('proposition déjà ouverte');
    // Demandes aux restaurants et notification : hors de la réponse au restaurant qui annule.
    // Le job reprend ce qui n'est pas parti (redémarrage entre-temps).
    setImmediate(() => require('./dishNotify').startChoice(choice).catch(e => console.error(`❌ [dishChoice] départ ${choice.id} : ${e.message}`)));
    return choice;
  } catch (e) {
    console.error(`❌ [dishChoice] ouverture pour ${order.id} : ${e.message}`);
    const { updateOrders } = require('../updateOrders.service');
    const r = await updateOrders([{ id: order.id, fastFoodId: order.fastFoodId, status: 'cancelByFastFood' }], order.userId, null, { noChoice: true });
    if (!r.success) await repos.appErrors.record({ scope: 'dish_choice', code: 'open_failed', message: `Commande non disponible ni remboursée : ${r.message}. À régulariser à la main.`, orderId: order.id, userId: order.userId, fastFoodId: order.fastFoodId, context: { error: e.message } }).catch(() => {});
    return null;
  }
};
