// ============================================================================
// settleDeliveryService — Règlement des livraisons au passage en `pending`
// ============================================================================
// **Déclenché quand la commande devient RÉELLE (payée), jamais à la mise au
// panier** : un panier peut encore être vidé, on ne facture rien tant qu'il
// n'est pas payé.
//
// Deux appelants, parce que le workflow a deux chemins :
//   • panier       → updateOrders (transition pendingToBuy → pending). Le lot
//                    arrive en UN SEUL appel : c'est lui, le panier.
//   • achat direct → createOrderService, uniquement si status === 'pending'.
//
// Ce que fait ce module :
//   1. UNE seule course par DÉPART. Une commande = un plat, donc un panier de
//      3 plats fait 3 commandes — mais le livreur ne se déplace qu'une fois par
//      départ. Les autres lignes gardent leur `realPrice` (traçabilité) avec
//      `courseBilled = false`, et `deliveryGroupId` les relie.
//      Un « départ » = `deliveryGroupKey` (boutique + zone + type + date [+ heure]),
//      la clé PARTAGÉE avec `validatePaymentAmount`. Grouper sur le seul
//      `fastFoodId` était juste tant qu'un validateur imposait zone/date/créneau
//      identiques par boutique ; depuis que le panier est libre, ça versait moins
//      de courses qu'on n'en facturait.
//   2. Le bonus est consommé UNE fois pour le lot, pas une fois par plat.
//   3. DEUX écritures, volontairement séparées :
//        • `order_settlements` — l'ARGENT. Une ligne par commande, TOUJOURS.
//        • `order_deliveries`  — la COURSE. Une ligne SEULEMENT si livrée.
//      Une commande à emporter n'a pas de course : lui créer une ligne dans une
//      table « deliveries » serait incohérent, et pénible à exploiter en stats.
//
// Non bloquant : les commandes existent déjà quand on arrive ici. Un incident
// comptable ne doit pas casser une commande payée — il est journalisé.
// ============================================================================
const repos = require('../../repositories');
const { generateId } = require('../../repositories/idGen');
const { getPricingSettings } = require('../settings/settings.service');
const { resolveOffer } = require('../pricing/deliveryOfferResolver');
const { resolveDeliveryBonus, consumeDeliveryBonus } = require('../bonus/applyDeliveryBonus.service');
const { toNumber, isPlatformDelivered, isZoneInPrice, marginForBrut } = require('../pricing/deliveryPricing');
const { splitDeliveryAmounts } = require('../pricing/deliverySplit');
const { paymentFeeOf } = require('../pricing/paymentFees');
const { withdrawalFee } = require('../pricing/withdrawalFees');
// Clé PARTAGÉE avec `validatePaymentAmount` : on verse exactement le nombre de
// courses qu'on a facturé au user.
const { deliveryGroupKey } = require('../pricing/deliveryGroupKey');
const { openPaidGroups } = require('./paidDeliveryGroups.service');
// Qui paie les frais (money-rules.md §2 bis) : lu en BASE (menu, boissons de
// la boutique), jamais sur la commande envoyée par l'app.
const { orderFeeSplit, selectedPriceFeePayer, effectiveFeePayer, merchantPays } = require('../pricing/feePayer');

/**
 * Frais de retrait dus sur un montant, pour l'opérateur de la commande.
 * Le réseau du PAIEMENT prime : c'est sur ce réseau que l'argent est reçu.
 */
const withdrawalFee_ = (amount, pricing, order, payment) => withdrawalFee(amount, pricing?.withdrawalFees, payment?.network ?? order?.network ?? order?.payBy);

/**
 * Frais de paiement inclus dans un montant encaissé, au barème de l'agrégateur
 * qui a RÉELLEMENT encaissé (et de son réseau). Sans contexte de paiement
 * (commande hors flux MobileWallet) : agrégateur actif, réseau le plus cher.
 */
const paymentFee_ = (charged, pricing, payment) => paymentFeeOf(charged, pricing, { network: payment?.network, aggregator: payment?.aggregator });

/**
 * Prix BRUT unitaire du plat choisi, depuis les `rawPrice` figés à l'achat.
 * C'est lui qui décide du palier de marge — pas le prix payé, qui porte déjà
 * la marge qu'on cherche à retrouver.
 */
function rawUnitPriceOf(order) {
  const prices = order?.menu?.prices;
  const idx = Math.max(0, toNumber(order?.selectedPriceIndex) - 1);
  return Array.isArray(prices) ? toNumber(prices[idx]?.rawPrice ?? prices[idx]?.price) : 0;
}

/**
 * Montant RÉEL des articles d'une commande, depuis les prix bruts figés à
 * l'achat (`rawPrice`). Le fastfood touche son prix exact, jamais un résidu.
 */
function rawItemsOf(order) {
  const unit = rawUnitPriceOf(order);
  const qty = Math.max(1, toNumber(order?.quantity) || 1);

  const sum = (list, factorOf) => (Array.isArray(list) ? list : []).reduce((acc, it) => (it?.status === true ? acc + toNumber(it?.rawPrice ?? it?.prix) * factorOf(it) : acc), 0);

  return unit * qty + sum(order?.extra, () => 1) + sum(order?.drink, d => Math.max(1, toNumber(d?.quantite) || 1));
}

/**
 * @param {Array}  orders     commandes venant de passer en `pending`
 * @param {string} [bonusCode] code bonus présenté pour le lot
 * @param {Object} [payment]   `{ aggregator, network }` du paiement qui a réglé
 *   le lot (verdict MobileWallet). Absent : barème actif, réseau le plus cher.
 * @returns {Promise<{offer: Object|null, settlements: Array, deliveries: Array}>}
 *   `settlements` : une entrée par commande. `deliveries` : seulement les livrées.
 */
exports.settleDeliveryService = async ({ orders, bonusCode, payment = null, dryRun = false, fastfoodOverrides = null, noOffer = false }) => {
  const settled = { offer: null, settlements: [], deliveries: [], error: null };
  // `dryRun` : AVANT le paiement (cf. settlementPrecheck). Même calcul, aucune
  // écriture (ni règlement, ni course, ni bonus consommé). Les commandes d'un
  // achat direct n'ont pas encore d'id : on leur en prête un.
  const input = (Array.isArray(orders) ? orders : [orders]).filter(Boolean);
  const list = (dryRun ? input.map((o, i) => ({ ...o, id: o.id || `dry-${i}` })) : input).filter(o => o.id);
  if (list.length === 0) return settled;

  try {
    const pricing = await getPricingSettings();
    const userId = list[0].userId;

    // ── Bonus : résolu UNE fois pour le lot ─────────────────────────────────
    // Un bonus vaut pour une commande, pas pour chaque plat du panier. On le
    // résout sur la boutique de la première commande qui peut y prétendre.
    let bonusResolution = null;
    // `noOffer` : plat de remplacement (dishChoice) — la course est comprise dans l'argent
    // déjà payé, aucun bonus armé ne doit être consommé.
    for (const order of noOffer ? [] : list) {
      const attempt = await resolveDeliveryBonus({ userId, fastFoodId: order.fastFoodId, bonusCode });
      // Un code explicitement fourni et invalide ne doit pas faire échouer un
      // paiement déjà encaissé : on journalise et on continue sans gratuité.
      if (attempt?.error) {
        console.warn('settleDelivery: bonus refusé —', attempt.error);
        break;
      }
      if (attempt?.bonus) {
        bonusResolution = { ...attempt, fastFoodId: order.fastFoodId };
        break;
      }
    }

    // Une campagne globale PRIME et laisse le bonus intact : le brûler pendant
    // une gratuité générale serait une perte sèche pour le user.
    const { offer, consumeBonus } = resolveOffer(noOffer ? null : pricing.deliveryFreeMode, bonusResolution?.offer || null);
    settled.offer = offer;

    if (consumeBonus && bonusResolution?.bonus && !dryRun) {
      settled.offer = await consumeDeliveryBonus({ ...bonusResolution, orderId: list[0].id });
    }

    // ── Une seule course par DÉPART réel ────────────────────────────────────
    // La clé est celle de `validatePaymentAmount` : ce qu'on verse doit compter
    // exactement les mêmes courses que ce qu'on a facturé au user.
    const groupIdByKey = {};
    const billedKeys = new Set();

    // Groupage : un départ que ce client a DÉJÀ payé et qui n'est pas encore
    // parti porte déjà la course. Les commandes du lot qui le rejoignent sont
    // réglées comme les autres commandes d'un panier groupé (course non due)
    // et reprennent son `deliveryGroupId`.
    const paidGroups = await openPaidGroups(userId, list).catch(e => {
      console.warn('settleDelivery: départs déjà payés non lus —', e.message);
      return new Map();
    });
    for (const [key, g] of paidGroups) {
      billedKeys.add(key);
      if (g.deliveryGroupId) groupIdByKey[key] = g.deliveryGroupId;
    }

    // ── Pré-calcul par commande (course, offre, marge, prix réels) ──────────
    // Fait AVANT les frais de retrait : ceux-ci portent sur ce que la boutique
    // REÇOIT (plats réels + course qu'elle livre), qu'il faut donc connaître.
    const prepById = new Map();
    for (const order of list) {
      // ⚠️ Une commande à emporter est réglée AUSSI : le user a bien payé le
      // supplément livraison (fondu dans le prix du plat depuis le home). Sans
      // course à verser, ce montant part intégralement en marge.
      // Seule la ligne `order_deliveries` est omise — il n'y a pas de course.
      const delivered = order.delivery?.status === true;

      const ffId = order.fastFoodId;
      // `null` en retrait : aucune course, donc aucun groupe.
      const groupKey = deliveryGroupKey(order);
      if (groupKey && !groupIdByKey[groupKey]) groupIdByKey[groupKey] = generateId();

      // Une seule course facturée par départ — sans objet si pas de livraison.
      const courseBilled = !!groupKey && !billedKeys.has(groupKey);
      if (groupKey) billedKeys.add(groupKey);

      // `fastfoodOverrides` (dryRun seul) : boutique modifiée pour simuler un
      // autre tarif de course (propositions du pré-check).
      const fastfood = (dryRun && fastfoodOverrides?.[ffId]) || (await repos.fastfoods.getById(ffId));

      // L'offre ne vaut que pour la boutique concernée (ou partout si campagne
      // / bonus plateforme), et n'a aucun sens sans livraison.
      const applies = delivered && (!offer || offer.fastFoodId == null || offer.fastFoodId === ffId);
      const orderOffer = applies ? settled.offer : null;

      // La marge dépend du prix BRUT du plat (palier) — plus une constante. On
      // repart des `rawPrice` figés dans la commande, comme `itemsReal`.
      const unitBrut = rawUnitPriceOf(order);
      const marginPerItem = marginForBrut(unitBrut, pricing);

      // Rejoint un départ déjà payé (groupage) : total = base, comme une
      // course offerte (cf. validatePaymentAmount), tracé `free_reason = 'grouped'`.
      const grouped = !!groupKey && paidGroups.has(groupKey);
      const amounts = splitDeliveryAmounts({
        fastfood,
        zone: order.delivery?.zone,
        // Un même lieu n'a pas le même prix en express et en périodique.
        deliveryType: order.delivery?.type,
        // Le tarif d'un lieu dépend du créneau : 500 à 09:12, 100 à 13:06.
        deliveryHour: order.delivery?.time ?? null,
        platformMargin: marginPerItem,
        // Nécessaire au calcul du prix AFFICHÉ d'une zone express (frais + pas).
        pricing,
        quantity: order.quantity,
        courseBilled,
        delivered,
        freeReason: grouped ? 'grouped' : (orderOffer?.reason ?? null),
      });
      const platformDelivered = isPlatformDelivered(fastfood);
      // Qui paie les frais : prix choisi du menu EN BASE, boissons de la
      // boutique EN BASE (régime plateforme => client). Sans menu lisible :
      // client, comme avant la fonctionnalité.
      const menuRow = order.menu?.id ? await repos.menus.getById(order.menu.id).catch(() => null) : null;
      const pricePayer = selectedPriceFeePayer(menuRow?.prices, order.selectedPriceIndex, fastfood);
      const shopDrinks = Array.isArray(fastfood?.drinks) ? fastfood.drinks : [];
      const drinkPayerOf = name => effectiveFeePayer(shopDrinks.find(d => d?.name === name)?.feePayer, fastfood);
      const split = orderFeeSplit(order, { pricePayer, drinkPayerOf, unitBrut, pricing, payment });
      // `rawItemsOf` reste la référence quand tout est payé par le client.
      const itemsReal = merchantPays(pricePayer) || split.merchantRaw > 0 ? split.itemsReal : rawItemsOf(order);
      prepById.set(order.id, { delivered, ffId, groupKey, grouped, fastfood, orderOffer, marginPerItem, amounts, platformDelivered, itemsReal, pricePayer, clientRaw: split.clientRaw });
    }

    // ── Frais de retrait : UNE ponction par BOUTIQUE, pas par commande ──────
    // Le prix affiché porte le frais sur CHAQUE plat — au moment où il est
    // composé, sur le home, le panier n'existe pas encore. Mais l'argent d'une
    // même boutique sort en UNE fois : facturer N forfaits pour un seul retrait
    // ferait payer au client des frais qui n'existeront jamais.
    //
    // On calcule donc le frais réel sur ce que la boutique reçoit, et on
    // le porte sur UNE commande — celle qui porte déjà la course quand il y en
    // a une. Les autres valent 0. L'écart avec ce qui a été facturé revient à
    // la plateforme, exactement comme l'écart de zone.
    //
    // ⚠️ Groupé par `fastFoodId` SEUL, pas par `deliveryGroupKey` : le retrait
    // ne dépend ni de la zone, ni du créneau, ni du mode de livraison — c'est
    // le portefeuille de la boutique qui se vide, tous départs confondus.
    // Clé : `groupId + fastFoodId`. Un panier chez DEUX boutiques n'a qu'un
    // `groupId` mais vide DEUX portefeuilles — donc deux ponctions.
    const withdrawalKeyOf = order => `${order?.groupId ?? order?.id}|${order?.fastFoodId ?? ''}`;

    const netByKey = {};
    const orderByKey = {};
    for (const order of list) {
      if (!order?.fastFoodId) continue;
      const key = withdrawalKeyOf(order);
      // Base = ce que la boutique RETIRERA : plats aux prix réels + course
      // qu'elle livre (régime fastfood). Jamais le net encaissé, qui contient
      // encore la marge et l'arrondi plateforme.
      const p = prepById.get(order.id);
      // Part payée par le marchand (feePayer) : kiosque NON compensé, il le paie
      // lui-même à l'agent. Base = bruts `client` + course d'une commande client.
      const clientPays = !merchantPays(p.pricePayer);
      const courseToShop = clientPays && !p.platformDelivered && p.amounts.courseBilled ? toNumber(p.amounts.realPrice) : 0;
      netByKey[key] = (netByKey[key] || 0) + p.clientRaw + courseToShop;
      if (orderByKey[key] === undefined) orderByKey[key] = order;
    }
    const withdrawalByKey = {};
    // Qui porte le frais : la première commande rencontrée du groupe.
    const withdrawalHolder = {};
    // Id STOCKÉ, comme `deliveryGroupId` — la clé composée ne sort jamais.
    const withdrawalGroupIdByKey = {};
    for (const [key, net] of Object.entries(netByKey)) {
      withdrawalByKey[key] = withdrawalFee_(net, pricing, orderByKey[key], payment);
      withdrawalHolder[key] = orderByKey[key].id;
      withdrawalGroupIdByKey[key] = generateId();
    }

    for (const order of list) {
      const { delivered, ffId, groupKey, grouped, orderOffer, marginPerItem, amounts, platformDelivered, itemsReal, pricePayer } = prepById.get(order.id);

      // `order.total` est déjà TTC : les frais y sont inclus, on les EXTRAIT.
      // On redescend la cascade dans l'ordre inverse de sa composition —
      // frais de paiement de l'agrégateur d'abord, frais de retrait ensuite.
      // Commande qui partage la course d'une autre du MÊME panier : son total
      // porte `delivery.prix` (forme du panier), mais `validatePaymentAmount`
      // l'a DÉDUIT du montant encaissé. Ce qui a réellement été payé pour elle
      // est donc le total SANS la course. Sans cette déduction, la marge tracée
      // gonflait de la course jamais payée. Offerte ou groupage : total = base,
      // rien à déduire.
      const courseNotPaid = delivered && !amounts.courseBilled && !orderOffer && !grouped ? Math.max(0, toNumber(order.delivery?.prix)) : 0;
      const itemsCharged = Math.max(0, toNumber(order.total) - courseNotPaid);
      const paymentFee = paymentFee_(itemsCharged, pricing, payment);
      const afterPaymentFee = itemsCharged - paymentFee;
      // Le retrait (calculé sur ce que reçoit la boutique) est dû
      // UNE fois pour toute la boutique, pas une fois par commande.
      const withdrawalKey = withdrawalKeyOf(order);
      const holdsWithdrawal = withdrawalHolder[withdrawalKey] === order.id;
      const withdrawalFee = holdsWithdrawal ? toNumber(withdrawalByKey[withdrawalKey]) : 0;
      const net = Math.max(0, afterPaymentFee - withdrawalFee);
      const qty = Math.max(1, toNumber(order.quantity) || 1);
      const marginDue = marginPerItem * qty;

      // ── Ce qui revient au fastfood ────────────────────────────────────────
      // Le fastfood touche son prix RÉEL, dans les deux régimes : on part des
      // prix bruts figés dans la commande (`rawPrice`). Il n'est JAMAIS le
      // résidu de la cascade, sinon tout prélèvement fait en amont sort de sa
      // poche alors qu'il n'a décidé d'aucun d'eux.
      //
      // ⚠️ La course est facturée au user EN PLUS du prix du plat
      // (`total = base + delivery.prix`), donc `itemsCharged` la contient et la
      // commission de l'agrégateur porte dessus aussi. Cette part de commission
      // n'appartient pas au marchand : elle revient à la MARGE, seule variable
      // d'ajustement. En résidu, le marchand la payait — 2000 devenait 1987.

      // Ce qui reste au livreur : le résidu de la cascade. Il porte l'arrondi
      // (à la baisse comme à la hausse) dans la limite fixée par
      // `driver_amortization_max`, appliquée au moment de composer le prix.
      // En régime fastfood, la course est due au tarif de la zone, sans
      // amortissement — le champ trace alors ce qui est versé.
      // ⚠️ PLAFONNÉ au tarif de la zone. Le livreur ABSORBE la baisse quand on
      // arrondit vers le bas (dans la limite de `driver_amortization_max`),
      // mais il n'ENCAISSE jamais la hausse : un arrondi vers le haut est un
      // surplus payé par le client, il revient à la plateforme.
      //
      // Sans ce plafond, un plat à 3500 arrondi de 4110 à 4500 versait 619 F au
      // livreur pour une course qui en vaut 250 — la plateforme payait l'écart.
      // Plateforme : le livreur est payé sur CHAQUE commande (voulu, décision du
      // 14/11/2026 : la zone MAX est fondue dans chaque plat), y compris une
      // commande qui rejoint un départ déjà payé (groupage). Seule exception :
      // dans un même panier, une seule commande porte la course.
      // Fastfood : course versée seulement si elle a été facturée. Boutique relais : pareil
      // (course à part, tarif réel de la grille), mais due au livreur plateforme.
      const sameCartSibling = !amounts.courseBilled && !grouped;
      // Prix payé par le marchand (feePayer) : la course facturée ET encaissée
      // porte ses frais de paiement au marchand. Course offerte / groupage :
      // rien n'est encaissé, rien n'est retenu.
      const courseCollected = amounts.courseBilled && !orderOffer && !grouped;
      const courseFee = merchantPays(pricePayer) && courseCollected ? paymentFee_(toNumber(amounts.realPrice), pricing, payment) : 0;
      const driverAmount = isZoneInPrice(prepById.get(order.id).fastfood) ? (sameCartSibling ? 0 : Math.min(amounts.realPrice, Math.max(0, net - itemsReal - marginDue))) : amounts.courseBilled ? Math.max(0, toNumber(amounts.realPrice) - courseFee) : 0;

      // ── 1. Le règlement : une ligne par commande, TOUJOURS ────────────────
      let settlementRow = null;
      try {
        settlementRow = {
          orderId: order.id,
          userId: order.userId,
          fastFoodId: ffId,
          groupId: order.groupId ?? null,
          itemsReal,
          itemsCharged,
          paymentFee,
          withdrawalFee,
          withdrawalGroupId: withdrawalGroupIdByKey[withdrawalKey] ?? null,
          withdrawalBilled: holdsWithdrawal,
          driverAmount,
          // Régime FIGÉ au paiement (migration 074) : les crédits versés à la
          // livraison le relisent ici, pas sur la boutique, qu'un admin ou
          // l'interrupteur global peut avoir basculée entre-temps.
          deliveryBy: platformDelivered ? 'platform' : 'fastfood',
          // La MARGE est le résidu, dans les deux régimes : tout ce qui n'est ni
          // le fastfood, ni la course, ni les frais. Elle absorbe donc l'arrondi
          // vers le haut comme la commission prise sur la course.
          // ⚠️ PEUT être négatif : sur une livraison offerte, la course est
          // versée au fastfood sans avoir été encaissée. Offrir un bonus est une
          // décision commerciale prise en connaissance de cause — son coût réel
          // doit apparaître en base, pas être masqué par un plancher à 0.
          platformMargin: net - itemsReal - driverAmount,
          delivered,
        };
        settled.settlements.push(dryRun ? settlementRow : await repos.orderSettlements.create(settlementRow));
      } catch (err) {
        settled.error = err.message;
        console.error(`settleDelivery: règlement non enregistré pour ${order.id} —`, err.message);
        if (!dryRun) {
          await repos.appErrors.record({
            scope: 'settlement',
            code: /margin_chk/.test(err.message) ? 'negative_margin' : 'settlement_insert_failed',
            message: `Règlement non enregistré : ${err.message}` + (settlementRow ? ` (payé=${settlementRow.itemsCharged}, plats=${settlementRow.itemsReal}, course=${settlementRow.driverAmount}, frais paiement=${settlementRow.paymentFee}, retrait=${settlementRow.withdrawalFee}, marge=${settlementRow.platformMargin})` : ''),
            orderId: order.id,
            userId: order.userId,
            fastFoodId: ffId,
            context: { settlement: settlementRow, delivery: order.delivery ?? null, zoneAmounts: amounts, payment },
          });
        }
      }

      // ── 2. La course : seulement si la commande est livrée ────────────────
      if (!delivered || dryRun) continue;

      try {
        const row = await repos.orderDeliveries.create({
          orderId: order.id,
          userId: order.userId,
          fastFoodId: ffId,
          deliveryGroupId: groupIdByKey[groupKey],
          zone: amounts.zone,
          realPrice: amounts.realPrice,
          chargedPrice: amounts.chargedPrice,
          platformMargin: amounts.platformMargin,
          courseBilled: amounts.courseBilled,
          freeReason: amounts.freeReason,
          coveredBy: orderOffer?.coveredBy ?? null,
          bonusId: orderOffer?.bonusId ?? null,
          bonusCode: orderOffer?.bonusCode ?? null,
        });
        settled.deliveries.push(row);
      } catch (err) {
        console.error(`settleDelivery: course non enregistrée pour ${order.id} —`, err.message);
      }
    }

    return settled;
  } catch (error) {
    settled.error = error.message;
    if (!dryRun) {
      await repos.appErrors.record({ scope: 'settlement', code: 'settlement_failed', message: `Règlement échoué : ${error.message}`, orderId: list[0]?.id, userId: list[0]?.userId, fastFoodId: list[0]?.fastFoodId, context: { orderIds: list.map(o => o.id), payment, stack: error.stack } });
    }
    console.error('settleDelivery: règlement échoué (commandes conservées) —', error.message);
    return settled;
  }
};
