// Logo d'une boutique posé depuis WhatsApp (`fastfoods.image`) : par le super-administrateur
// pour n'importe quelle boutique (admin/adminTools.js, set_shop_logo), ou par le marchand
// d'une boutique WhatsApp pour la sienne (ai/merchantMenuTools.js, set_shop_logo).
// Seule une photo réellement reçue sur WhatsApp peut être posée. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { imagesIn } = require('./merchantImages');

/** Photos envoyées par ce numéro ces `days` derniers jours. */
const receivedFrom = async (phone, days) => {
  const sinceIso = new Date(Date.now() - days * 864e5).toISOString();
  const rows = await repos.waConversations.listByPhone(phone, { sinceIso, limit: 300 });
  return rows.filter(m => m.direction === 'in').flatMap(m => imagesIn(m.body));
};

/** Numéro WhatsApp du marchand : celui de la boutique relais, sinon celui de la boutique. */
const merchantPhone = async shop => (await repos.relayShops.getByFastFood(shop.id).catch(() => null))?.merchantPhone || shop.whatsappNumber || null;

/**
 * @param {{ fastFoodId: string, image: string, phone: string, byAdmin?: boolean }} p
 *   phone = numéro qui demande ; byAdmin : accepte aussi une photo envoyée par le marchand (30 jours)
 * @returns {Promise<{ ok: true, boutique: string, remplace: boolean } | { error: string }>}
 */
exports.setShopLogo = async ({ fastFoodId, image, phone, byAdmin = false }) => {
  const url = String(image || '').trim();
  const shop = await repos.fastfoods.getById(fastFoodId).catch(() => null);
  if (!shop) return { error: 'Boutique introuvable.' };
  let known = (await receivedFrom(phone, 3)).includes(url);
  if (!known && byAdmin) {
    const merchant = await merchantPhone(shop);
    known = !!merchant && (await receivedFrom(merchant, 30)).includes(url);
  }
  if (!url || !known) return { error: "Cette image n'a pas été reçue sur WhatsApp (copie l'adresse exacte de [image …])." };
  if (shop.image === url) return { ok: true, boutique: shop.name, remplace: false };
  try {
    await require('../../fastfood/updateFastFood').updateFastFoodService(fastFoodId, { image: url });
  } catch (e) {
    console.error(`❌ [AI] logo de ${fastFoodId} : ${e.message}`);
    return { error: `Logo non enregistré : ${e.message}` };
  }
  return { ok: true, boutique: shop.name, remplace: !!shop.image };
};
