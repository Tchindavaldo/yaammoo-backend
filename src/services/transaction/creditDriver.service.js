// ============================================================================
// creditDriver.service — Paie la course du livreur PLATEFORME
// ============================================================================
// En régime `deliveryBy = 'platform'`, la course n'est pas versée au fastfood :
// c'est la plateforme qui livre, avec ses propres livreurs. Le montant dû est
// `order_settlements.driver_amount` — le résidu de la cascade, après que la
// course a absorbé l'arrondi du prix vers le bas.
//
// L'argent sort donc du portefeuille PLATEFORME : la commande a été encaissée
// en entier par la plateforme, qui reverse au fastfood ses articles et au
// livreur sa course. On trace le versement comme une transaction
// `driver_credit` sur l'uid du livreur — même mécanique que `merchant_credit`,
// donc même portefeuille dérivé, même historique, même socket.
//
// ⚠️ Une seule course par DÉPART : seule la commande qui porte la course a un
// `driver_amount` non nul (cf. `settleDelivery`). Les autres lignes du panier
// valent 0 et ne produisent aucun versement — sans quoi le livreur serait payé
// N fois pour un seul déplacement.
//
// ⚠️ Rien n'est versé tant que la commande n'est pas LIVRÉE : une course
// annulée en chemin ne se paie pas. L'appel se fait donc à la transition
// `delivered`, pas au paiement.
// ============================================================================

const repos = require('../../repositories');
const { getIO } = require('../../socket');
const { reliableEmit } = require('../../utils/reliableEmit');
const { isPlatformDelivered } = require('../pricing/deliveryPricing');
const { countsInWallet } = require('../../utils/paymentAggregator');

/**
 * Verse sa course au livreur d'une commande livrée par la plateforme.
 *
 * Idempotent : un rejeu ne double pas le versement (recherche préalable d'une
 * transaction `driver_credit` déjà posée sur cette commande).
 *
 * Non bloquant pour l'appelant : la commande est déjà livrée quand on arrive
 * ici. Un incident comptable est journalisé, jamais propagé.
 *
 * @param {object} params
 * @param {object} params.order commande livrée (id, driverId, fastFoodId)
 * @returns {Promise<object|null>} la transaction créée, ou null si rien à verser
 */
exports.creditDriverForOrder = async ({ order }) => {
  const logPrefix = `[creditDriver] orderId=${order?.id}`;

  const driverId = order?.driverId;
  if (!driverId) return null; // aucun livreur assigné : rien à verser

  // ⚠️ SEULES les boutiques livrées par la plateforme paient leur livreur ici.
  // En régime `fastfood`, la course est déjà comprise dans `items_real` versé au
  // marchand : c'est LUI qui rémunère son livreur, comme il l'entend. Créditer
  // en plus le livreur paierait la course DEUX fois — une fois au marchand, une
  // fois au livreur — et la perte serait pour la plateforme.
  let settlement = null;
  try {
    settlement = await repos.orderSettlements.getByOrder(order?.id);
  } catch (e) {
    console.error(`${logPrefix} règlement non lu — course non versée :`, e.message);
    return null;
  }

  // Régime FIGÉ au paiement (migration 074) ; à défaut (règlement ancien),
  // celui de la boutique. Une bascule entre paiement et livraison ne doit pas
  // payer la course au livreur ET au marchand.
  if (settlement?.deliveryBy) {
    if (settlement.deliveryBy !== 'platform') return null;
  } else {
    const fastfood = await repos.fastfoods.getById(order?.fastFoodId).catch(() => null);
    if (!isPlatformDelivered(fastfood)) return null;
  }

  const courseDue = Math.max(0, Number(settlement?.driverAmount) || 0);
  // 0 = cette commande ne porte pas la course (partagée avec une autre du
  // panier), ou la boutique est livrée par le fastfood.
  if (courseDue <= 0) return null;

  // Boutique RELAIS (décision du 22/12/2026, migration 110) : le livreur touche
  // `relay_driver_share_percent` % de la course (60), arrondi à l'unité inférieure ;
  // le reste (`platformKept`) reste à la plateforme et est compté dans sa part
  // (platformShare.repo). Toute autre boutique : la course entière, inchangé.
  let amount = courseDue;
  let platformKept = 0;
  const shop = await repos.fastfoods.getById(order?.fastFoodId).catch(() => null);
  if (shop?.relayShop === true) {
    const { getRelaySettings } = require('../settings/settings.service');
    const { driverSharePercent } = await getRelaySettings();
    amount = Math.floor((courseDue * driverSharePercent) / 100);
    platformKept = courseDue - amount;
    if (amount <= 0) {
      console.warn(`${logPrefix} boutique relais : part livreur nulle (${driverSharePercent} %) → rien versé`);
      return null;
    }
  }

  // Idempotence : le versement ne doit pas se rejouer si la transition
  // `delivered` est émise deux fois.
  try {
    const existing = await repos.transactions.findDriverCredit(order.id);
    if (existing) {
      console.warn(`${logPrefix} course déjà versée (tx=${existing.id}) → skip`);
      return existing;
    }
  } catch (e) {
    console.warn(`${logPrefix} contrôle d'idempotence impossible (${e.message}) → versement tenté`);
  }

  // Le portefeuille est scindé par RÉSEAU : la course est versée sur le solde
  // du réseau qui a encaissé la commande, relu sur son crédit marchand (posé
  // au paiement). Introuvable → crédit hors portefeuille, journalisé.
  let payment = null;
  try {
    payment = await repos.transactions.findMerchantCreditByOrder(order.id);
  } catch (e) {
    console.warn(`${logPrefix} paiement d'origine non lu (${e.message})`);
  }
  if (!payment?.aggregator || !payment?.network) {
    console.error(`${logPrefix} ⚠️ agrégateur/réseau du paiement introuvable → course tracée hors portefeuille`);
  }

  const tx = await repos.transactions.create({
    type: 'driver_credit',
    userId: driverId,
    amount,
    name: 'Course livrée',
    payBy: 'platform',
    aggregator: payment?.aggregator || null,
    network: payment?.network || null,
    mwTransactionId: payment?.mwTransactionId || null,
    fastFoodId: order?.fastFoodId || null,
    relatedOrderId: order?.id || null,
    grossAmount: amount,
    // Boutique relais : course due et part gardée par la plateforme (extra_data).
    ...(platformKept > 0 ? { courseDue, platformKept } : {}),
  });

  if (!countsInWallet(payment?.aggregator) || !payment?.network) return tx;

  await reliableEmit(getIO(), driverId, 'wallet.credited', {
    transactionId: tx.id,
    type: 'driver_credit',
    direction: 'payin',
    amount,
    grossAmount: amount,
    network: payment.network,
    name: tx.name,
    fastFoodId: tx.fastFoodId ?? null,
    relatedOrderId: tx.relatedOrderId ?? null,
    createdAt: tx.createdAt,
  }).catch(e => console.warn(`${logPrefix} socket wallet.credited:`, e.message));

  return tx;
};
