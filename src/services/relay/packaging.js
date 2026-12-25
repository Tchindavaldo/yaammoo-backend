// Emballage des boutiques relais (décision du 25/12/2026) : un extra que l'app coche d'avance
// (`auto: true`) sur chaque plat.
//   - la boutique le propose : extra du plat à SON prix, versé au restaurant comme les autres ;
//   - sinon : « Emballage » à `relay_packaging_price`, ajouté à la lecture (jamais en base),
//     `rawPrice: 0`, donc entièrement pour la plateforme et tu au restaurant. Il sert de réserve
//     si le restaurant annonce plus tard un prix d'emballage (relayPackaging.service).
// Reconnu par son NOM : l'extra d'une commande ne porte que nom, prix et statut.
// Fonctions pures. Utilisé par deliveryPricing (vue client), menuSorting, relayMenu, relayOrders.
// Doc : architecture/relay-shops.md (« Emballage »).
const DEFAULT_NAME = 'Emballage';

const words = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Le nom ENTIER est un emballage : « Gamelle (petite) » oui, « Barquette de frites » non. */
const PACKAGING = /^(les |frais d |petite?s? |grande?s? )*(emballages?|gamelles?|barquettes?|sacs? plastiques?)( (a emporter|plastiques?|jetables?|carton|simples?|petite?s?|moyen(ne)?s?|grande?s?|petit modele|grand modele))*$/;
const isPackaging = name => PACKAGING.test(words(name));

/** Prix du restaurant pour un extra : `rawPrice` (vue client, commande), sinon `prix`. */
const rawOf = e => Number(e?.rawPrice ?? e?.prix) || 0;

/** Emballage proposé par la boutique elle-même (extras d'un plat), sinon undefined. */
const shopPackaging = extras => (Array.isArray(extras) ? extras : []).find(e => isPackaging(e?.name) && rawOf(e) > 0);

/** Extras de la vue client d'une boutique relais : un emballage coché d'avance. */
const withAutoPackaging = (extras, defaultPrice) => {
  const list = Array.isArray(extras) ? extras : [];
  const own = shopPackaging(list);
  if (own) return list.map(e => (e === own ? { ...e, auto: true } : e));
  if (!(Number(defaultPrice) > 0)) return list;
  return [...list.filter(e => !isPackaging(e?.name)), { name: DEFAULT_NAME, prix: Number(defaultPrice), rawPrice: 0, quantite: 1, status: true, auto: true }];
};

/** Emballages cochés d'une commande, et leur part due au restaurant. */
const checkedPackaging = order => (order?.extra || []).filter(e => e?.status === true && isPackaging(e.name));
const packagingRaw = order => checkedPackaging(order).reduce((sum, e) => sum + rawOf(e), 0);

/** Commande telle qu'annoncée au restaurant : sans l'emballage de la plateforme. */
const forShop = order => ({ ...order, extra: (order.extra || []).filter(e => !(isPackaging(e?.name) && rawOf(e) === 0)) });

/** Extras de la commande avec `raw` F d'emballage dus au restaurant ; le prix payé ne change pas. */
const setPackagingRaw = (order, raw) => {
  const extra = order.extra || [];
  const first = checkedPackaging(order)[0];
  if (!first) return raw > 0 ? [...extra, { name: DEFAULT_NAME, prix: 0, rawPrice: raw, quantite: 1, status: true }] : extra;
  return extra.map(e => {
    if (e === first) return { ...e, rawPrice: raw };
    return e?.status === true && isPackaging(e.name) ? { ...e, rawPrice: 0 } : e;
  });
};

module.exports = { DEFAULT_NAME, isPackaging, shopPackaging, withAutoPackaging, checkedPackaging, packagingRaw, forShop, setPackagingRaw, rawOf };
