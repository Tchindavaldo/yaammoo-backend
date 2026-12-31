// ============================================================================
// relayShop.service — Boutiques relais (troisième option, migration 108)
// ============================================================================
// Le marchand n'utilise ni l'app ni le mode boutique WhatsApp : l'agent relais lui
// commande comme un client (chantiers suivants). Ce service pose le socle :
//   - createRelayShop : compte créé au numéro du marchand (`ph_<numéro>`), boutique
//     affichée sous un ALIAS, livrée par la plateforme (zones données par l'admin),
//     délai de commande en avance par défaut, ligne `relay_shops` (vrai nom, numéro).
//   - loginCodeTarget : tant que l'alias est actif, le code de connexion du compte du
//     marchand part au numéro `relay_login_code_phone` (l'administrateur), jamais au
//     marchand. Statut `claimed` (le marchand reprend sa boutique) = connexion normale.
// Le vrai nom et le numéro du marchand ne vivent QUE dans `relay_shops` : rien ne sort
// vers l'app. Seul marqueur public : `fastfoods.extra_data.relayShop = true`
// (mention « restaurant partenaire »).
// Doc : architecture/relay-shops.md.
// ============================================================================
const { randomUUID } = require('crypto');
const repos = require('../../repositories');
const { getOtpSettings, getRelaySettings } = require('../settings/settings.service');
const { normalizePhoneNumber, phoneVariants } = require('../../utils/validator/validatePhoneNumber');
const { isReservedPhone, MESSAGE: RESERVED_MESSAGE } = require('../whatsapp/reservedPhones');
const { createFastfoodService } = require('../fastfood/createFastFood');
const { broadcastFastfoodViews } = require('../fastfood/fastfoodsChanged');
const { buildDeliveryPatch } = require('../../controllers/fastfood/deliveryConfig.controller');
const { relayOfPhone } = require('./relayOutlets.service');
const { getRelayGrid, gridCity, zonesOf } = require('./relayGrid');
const { createPhoneAccount } = require('../whatsapp/driver/driverAccounts.service');

const fail = (httpStatus, message) => ({ success: false, httpStatus, message });

/**
 * Contrôles de création, sans rien écrire (aussi utilisés par l'action admin `relay_create`
 * avant la confirmation de l'administrateur).
 * @returns {Promise<{ success: true, phone, alias, deliveryPatch, city, cityGrid } | { success: false, httpStatus, message }>}
 */
const checkRelayShop = async p => {
  const { defaultCountryCode } = await getOtpSettings();
  const phone = normalizePhoneNumber(p.merchantPhone, defaultCountryCode);
  if (!phone) return fail(400, `Numéro invalide : ${p.merchantPhone}`);
  const alias = typeof p.alias === 'string' ? p.alias.trim() : '';
  if (!alias) return fail(400, 'alias requis : le nom affiché aux clients.');
  if (await isReservedPhone(phone)) return fail(400, RESERVED_MESSAGE);

  // Zones : la grille commune de sa ville fait foi (relayGrid.js) ; les zones données ne servent
  // que dans une ville sans grille. Régime plateforme refusé sans zone (course non payée).
  const grid = await getRelayGrid();
  const city = gridCity(grid, p.cities);
  const zones = city ? zonesOf(grid[city]) : { platformDeliveryZones: p.platformDeliveryZones, platformExpressZones: p.platformExpressZones };
  if (!city && !p.platformDeliveryZones && !p.platformExpressZones) return fail(400, `Pas de grille de livraison pour cette ville. Villes avec grille : ${Object.keys(grid).join(', ')}.`);
  const { patch: deliveryPatch, error: zoneError } = buildDeliveryPatch(
    { deliveryBy: 'platform', ...zones },
    null
  );
  if (zoneError) return fail(400, zoneError);

  if (await relayOfPhone(phone)) return fail(409, 'Ce numéro a déjà une boutique relais.');
  // Un compte existant (client ou marchand) serait détourné : son code de connexion
  // partirait à l'administrateur. On refuse, l'admin décide au cas par cas.
  const existing = await repos.users.getUserByAnyPhone(phoneVariants(phone, defaultCountryCode));
  if (existing) return fail(409, 'Ce numéro a déjà un compte Yaammoo : boutique relais refusée pour ne pas bloquer ce compte.');
  return { success: true, phone, alias, deliveryPatch, city, cityGrid: city ? grid[city] : null };
};
exports.checkRelayShop = checkRelayShop;

/**
 * Crée une boutique relais.
 *
 * @param {object} p
 * @param {string} p.merchantPhone numéro WhatsApp du marchand (local ou E.164)
 * @param {string} p.alias nom affiché aux clients
 * @param {string} [p.realName] vrai nom du marchand (jamais affiché)
 * @param {number} [p.orderLeadTime] minutes ; absent = délai de la grille, sinon `relay_default_lead_minutes`
 * @param {string[]} [p.cities] ville servie ; absente = la seule ville de la grille
 * @param {string} [p.openTime] "HH:mm"
 * @param {string} [p.closeTime] "HH:mm"
 * @param {Array} [p.platformDeliveryZones] créneaux périodiques (forme de deliveryHours)
 * @param {Array} [p.platformExpressZones] zones express { lieu, prix }
 * @param {string} [p.createdBy] uid de l'admin
 * @returns {Promise<{ success, httpStatus?, message, fastFood?, relay? }>}
 */
exports.createRelayShop = async p => {
  const checked = await checkRelayShop(p);
  if (!checked.success) return checked;
  const { phone, alias, deliveryPatch, city, cityGrid } = checked;

  const { defaultLeadMinutes } = await getRelaySettings();
  const lead = Number.isInteger(p.orderLeadTime) && p.orderLeadTime >= 0 ? p.orderLeadTime : (cityGrid?.delai ?? defaultLeadMinutes);

  const fastFoodId = randomUUID();
  // Ligne privée d'abord : sans elle, le code de connexion partirait au marchand.
  const relay = await repos.relayShops.create({ fastFoodId, merchantPhone: phone, realName: p.realName?.trim() || null, createdBy: p.createdBy });

  const user = await createPhoneAccount(phone, { label: 'boutique relais' });
  const shop = {
    id: fastFoodId,
    userId: user.uid || user.id,
    name: alias,
    orderLeadTime: lead,
    pickupAllowed: false,
  };
  if (city) shop.cities = [city];
  else if (Array.isArray(p.cities)) shop.cities = p.cities;
  const openTime = p.openTime || cityGrid?.ouverture;
  const closeTime = p.closeTime || cityGrid?.fermeture;
  if (typeof openTime === 'string') shop.openTime = openTime;
  if (typeof closeTime === 'string') shop.closeTime = closeTime;
  await createFastfoodService(shop);
  await repos.fastfoods.update(fastFoodId, { ...deliveryPatch, relayShop: true });

  const fastFood = await repos.fastfoods.getById(fastFoodId);
  await broadcastFastfoodViews([fastFoodId], 'relay_shop_created');
  console.log(`✅ [RELAY] Boutique relais ${fastFoodId} « ${alias} » créée (${phone})`);
  return { success: true, httpStatus: 201, message: 'Boutique relais créée', fastFood, relay };
};

/** Boutiques relais (admin), avec le nom affiché et les autres points de vente. */
exports.listRelayShops = async () => {
  const rows = await repos.relayShops.list(100);
  return Promise.all(
    rows.map(async r => {
      const shop = await repos.fastfoods.getById(r.fastFoodId).catch(() => null);
      const outlets = await repos.relayOutlets.listByFastFood(r.fastFoodId);
      return { ...r, alias: shop?.name ?? null, outlets };
    })
  );
};

/**
 * Numéro qui doit recevoir le code de connexion de `recipient` (E.164).
 * - numéro sans boutique relais, ou boutique reprise (`claimed`) : lui-même ;
 * - alias actif : `relay_login_code_phone` ; absent ou invalide : connexion refusée.
 * Ne lève jamais : une lecture impossible laisse le parcours normal.
 * @returns {Promise<{ to: string|null, relay: boolean }>}
 */
exports.loginCodeTarget = async recipient => {
  let relay = null;
  try {
    relay = await repos.relayShops.getByPhone(recipient);
  } catch (e) {
    console.warn(`⚠️ [RELAY] Lecture des boutiques relais impossible : ${e.message}`);
    return { to: recipient, relay: false };
  }
  if (!relay || relay.status !== 'alias') return { to: recipient, relay: false };
  const { loginCodePhone } = await getRelaySettings();
  const { defaultCountryCode } = await getOtpSettings();
  const to = normalizePhoneNumber(loginCodePhone, defaultCountryCode);
  if (!to) console.warn(`⚠️ [RELAY] Connexion au compte relais ${recipient} refusée : relay_login_code_phone vide ou invalide`);
  return { to: to || null, relay: true };
};
