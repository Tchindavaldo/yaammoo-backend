// ============================================================================
// dishChoice/findDishes — Plats proches d'une commande que le restaurant ne peut pas préparer
// ============================================================================
// Un plat est retenu s'il ressemble (jugé par l'IA, rankDishes ; à défaut : mots du nom ou
// même catégorie), se livre dans le même
// quartier à la même heure, et coûte au plus ce que le client a déjà payé, livraison comprise
// (`budget`). Le règlement est simulé (dryRun) : jamais de marge négative.
// Extras et boissons retrouvés sous le même nom : repris. Absents : remboursés, et pour une
// boisson, `drinkChoices` liste celles que le client peut prendre à la place.
// Lecture seule. Utilisé par dishChoice.service. Doc : architecture/dish-choice.md.
// ============================================================================
const repos = require('../../../repositories');
const { toNumber, collectZones } = require('../../pricing/deliveryPricing');
const { repriceOrder } = require('../repriceCart.service');
const { openPaidGroups } = require('../paidDeliveryGroups.service');
const { settleDeliveryService } = require('../settleDelivery.service');
const { validateOrderLeadTime } = require('../../../utils/validator/validateOrderLeadTime');
const { isPackaging } = require('../../relay/packaging');
const { rankDishes } = require('./rankDishes');

const MAX_RANKED = 120; // plats soumis à l'IA
const MAX_OPTIONS = 8; // 3 montrés, le reste en réserve
const MAX_PER_SHOP = 2;
const SMALL_WORDS = new Set(['avec', 'sans', 'plat', 'menu', 'les', 'des', 'une', 'aux', 'sur', 'complet', 'complete', 'grand', 'grande', 'petit', 'petite', 'moyen', 'moyenne', 'maison', 'special', 'speciale']);

const plain = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9½]+/g, ' ')
    .trim();
const compact = s => plain(s).replace(/ /g, '');
const wordsOf = s => [...new Set(plain(s).split(' ').filter(w => w.length > 2 && !SMALL_WORDS.has(w)).map(w => w.replace(/[sx]$/, '')))];
const qtyOf = v => Math.max(1, toNumber(v) || 1);
const nameOf = it => it?.type ?? it?.name;

const priceIndexOf = order => Math.max(0, toNumber(order?.selectedPriceIndex) - 1);
const sizeOf = order => order?.menu?.prices?.[priceIndexOf(order)]?.description || '';

/** Ressemblance entre le plat commandé et un autre : 0 = rien à voir. */
function similarity(order, category, menu) {
  const wanted = wordsOf(order.menu?.name || order.menu?.titre);
  const words = wordsOf(menu.name || menu.titre);
  const common = wanted.filter(w => words.includes(w)).length;
  const sameCategory = !!category && plain(category) === plain(menu.category);
  return (wanted.length ? (common * 2) / wanted.length : 0) + (sameCategory ? 1 : 0);
}

/** Extras et boissons cochés de la commande, retrouvés ou non chez l'autre boutique. */
function carryItems(order, menu, drinksPick) {
  const missing = [];
  const carry = (list, current, kind) => {
    const wanted = (list || []).filter(it => it?.status === true && !(kind === 'extra' && isPackaging(it.name)));
    const next = (current || []).map(c => {
      const mine = wanted.find(w => compact(w.name) === compact(nameOf(c)));
      const packaging = kind === 'extra' && isPackaging(nameOf(c)) && c.auto === true;
      return {
        name: nameOf(c),
        prix: toNumber(c.prix),
        ...(c.rawPrice != null ? { rawPrice: toNumber(c.rawPrice) } : {}),
        ...(c.feePayer ? { feePayer: c.feePayer } : {}),
        ...(kind === 'drink' ? { quantite: qtyOf(mine?.quantite) } : {}),
        status: !!mine || packaging,
      };
    });
    for (const w of wanted) {
      if (next.some(n => compact(n.name) === compact(w.name))) continue;
      const n = kind === 'drink' ? qtyOf(w.quantite) : 1;
      missing.push({ kind, name: w.name, quantity: n, amount: toNumber(w.prix) * n });
    }
    return next;
  };
  const extra = carry(order.extra, menu.extra, 'extra');
  const drink = carry(order.drink, menu.drink, 'drink');
  // Boisson choisie par le client à la place d'une boisson absente.
  for (const pick of drinksPick || []) {
    const d = drink.find(x => compact(x.name) === compact(pick?.name));
    if (!d) continue;
    const already = d.status ? d.quantite : 0;
    d.status = true;
    d.quantite = already + qtyOf(pick.quantity);
  }
  return { extra, drink, missing };
}

/** La commande telle qu'elle serait chez l'autre boutique, aux prix du moment. */
async function buildOrder({ order, view, menu, priceIndex, drinksPick = null }) {
  const d = order.delivery || {};
  const zone = collectZones(view, d.type, d.type === 'time' ? d.time : null).find(z => plain(z?.lieu) === plain(d.zone))?.lieu;
  if (!zone) return null;
  const { extra, drink, missing } = carryItems(order, menu, drinksPick);
  const cover = menu.coverImage || menu.image || (menu.images || [])[0] || null;
  const next = {
    ...order,
    fastFoodId: view.id,
    menu: { id: menu.id, name: menu.name || menu.titre, prices: menu.prices, images: menu.images || (cover ? [cover] : []), coverImage: cover, coverImageHasBackground: menu.coverImageHasBackground, status: menu.status, fastFoodId: view.id },
    selectedPriceIndex: priceIndex + 1,
    extra,
    drink,
    delivery: { ...d, zone, bonusCode: undefined },
    bonusCode: undefined,
    deliveryOffer: undefined,
    total: -1, // jamais lu comme « course offerte » : la course se paie sur l'argent déjà versé
  };
  // Un départ déjà payé chez cette boutique, même créneau : la course est déjà réglée.
  const grouped = (await openPaidGroups(order.userId, [next]).catch(() => new Map())).size > 0;
  const priced = repriceOrder(next, view, { grouped });
  if (priced.missingMenu || priced.order.needsReview) return null;
  return { order: priced.order, missing, grouped };
}

/** Règlement simulé : null si quelqu'un y perdrait. */
async function settles(order, payment) {
  const s = await settleDeliveryService({ orders: [order], payment, dryRun: true, noOffer: true });
  return !s.error && s.settlements.length === 1 && s.settlements[0].platformMargin >= 0;
}

const keyOf = (shopId, menuId, priceIndex) => `${shopId}:${menuId}:${priceIndex}`;

/** Ce que l'app affiche et que l'on garde en base pour un plat trouvé. */
function toOption({ built, view, menu, priceIndex, budget }) {
  const o = built.order;
  const price = toNumber(menu.prices[priceIndex]?.price);
  const missingDrinks = built.missing.filter(m => m.kind === 'drink');
  const room = budget - toNumber(o.total);
  const taken = new Set((o.drink || []).filter(x => x.status).map(x => compact(x.name)));
  return {
    key: keyOf(view.id, menu.id, priceIndex),
    fastFoodId: view.id,
    shopName: view.name || view.nom || '',
    shopImage: view.image || null,
    menuId: menu.id,
    name: o.menu.name,
    image: o.menu.coverImage,
    size: menu.prices.length > 1 || menu.prices[priceIndex]?.description ? menu.prices[priceIndex]?.description || null : null,
    priceIndex,
    quantity: qtyOf(o.quantity),
    price: price * qtyOf(o.quantity),
    kept: [...(o.extra || []).filter(x => x.status).map(x => ({ kind: 'extra', name: x.name, quantity: 1, amount: toNumber(x.prix) })), ...(o.drink || []).filter(x => x.status).map(x => ({ kind: 'drink', name: x.name, quantity: qtyOf(x.quantite), amount: toNumber(x.prix) * qtyOf(x.quantite) }))],
    missing: built.missing,
    // Boissons possibles à la place : même quantité, sans dépasser ce qui est déjà payé.
    drinkChoices: missingDrinks.length ? (o.drink || []).filter(x => !taken.has(compact(x.name)) && toNumber(x.prix) > 0 && toNumber(x.prix) * missingDrinks[0].quantity <= room).map(x => ({ name: x.name, price: toNumber(x.prix), image: (menu.drink || []).find(c => nameOf(c) === x.name)?.image || null })) : [],
    delivery: built.grouped ? 0 : toNumber(o.delivery?.prix),
    total: toNumber(o.total),
    refund: room,
    status: 'asked',
  };
}

/** Vues d'achat (prix du moment) des boutiques demandées, ou de toutes. */
async function shopViews(ids = null) {
  const { getFastFoodsService } = require('../../fastfood/getFastFoods');
  return getFastFoodsService(undefined, { ...(ids ? { ids } : {}), allowFewMenus: true });
}

/**
 * Plats proches, du plus ressemblant au moins ressemblant.
 * @param {{order, budget:number, payment:{aggregator,network}, excludeShops:string[]}} p
 */
async function findDishes({ order, budget, payment, excludeShops = [] }) {
  if (order.delivery?.status !== true || !order.delivery?.zone || budget <= 0) return [];
  const exclude = new Set([order.fastFoodId, ...excludeShops].map(String));
  const original = await repos.menus.getById(order.menu?.id).catch(() => null);
  const category = original?.category;
  const views = (await shopViews()).filter(v => !exclude.has(String(v.id)));

  // 1. Tous les plats possibles : photo, stock, quartier et heure desservis, prix abordable.
  const possible = [];
  const { type, time, zone } = order.delivery;
  for (const view of views) {
    const place = collectZones(view, type, type === 'time' ? time : null).find(z => plain(z?.lieu) === plain(zone));
    if (!place || (await validateOrderLeadTime([{ ...order, fastFoodId: view.id }]))) continue;
    for (const menu of view.menus || []) {
      if (!(menu.coverImage || menu.image || menu.images?.[0]) || !menu.prices?.length) continue;
      if (typeof menu.stock === 'number' && menu.stock < qtyOf(order.quantity)) continue;
      if (!menu.prices.some(p => toNumber(p.price) > 0 && toNumber(p.price) * qtyOf(order.quantity) <= budget)) continue;
      possible.push({ view, menu, score: similarity(order, category, menu) });
    }
  }
  possible.sort((a, b) => b.score - a.score);

  // 2. L'IA garde ceux qui ressemblent vraiment ; sans elle, mots du nom et catégorie.
  const shortlist = possible.slice(0, MAX_RANKED);
  const wanted = { name: order.menu?.name || order.menu?.titre, size: sizeOf(order), category, description: original?.description };
  const ranked = (await rankDishes(wanted, shortlist)) || shortlist.filter(c => c.score > 0);

  // 3. Prix exact et règlement simulé, jusqu'à avoir assez de plats.
  const paidUnit = toNumber(order.menu?.prices?.[priceIndexOf(order)]?.price);
  const options = [];
  const perShop = {};
  for (const { view, menu } of ranked) {
    if (options.length >= MAX_OPTIONS) break;
    if ((perShop[view.id] || 0) >= MAX_PER_SHOP) continue;
    // Même taille d'abord, sinon le prix le plus proche du plat payé.
    const size = compact(sizeOf(order));
    const indexes = menu.prices
      .map((p, i) => ({ i, same: !!size && compact(p.description) === size, gap: Math.abs(paidUnit - toNumber(p.price)) }))
      .sort((a, b) => Number(b.same) - Number(a.same) || a.gap - b.gap)
      .map(x => x.i);
    for (const priceIndex of indexes) {
      const built = await buildOrder({ order, view, menu, priceIndex });
      if (!built || built.order.total > budget) continue;
      if (!(await settles(built.order, payment))) continue;
      options.push(toOption({ built, view, menu, priceIndex, budget }));
      perShop[view.id] = (perShop[view.id] || 0) + 1;
      break;
    }
  }
  return options;
}

/** Au moment du choix : le plat, relu en direct. `{ order, missing }`, ou null s'il n'est plus possible. */
async function rebuildOption({ order, option, budget, payment, drinksPick }) {
  const view = (await shopViews([option.fastFoodId])).find(v => String(v.id) === String(option.fastFoodId));
  const menu = view?.menus?.find(m => String(m.id) === String(option.menuId));
  if (!menu || !menu.prices?.[option.priceIndex]) return null;
  if (typeof menu.stock === 'number' && menu.stock < qtyOf(order.quantity)) return null;
  if (await validateOrderLeadTime([{ ...order, fastFoodId: view.id }])) return null;
  const built = await buildOrder({ order, view, menu, priceIndex: option.priceIndex, drinksPick });
  if (!built || built.order.total > budget || !(await settles(built.order, payment))) return null;
  return built;
}

module.exports = { findDishes, rebuildOption, similarity, sizeOf, qtyOf };
