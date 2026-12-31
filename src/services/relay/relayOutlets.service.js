// ============================================================================
// relayOutlets.service — Boutique relais à plusieurs points de vente (migration 125)
// ============================================================================
// Une seule boutique dans l'app. Le point PRINCIPAL est celui de `relay_shops` (numéro) et de
// `fastfoods` (adresse, position) ; les autres sont dans `relay_outlets`, chacun avec les
// quartiers qu'il sert. La commande part au point du quartier du client, sinon au principal ;
// s'il ne répond pas ou n'a pas le plat, à un autre point avant une autre boutique
// (relayOrders). Le point d'une commande = le numéro de sa demande (`merchant_phone`).
// Doc : architecture/relay-shops.md (« Plusieurs points de vente »).
// ============================================================================
const repos = require('../../repositories');
const { norm } = require('./relayGrid');

/** Numéro du point de vente qui sert ce quartier. */
exports.phoneForZone = async (relay, zone) => {
  const outlets = await repos.relayOutlets.listByFastFood(relay.fastFoodId);
  const served = outlets.find(o => o.active && o.zones.some(z => norm(z) === norm(zone)));
  return served?.merchantPhone || relay.merchantPhone;
};

/** Numéro d'un autre point de vente de la boutique, pas encore essayé ; null sinon. */
exports.otherPhone = async (fastFoodId, triedPhones) => {
  const relay = await repos.relayShops.getByFastFood(fastFoodId);
  if (relay?.status !== 'alias') return null;
  const outlets = await repos.relayOutlets.listByFastFood(fastFoodId);
  return [relay.merchantPhone, ...outlets.filter(o => o.active).map(o => o.merchantPhone)].find(p => !triedPhones.includes(p)) || null;
};

/** Boutique relais de ce numéro, qu'il soit celui du point principal ou d'un autre ; null sinon. */
exports.relayOfPhone = async phone => {
  const main = await repos.relayShops.getByPhone(phone);
  if (main) return main;
  const outlet = await repos.relayOutlets.getActiveByPhone(phone);
  return outlet ? repos.relayShops.getByFastFood(outlet.fastFoodId) : null;
};

/** Point de vente (hors principal) où récupérer cette commande ; null = le principal. */
exports.outletOfOrder = async order => {
  const outlets = await repos.relayOutlets.listByFastFood(order.fastFoodId);
  if (!outlets.length) return null;
  const phone = (await repos.relayOrders.listByOrder(order.id)).at(-1)?.merchantPhone;
  return outlets.find(o => o.merchantPhone === phone) || null;
};
