// ============================================================================
// relayPayout.service — Versement au marchand d'une boutique relais (migration 110)
// ============================================================================
// Décision du 22/12/2026 : le marchand relais est payé DÈS QU'IL CONFIRME la
// disponibilité, avant que la commande avance (et non au scan comme une boutique
// WhatsApp). Même mécanique que orderPayout.service (retrait MobileWallet, verdict par
// webhookPayout.service, `withdrawals.order_id` unique : un seul versement par commande).
//
//   montant = crédit marchand de la commande (merchant_credit posé au paiement :
//             plats réels + frais de retrait, cf. money-rules.md)
//             + écart accepté (`price_delta` de la demande) :
//               > 0 : prix plus cher annoncé, accepté s'il tient dans la marge de CETTE
//                     commande ; versé d'abord sur le portefeuille de la boutique par une
//                     transaction `platform_transfer` (comptée dans la part plateforme) ;
//               < 0 : boutique de remplacement moins chère : versé en moins, la différence
//                     reste sur le portefeuille de la boutique relais (compte tenu par Yaammoo).
//   numéro  = celui que le marchand a confirmé pour cette commande (payout_numbers de la
//             boutique ; un nouveau numéro y est ajouté comme numéro supplémentaire).
//   réseau  = même réseau que le paiement : 0 F ; interréseau : frais pris sur le montant.
// Sans paiement réel (build de test) : rien n'est versé (crédit hors portefeuille).
// Tout échec est tracé dans app_errors. Doc : architecture/relay-shops.md.
// ============================================================================
const repos = require('../../repositories');
const mobilewallet = require('../transaction/mobilewalletService');
const { countsInWallet, WALLET_AGGREGATORS } = require('../../utils/paymentAggregator');
const { toBalanceKey, toCanonicalNetwork } = require('../../utils/mobileNetwork');
const { amountsOf } = require('../wallet/orderPayout.service');

const skipped = (code, message) => ({ status: 'skipped', code, message });

/**
 * @param {object} order commande (boutique relais actuelle = order.fastFoodId)
 * @param {object} fastFood boutique relais
 * @param {{ phone: string, priceDelta?: number }} p numéro confirmé (E.164), écart accepté
 * @returns {Promise<{ status: 'pending'|'skipped'|'failed', code?, message?, sentAmount?, fee?, phone?, network? }>}
 */
exports.payRelayMerchant = async (order, fastFood, { phone, priceDelta = 0 }) => {
  const userId = fastFood?.userId;
  const ctx = { orderId: order.id, userId: userId || null, fastFoodId: fastFood?.id || order.fastFoodId };
  const failed = async (code, message, context = {}) => {
    console.error(`❌ [RELAIS VERSEMENT] Commande ${order.id} : ${message}`);
    await repos.appErrors.record({ scope: 'relay_payout', code, message: `Versement au marchand relais NON fait : ${message} À faire à la main.`, ...ctx, context });
    return { status: 'failed', code, message };
  };
  if (!userId) return failed('owner_missing', 'compte de la boutique relais introuvable.');
  if (!phone) return failed('payout_number_missing', 'numéro de paiement du marchand absent.');
  if (await repos.withdrawals.getActiveByOrder(order.id)) return skipped('already_paid', 'Versement déjà fait pour cette commande');

  const credit = await repos.transactions.findMerchantCreditByOrder(order.id);
  const sourceNetwork = toCanonicalNetwork(credit?.network);
  if (!credit || !countsInWallet(credit.aggregator) || !sourceNetwork || credit.amount <= 0) {
    return skipped('no_wallet_credit', 'Pas de crédit réel pour cette commande : rien à verser');
  }
  const aggregator = credit.aggregator;
  const delta = Math.round(Number(priceDelta) || 0);

  // Supplément accepté : pris sur la marge de CETTE commande, jamais au-delà.
  if (delta > 0) {
    const settlement = await repos.orderSettlements.getByOrder(order.id);
    const margin = Math.max(0, Number(settlement?.platformMargin) || 0);
    if (delta > margin) return failed('surplus_over_margin', `supplément ${delta} F supérieur à la marge de la commande (${margin} F).`, { delta, margin });
    await repos.platformTransfers.createMany([
      {
        userId,
        amount: delta,
        name: 'Supplément prix marchand relais',
        payBy: 'platform',
        aggregator: WALLET_AGGREGATORS[0],
        network: sourceNetwork,
        fastFoodId: fastFood.id,
        sourceFastFoodId: fastFood.id,
        relatedOrderId: order.id,
        reason: 'relay_price_surplus',
        adminUid: 'relay_agent',
      },
    ]);
  }
  const total = credit.amount + delta;
  if (total <= 0) return skipped('nothing_to_pay', 'Montant à verser nul');

  const p = await mobilewallet.predictOperator({ phone, aggregator });
  if (!p.success || !p.network) return failed('payout_network_unknown', `réseau du numéro ${phone} inconnu.`);
  const target = { phone, network: p.network };

  const amounts = await amountsOf({ amount: total }, target.network, sourceNetwork, aggregator);
  if (amounts.error) return failed('payout_quote_failed', `${amounts.error}.`, { total, target });
  const { sentAmount, fee } = amounts;

  const balances = await repos.transactions.getMerchantBalance(userId);
  const sourceBalance = Number(balances?.[toBalanceKey(sourceNetwork)]) || 0;
  if (sentAmount + fee > sourceBalance) {
    return failed('insufficient_balance', `solde ${sourceNetwork} ${sourceBalance} F < ${sentAmount + fee} F à débiter.`, { total, target, sentAmount, fee });
  }

  let withdrawal;
  try {
    withdrawal = await repos.withdrawals.create({
      userId,
      fastFoodId: ctx.fastFoodId,
      orderId: order.id,
      driverId: null,
      kind: 'order',
      amount: sentAmount,
      kioskFee: Math.min(credit.kioskFee, sentAmount),
      phone: target.phone,
      network: target.network,
      sourceNetwork,
      fee,
      aggregator,
      status: 'pending',
    });
  } catch (e) {
    if (e?.code === '23505') return skipped('already_paid', 'Versement déjà en cours pour cette commande');
    throw e;
  }

  const mw = await mobilewallet.payout({
    amount: sentAmount,
    network: target.network,
    sourceNetwork,
    phone: target.phone,
    receiverName: fastFood.name || 'Marchand yaammoo',
    narration: `Commande ${order.id.slice(-6).toUpperCase()}`,
    withdrawalId: withdrawal.id,
    aggregator,
  });
  if (mw?.status === 'error' && mw.uncertain) {
    const message = `Issue INCERTAINE chez MobileWallet (${mw.message || 'pas de reponse'}). Versement laisse en attente (withdrawal ${withdrawal.id}) : verifier chez MobileWallet avant de relancer.`;
    await repos.appErrors.record({ scope: 'relay_payout', code: 'payout_uncertain', message, ...ctx, context: { withdrawalId: withdrawal.id, sentAmount, fee } });
    return { status: 'pending', code: 'payout_uncertain', uncertain: true, message, sentAmount, fee, phone: target.phone, network: target.network };
  }
  if (!mw || mw.status === 'error') {
    await repos.withdrawals.updateStatus(withdrawal.id, { status: 'failed', failureReason: mw?.message || 'payout init failed' });
    return failed('payout_init_failed', `MobileWallet a refusé l'envoi (${mw?.message || 'payout init failed'}).`, { withdrawalId: withdrawal.id, sentAmount, fee });
  }
  const finalFee = target.network === sourceNetwork ? 0 : Number.isFinite(mw.fee) ? mw.fee : fee;
  await repos.withdrawals.updateStatus(withdrawal.id, { mwPayoutId: mw.transaction_id, fee: finalFee });
  console.log(`✅ [RELAIS VERSEMENT] Commande ${order.id} : ${sentAmount} F vers ${target.phone} (${sourceNetwork}→${target.network}, frais ${finalFee}, écart ${delta})`);
  return { status: 'pending', sentAmount, fee: finalFee, phone: target.phone, network: target.network };
};
