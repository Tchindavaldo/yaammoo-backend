// Outils de l'agent IA ADMIN WhatsApp (migration 098) : lecture directe (alertes, support,
// boutiques, commandes, réglages) et super-actions proposées puis confirmées par
// l'administrateur (adminActions.service.js). `ctx` = { phone, flags }.
// Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { fn, runTool } = require('../ai/agentLoop');
const actions = require('./adminActions.service');
const msg = require('../merchantMessages');
const recruit = require('./recruit.service');
const installVideo = require('./installVideoUpload');
const outreachAdmin = require('./outreachAdmin');

const when = iso => (iso ? new Date(iso).toLocaleString('fr-FR', { timeZone: 'Africa/Douala', dateStyle: 'short', timeStyle: 'short' }) : null);
const cut = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ''));

exports.definitions = [
  ...outreachAdmin.definitions,
  fn('list_alerts', 'Alertes ouvertes (boutiques, livreurs, support), plus récentes d’abord.'),
  fn('close_alert', 'Ferme une alerte traitée.', { alertId: { type: 'string' } }, ['alertId']),
  fn('support_threads', 'Fils du support de la plateforme (messages des utilisateurs à Yaammoo).', {
    nonLus: { type: 'boolean', description: 'true = seulement ceux qui attendent une réponse' },
  }),
  fn('support_messages', "Messages d'un fil support, dans l'ordre.", { threadId: { type: 'string' } }, ['threadId']),
  fn('support_resume', "Rend la main à l'agent de support de l'app sur un fil en suspens (« reprends la main », « l'agent reprend ») : le fil repasse en `open` et l'agent répond tout de suite au dernier message resté sans réponse. Rien à confirmer.", { threadId: { type: 'string' } }, ['threadId']),
  fn('support_stats', 'Bilan du support de la plateforme sur N jours : nombre de fils par catégorie (question, probleme, assistance, suggestion, discussion) et en attente de réponse.', {
    jours: { type: 'integer', description: '7 par défaut' },
  }),
  fn('find_shop', 'Cherche une boutique par son nom : id, nom, mode WhatsApp, masquée.', { nom: { type: 'string' } }, ['nom']),
  fn('find_order', "Commande par son id, son numéro (DLA-MA2-0012) ou les 6 derniers caractères de son id : statut, boutique, plats, total payé, date.", { ref: { type: 'string' } }, ['ref']),
  fn('receipt_claims', "Réclamations de livraison sans scan (client injoignable au moment de la remise) : commandes encore en livraison, part de la boutique, et où en est la confirmation du client."),
  fn('list_settings', 'Réglages de la plateforme (clé, valeur, description). filtre = mot contenu dans la clé.', { filtre: { type: 'string' } }),
  fn(
    'propose_admin_action',
    "Propose une super-action à l'administrateur : envoie lui-même le résumé avec les boutons Confirmer / Annuler ; RIEN ne s'exécute avant sa confirmation.",
    {
      action: { type: 'string', enum: actions.ACTIONS },
      params: { type: 'object', description: 'Paramètres de l’action (voir les consignes)' },
      message: { type: 'string', description: 'Une phrase qui introduit la demande de confirmation' },
    },
    ['action', 'params']
  ),
  fn('confirm_admin_action', "Exécute une action en attente que l'administrateur vient de confirmer PAR ÉCRIT (« oui », « vas-y »).", { actionId: { type: 'string' } }, ['actionId']),
  fn('recruit_invite', "Confie à l'agent des boutiques la mission d'approcher un marchand sans boutique (son numéro) : c'est CET agent, pas toi, qui lui écrit, le guide (essai de l'app, création de la boutique) et lui envoie les vidéos d'installation. Pas de confirmation requise : l'administrateur l'a demandé.", { phone: { type: 'string', description: 'Numéro WhatsApp du marchand' }, name: { type: 'string', description: 'Son prénom ou nom, si connu' } }, ['phone']),
  fn('recruit_list', 'Marchands approchés et leur avancement (invited, replied, trying, shop_created, declined).'),
  fn('recruit_conversation', "Conversation de l'agent des boutiques avec un marchand approché : ce qui s'est dit, s'il est d'accord, s'il a essayé l'app (30 derniers messages).", { phone: { type: 'string' } }, ['phone']),
  fn('list_install_videos', "Vidéos d'installation en base (clé, titre, quand l'envoyer)."),
  fn('shop_menus', "Plats d'une boutique (id, nom, prix, disponible, nombre de vraies photos ; photo provisoire comptée à 0).", { fastFoodId: { type: 'string' } }, ['fastFoodId']),
  fn('set_menu_photos', "Pose des photos qu'il vient d'envoyer sur un plat d'une boutique (3 au plus). images = adresses exactes vues dans la conversation ([image https://…]).", {
    fastFoodId: { type: 'string' },
    plat: { type: 'string', description: 'Id ou nom exact du plat (shop_menus)' },
    images: { type: 'array', items: { type: 'string' } },
    mode: { type: 'string', enum: ['ajouter', 'remplacer'], description: 'ajouter : à la suite des vraies photos déjà posées ; remplacer : seulement celles-ci' },
  }, ['fastFoodId', 'plat', 'images', 'mode']),
  fn('set_shop_logo', "Pose ou remplace le logo d'une boutique, tout de suite. image = adresse exacte vue dans la conversation ([image https://…]) : envoyée par l'administrateur, ou par le marchand de cette boutique.", { fastFoodId: { type: 'string' }, image: { type: 'string' } }, ['fastFoodId', 'image']),
  fn('relay_list', "Boutiques relais (agent relais) : alias, numéro et nom du marchand, où en est son menu (demandé, liste à confirmer, plats créés)."),
  fn('relay_conversation', "Conversation de l'agent relais avec le marchand d'une boutique relais (30 derniers messages).", { phone: { type: 'string', description: 'Numéro du marchand' } }, ['phone']),
  fn('save_install_video', "Enregistre (ou remplace, même clé) une vidéo d'installation qu'il vient d'envoyer : elle devient disponible pour l'agent de recrutement.", {
    url: { type: 'string', description: 'Adresse exacte vue dans la conversation ([video https://…])' },
    key: { type: 'string', description: 'Clé courte snake_case (install_android, install_ios, create_shop…)' },
    title: { type: 'string', description: 'Titre lu par l’agent et légende de la vidéo' },
    description: { type: 'string', description: "Quand l'envoyer" },
    sort: { type: 'integer', description: "Ordre d'affichage (optionnel)" },
  }, ['url', 'key', 'title']),
  fn('set_install_video_active', "Active ou désactive une vidéo d'installation.", { key: { type: 'string' }, active: { type: 'boolean' } }, ['key', 'active']),
  fn('switch_env', "Bascule le super-administrateur sur l'AUTRE environnement Yaammoo (prod ou test) quand il le demande (« passe en test », « passe en prod ») : ses messages suivants y vont. Rien à confirmer.", { vers: { type: 'string', enum: ['prod', 'test'] } }, ['vers']),
  fn('cancel_admin_action', "Annule une action en attente que l'administrateur refuse.", { actionId: { type: 'string' } }, ['actionId']),
];

// Photos de plats posées par l'administrateur (3 au plus par plat).
const MAX_MENU_PHOTOS = 3;
const pnorm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const realPhotos = (menu, provisional) => [menu.coverImage, ...(menu.images || [])].filter((u, i, a) => u && u !== provisional && a.indexOf(u) === i);

const handlers = {
  ...outreachAdmin.handlers,
  shop_menus: async (ctx, { fastFoodId }) => {
    const shop = await repos.fastfoods.getById(fastFoodId).catch(() => null);
    if (!shop) return { error: 'Boutique introuvable (find_shop).' };
    const { defaultMenuImage } = require('../ai/menuActions');
    const provisional = await defaultMenuImage();
    const menus = await repos.menus.getByFastFood(fastFoodId);
    return { boutique: shop.name, plats: menus.map(m => ({ id: m.id, nom: m.name || m.titre, prix: (m.prices || []).map(p => p.price), disponible: m.status !== 'unavailable', photos: realPhotos(m, provisional).length })) };
  },
  set_menu_photos: async (ctx, { fastFoodId, plat, images, mode }) => {
    const list = (Array.isArray(images) ? images : []).filter(u => typeof u === 'string' && u.trim()).map(u => u.trim());
    if (!list.length) return { error: 'Aucune image.' };
    // Seules les photos envoyées par CET administrateur ces 3 derniers jours.
    const sinceIso = new Date(Date.now() - 3 * 864e5).toISOString();
    const { imagesIn } = require('../ai/merchantImages');
    const history = await repos.waConversations.listByPhone(ctx.phone, { sinceIso, limit: 300 });
    const received = new Set(history.filter(h => h.direction === 'in').flatMap(h => imagesIn(h.body)));
    const unknown = list.filter(u => !received.has(u));
    if (unknown.length) return { error: "Image non reçue de lui (copie l'adresse exacte de [image …]).", images: unknown };
    const menus = await repos.menus.getByFastFood(fastFoodId);
    const menu = menus.find(m => m.id === plat) || menus.find(m => pnorm(m.name || m.titre) === pnorm(plat));
    if (!menu) return { error: `Plat « ${plat} » introuvable (shop_menus).` };
    const { defaultMenuImage } = require('../ai/menuActions');
    const provisional = await defaultMenuImage();
    const merged = (mode === 'ajouter' ? [...realPhotos(menu, provisional), ...list] : list).filter((u, i, a) => a.indexOf(u) === i).slice(-MAX_MENU_PHOTOS);
    const { updateMenuService } = require('../../menu/updateMenu.service');
    const r = await updateMenuService(menu.id, { coverImage: merged[0], coverImageHasBackground: true, images: merged });
    return r.success ? { ok: true, plat: menu.name || menu.titre, photos: merged.length, info: merged.length < MAX_MENU_PHOTOS ? `Il peut encore envoyer ${MAX_MENU_PHOTOS - merged.length} photo(s) pour ce plat.` : 'Le plat a ses 3 photos.' } : { error: r.message };
  },
  set_shop_logo: (ctx, { fastFoodId, image }) => require('../ai/shopLogo').setShopLogo({ fastFoodId, image, phone: ctx.phone, byAdmin: true }),
  relay_list: async () => {
    const { listRelayShops } = require('../../relay/relayShop.service');
    return { boutiquesRelais: (await listRelayShops()).map(r => ({ fastFoodId: r.fastFoodId, alias: r.alias, marchand: r.merchantPhone, nom: r.realName, statut: r.status, menu: r.menuState, depuis: when(r.createdAt) })) };
  },
  relay_conversation: async (ctx, { phone }) => {
    const e164 = await recruit.toE164(phone);
    if (!e164 || !(await repos.relayShops.getByPhone(e164))) return { error: "Ce numéro n'est pas le marchand d'une boutique relais (relay_list)." };
    const rows = await repos.waConversations.listByPhone(e164, { sinceIso: new Date(Date.now() - 90 * 864e5).toISOString(), limit: 30 });
    return { messages: rows.map(m => ({ de: m.direction === 'in' ? 'marchand' : 'yaammoo', texte: cut(m.body, 400), le: when(m.createdAt) })) };
  },
  list_alerts: async () => ({
    alertes: (await repos.waAdminAlerts.listOpen(20)).map(a => ({ alertId: a.id, source: a.source, resume: a.summary, details: cut(a.details, 600), whatsapp: a.sourcePhone, threadId: a.threadId, le: when(a.createdAt) })),
  }),

  close_alert: async (ctx, { alertId }) => {
    await repos.waAdminAlerts.close(alertId);
    return { ok: true };
  },

  support_threads: async (ctx, { nonLus }) => {
    const threads = (await repos.supportThreads.getPlatformThreads()).filter(t => !nonLus || (t.supportUnreadCount || 0) > 0);
    return {
      fils: threads.slice(0, 20).map(t => ({ threadId: t.id, utilisateur: t.client?.nom || null, categorie: t.topic, titre: t.title, dernierMessage: cut(t.lastMessage, 200), enAttente: t.supportUnreadCount || 0, statut: t.status, maj: when(t.updatedAt) })),
      total: threads.length,
    };
  },

  support_messages: async (ctx, { threadId }) => {
    const thread = await repos.supportThreads.getThreadById(threadId);
    if (!thread) return { error: 'Fil introuvable.' };
    const messages = await repos.supportThreads.getMessagesByThread(threadId);
    return { fil: { titre: thread.title, categorie: thread.topic, utilisateur: thread.client?.nom || null }, messages: messages.slice(-30).map(m => ({ de: m.author === 'support' ? 'Yaammoo' : 'utilisateur', texte: cut(m.text, 800), le: when(m.createdAt) })) };
  },

  support_resume: async (ctx, { threadId }) => {
    const r = await require('../../support/ai/supportAgent.service').resumeThread(threadId);
    return r.success ? { ok: true, agentReplying: r.agentReplying, info: r.agentReplying ? "L'agent répond au dernier message de l'utilisateur." : "Fil rouvert : l'agent répondra aux prochains messages." } : { error: r.message };
  },

  support_stats: async (ctx, { jours }) => {
    const days = Number.isInteger(jours) && jours > 0 ? Math.min(jours, 365) : 7;
    const since = Date.now() - days * 864e5;
    const threads = (await repos.supportThreads.getPlatformThreads()).filter(t => new Date(t.createdAt).getTime() >= since);
    const parCategorie = {};
    for (const t of threads) parCategorie[t.topic || 'autre'] = (parCategorie[t.topic || 'autre'] || 0) + 1;
    return { jours: days, nouveauxFils: threads.length, parCategorie, enAttenteDeReponse: threads.filter(t => (t.supportUnreadCount || 0) > 0).length };
  },

  find_shop: async (ctx, { nom }) => {
    const { getHiddenFastfoodIds } = require('../../settings/settings.service');
    const hidden = await getHiddenFastfoodIds();
    const found = await repos.fastfoods.searchByName(nom, { limit: 8 });
    const shops = await Promise.all(found.map(f => repos.fastfoods.getById(f.id)));
    return { boutiques: shops.filter(Boolean).map(s => ({ fastFoodId: s.id, nom: s.name, modeWhatsapp: s.whatsappOrders === true, masquee: hidden.has(s.id) })) };
  },

  find_order: async (ctx, { ref }) => {
    const byId = (await repos.orders.getByOrderNumber(ref).catch(() => null)) || (await repos.orders.getById(ref).catch(() => null));
    const list = byId ? [byId] : await repos.orders.findByIdSuffixAny(ref);
    if (!list.length) return { error: `Commande ${ref} introuvable.` };
    const out = [];
    for (const o of list) {
      const shop = await repos.fastfoods.getById(o.fastFoodId).catch(() => null);
      out.push({ orderId: o.id, numero: msg.ref(o), statut: msg.statusLabel(o.status), boutique: shop?.name || o.fastFoodId, plats: msg.plats(o), totalPayeFcfa: o.total, livraison: msg.livraison(o), creeeLe: when(o.createdAt), demandeAnnulation: o.cancelRequest?.status || null });
    }
    return { commandes: out };
  },

  receipt_claims: async () => ({ commandes: await require('../../order/receiptCheck.service').listOpen() }),

  list_settings: async (ctx, { filtre }) => {
    const term = String(filtre || '').toLowerCase();
    // listDetailed renvoie { categorie: [réglages] } (et non une liste) : à plat ici.
    const byCategory = await repos.settings.listDetailed();
    const rows = Object.entries(byCategory)
      .flatMap(([category, list]) => (list || []).map(r => ({ ...r, category })))
      .filter(r => !term || r.key.toLowerCase().includes(term) || String(r.description || '').toLowerCase().includes(term));
    return { reglages: rows.slice(0, 40).map(r => ({ cle: r.key, valeur: r.value, categorie: r.category, description: cut(r.description, 160) })), total: rows.length };
  },

  propose_admin_action: async (ctx, { action, params, message }) => {
    const r = await actions.propose({ phone: ctx.phone, action, params, message });
    if (r.ok) ctx.flags.replied = true;
    return r.ok ? { ok: true, actionId: r.actionId, info: 'Demande de confirmation envoyée avec les boutons.' } : { error: r.error };
  },

  confirm_admin_action: async (ctx, { actionId }) => {
    const r = await actions.execute(actionId, ctx.phone);
    return r.ok ? { ok: true, resultat: r.message } : { error: r.message };
  },

  switch_env: async (ctx, { vers }) => {
    const { getAiSettings } = require('../../settings/settings.service');
    const { envName, siblingKeyName } = await getAiSettings();
    if (vers === envName) return { ok: true, info: `Il est déjà sur ${envName} : dis-le-lui.` };
    if (!siblingKeyName) return { error: "Bascule non configurée (wa_sibling_key_name vide)." };
    const r = await require('../whatsappModule.client').handoverContact(ctx.phone, siblingKeyName);
    if (!r.ok) return { error: `Bascule refusée par le module : ${r.data?.message || r.status}` };
    await repos.waAdminAway.set(ctx.phone);
    ctx.flags.switched = vers;
    return { ok: true, info: `C'est fait : ses messages suivants vont sur ${vers}. Dis-le-lui en une phrase (pour revenir : « passe en ${envName || 'prod'} »). Ce qu'on lui envoie d'ici lui arrive toujours.` };
  },

  recruit_invite: async (ctx, { phone, name }) => recruit.invite({ phone, name, adminPhone: ctx.phone }),

  recruit_list: async () => ({ marchands: (await repos.waRecruits.list(30)).map(r => ({ phone: r.phone, nom: r.name, statut: r.status, note: r.note, maj: when(r.updatedAt) })) }),

  recruit_conversation: async (ctx, { phone }) => {
    const e164 = await recruit.toE164(phone);
    const recruitRow = e164 && (await repos.waRecruits.get(e164));
    if (!recruitRow) return { error: "Ce numéro n'est pas un marchand approché." };
    const rows = await repos.waConversations.listByPhone(e164, { sinceIso: new Date(Date.now() - 90 * 864e5).toISOString(), limit: 30 });
    return { marchand: { nom: recruitRow.name, statut: recruitRow.status, note: recruitRow.note }, messages: rows.map(m => ({ de: m.direction === 'in' ? 'marchand' : 'agent', texte: cut(m.body, 600), le: when(m.createdAt) })) };
  },

  list_install_videos: async () => ({ videos: await recruit.listVideos() }),

  save_install_video: async (ctx, { url, key, title, description, sort }) => {
    if (!installVideo.isStoredUrl(url)) return { error: "Adresse inconnue : copie l'adresse exacte de [video …] reçue de l'administrateur." };
    const k = String(key || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{2,40}$/.test(k)) return { error: 'Clé invalide : lettres minuscules, chiffres et _ (2 à 40).' };
    const v = await repos.waInstallVideos.upsert({ key: k, title: String(title).slice(0, 200), description, url, sort });
    return { ok: true, video: { key: v.key, titre: v.title } };
  },

  set_install_video_active: async (ctx, { key, active }) => {
    const v = await repos.waInstallVideos.setActive(String(key || '').trim(), !!active);
    return v ? { ok: true } : { error: 'Clé inconnue : appelle list_install_videos.' };
  },

  cancel_admin_action: async (ctx, { actionId }) => {
    const r = await actions.cancel(actionId, ctx.phone);
    return r.ok ? { ok: true, resultat: r.message } : { error: r.message };
  },
};

/** Exécute un appel d'outil du modèle. Renvoie toujours un objet (erreur comprise). */
exports.run = (ctx, name, rawArgs) => runTool(handlers, ctx, name, rawArgs);
