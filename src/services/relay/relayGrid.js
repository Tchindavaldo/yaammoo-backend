// ============================================================================
// relayGrid — Grille de livraison UNIQUE des boutiques relais, par ville
// ============================================================================
// Décision du 25/12/2026 : l'administrateur fixe une seule grille par ville (quartiers et
// prix, créneaux, express), valable pour TOUTES les boutiques relais de cette ville. Réglage
// `relay_delivery_grid` (settings_app), posé sur la boutique À LA LECTURE (fastfoods.repo) :
// changer la grille change toutes les boutiques d'un coup.
// Forme : { "Yaoundé": { ouverture, fermeture, delai, creneaux: ["10:00"], express: 5000,
//           lieux: { "Bastos": 1500 } } }
// Utilisé par : fastfoods.repo, relayShop.service, relayAdmin. Doc : architecture/relay-shops.md.
// ============================================================================
const { sanitizeDeliveryHours, sanitizeExpressZones } = require('../../utils/deliveryHoursSanitize');

const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;
const norm = v =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

/** Grille tarifaire de Yaoundé donnée par l'administrateur le 25/12/2026. */
const DEFAULT_RELAY_GRID = {
  Yaoundé: {
    ouverture: '08:00',
    fermeture: '20:00',
    delai: 60,
    creneaux: ['10:00', '12:00', '14:00', '16:00', '18:00', '20:00'],
    express: 5000,
    // Deux prix sur la grille (Madagascar, Odza) : le plus haut. Sans prix (Nyom, Ekoumdoum) : absents.
    lieux: {
      'Centre-ville': 1000,
      'Quartier Fouda': 1000,
      'Etoa-Meki': 1000,
      'Etoa-Meki 2': 1000,
      Olezoa: 1000,
      'Ngoa-Ekellé': 1000,
      'École de Police': 1500,
      'Grand Messa': 1500,
      Messa: 1500,
      Tsinga: 1500,
      Mokolo: 1500,
      Madagascar: 2000,
      'Cité Verte': 1500,
      'Nkom-Kana': 1500,
      'Elig-Essono': 1000,
      'Mvog-Ada': 1000,
      Essos: 1000,
      Nkolmesseng: 1000,
      Bastos: 1500,
      Tongolo: 1500,
      'Ngousso 1': 1000,
      Éleveur: 1500,
      Nlongkak: 1000,
      Etoudi: 1500,
      Messassi: 1500,
      Olembé: 2000,
      'Borne 12': 2000,
      Emana: 1500,
      Nkoleton: 1000,
      Ekounou: 1000,
      Kondengui: 1000,
      Biteng: 1000,
      'Mvog-Mbi': 1000,
      Ekie: 1500,
      Emombo: 1000,
      'Nkol-Ndongo': 1000,
      Odza: 2000,
      Awae: 1000,
      'Awae Village': 1500,
      Nomayos: 2000,
      Nsimalen: 2500,
      Mfou: 2000,
      Soa: 2000,
      Nkoabang: 1000,
      Fougerole: 1500,
      Manguier: 1500,
      'Santa Barbara': 1500,
      Mimboman: 1000,
      Tropicana: 1500,
      Mvolyé: 1500,
      Efoulan: 1500,
      Obobogo: 1500,
      Nsam: 1500,
      Nkolfoulou: 1500,
      Nkolbikok: 1500,
      Nsimeyong: 1500,
      Mvan: 1000,
      'Biyem-Assi': 1500,
      'Mvog-Betsi': 1500,
      Mendong: 2000,
      Simbock: 1500,
      'Etoug-Ebé': 1500,
      Melen: 1500,
      Nkozoa: 1500,
      'Oyom-Abang': 2000,
      Nkolbisson: 1500,
      Damas: 1500,
      Acacia: 1500,
    },
  },
};

const price = v => Number.isInteger(v) && v > 0;

/** Message d'erreur, ou null si la grille est utilisable (contrôle de PATCH /settings). */
function validateRelayGrid(grid) {
  if (!grid || typeof grid !== 'object' || Array.isArray(grid) || !Object.keys(grid).length) return '`value` doit être un objet { ville: grille }.';
  for (const [city, g] of Object.entries(grid)) {
    if (!g || typeof g !== 'object') return `${city} : grille illisible.`;
    if (!Array.isArray(g.creneaux) || !g.creneaux.length || !g.creneaux.every(h => HOUR.test(h))) return `${city} : créneaux attendus, ex. ["10:00","12:00"].`;
    if (!g.lieux || typeof g.lieux !== 'object' || Array.isArray(g.lieux) || !Object.keys(g.lieux).length) return `${city} : aucun quartier.`;
    const bad = Object.entries(g.lieux).find(([lieu, p]) => !lieu.trim() || !price(p));
    if (bad) return `${city} : prix invalide pour ${bad[0] || '(sans nom)'}.`;
    if (g.express != null && g.express !== 0 && !price(g.express)) return `${city} : prix express invalide.`;
    if (g.delai != null && !(Number.isInteger(g.delai) && g.delai >= 0)) return `${city} : délai invalide.`;
    if (![g.ouverture, g.fermeture].every(h => h == null || HOUR.test(h))) return `${city} : horaires attendus au format HH:mm.`;
  }
  return null;
}

/** Ville de la grille (nom exact) parmi `cities` ; sans ville : la seule de la grille. null = aucune. */
function gridCity(grid, cities) {
  const known = Object.keys(grid || {});
  const asked = (Array.isArray(cities) ? cities : []).map(norm).filter(Boolean);
  if (!asked.length) return known.length === 1 ? known[0] : null;
  return known.find(c => asked.includes(norm(c))) || null;
}

/** Zones d'une ville, sous la forme lue par le moteur de prix et par l'app. */
function zonesOf(cityGrid) {
  const lieux = Object.entries(cityGrid.lieux);
  const zones = lieux.map(([lieu, prix]) => ({ lieu, prix: String(prix) }));
  return {
    platformDeliveryZones: sanitizeDeliveryHours(cityGrid.creneaux.map(hour => ({ hour, periodic: true, periodicZones: zones.map(z => ({ ...z })) }))),
    platformExpressZones: cityGrid.express ? sanitizeExpressZones(lieux.map(([lieu]) => ({ lieu, prix: cityGrid.express }))) : [],
  };
}

/** Grille en vigueur. Réglage illisible : grille par défaut (jamais une boutique sans zone). */
async function getRelayGrid() {
  // Require paresseux : settings.service importe les repositories (cycle).
  const { getSettings, KEYS } = require('../settings/settings.service');
  const s = await getSettings().catch(() => null);
  const grid = s?.[KEYS.RELAY_DELIVERY_GRID];
  return grid && !validateRelayGrid(grid) ? grid : DEFAULT_RELAY_GRID;
}

const minutes = h => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(h || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Créneaux après l'ouverture de la boutique : rien n'est prêt avant. Aucun restant : grille entière. */
function openSlots(creneaux, openTime) {
  const open = minutes(openTime);
  if (open === null) return creneaux;
  const kept = creneaux.filter(h => minutes(h) > open);
  return kept.length ? kept : creneaux;
}

/**
 * Boutique relais avec les zones de sa ville, sans les départs d'avant son ouverture ;
 * autre boutique, ou ville sans grille : inchangée.
 */
function applyRelayGrid(fastfood, grid) {
  if (fastfood?.relayShop !== true) return fastfood;
  const city = gridCity(grid, fastfood.cities);
  if (!city) return fastfood;
  return { ...fastfood, ...zonesOf({ ...grid[city], creneaux: openSlots(grid[city].creneaux, fastfood.openTime) }) };
}

module.exports = { DEFAULT_RELAY_GRID, validateRelayGrid, gridCity, zonesOf, getRelayGrid, applyRelayGrid, norm };
