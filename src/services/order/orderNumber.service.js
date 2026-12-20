// Numéro de commande et numéro de groupe (migration 107, décisions du 20/12/2026).
// Commande : <VILLE>-<JJ><rang>-<0001>, ex. DLA-MA2-0012 = 12e commande du 2e mardi du
// mois à Douala. Groupe : <VILLE>-<JJ><rang>-G<001> = n-ième groupage du jour dans la ville.
// VILLE = code de 3 lettres (cities.code) de la ville de livraison (`delivery.city`), sinon
// de la 1re ville de la boutique. Jour = date de livraison de la commande.
// Attribués au PAIEMENT, quand la commande arrive chez le marchand (`pending` : panier payé
// dans updateOrders.service.js, achat direct dans createOrder.js), avec le numéro de groupe
// des commandes du même client déjà en attente sur le même départ. Au départ en livraison
// (`delivering`, ou `delivered` sans numéro), seule une commande SANS numéro en reçoit un, et le
// groupe qui part réutilise son numéro de groupe s'il en a déjà un. Ne lève jamais : un échec
// est journalisé, la commande reste sans numéro (l'app retombe sur l'affichage actuel).
// Doc : architecture/orders.md.
const repos = require('../../repositories');

const DAYS = ['DI', 'LU', 'MA', 'ME', 'JE', 'VE', 'SA']; // getUTCDay : 0 = dimanche
const FALLBACK_CITY = 'CMR';
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

let codesCache = { at: 0, map: null };
const cityCodes = async () => {
  if (codesCache.map && Date.now() - codesCache.at < 10 * 60e3) return codesCache.map;
  const map = new Map((await repos.cities.codesByName()).map(r => [norm(r.name), r.code]));
  codesCache = { at: Date.now(), map };
  return map;
};

/** Date de livraison YYYY-MM-DD d'une commande. */
const dateOf = order => {
  const raw = order.delivery?.date || order.createdAt;
  const d = raw ? new Date(raw) : new Date();
  return (isNaN(d.getTime()) ? new Date() : d).toISOString().slice(0, 10);
};

/** « MA2 » : jour sur 2 lettres + rang de ce jour dans le mois (1 à 5). */
exports.dayCode = isoDate => {
  const d = new Date(`${isoDate}T12:00:00Z`);
  return `${DAYS[d.getUTCDay()]}${Math.ceil(d.getUTCDate() / 7)}`;
};

/** Code ville d'une commande : ville de livraison, sinon 1re ville de la boutique. */
const cityOf = async (order, shopCache) => {
  const codes = await cityCodes();
  const own = codes.get(norm(order.delivery?.city));
  if (own) return own;
  if (!shopCache.has(order.fastFoodId)) shopCache.set(order.fastFoodId, await repos.fastfoods.getById(order.fastFoodId).catch(() => null));
  const shop = shopCache.get(order.fastFoodId);
  return codes.get(norm((shop?.cities || [])[0])) || FALLBACK_CITY;
};

/** Clé de groupage (même règle que l'app, `orderGroupKey`) : client, boutique, date, créneau / express / sur place, zone. */
const groupKey = o => {
  const d = o.delivery || {};
  const zone = d.zone || d.location || '';
  const kind = d.status === true ? (d.type === 'express' ? `express__${zone}` : `slot__${d.time || ''}__${zone}`) : 'surplace';
  return `${o.userId}__${o.fastFoodId}__${dateOf(o)}__${kind}`;
};

const pad = (n, size) => String(n).padStart(size, '0');

/**
 * Pose le numéro des commandes qui n'en ont pas, puis le numéro de groupe des commandes du
 * même client au statut `groupStatus` (même clé, au moins 2) : `pending` au paiement,
 * `delivering` au départ en livraison. Un numéro de groupe déjà posé sur l'une d'elles est
 * réutilisé. Mute `orders` (orderNumber / groupNumber) pour la réponse.
 */
exports.assignNumbers = async (orders, { groupStatus = 'delivering' } = {}) => {
  const shopCache = new Map();
  for (const o of orders) {
    if (o.orderNumber) continue;
    try {
      const date = dateOf(o);
      const city = await cityOf(o, shopCache);
      const seq = await repos.orders.nextNumberCounter(`order:${city}:${date}`);
      o.orderNumber = `${city}-${exports.dayCode(date)}-${pad(seq, 4)}`;
      await repos.orders.setNumbers(o.id, { orderNumber: o.orderNumber });
    } catch (e) {
      console.error(`❌ [ORDER_NUMBER] commande ${o.id} : ${e.message}`);
    }
  }

  const seen = new Set();
  for (const o of orders.filter(x => x.status === groupStatus)) {
    const key = groupKey(o);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const siblings = (await repos.orders.listForGrouping({ userId: o.userId, fastFoodId: o.fastFoodId, deliveryDate: dateOf(o), status: groupStatus })).filter(s => groupKey(s) === key);
      if (siblings.length < 2) continue;
      let groupNumber = siblings.find(s => s.groupNumber)?.groupNumber;
      if (!groupNumber) {
        const date = dateOf(o);
        const city = (o.orderNumber || '').split('-')[0] || (await cityOf(o, shopCache));
        groupNumber = `${city}-${exports.dayCode(date)}-G${pad(await repos.orders.nextNumberCounter(`group:${city}:${date}`), 3)}`;
      }
      for (const s of siblings) if (s.groupNumber !== groupNumber) await repos.orders.setNumbers(s.id, { groupNumber });
      for (const x of orders) if (groupKey(x) === key && x.status === groupStatus) x.groupNumber = groupNumber;
    } catch (e) {
      console.error(`❌ [ORDER_NUMBER] groupe de ${o.id} : ${e.message}`);
    }
  }
};
