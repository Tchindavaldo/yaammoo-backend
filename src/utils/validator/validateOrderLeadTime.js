// ============================================================================
// validateOrderLeadTime — Heure limite d'un créneau, contrôlée par le serveur
// ============================================================================
// `orderLeadTime` (minutes, réglé par boutique) ferme un créneau avant son heure :
// avec 20 min, le créneau de 15:00 ne se commande plus à partir de 14:40. Jusqu'ici
// seule l'app le vérifiait, au moment du CHOIX : un client qui choisit 15:00 à 14:35 puis
// paie à 14:45 passait. Pour une boutique relais, l'agent envoie au marchand les commandes
// d'un créneau à son heure limite : une commande arrivée après ne serait jamais transmise.
//
// Règle (décision du 22/12/2026) : refus AVANT le paiement d'une livraison au créneau
// (`delivery.status === true`, `type === 'time'`) dont l'heure limite est passée.
// Délai : `orderLeadTime` de la boutique ; boutique relais sans délai propre :
// `relay_default_lead_minutes`. 0 ou absent (boutique normale) = aucun contrôle, comme l'app.
// Heure de Douala (UTC+1, sans heure d'été). Express et retrait : non concernés.
// ============================================================================
const repos = require('../../repositories');
const { getRelaySettings } = require('../../services/settings/settings.service');

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Minutes de délai de la boutique (0 = aucun contrôle). */
function leadMinutesOf(shop, relayDefault) {
  const own = Number(shop?.orderLeadTime);
  if (Number.isFinite(own) && own > 0) return own;
  return shop?.relayShop === true ? relayDefault : 0;
}

/**
 * @param {Array|Object} items commandes du panier
 * @param {number} [now] horodatage (ms), pour les tests
 * @returns {Promise<string|null>} message d'erreur, ou null
 */
async function validateOrderLeadTime(items, now = Date.now()) {
  const orders = (Array.isArray(items) ? items : items ? [items] : []).filter(o => {
    const d = o?.delivery;
    return d && d.status === true && String(d.type ?? '').trim().toLowerCase() === 'time' && DATE.test(String(d.date ?? '')) && HHMM.test(String(d.time ?? '').trim());
  });
  if (orders.length === 0) return null;

  const { defaultLeadMinutes } = await getRelaySettings();
  const shops = new Map();
  for (const order of orders) {
    const id = order.fastFoodId;
    if (!id) continue;
    if (!shops.has(id)) shops.set(id, await repos.fastfoods.getById(id).catch(() => null));
    const lead = leadMinutesOf(shops.get(id), defaultLeadMinutes);
    if (lead <= 0) continue;

    const { date, time } = order.delivery;
    const slot = Date.parse(`${date}T${String(time).trim()}:00+01:00`);
    if (Number.isNaN(slot)) continue;
    if (now >= slot - lead * 60000) {
      return `Le créneau de ${String(time).trim()} du ${date.split('-').reverse().join('/')} est fermé : il se commande au plus tard ${lead} minutes avant. Choisissez un créneau suivant.`;
    }
  }
  return null;
}

module.exports = { validateOrderLeadTime, leadMinutesOf };
