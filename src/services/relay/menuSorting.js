// Tri d'une carte de restaurant (décision du 25/12/2026) : chaque ligne lue est un PLAT, une
// BOISSON (fastfoods.drinks, proposée avec les plats) ou un EXTRA (menus.extra des plats :
// accompagnements, suppléments, sauces). Seuls les plats deviennent des menus, chacun avec une
// catégorie : Poulet, Burger, Pizza (onglets du home, comparés à l'identique) ou sa rubrique.
// Fonctions pures. Utilisé par receivedMenu, relayMenu et admin/relayAdmin.
// Doc : architecture/relay-shops.md (« Plats, boissons, extras »).
const { isPackaging } = require('./packaging');

const TYPES = ['plat', 'boisson', 'extra'];

const words = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/gi, 'oe')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const DRINK_TITLE = /\b(boissons?|drinks?|beverages?|jus|juices?|sodas?|bubble teas?|thes|teas?|coffees?|cocktails?|mocktails?|milk ?shakes?|smoothies?|bieres?|beers?|vins?|wines?|eaux|champagnes?|liqueurs?|whiskys?|spiritueux|rafraichissements?)\b|^(nos |les )?(the|cafe)s?( et (the|cafe)s?)?$/;
// Rubrique « Sauces » ou « Plats en sauce » : souvent de vrais plats ici, l'avis du modèle décide.
const EXTRA_TITLE = /\b(accompagnements?|supplements?|extras?|garnitures?|sides?|toppings?|complements?)\b/;
/** Nom qui EST une boisson : il commence par elle (« Poulet au coca » n'en est pas une). */
const DRINK_NAME = /^(grande?s? |petite?s? |mini |une? |\d+ (?:cl|l|ml) )*(bouteilles? d eau|eau|coca|fanta|sprite|pepsi|djino|orangina|schweppes|malta|red ?bull|tangui|supermont|vitale|jus|juice|soda|biere|beer|castel|guinness|heineken|the$|the (?:au|a la|vert|noir|glace|chaud|menthe|citron|gingembre)|tea|ice tea|bubble tea|milk tea|matcha|cafe|coffee|cappuccino|espresso|latte|cocktail|mocktail|milk ?shake|smoothie|vin|bissap|foler[ea])\b/;

const OFFICIAL = [
  ['Pizza', /\bpizzas?\b/],
  ['Burger', /\b(burgers?|hamburgers?|cheeseburgers?)\b|burger/],
  ['Poulet', /\b(poulets?|chickens?|ailes?|wings?|nuggets|tenders)\b/],
];
const officialOf = s => OFFICIAL.find(([, re]) => re.test(words(s)))?.[0] || null;
const isDrinkName = nom => DRINK_NAME.test(words(nom)) && !officialOf(nom);
/** Rubrique qui ne dit pas ce qu'est le plat. */
const GENERIC = /^(|(nos |les |notre |la |le )*(menus?|formules?|combos?|plats?|cartes?|specialites?|promos?|promotions?|autres?|divers|menus? composes?|plats? du jour)( composes?| speciaux| du jour)?)$/;

/** « NOS SHAWARMAS » -> « Shawarmas ». */
const cleanTitle = s => {
  const t = String(s || '').trim().replace(/^(nos|les|notre)\s+/i, '');
  return t ? (t.charAt(0).toUpperCase() + (t === t.toUpperCase() ? t.slice(1).toLowerCase() : t.slice(1))).slice(0, 40) : '';
};

/**
 * Type d'une ligne lue. Une rubrique claire l'emporte ; rubrique mixte (« Boissons &
 * accompagnements ») ou rubrique de plats : le nom, puis l'avis du modèle.
 * @param {{ nom, categorie?, type? }} d
 */
exports.sortLine = d => {
  if (isPackaging(d.nom)) return 'extra';
  const title = words(d.categorie);
  const isDrink = DRINK_TITLE.test(title);
  const isExtra = EXTRA_TITLE.test(title);
  if (isDrink && !isExtra) return 'boisson';
  if (isExtra && !isDrink) return isDrinkName(d.nom) ? 'boisson' : 'extra';
  if (isDrinkName(d.nom)) return 'boisson';
  if (isDrink && isExtra) return d.type === 'boisson' ? 'boisson' : 'extra';
  return TYPES.includes(d.type) ? d.type : 'plat';
};

/** Type retenu : celui déjà posé (lecture triée, correction de l'administrateur), sinon déduit. */
exports.typeOf = d => (TYPES.includes(d?.type) ? d.type : exports.sortLine(d || {}));

/** Catégorie d'un plat, jamais vide. `groupe` = avis du modèle quand la rubrique ne dit rien. */
exports.categoryOf = d => {
  const byTitle = officialOf(d.categorie);
  if (byTitle) return byTitle;
  if (!GENERIC.test(words(d.categorie))) return cleanTitle(d.categorie);
  return officialOf(d.groupe) || officialOf(d.nom) || cleanTitle(d.categorie) || 'Autre';
};

/**
 * Un extra à plusieurs prix devient un extra par taille, une boisson aussi (un seul prix chacun).
 * @returns {Array<{ nom, prix: number }>}
 */
exports.perSize = d => d.prix.map(p => ({ nom: d.prix.length > 1 && p.description ? `${d.nom} (${p.description})` : d.nom, prix: p.prix }));

/** Cet extra va-t-il sur ce plat ? « Suppléments pizza » : pizzas seulement ; sinon tous les plats. */
exports.extraAppliesTo = (extra, category) => {
  const only = EXTRA_TITLE.test(words(extra.categorie)) ? officialOf(extra.categorie) : null;
  return !only || only === category;
};

/** « 24 plat(s), 14 boisson(s) et 2 extra(s) » */
exports.countText = list => {
  const parts = TYPES.map(t => [t, list.filter(d => exports.typeOf(d) === t).length]).filter(([, n]) => n);
  return parts.map(([t, n]) => `${n} ${t}(s)`).join(', ') || '0 plat(s)';
};
