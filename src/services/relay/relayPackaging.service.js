// Le restaurant relais annonce un prix d'emballage que nous n'avions pas (décision du 25/12/2026) :
// il est pris sur la marge de CETTE commande, où sont déjà les `relay_packaging_price` F payés par
// le client, puis posé sur ses plats pour les commandes suivantes.
// Outil `commande_emballage` de l'agent relais. Doc : architecture/relay-shops.md (« Emballage »).
const repos = require('../../repositories');
const { DEFAULT_NAME, shopPackaging, packagingRaw, setPackagingRaw } = require('./packaging');

const toNum = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** @param {number} total prix de l'emballage pour toute la commande, en FCFA */
exports.reportPackaging = async (phone, ref, total) => {
  const { findOpen, switchOrCancel } = require('./relayOrders.service');
  const x = await findOpen(phone, ref, ['sent']);
  if (!x) return { error: `Aucune commande n°${ref} en attente chez ce marchand.` };
  const price = Math.round(toNum(total));
  if (price <= 0) return { ok: true, info: 'Emballage gratuit : rien ne change, demande-lui de confirmer.' };
  // Écart avec ce qui lui est déjà dû : un second appel au même prix n'ajoute rien.
  const delta = price - packagingRaw(x.order);
  if (delta <= 0) return { ok: true, info: 'Emballage déjà compté : rien ne change, demande-lui de confirmer.' };
  const settlement = await repos.orderSettlements.getByOrder(x.order.id);
  const margin = Math.max(0, toNum(settlement?.platformMargin));
  if (x.r.priceDelta + delta > margin) {
    const outcome = await switchOrCancel(x.order, x.r, `emballage ${price} F hors marge`);
    return { ok: true, accepte: false, resultat: outcome, info: "Dis-lui simplement que tu n'en prends pas cette fois-ci, merci." };
  }
  const won = await repos.relayOrders.update(x.r.id, { priceDelta: x.r.priceDelta + delta, note: `emballage ${price} F accepté` }, ['sent']);
  if (!won) return { error: `La commande n°${ref} n'est plus en attente.` };
  await repos.orders.update(x.order.id, { extra: setPackagingRaw(x.order, price) });
  await saveOnDishes(x.order.fastFoodId, Math.round(price / Math.max(1, toNum(x.order.quantity) || 1)));
  return { ok: true, accepte: true, info: 'Emballage accepté. Demande-lui de confirmer la disponibilité et son numéro de paiement.' };
};

/** Emballage à ce prix sur les plats de la boutique qui n'en ont pas. Ne lève jamais. */
const saveOnDishes = async (fastFoodId, prix) => {
  const { updateMenuService } = require('../menu/updateMenu.service');
  for (const m of await repos.menus.getByFastFood(fastFoodId).catch(() => [])) {
    if (shopPackaging(m.extra)) continue;
    try {
      const extra = [...(Array.isArray(m.extra) ? m.extra : []), { name: DEFAULT_NAME, prix, quantite: 1, status: true }];
      const r = await updateMenuService(m.id, { extra });
      if (!r.success) console.warn(`⚠️ [RELAIS] emballage non posé sur ${m.id} : ${r.message}`);
    } catch (e) {
      console.warn(`⚠️ [RELAIS] emballage non posé sur ${m.id} : ${e.message}`);
    }
  }
};
