// ============================================================================
// getFastFoodsService — Liste des boutiques, enrichie pour l'appelant
// ============================================================================
// Prix : TOUJOURS le prix affiché (plat + livraison la plus chère + marge, le
// tout majoré des frais), pour TOUS les appelants. Cette route alimente le home,
// donc un écran d'achat : le propriétaire d'une boutique qui y commande paie le
// même prix que n'importe qui. Sa gestion de catalogue passe par
// `GET /menu/:fastFoodId`, qui sert les prix bruts.
//
// Un seul enrichissement dépend de QUI appelle :
//   • `deliveryOffer` — offre de livraison applicable au user courant.
// ============================================================================
const repos = require('../../repositories');
const { getMenuService } = require('../menu/getMenu.services');
const { getArmedDeliveryOffers, pickOfferForFastFood } = require('../bonus/armBonus.service');
const { getPricingSettings, getHiddenFastfoodIds, getHomeMinAvailableMenus } = require('../settings/settings.service');
const { applyDisplayPricing, isZoneInPrice } = require('../pricing/deliveryPricing');
const { withShopDrinks } = require('../menu/shopDrinks');
const { withMenuThumbnails, withFastfoodThumbnail } = require('../images/thumbnailUrl');
const { buildCampaignOffer } = require('../pricing/deliveryOfferResolver');
const { platformMinItems } = require('../bonus/deliveryOfferAffordability');
const { buildRatingStats } = require('./fastfoodRatingStats');

// Plat indisponible : `status: 'unavailable'` ou `disponibilite: false`.
const isMenuAvailable = m => m.status !== 'unavailable' && m.disponibilite !== false;
exports.isMenuAvailable = isMenuAvailable;

// Filtre catégorie (home) : comparaison insensible à la casse, absent = tout.
// `categoryNot` (tab « Autre ») : plats sans catégorie ou hors de la liste.
const inCategory = (category, categoryNot = []) => {
  const c = typeof category === 'string' ? category.trim().toLowerCase() : '';
  const not = new Set(categoryNot.map(x => x.trim().toLowerCase()));
  const cat = m => (typeof m.category === 'string' ? m.category.trim().toLowerCase() : '');
  return m => (!c || cat(m) === c) && (!not.size || !not.has(cat(m)));
};

/**
 * @param {string} [userId] uid du user courant (auth FACULTATIVE sur cette route).
 *   Fourni, chaque boutique porte l'offre de livraison applicable à CE user.
 * @param {Object} [page] pagination par curseur. ABSENT = catalogue complet
 *   (comportement historique, indispensable aux apps déjà installées qui ne
 *   connaissent pas la pagination).
 * @param {number} [page.limit] taille de page — c'est sa présence qui active la
 *   pagination.
 * @param {string} [page.cursor] curseur renvoyé par l'appel précédent.
 * @param {string} [page.q] recherche par nom.
 * @param {string} [page.category] catégorie de plat : seuls les plats de cette
 *   catégorie sont rendus (filtre du home, migration 088).
 * @param {string[]} [page.ids] boutiques à recharger (tableau, non paginé).
 * @param {boolean} [page.allowFewMenus] interne : ignore le minimum de plats.
 * @returns {Promise<Object[]|{items: Object[], nextCursor: string|null}>}
 *   Un tableau en mode historique, un objet paginé sinon.
 */
exports.getFastFoodsService = async (userId, page) => {
  try {
    // ⚠️ Deux formes de retour selon le mode. Sans `limit`, on garde très
    // exactement l'ancien contrat (un tableau) : les versions de l'app déjà
    // installées appellent cette route et casseraient sur un objet.
    const paginated = !!page?.limit;
    let fastfoods;
    let nextCursor = null;

    // Minimum de plats DISPONIBLES (tous, hors filtre catégorie) pour paraître
    // au home : `home_min_available_menus` (settings_app, migration 105). Le
    // propriétaire voit toujours sa boutique (il prépare son catalogue).
    // `allowFewMenus` : appel INTERNE (precheck, panier) qui doit voir la boutique
    // pour contrôler les prix, même sous le minimum.
    const minMenus = page?.allowFewMenus ? 0 : await getHomeMinAvailableMenus();
    const menuCounts = minMenus > 0 ? await repos.menus.availableCountByFastFood() : null;
    const tooFewMenus = f => !!menuCounts && (menuCounts.get(f.id) || 0) < minMenus && !(!!userId && f.userId === userId);

    if (Array.isArray(page?.ids)) {
      // Rechargement ciblé (signal `fastfoodsChanged`) : mêmes données que le
      // home, pour ces seules boutiques. Tableau, jamais paginé.
      const rows = await Promise.all(page.ids.map(id => repos.fastfoods.getById(id).catch(() => null)));
      fastfoods = rows.filter(Boolean);
    } else if (paginated) {
      // Écartées DANS la lecture paginée (ligne brute), pour qu'une page rende
      // `limit` boutiques. Même règle que `tooFewMenus`.
      const res = await repos.fastfoods.getPage({ ...page, skip: menuCounts ? row => tooFewMenus({ id: row.id, userId: row.user_id }) : null });
      fastfoods = res.items;
      nextCursor = res.nextCursor;
    } else {
      fastfoods = await repos.fastfoods.getAll();
    }

    if (!fastfoods || fastfoods.length === 0) {
      return paginated ? { items: [], nextCursor: null } : [];
    }

    // Une seule lecture des bonus armés et des réglages pour toute la liste
    // (pas de N+1).
    const [offers, pricing, hidden] = await Promise.all([getArmedDeliveryOffers(userId), getPricingSettings(), getHiddenFastfoodIds()]);

    // Campagne globale : elle PRIME sur les bonus et s'applique à tout le monde,
    // y compris aux visiteurs non connectés.
    //
    // ⚠️ Réservée au régime PLATEFORME — en fastfood la course est facturée à
    // part, l'offrir sortirait réellement de la caisse. Elle porte donc son
    // `minItems` : ne passant pas par `POST /bonus/verify`, c'est le seul moyen
    // pour le front de connaître le seuil avant le paiement.
    const campaignOffer = pricing.deliveryFreeMode ? buildCampaignOffer(platformMinItems(pricing, 'campaign')) : null;

    // Home = écran d'achat : boutiques et plats indisponibles n'y figurent pas,
    // propriétaire compris. Il les gère via `GET /fastfood/:id` et
    // `GET /menu/:fastFoodId`, non filtrés.
    // Boutiques masquées (`hidden_fastfood_ids`) : visibles de leur seul
    // propriétaire. Boutique de review Apple : le reviewer, connecté avec le
    // compte review, la voit ; les vrais clients jamais (home ni recherche).
    const visible = f => f.available && !tooFewMenus(f) && (!hidden.has(f.id) || (!!userId && f.userId === userId));
    const fastfoodsWithMenus = await Promise.all(
      fastfoods.filter(visible).map(async fastfood => {
        const menus = (await getMenuService(fastfood.id)).filter(isMenuAvailable).filter(inCategory(page?.category, page?.categoryNot));
        // Prix AFFICHÉ pour tout le monde, y compris le propriétaire de la
        // boutique : `/fastfood/all` alimente le HOME, donc un écran d'achat.
        // Un marchand qui commande y est un client comme un autre — lui servir
        // ses prix réels afficherait un prix qu'il ne paierait pas.
        // Sa gestion de catalogue passe par `GET /menu/:fastFoodId`, qui sert
        // les prix bruts.
        const priced = applyDisplayPricing(withShopDrinks({ ...fastfood, menus }), pricing, false);
        // Vignettes : le home affiche ces menus dans des cartes de 130 à 260 px,
        // les originaux pèsent 300 Ko à 1,1 Mo. Servi ici et non côté app pour
        // que tous les clients en profitent sans rebuild.
        priced.menus = (priced.menus || []).map(withMenuThumbnails);
        // La campagne ne vaut que chez les boutiques livrées par la plateforme ;
        // (hors boutiques relais : course à part) ; ailleurs on retombe sur l'éventuel bonus armé du user.
        const campaign = campaignOffer && isZoneInPrice(fastfood) ? campaignOffer : null;
        // Image de la boutique : WebP a dimensions identiques, comme les menus
        // et les bannieres. Elle etait jusqu'ici la seule servie brute.
        return {
          ...withFastfoodThumbnail(priced),
          deliveryOffer: campaign || pickOfferForFastFood(offers, fastfood.id),
          // Note de la boutique, synthétisée depuis les plats déjà chargés
          // ci-dessus : aucune requête supplémentaire.
          stats: buildRatingStats(priced.menus),
        };
      })
    );

    const withMenus = fastfoodsWithMenus.filter(f => Array.isArray(f.menus) && f.menus.length > 0);

    // Filet de sécurité : en mode paginé, `getPage()` a déjà écarté les
    // boutiques sans plat par jointure interne, donc ce filtre ne retire rien
    // et la page rend bien `limit` boutiques. Il reste indispensable au mode
    // complet (`getAll()`), qui ne filtre pas.
    return paginated ? { items: withMenus, nextCursor } : withMenus;
  } catch (error) {
    console.error('Erreur dans getFastfoods:', error);
    throw new Error(error.message || 'Erreur lors de la récupération du fastfood');
  }
};
