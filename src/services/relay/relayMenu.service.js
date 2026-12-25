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
// 3. createMenus : après la confirmation du marchand, boissons ajoutées à la boutique
//    (fastfoods.drinks), extras ajoutés aux plats, plats créés (postMenuService) avec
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
const { DEFAULT_NAME, isPackaging, shopPackaging } = require('./packaging');
const { typeOf, sortLine, categoryOf, perSize, extraAppliesTo, countText } = require('./menuSorting');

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

const extrasOf = m => (Array.isArray(m.extra) ? m.extra : []);
/** Déjà dans la boutique : plat du même nom, boisson de la boutique, ou extra de tous les plats visés. */
const isKnown = (type, d, nom, existing, fastFood) => {
  if (type === 'plat') return existing.some(m => norm(menuName(m)) === norm(nom));
  const sizes = Array.isArray(d.prix) && d.prix.length ? perSize({ nom, prix: d.prix }) : [{ nom }];
  if (type === 'boisson') return sizes.every(s => (fastFood?.drinks || []).some(x => norm(x.name) === norm(s.nom)));
  const targets = existing.filter(m => extraAppliesTo(d, m.category));
  return targets.length > 0 && sizes.every(s => targets.every(m => extrasOf(m).some(x => norm(x.name) === norm(s.nom))));
};

/**
 * Contrôle des lignes lues (plats, boissons, extras : `type`), sans rien écrire (aussi utilisé par l'action admin `relay_menu`).
 * @param {object} relay ligne relay_shops
 * @param {Array<{ nom, type?, categorie?, prix: Array<{ prix, description? }> }>} plats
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
    const nom = /^(les )?emballages?$/i.test(String(d?.nom || '').trim()) ? DEFAULT_NAME : String(d?.nom || '').trim().slice(0, 80);
    const type = typeOf(d);
    const prix = (Array.isArray(d?.prix) ? d.prix : []).filter(p => Number.isInteger(p?.prix));
    if (!nom) errors.push('Un plat sans nom.');
    else if (isKnown(type, d, nom, existing, fastFood)) already.push(nom);
    else if (list.some(p => norm(p.nom) === norm(nom))) errors.push(`${nom} est en double.`);
    else if (!prix.length || prix.some(p => p.prix <= 0)) errors.push(`${nom} : prix manquant ou illisible.`);
    else {
      const clean = prix.map(p => ({ prix: p.prix, ...(p.description ? { description: String(p.description).trim().slice(0, 40) } : {}) }));
      const priceErrors = type === 'plat' ? validateMenuPrices({ prices: clean.map(p => ({ price: p.prix, description: p.description })) }, fastFood, pricing) : [];
      if (priceErrors.length) errors.push(`${nom} : ${priceErrors.map(e => e.message).join(' ')}`);
      else {
        const categorie = type === 'plat' ? categoryOf(d) : String(d.categorie || '').trim().slice(0, 40);
        list.push({ nom, type, ...(categorie ? { categorie } : {}), prix: clean });
      }
    }
  }
  return { plats: list, dejaPresents: already, erreurs: errors };
};

/**
 * Contrôle et garde les plats lus en attente de la confirmation du marchand.
 * @returns {Promise<{ ok, plats, dejaPresents } | { error, details? }>}
 */
exports.proposeMenu = async (relay, plats) => {
  const { plats: list, dejaPresents: already, erreurs: errors } = await exports.checkPlats(relay, (Array.isArray(plats) ? plats : []).map(d => ({ ...d, type: sortLine(d || {}) })));
  if (errors.length) return { error: 'Liste non retenue.', details: errors };
  if (!list.length) return { error: already.length ? 'Tous ces plats existent déjà.' : 'Aucun plat lisible.', dejaPresents: already };
  await repos.relayShops.setMenuState(relay.fastFoodId, { menuState: 'menu_proposed', pendingMenu: list });
  return { ok: true, plats: list, dejaPresents: already };
};

/** Boissons ajoutées à la boutique (liste complète réécrite, les existantes gardées). */
const addDrinks = async (fastFood, drinks) => {
  const kept = Array.isArray(fastFood?.drinks) ? fastFood.drinks : [];
  const fresh = drinks.flatMap(perSize).filter((d, i, l) => !kept.some(k => norm(k.name) === norm(d.nom)) && l.findIndex(x => norm(x.nom) === norm(d.nom)) === i);
  if (!fresh.length) return;
  const { updateFastFoodService } = require('../fastfood/updateFastFood');
  await updateFastFoodService(fastFood.id, { drinks: [...kept, ...fresh.map(d => ({ name: d.nom, prix: d.prix, status: true, menuIds: null }))] });
};

/** Extras d'un plat : les siens, plus ceux de la carte qui le concernent. */
const withExtras = (current, extras, category) => {
  const fresh = extras.filter(e => extraAppliesTo(e, category)).flatMap(perSize);
  const add = fresh.filter((e, i) => !current.some(x => norm(x.name) === norm(e.nom)) && fresh.findIndex(x => norm(x.nom) === norm(e.nom)) === i);
  return add.length ? [...current, ...add.map(e => ({ name: e.nom, prix: e.prix, quantite: 1, status: true }))] : current;
};

/**
 * Enregistre la liste confirmée (boissons, extras, plats), puis prévient le super-administrateur.
 * @returns {Promise<{ ok, crees, echecs, resume } | { error }>} `crees` = noms, `resume` = « 24 plat(s), … »
 */
exports.createMenus = async relay => {
  const list = Array.isArray(relay.pendingMenu) ? [...relay.pendingMenu] : [];
  if (!list.length) return { error: 'Aucune liste en attente : relis le menu du marchand et propose-le d’abord.' };
  // Close AVANT d'agir : un second « oui » ne recrée rien.
  await repos.relayShops.setMenuState(relay.fastFoodId, { menuState: 'menu_created', pendingMenu: null });
  const { postMenuService } = require('../menu/postMenu.service');
  const { updateMenuService } = require('../menu/updateMenu.service');
  const { defaultMenuImage } = require('../whatsapp/ai/menuActions');
  const [image, { defaultStock }, fastFood] = await Promise.all([defaultMenuImage(), getRelaySettings(), repos.fastfoods.getById(relay.fastFoodId)]);
  const existing = await repos.menus.getByFastFood(relay.fastFoodId);
  // Plats ajoutés plus tard : l'emballage déjà connu de la boutique les suit.
  const known = existing.map(m => shopPackaging(m.extra)).find(Boolean);
  if (known && !list.some(d => isPackaging(d.nom))) list.push({ nom: known.name, type: 'extra', prix: [{ prix: Number(known.prix) }] });
  const [dishes, drinks, extras] = ['plat', 'boisson', 'extra'].map(t => list.filter(d => typeOf(d) === t));
  const done = [];
  const failed = [];
  const fail = (items, message) => failed.push(`${items.map(d => d.nom).join(', ')} : ${message}`);
  if (drinks.length) {
    try {
      await addDrinks(fastFood, drinks);
      done.push(...drinks);
    } catch (e) {
      fail(drinks, e.message);
    }
  }
  let extraDishes = 0;
  // Extras aussi sur les plats déjà présents de la boutique.
  for (const m of extras.length ? existing : []) {
    const extra = withExtras(extrasOf(m), extras, m.category);
    if (extra === m.extra || extra.length === extrasOf(m).length) continue;
    const r = await updateMenuService(m.id, { extra });
    if (r.success) extraDishes++;
    else failed.push(`Extras de ${menuName(m)} : ${r.message}`);
  }
  for (const d of dishes) {
    if (existing.some(m => norm(menuName(m)) === norm(d.nom))) continue;
    const category = categoryOf(d);
    const extra = withExtras([], extras, category);
    const r = await postMenuService({
      fastFoodId: relay.fastFoodId,
      name: d.nom,
      category,
      prices: d.prix.map(p => ({ price: p.prix, ...(p.description ? { description: p.description } : {}) })),
      ...(extra.length ? { extra } : {}),
      stock: defaultStock,
      status: 'available',
      coverImage: image,
      coverImageHasBackground: true,
      images: [image, image, image],
    });
    if (r.success) {
      done.push(d);
      if (extra.length) extraDishes++;
    } else fail([d], r.message);
  }
  if (extraDishes) done.push(...extras);
  else if (extras.length) fail(extras, 'aucun plat pour les porter');
  const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');
  const alias = fastFood?.name || relay.fastFoodId;
  const resume = countText(done);
  const names = (label, type) => {
    const l = done.filter(d => typeOf(d) === type).map(d => d.nom);
    return l.length ? `${label} : ${l.join(', ')}.` : '';
  };
  await alertAdmins({
    source: 'merchant',
    sourcePhone: relay.merchantPhone,
    fastFoodId: relay.fastFoodId,
    who: `Boutique relais ${alias}`,
    summary: `Boutique relais « ${alias} » : ${resume} enregistré(s), plats avec une image provisoire. Photos à ajouter.`,
    details: [names('Plats', 'plat'), names('Boissons', 'boisson'), names('Extras', 'extra'), failed.length ? `Échecs : ${failed.join(' ; ')}.` : ''].filter(Boolean).join(' '),
  });
  return { ok: true, crees: done.map(d => d.nom), echecs: failed, resume };
};
