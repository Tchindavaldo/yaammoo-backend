// Boutiques relais côté SUPER AGENT ADMIN (migrations 108-109, décision du 25/12/2026) : le
// super-administrateur crée la boutique (relay_create), puis ses plats à partir du menu que le
// restaurant a DÉJÀ envoyé (relay_menu), sans lui redemander « quel est le menu du jour ? ».
// L'agent de démarchage ne fait que rapporter ; ces deux actions attendent Confirmer.
// Fusionnées dans adminActions.service.js. Doc : architecture/relay-shops.md.
const repos = require('../../../repositories');
const { getAiSettings } = require('../../settings/settings.service');
const { norm } = require('../outreach/outreachTexts');
const { readReceivedMenu, receivedPages, distinctive, isNameWord } = require('../../relay/receivedMenu.service');

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const contactOf = phone => repos.waOutreach.get(phone).catch(() => null);

/**
 * Restaurant démarché (migration 115). STOP : jamais de boutique relais. Sans son accord écrit
 * (décision du 25/12/2026 : on ne le lui demande pas), la boutique reste possible mais sous un
 * alias qui ne le nomme pas. Renvoie la raison du refus, null si rien ne bloque.
 */
const outreachBlock = (c, alias) => {
  if (!c) return null;
  if (c.stoppedAt) return `${c.name} a demandé l'arrêt des messages : pas de boutique relais.`;
  const words = distinctive(c.name);
  if (!c.menuConsentAt && norm(alias).split(/[^a-z0-9]+/).some(w => isNameWord(w, words))) return `${c.name} n'a pas donné son accord pour son nom : choisis un alias qui ne le contient pas.`;
  return null;
};
const PRIVATE = "Il n'a pas donné d'accord écrit : son nom, son logo et ses propres photos ne doivent pas être affichés.";

const pageCount = async phone => {
  const { images, texts } = await receivedPages(phone);
  return images.length + texts.length;
};

/** Boutique relais (alias actif) par numéro du marchand ou par alias. */
const relayOf = async ref => {
  const { toE164 } = require('./recruit.service');
  const phone = await toE164(ref);
  const byPhone = phone && (await repos.relayShops.getByPhone(phone));
  if (byPhone) return byPhone;
  const { listRelayShops } = require('../../relay/relayShop.service');
  const found = (await listRelayShops()).filter(r => norm(ref) && [r.alias, r.realName].some(n => norm(n) === norm(ref)));
  return found.length === 1 ? found[0] : null;
};

/** Plats par rubrique, un par ligne : « - Nom : Petit 4500, Grand 6000 ». */
const menuText = plats => {
  const groups = new Map();
  for (const p of plats) {
    const k = p.categorie || 'Autres';
    groups.set(k, [...(groups.get(k) || []), `- ${p.nom} : ${p.prix.map(x => `${x.description ? `${x.description} ` : ''}${x.prix}`).join(', ')}`]);
  }
  return [...groups].map(([k, lines]) => `${k}\n${lines.join('\n')}`).join('\n\n');
};

exports.actions = {
  // Création au numéro du marchand, sous un alias, livrée par la plateforme (zones données par
  // l'administrateur). Le numéro du marchand et son vrai nom restent privés.
  relay_create: {
    check: async p => {
      const { checkRelayShop } = require('../../relay/relayShop.service');
      const c = await checkRelayShop(p);
      if (!c.success) return { error: c.message };
      const contact = await contactOf(c.phone);
      const refused = outreachBlock(contact, c.alias);
      if (refused) return { error: refused };
      const slots = (c.deliveryPatch.platformDeliveryZones || []).map(h => h.hour).filter(Boolean);
      const express = (c.deliveryPatch.platformExpressZones || []).map(z => z.lieu).filter(Boolean);
      const pages = await pageCount(c.phone);
      const next = pages ? `Menu déjà reçu (${pages} page${pages > 1 ? 's' : ''}) : aucun message ne lui est envoyé, demandez ensuite la création des plats.` : "L'agent relais lui écrira « Bonjour, quel est le menu du jour ? ».";
      return {
        summary: `Créer la boutique relais « ${c.alias} » (marchand ${c.phone}${p.realName ? `, ${text(p.realName, 60)}` : ''}) : livraison plateforme${slots.length ? `, créneaux ${slots.join(' ')}` : ''}${express.length ? `, express ${express.join(', ')}` : ''}${Number.isInteger(p.orderLeadTime) ? `, délai ${p.orderLeadTime} min` : ''}. ${next}${contact && !contact.menuConsentAt ? ` ${PRIVATE}` : ''} Ensuite, l'agent relais répond seul à ses messages.`,
      };
    },
    run: async (p, admin) => {
      const { createRelayShop, checkRelayShop } = require('../../relay/relayShop.service');
      const c = await checkRelayShop(p);
      const refused = c.success && outreachBlock(await contactOf(c.phone), c.alias);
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

  // Plats créés à partir du menu déjà reçu : la liste exacte montrée est celle qui sera créée.
  relay_menu: {
    check: async p => {
      const relay = await relayOf(p.boutique);
      if (!relay || relay.status !== 'alias') return { error: `Boutique relais « ${p.boutique || '?'} » introuvable (relay_list). La boutique se crée d'abord (relay_create).` };
      const contact = await contactOf(relay.merchantPhone);
      if (contact?.stoppedAt) return { error: outreachBlock(contact, '') };
      const realName = contact?.menuConsentAt ? null : relay.realName || contact?.name;
      const read = Array.isArray(p.plats) && p.plats.length ? { plats: p.plats, nonLues: 0, ignorees: 0 } : await readReceivedMenu(relay.merchantPhone, { ai: await getAiSettings(), realName });
      const wanted = (Array.isArray(p.seulement) ? p.seulement : []).map(norm).filter(Boolean);
      const chosen = wanted.length ? read.plats.filter(d => wanted.some(w => norm(d.nom) === w || norm(d.categorie) === w)) : read.plats;
      if (!chosen.length) return { error: wanted.length ? `Rien ne correspond à ${p.seulement.join(', ')}. Rubriques lues : ${[...new Set(read.plats.map(d => d.categorie).filter(Boolean))].join(', ') || 'aucune'}.` : "Aucun menu avec des prix trouvé dans ses messages des 14 derniers jours." };
      const { plats, dejaPresents, erreurs } = await require('../../relay/relayMenu.service').checkPlats(relay, chosen);
      if (!plats.length) return { error: dejaPresents.length ? 'Tous ces plats existent déjà.' : `Aucun plat utilisable : ${erreurs.slice(0, 10).join(' ')}` };
      const doubts = plats.filter(d => chosen.some(x => x.doute && norm(x.nom).startsWith(norm(d.nom)))).map(d => d.nom);
      const lost = read.nonLues + read.ignorees;
      const notes = [
        doubts.length ? `Prix à vérifier sur la photo (lecture incertaine) : ${doubts.join(', ')}.` : '',
        lost ? `Attention : ${lost} page(s) du menu non lue(s).` : '',
        erreurs.length ? `Laissés de côté : ${erreurs.join(' ')}` : '',
        dejaPresents.length ? `Déjà créés : ${dejaPresents.join(', ')}.` : '',
      ].filter(Boolean);
      const alias = (await repos.fastfoods.getById(relay.fastFoodId).catch(() => null))?.name || relay.merchantPhone;
      return {
        detail: `Menu lu pour « ${alias} » (prix du restaurant, en FCFA) :\n\n${menuText(plats)}${notes.length ? `\n\n${notes.join('\n')}` : ''}`,
        summary: `Créer ces ${plats.length} plat(s) dans la boutique relais « ${alias} » (liste ci-dessus${doubts.length ? `, dont ${doubts.length} prix à vérifier` : ''}), avec une image provisoire : la boutique devient visible dans l'app.`,
        params: { fastFoodId: relay.fastFoodId, plats },
      };
    },
    run: async p => {
      const relay = await repos.relayShops.getByFastFood(p.fastFoodId);
      if (!relay || relay.status !== 'alias') return 'Échec : boutique relais introuvable, ou reprise par le marchand.';
      if ((await contactOf(relay.merchantPhone))?.stoppedAt) return "Échec : ce restaurant a demandé l'arrêt.";
      const r = await require('../../relay/relayMenu.service').createMenus({ ...relay, pendingMenu: p.plats });
      if (r.error) return `Échec : ${r.error}`;
      return `${r.crees.length} plat(s) créé(s) sur ${p.plats.length}.${r.echecs.length ? ` Échecs : ${r.echecs.join(' ; ')}` : ''}`;
    },
  },
};

/** Consignes ajoutées au message système du super agent. */
exports.RULES = `- Créer la boutique relais d'un restaurant démarché : c'est l'administrateur qui le décide, l'agent de démarchage ne fait que rapporter ses réponses. Son accord écrit n'est pas nécessaire ; sans lui, l'alias ne reprend pas son nom, et ni son logo ni ses propres photos ne sont affichés. Demande en UNE fois ce qui manque : alias, lieux livrés avec le prix de chacun (créneaux et / ou express), délai, horaires. Propose des alias s'il n'en a pas ; n'invente jamais un prix de livraison. realName = son vrai nom.
- Son menu est déjà reçu (menuRecu dans demarchageEnCours) : après relay_create, relay_menu { boutique (alias ou numéro), seulement?: [rubriques ou plats à garder] } relit toutes ses photos et montre la liste avec les prix, puis les boutons. Ne recopie pas toi-même les plats. S'il corrige un plat ou un prix : relay_menu { boutique, plats: [{ nom, categorie, prix: [{ prix, description }] }] } avec les SEULS plats concernés.`;
exports.pageCount = pageCount;
