// Boutiques relais côté SUPER AGENT ADMIN (migrations 108-109, décision du 25/12/2026) : le
// super-administrateur crée la boutique (relay_create), puis ses plats à partir du menu que le
// restaurant a DÉJÀ envoyé (relay_menu), et lui envoie le lien pour qu'il confirme (relay_confirm).
// L'agent de démarchage ne fait que rapporter ; ces actions attendent Confirmer.
// Fusionnées dans adminActions.service.js. Doc : architecture/relay-shops.md.
const repos = require('../../../repositories');
const { getAiSettings, getSettings, KEYS } = require('../../settings/settings.service');
const { norm, shopReady } = require('../outreach/outreachTexts');
const { readReceivedMenu, receivedPages, distinctive, isNameWord } = require('../../relay/receivedMenu.service');
const { typeOf, countText } = require('../../relay/menuSorting');
const { isPackaging } = require('../../relay/packaging');

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const contactOf = phone => repos.waOutreach.get(phone).catch(() => null);

/** Restaurant démarché (migration 115) : après un STOP, jamais de boutique relais. Raison du refus, ou null. */
const outreachBlock = c => (c?.stoppedAt ? `${c.name} a demandé l'arrêt des messages : pas de boutique relais.` : null);

/** Le nom affiché est-il son vrai nom ? (décision du 25/12/2026 : permis, il confirme ensuite) */
const showsRealName = (c, alias) => {
  const words = distinctive(c?.name);
  return norm(alias).split(/[^a-z0-9]+/).some(w => isNameWord(w, words));
};
/** Rappel tant qu'il n'a pas donné son accord. */
const consentNote = (c, alias) => {
  if (!c || c.menuConsentAt) return '';
  return showsRealName(c, alias) ? " Son vrai nom sera affiché alors qu'il n'a pas encore donné son accord : demandez-lui de confirmer dès que ses plats sont créés." : " Il n'a pas donné d'accord écrit : son nom et son logo ne sont pas affichés.";
};

const pageCount = async phone => {
  const { images, pdfs, texts } = await receivedPages(phone);
  return images.length + pdfs.length + texts.length;
};

/** Boutique relais (alias actif) par numéro du marchand ou par alias. */
const relayOf = async ref => {
  const { toE164 } = require('./recruit.service');
  const phone = await toE164(ref);
  const byPhone = phone && (await require('../../relay/relayOutlets.service').relayOfPhone(phone));
  if (byPhone) return byPhone;
  const { listRelayShops } = require('../../relay/relayShop.service');
  const found = (await listRelayShops()).filter(r => norm(ref) && [r.alias, r.realName].some(n => norm(n) === norm(ref)));
  return found.length === 1 ? found[0] : null;
};

/** Grille d'une ville en une ligne. */
const gridLine = g => {
  const prices = Object.values(g.lieux);
  return `${prices.length} quartiers de ${Math.min(...prices)} à ${Math.max(...prices)} F, express ${g.express ? `${g.express} F` : 'aucun'}, créneaux ${g.creneaux.join(' ')}`;
};

/** Plats par catégorie, puis boissons et extras, un par ligne : « - Nom : Petit 4500, Grand 6000 ». */
const menuText = plats => {
  const groups = new Map();
  const rank = p => ['plat', 'boisson', 'extra'].indexOf(typeOf(p));
  for (const p of [...plats].sort((a, b) => rank(a) - rank(b))) {
    const k = { boisson: 'BOISSONS (proposées avec chaque plat)', extra: 'EXTRAS (à ajouter aux plats)' }[typeOf(p)] || `PLATS, catégorie ${p.categorie || 'Autre'}`;
    groups.set(k, [...(groups.get(k) || []), `- ${p.nom} : ${p.prix.map(x => `${x.description ? `${x.description} ` : ''}${x.prix}`).join(', ')}`]);
  }
  return [...groups].map(([k, lines]) => `${k}\n${lines.join('\n')}`).join('\n\n');
};

/** Boutique prête à être montrée au restaurant : { relay, contact, body } ou { error }. */
const readyShop = async (relay, ref) => {
  if (!relay || relay.status !== 'alias') return { error: `Boutique relais « ${ref || '?'} » introuvable (relay_list).` };
  const contact = await contactOf(relay.merchantPhone);
  if (!contact) return { error: "Ce restaurant n'est pas dans le démarchage : l'agent relais lui parle déjà." };
  if (contact.stoppedAt) return { error: outreachBlock(contact) };
  if (contact.menuConsentAt) return { error: `${contact.name} a déjà donné son accord.` };
  const shop = await repos.fastfoods.getById(relay.fastFoodId).catch(() => null);
  if (!shop || !(await repos.menus.getByFastFood(relay.fastFoodId)).length) return { error: "Sa boutique n'a pas encore de plat : crée-les d'abord (relay_menu)." };
  if (!(await require('./adminAlerts.service').windowOpen(contact.phone))) return { error: `${contact.name} n'a pas écrit depuis 24 h : WhatsApp refuse un message libre.` };
  const settings = await getSettings();
  return { relay, contact, body: shopReady(shop.name, `${settings[KEYS.SHOP_LINK_BASE_URL]}${relay.fastFoodId}`) };
};

exports.actions = {
  // Création au numéro du marchand, sous un alias, livrée par la plateforme (grille commune de
  // sa ville, relayGrid.js). Le numéro du marchand et son vrai nom restent privés.
  relay_create: {
    check: async p => {
      const { checkRelayShop } = require('../../relay/relayShop.service');
      const c = await checkRelayShop(p);
      if (!c.success) return { error: c.message };
      const contact = await contactOf(c.phone);
      const refused = outreachBlock(contact);
      if (refused) return { error: refused };
      const pages = await pageCount(c.phone);
      const next = pages ? `Menu déjà reçu (${pages} page${pages > 1 ? 's' : ''}) : aucun message ne lui est envoyé, demandez ensuite la création des plats.` : "L'agent relais lui écrira « Bonjour, quel est le menu du jour ? ».";
      return {
        summary: `Créer la boutique relais « ${c.alias} » (marchand ${c.phone}${p.realName ? `, ${text(p.realName, 60)}` : ''}) : ${c.city ? `grille ${c.city} (${gridLine(c.cityGrid)})` : 'zones données'}, délai ${Number.isInteger(p.orderLeadTime) ? p.orderLeadTime : (c.cityGrid?.delai ?? 'par défaut')} min. ${next}${consentNote(contact, c.alias)} ${contact && contact.mode === 'manual' && !contact.menuConsentAt ? "Ses réponses continuent de vous arriver ; après son accord, ou pour une commande en cours, l'agent relais lui répond seul." : "Ensuite, l'agent relais répond seul à ses messages."}`,
      };
    },
    run: async (p, admin) => {
      const { createRelayShop, checkRelayShop } = require('../../relay/relayShop.service');
      const c = await checkRelayShop(p);
      const refused = c.success && outreachBlock(await contactOf(c.phone));
      if (refused) return `Échec : ${refused}`;
      // Compté avant la création : « menu déjà reçu » = aucun message au restaurant.
      const pages = c.success ? await pageCount(c.phone) : 0;
      const r = await createRelayShop({ ...p, createdBy: `admin:${admin}` });
      if (!r.success) return `Échec : ${r.message}`;
      const done = `Boutique relais « ${r.fastFood?.name} » créée.`;
      if (pages) return `${done} Elle reste invisible tant qu'elle n'a pas de plat. Son menu est déjà reçu : dites « crée les plats de ${r.fastFood?.name} ».`;
      const sent = await require('../../relay/relayMenu.service').requestMenu(r.relay);
      return `${done} ${sent.ok ? 'Menu du jour demandé au marchand (modèle si sa fenêtre de 24 h est fermée).' : `Premier message non envoyé : ${sent.error}`}`;
    },
  },

  // Grille de livraison commune à toutes les boutiques relais d'une ville : seuls les champs donnés changent.
  relay_grid: {
    check: async p => {
      const { getRelayGrid, gridCity, validateRelayGrid, norm: key } = require('../../relay/relayGrid');
      const grid = await getRelayGrid();
      const city = gridCity(grid, p.ville ? [p.ville] : null) || text(p.ville, 60);
      if (!city) return { error: `Quelle ville ? Grilles existantes : ${Object.keys(grid).join(', ')}.` };
      const before = grid[city] || { ...Object.values(grid)[0], lieux: {} };
      const next = { ...before, lieux: { ...before.lieux } };
      const changes = [];
      for (const [name, value] of Object.entries(p.lieux && typeof p.lieux === 'object' ? p.lieux : {})) {
        const lieu = Object.keys(next.lieux).find(l => key(l) === key(name)) || name.trim();
        changes.push(`${lieu} : ${next.lieux[lieu] ? `${next.lieux[lieu]} F` : 'nouveau'} -> ${value === null ? 'retiré' : `${value} F`}`);
        if (value === null) delete next.lieux[lieu];
        else next.lieux[lieu] = value;
      }
      if (p.express !== undefined) {
        next.express = p.express;
        changes.push(`express : ${before.express || 0} F -> ${p.express} F`);
      }
      if (p.creneaux !== undefined) {
        next.creneaux = p.creneaux;
        changes.push(`créneaux : ${Array.isArray(p.creneaux) ? p.creneaux.join(' ') : p.creneaux}`);
      }
      if (!changes.length) return { error: 'Rien à changer : donnez un quartier et son prix, le prix express ou les créneaux.' };
      const value = { ...grid, [city]: next };
      const error = validateRelayGrid(value);
      if (error) return { error };
      return { detail: `Grille ${city} :\n${changes.join('\n')}`, summary: `Changer la grille de livraison de ${city} pour TOUTES les boutiques relais (${changes.length} changement(s) ci-dessus)`, params: { city, next, before: grid[city] || null } };
    },
    run: async p => {
      const { getRelayGrid } = require('../../relay/relayGrid');
      const grid = await getRelayGrid();
      if (JSON.stringify(grid[p.city] || null) !== JSON.stringify(p.before)) return 'Non changé : la grille a été modifiée entre-temps, redemandez-moi.';
      const r = await require('../../settings/patchSetting.service').patchSetting(KEYS.RELAY_DELIVERY_GRID, { ...grid, [p.city]: p.next });
      return r.status === 200 ? `Grille de ${p.city} changée pour toutes les boutiques relais.` : `Échec : ${r.message}`;
    },
  },

  // Plats créés à partir du menu déjà reçu : la liste exacte montrée est celle qui sera créée.
  relay_menu: {
    check: async p => {
      const relay = await relayOf(p.boutique);
      if (!relay || relay.status !== 'alias') return { error: `Boutique relais « ${p.boutique || '?'} » introuvable (relay_list). La boutique se crée d'abord (relay_create).` };
      const contact = await contactOf(relay.merchantPhone);
      if (contact?.stoppedAt) return { error: outreachBlock(contact) };
      const alias = (await repos.fastfoods.getById(relay.fastFoodId).catch(() => null))?.name || relay.merchantPhone;
      // Boutique sous un autre nom : le sien est retiré des plats. Boutique à son vrai nom : carte telle quelle.
      const realName = contact?.menuConsentAt || showsRealName(contact || { name: relay.realName }, alias) ? null : relay.realName || contact?.name;
      const read = Array.isArray(p.plats) && p.plats.length ? { plats: p.plats, nonLues: 0, ignorees: 0 } : await readReceivedMenu(relay.merchantPhone, { ai: await getAiSettings(), realName });
      const wanted = (Array.isArray(p.seulement) ? p.seulement : []).map(norm).filter(Boolean);
      const chosen = wanted.length ? read.plats.filter(d => wanted.some(w => norm(d.nom) === w || norm(d.categorie) === w || norm(`${typeOf(d)}s`) === w)) : read.plats;
      if (!chosen.length) return { error: wanted.length ? `Rien ne correspond à ${p.seulement.join(', ')}. Rubriques lues : ${[...new Set(read.plats.map(d => d.categorie).filter(Boolean))].join(', ') || 'aucune'}.` : "Aucun menu avec des prix trouvé dans ses messages des 14 derniers jours." };
      // Le prix d'emballage lu sur la carte est gardé même si seules des rubriques sont demandées.
      if (wanted.length) chosen.push(...read.plats.filter(d => isPackaging(d.nom) && !chosen.includes(d)));
      const { plats, dejaPresents, erreurs } = await require('../../relay/relayMenu.service').checkPlats(relay, chosen);
      if (!plats.length) return { error: dejaPresents.length ? 'Tout est déjà dans la boutique.' : `Aucun plat utilisable : ${erreurs.slice(0, 10).join(' ')}` };
      const doubts = plats.filter(d => chosen.some(x => x.doute && norm(x.nom).startsWith(norm(d.nom)))).map(d => d.nom);
      const lost = read.nonLues + read.ignorees;
      const notes = [
        doubts.length ? `Prix à vérifier sur la photo (lecture incertaine) : ${doubts.join(', ')}.` : '',
        plats.some(d => typeOf(d) === 'plat') && !plats.some(d => isPackaging(d.nom)) ? "Aucun prix d'emballage sur la carte." : '',
        lost ? `Attention : ${lost} page(s) du menu non lue(s).` : '',
        erreurs.length ? `Laissés de côté : ${erreurs.join(' ')}` : '',
        dejaPresents.length ? `Déjà créés : ${dejaPresents.join(', ')}.` : '',
      ].filter(Boolean);
      return {
        detail: `Menu lu pour « ${alias} » (prix du restaurant, en FCFA) :\n\n${menuText(plats)}${notes.length ? `\n\n${notes.join('\n')}` : ''}`,
        summary: `Enregistrer ${countText(plats)} dans la boutique relais « ${alias} » (liste ci-dessus${doubts.length ? `, dont ${doubts.length} prix à vérifier` : ''}), plats avec une image provisoire : la boutique devient visible dans l'app.`,
        params: { fastFoodId: relay.fastFoodId, plats },
      };
    },
    run: async p => {
      const relay = await repos.relayShops.getByFastFood(p.fastFoodId);
      if (!relay || relay.status !== 'alias') return 'Échec : boutique relais introuvable, ou reprise par le marchand.';
      if ((await contactOf(relay.merchantPhone))?.stoppedAt) return "Échec : ce restaurant a demandé l'arrêt.";
      const r = await require('../../relay/relayMenu.service').createMenus({ ...relay, pendingMenu: p.plats });
      if (r.error) return `Échec : ${r.error}`;
      const c = await contactOf(relay.merchantPhone);
      const next = c && !c.menuConsentAt ? `\nVérifiez la boutique dans l'app, puis dites « demande la confirmation à ${c.name} » : je lui enverrai le lien après votre validation.` : '';
      return `Enregistré : ${r.resume}, sur ${p.plats.length} ligne(s).${r.echecs.length ? ` Échecs : ${r.echecs.join(' ; ')}` : ''}${next}`;
    },
  },

  // Boutique prête : lien et demande de confirmation au restaurant (texte fixe, boutons Oui / Non).
  relay_confirm: {
    check: async p => {
      const x = await readyShop(await relayOf(p.boutique), p.boutique);
      if (x.error) return x;
      return { detail: `Message pour ${x.contact.name} (${x.contact.phone}) :\n${x.body}`, summary: `Envoyer à ${x.contact.name} le lien de sa boutique et lui demander de confirmer`, params: { fastFoodId: x.relay.fastFoodId, body: x.body } };
    },
    run: async (p, admin) => {
      const x = await readyShop(await repos.relayShops.getByFastFood(p.fastFoodId));
      if (x.error) return `Non envoyé : ${x.error}`;
      if (x.body !== p.body) return 'Non envoyé : la boutique a changé depuis, redemandez-moi le message.';
      if (!x.contact.sentBy) await repos.waOutreach.update(x.contact.phone, { sentBy: admin });
      const r = await require('../outreach/outreach.service').askShop(x.contact, p.body);
      return r.ok ? `Message envoyé à ${x.contact.name}. Je vous transmets sa réponse ; s'il refuse, sa boutique est masquée.` : `Non envoyé : ${r.error}`;
    },
  },

  // Le gérant reprend sa boutique (décision du 28/12/2026) : boutique normale, livrée par lui.
  relay_claim: {
    check: async p => {
      const { checkClaim } = require('../../relay/relayClaim.service');
      const c = await checkClaim(await relayOf(p.boutique));
      if (c.error) return c;
      const { shop, relay } = c;
      const lines = [
        `Passage en pro de « ${shop.name} » :`,
        `- les codes de connexion iront au ${relay.merchantPhone}, plus chez vous ;`,
        '- les téléphones connectés pendant le relais sont déconnectés (en une heure au plus) ;',
        '- nom, plats, photos et commandes passées sont gardés ;',
        c.platformAll
          ? '- livraison : Yaammoo, car la livraison Yaammoo est activée pour toutes les boutiques ;'
          : "- livraison : le restaurant. Il doit entrer ses quartiers et ses prix dans l'application : avant cela, aucune livraison n'est possible ;",
        "- il reçoit ses commandes dans l'application ; l'agent relais ne lui écrit plus.",
        c.balance > 0 ? `Attention : le compte contient ${c.balance} F, que le gérant pourra retirer.` : '',
        c.hidden ? 'Attention : la boutique est masquée aux clients et le restera (shop_visibility).' : '',
      ].filter(Boolean);
      return { detail: lines.join('\n'), summary: `Passer « ${shop.name} » en pro : le gérant (${relay.merchantPhone}) reprend sa boutique`, params: { fastFoodId: shop.id } };
    },
    run: async p => {
      const r = await require('../../relay/relayClaim.service').claimRelayShop(p.fastFoodId);
      if (!r.ok) return `Non fait : ${r.error}`;
      const zones = r.platformAll ? '' : ', puis entre ses quartiers et ses prix de livraison';
      const failed = r.failed.length ? `\nÀ refaire à la main : ${r.failed.join(', ')}.` : '';
      return `« ${r.shop.name} » est en pro. Dites au gérant d'installer l'application : il se connecte avec ${r.relay.merchantPhone}, reçoit le code sur son WhatsApp${zones}. Je ne lui ai rien envoyé.${failed}`;
    },
  },
};

/** Consignes ajoutées au message système du super agent. */
exports.RULES = `- Créer la boutique relais d'un restaurant démarché : c'est l'administrateur qui le décide, l'agent de démarchage ne fait que rapporter ses réponses. Ordre : relay_create, relay_menu, puis relay_confirm (lien et demande de confirmation). alias = le nom affiché aux clients : par défaut son VRAI nom (celui de la liste, sans le quartier), sauf si l'administrateur en donne un autre ; realName = son vrai nom. Livraison, horaires et délai : ne les demande PAS et ne les donne pas, la grille commune de la ville s'applique toute seule (cities = [ville], absente = Yaoundé). Changer un prix de livraison, l'express ou les créneaux : relay_grid, pour toutes les boutiques relais à la fois.
- Son menu est déjà reçu (menuRecu dans demarchageEnCours) : après relay_create, relay_menu { boutique (alias ou numéro), seulement?: [rubriques ou plats à garder] } relit toutes ses photos et montre la liste avec les prix, puis les boutons. Ne recopie pas toi-même les plats. Chaque ligne est triée : plat (avec sa catégorie : Poulet, Burger, Pizza ou sa famille), boisson (soda, eau, jus, bière, thé, bubble tea : boissons de la boutique, proposées avec chaque plat) ou extra (frites, plantain, supplément, sauce : ajouté aux plats). Une boisson ou un accompagnement n'est JAMAIS un plat. S'il corrige une ligne, son type ou un prix : relay_menu { boutique, plats: [{ nom, type: 'plat' | 'boisson' | 'extra', categorie, prix: [{ prix, description }] }] } avec les SEULES lignes concernées.
- « demande-lui de confirmer », « envoie-lui le lien » : relay_confirm { boutique } (texte fixe : lien, commandes sur WhatsApp, paiement Mobile Money quand il confirme la commande, notre livreur récupère). Son accord écrit : outreach_consent { restaurant, menu: true, accord }. Il refuse : sa boutique est masquée toute seule s'il clique Non ou écrit STOP ; sinon shop_visibility { hidden: true }.
- « passe X en pro », « le gérant reprend sa boutique » : relay_claim { boutique (alias ou numéro) }. La boutique devient normale, livrée par le restaurant ; les codes de connexion vont à son numéro. Seulement quand l'administrateur le demande.`;
exports.pageCount = pageCount;
