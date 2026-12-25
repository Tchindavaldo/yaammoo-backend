// ============================================================================
// relayMenu.service — Menu d'une boutique relais demandé au marchand (migration 109)
// ============================================================================
// 1. requestMenu : premier message au marchand, comme un client : « Bonjour, quel est le
//    menu du jour ? » (décision du 22/12/2026). Hors fenêtre de 24 h (cas normal d'un
//    premier contact), Meta refuse le message libre : template `yam_relais_menu_jour`
//    (même texte, sans paramètre, soumis par scripts/submit-relay-template.js).
// 2. proposeMenu : plats lus par l'agent relais (texte ou photo), contrôlés comme dans
//    l'app (validateMenuPrices), gardés dans relay_shops.pending_menu le temps que le
//    marchand confirme la liste.
// 3. createMenus : après la confirmation du marchand, plats créés (postMenuService) avec
//    l'image provisoire et le stock `relay_default_stock`. Un plat déjà présent est gardé
//    tel quel (les menus ne sont jamais supprimés). Le super-administrateur est prévenu
//    (photos à ajouter par lui).
// Utilisé par relayAgentTools.js et les actions admin `relay_create` et `relay_menu`.
// Doc : architecture/relay-shops.md.
// ============================================================================
const repos = require('../../repositories');
const { send } = require('../whatsapp/merchantChannel');
const { onSendFailed } = require('../whatsapp/webhookEvents.service');
const { getRelaySettings } = require('../settings/settings.service');

// Erreur Meta « message hors fenêtre de 24 h » : seul un template passe.
const OUT_OF_WINDOW = 131047;
const FIRST_MESSAGE = 'Bonjour, quel est le menu du jour ?';
const TEMPLATE = 'yam_relais_menu_jour';
const REF = 'relaymenu_';

exports.FIRST_MESSAGE = FIRST_MESSAGE;
exports.TEMPLATE = TEMPLATE;

/** Premier message au marchand (message libre ; template si Meta le refuse). */
exports.requestMenu = async relay => {
  const r = await send({ to: relay.merchantPhone, type: 'text', reference: `${REF}${relay.fastFoodId}`, text: { body: FIRST_MESSAGE } }, 'Menu du jour (relais)', 'relay');
  if (!r.ok) return { error: `Envoi refusé : ${r.data?.message || r.status}` };
  await repos.relayShops.setMenuState(relay.fastFoodId, { menuState: 'menu_requested', menuRequestedAt: new Date().toISOString() });
  return { ok: true };
};

/** Message libre refusé hors fenêtre : le template prend le relais (une fois). */
const onFailed = async event => {
  if (Number(event.error?.code) !== OUT_OF_WINDOW || !event.reference?.startsWith(REF)) return false;
  const relay = await repos.relayShops.getByFastFood(event.reference.slice(REF.length));
  if (!relay) return false;
  await send({ to: relay.merchantPhone, type: 'template', reference: `relaytpl_${relay.fastFoodId}`, template: { name: TEMPLATE, language: 'fr', bodyParams: [] } }, 'Menu du jour (relais, modèle)', 'relay');
  return true;
};
/**
 * Modèle du premier message refusé ou non livré par Meta (ex. modèle passé en MARKETING :
 * limite par destinataire 131049, désabonnement) : le marchand n'a rien reçu. Alerte aux
 * super-administrateurs (sinon la boutique reste « menu demandé » sans que personne le sache).
 */
const onTemplateFailed = async event => {
  if (!event.reference?.startsWith('relaytpl_')) return false;
  const relay = await repos.relayShops.getByFastFood(event.reference.slice('relaytpl_'.length));
  if (!relay) return false;
  const fastFood = await repos.fastfoods.getById(relay.fastFoodId).catch(() => null);
  const alias = fastFood?.name || relay.fastFoodId;
  const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');
  await alertAdmins({
    source: 'merchant',
    sourcePhone: relay.merchantPhone,
    fastFoodId: relay.fastFoodId,
    who: `Boutique relais ${alias}`,
    summary: `Le premier message (« ${FIRST_MESSAGE} ») n'a pas été livré au marchand : Meta l'a refusé. Contactez-le autrement, ou demandez-lui d'écrire au numéro Yaammoo.`,
    details: `Modèle ${TEMPLATE}, erreur Meta ${event.error?.code || '?'} ${event.error?.message || ''}`.trim(),
  });
  return true;
};

exports.registerRelayMenuFlows = () => {
  onSendFailed(onFailed);
  onSendFailed(onTemplateFailed);
};

const norm = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
const menuName = m => m.name || m.nom || m.titre || '';

/**
 * Contrôle des plats lus, sans rien écrire (aussi utilisé par l'action admin `relay_menu`).
 * @param {object} relay ligne relay_shops
 * @param {Array<{ nom, categorie?, prix: Array<{ prix, description? }> }>} plats
 * @returns {Promise<{ plats, dejaPresents: string[], erreurs: string[] }>}
 */
exports.checkPlats = async (relay, plats) => {
  const { validateMenuPrices } = require('../pricing/menuPriceGuard');
  const { getFastFoodService } = require('../fastfood/getFastFood');
  const { getPricingSettings } = require('../settings/settings.service');
  const [existing, fastFood, pricing] = await Promise.all([repos.menus.getByFastFood(relay.fastFoodId), getFastFoodService(relay.fastFoodId), getPricingSettings()]);
  const errors = [];
  const list = [];
  const already = [];
  for (const d of Array.isArray(plats) ? plats : []) {
    const nom = String(d?.nom || '').trim().slice(0, 80);
    const prix = (Array.isArray(d?.prix) ? d.prix : []).filter(p => Number.isInteger(p?.prix));
    if (!nom) errors.push('Un plat sans nom.');
    else if (existing.some(m => norm(menuName(m)) === norm(nom))) already.push(nom);
    else if (list.some(p => norm(p.nom) === norm(nom))) errors.push(`${nom} est en double.`);
    else if (!prix.length || prix.some(p => p.prix <= 0)) errors.push(`${nom} : prix manquant ou illisible.`);
    else {
      const clean = prix.map(p => ({ prix: p.prix, ...(p.description ? { description: String(p.description).trim().slice(0, 40) } : {}) }));
      const priceErrors = validateMenuPrices({ prices: clean.map(p => ({ price: p.prix, description: p.description })) }, fastFood, pricing);
      if (priceErrors.length) errors.push(`${nom} : ${priceErrors.map(e => e.message).join(' ')}`);
      else list.push({ nom, ...(d.categorie ? { categorie: String(d.categorie).trim().slice(0, 40) } : {}), prix: clean });
    }
  }
  return { plats: list, dejaPresents: already, erreurs: errors };
};

/**
 * Contrôle et garde les plats lus en attente de la confirmation du marchand.
 * @returns {Promise<{ ok, plats, dejaPresents } | { error, details? }>}
 */
exports.proposeMenu = async (relay, plats) => {
  const { plats: list, dejaPresents: already, erreurs: errors } = await exports.checkPlats(relay, plats);
  if (errors.length) return { error: 'Liste non retenue.', details: errors };
  if (!list.length) return { error: already.length ? 'Tous ces plats existent déjà.' : 'Aucun plat lisible.', dejaPresents: already };
  await repos.relayShops.setMenuState(relay.fastFoodId, { menuState: 'menu_proposed', pendingMenu: list });
  return { ok: true, plats: list, dejaPresents: already };
};

/**
 * Crée les plats confirmés par le marchand, puis prévient le super-administrateur.
 * @returns {Promise<{ ok, crees, echecs } | { error }>}
 */
exports.createMenus = async relay => {
  const list = Array.isArray(relay.pendingMenu) ? relay.pendingMenu : [];
  if (!list.length) return { error: 'Aucune liste en attente : relis le menu du marchand et propose-le d’abord.' };
  // Close AVANT d'agir : un second « oui » ne recrée rien.
  await repos.relayShops.setMenuState(relay.fastFoodId, { menuState: 'menu_created', pendingMenu: null });
  const { postMenuService } = require('../menu/postMenu.service');
  const { defaultMenuImage } = require('../whatsapp/ai/menuActions');
  const [image, { defaultStock }, fastFood] = await Promise.all([defaultMenuImage(), getRelaySettings(), repos.fastfoods.getById(relay.fastFoodId)]);
  const existing = await repos.menus.getByFastFood(relay.fastFoodId);
  const created = [];
  const failed = [];
  for (const d of list) {
    if (existing.some(m => norm(menuName(m)) === norm(d.nom))) continue;
    const r = await postMenuService({
      fastFoodId: relay.fastFoodId,
      name: d.nom,
      ...(d.categorie ? { category: d.categorie } : {}),
      prices: d.prix.map(p => ({ price: p.prix, ...(p.description ? { description: p.description } : {}) })),
      stock: defaultStock,
      status: 'available',
      coverImage: image,
      coverImageHasBackground: true,
      images: [image, image, image],
    });
    if (r.success) created.push(d.nom);
    else failed.push(`${d.nom} : ${r.message}`);
  }
  const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');
  const alias = fastFood?.name || relay.fastFoodId;
  await alertAdmins({
    source: 'merchant',
    sourcePhone: relay.merchantPhone,
    fastFoodId: relay.fastFoodId,
    who: `Boutique relais ${alias}`,
    summary: `Nouvelle boutique relais « ${alias} » : ${created.length} plat(s) créé(s) avec une image provisoire. Photos à ajouter.`,
    details: [created.length ? `Plats : ${created.join(', ')}.` : '', failed.length ? `Échecs : ${failed.join(' ; ')}.` : ''].filter(Boolean).join(' '),
  });
  return { ok: true, crees: created, echecs: failed };
};
