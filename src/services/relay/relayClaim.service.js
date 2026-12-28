// ============================================================================
// relayClaim.service — Passage en pro : le gérant reprend sa boutique relais
// ============================================================================
// Décision du 28/12/2026 : l'administrateur passe une boutique relais en boutique normale
// (action `relay_claim` du super agent admin, relayAdmin.js).
//   - livraison par le RESTAURANT par défaut ; l'administrateur peut ensuite la passer en
//     livraison Yaammoo comme toute autre boutique (PATCH /fastfood/:id/delivery, ou
//     `platform_delivery_all` pour toutes) : les zones de la grille restent enregistrées ;
//   - codes de connexion envoyés au numéro du gérant (statut `claimed`, loginCodeTarget) ;
//   - téléphones connectés pendant le relais : sessions révoquées, notifications retirées.
// Refusé tant qu'une commande ou un paiement est en cours : le livreur, le versement au
// marchand et l'agent relais lisent `relayShop` jusqu'à la livraison.
// Doc : architecture/relay-shops.md (« Passage en pro »).
// ============================================================================
const repos = require('../../repositories');
const { admin } = require('../../config/firebase');
const { getPlatformDeliveryAll, getHiddenFastfoodIds } = require('../settings/settings.service');
const { broadcastFastfoodViews } = require('../fastfood/fastfoodsChanged');
const { refundDebtOf } = require('../order/merchantDebtGuard.service');

const OPEN_ORDERS = ['pending', 'processing', 'finished', 'delivering'];
const PAYMENT_WINDOW_MS = 60 * 60 * 1000;

/**
 * Contrôles du passage en pro, sans rien écrire.
 * @param {object|null} relay ligne `relay_shops`
 * @returns {Promise<{ relay, shop, balance: number, platformAll: boolean, hidden: boolean } | { error: string }>}
 */
const checkClaim = async relay => {
  if (!relay) return { error: 'Boutique relais introuvable (relay_list).' };
  if (relay.status !== 'alias') return { error: 'Cette boutique est déjà passée en pro.' };
  const shop = await repos.fastfoods.getById(relay.fastFoodId);
  if (!shop?.userId) return { error: 'Boutique ou compte du gérant introuvable.' };

  const orders = await repos.orders.query({ fastFoodId: shop.id, status: OPEN_ORDERS });
  if (orders.length) return { error: `« ${shop.name} » a ${orders.length} commande(s) en cours : attendez qu'elles soient livrées ou annulées.` };
  const since = new Date(Date.now() - PAYMENT_WINDOW_MS).toISOString();
  if (await repos.pendingPayments.hasOpenForShop(shop.id, since)) return { error: `Un client est peut-être en train de payer chez « ${shop.name} » : réessayez dans une heure au plus.` };

  // En relais, une reprise après annulation est un coût de Yaammoo ; en boutique normale,
  // elle bloquerait ses commandes (merchantDebtGuard).
  const debt = await refundDebtOf({ ...shop, relayShop: false });
  if (debt > 0) return { error: `Le compte de « ${shop.name} » est négatif de ${debt} F à cause d'un remboursement fait pendant le relais : ce coût est pour Yaammoo, il faut le combler avant le passage en pro.` };

  const [{ balance }, platformAll, hiddenIds] = await Promise.all([repos.transactions.getMerchantBalance(shop.userId), getPlatformDeliveryAll(), getHiddenFastfoodIds()]);
  return { relay, shop, balance: Number(balance) || 0, platformAll, hidden: hiddenIds.has(shop.id) };
};
exports.checkClaim = checkClaim;

/** Déconnecte les téléphones ouverts pendant le relais (celui de l'administrateur). Renvoie les échecs. */
const closeSessions = async userId => {
  const failed = [];
  const step = async (label, run) => {
    try {
      await run();
    } catch (e) {
      console.error(`❌ [RELAY] Passage en pro, ${label} (${userId}) : ${e.message}`);
      failed.push(label);
    }
  };
  await step('déconnexion des anciens téléphones', () => admin.auth().revokeRefreshTokens(userId));
  await step('retrait des anciennes notifications', () => repos.users.clearPushTokens(userId));
  return failed;
};

/**
 * Passe la boutique en pro. Tout est revérifié ici : des commandes ont pu arriver depuis.
 * @param {string} fastFoodId
 * @returns {Promise<{ ok: true, shop, relay, platformAll: boolean, failed: string[] } | { ok: false, error: string }>}
 */
exports.claimRelayShop = async fastFoodId => {
  const c = await checkClaim(await repos.relayShops.getByFastFood(fastFoodId));
  if (c.error) return { ok: false, error: c.error };
  // Fiche d'abord : si le statut échoue ensuite, l'action peut être relancée. L'inverse laisserait
  // une boutique relais dont les commandes ne partent plus à personne.
  await repos.fastfoods.update(fastFoodId, { relayShop: false, deliveryBy: 'fastfood' });
  await repos.relayShops.setStatus(fastFoodId, 'claimed');
  const failed = await closeSessions(c.shop.userId);
  await broadcastFastfoodViews([fastFoodId], 'relay_shop_claimed');
  console.log(`✅ [RELAY] Boutique ${fastFoodId} passée en pro`);
  return { ok: true, shop: c.shop, relay: c.relay, platformAll: c.platformAll, failed };
};
