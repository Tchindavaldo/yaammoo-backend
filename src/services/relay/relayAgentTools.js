// Outils de l'agent relais (migration 109) : plats lus dans le menu du marchand, création
// après sa confirmation, alerte à l'équipe. `ctx` = { phone, relay, flags }.
// Utilisé par relayAgent.service.js. Doc : architecture/relay-shops.md.
const repos = require('../../repositories');
const { fn, runTool } = require('../whatsapp/ai/agentLoop');
const relayMenu = require('./relayMenu.service');
const relayOrders = require('./relayOrders.service');

const commande = { type: 'string', description: 'Numéro de la commande, tel que dans ton message (ex. DLA-MA2-0012)' };

const prix = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      prix: { type: 'integer', description: 'FCFA, le prix annoncé par le marchand' },
      description: { type: 'string', description: 'Taille ou option, ex. Petit, Grand (si plusieurs prix)' },
    },
    required: ['prix'],
    additionalProperties: false,
  },
};

exports.definitions = [
  fn(
    'propose_menu',
    "Garde les plats, boissons et extras que tu as lus dans le message ou la photo du marchand, en attendant qu'il confirme la liste. N'enregistre rien dans l'app. Après l'appel, récapitule-lui la liste (plats et prix) et demande-lui si c'est bien ça.",
    {
      plats: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            nom: { type: 'string' },
            type: { type: 'string', enum: ['plat', 'boisson', 'extra'], description: 'boisson = tout ce qui se boit ; extra = accompagnement, supplément ou sauce ajouté à un plat ; plat = le reste' },
            categorie: { type: 'string', description: "Pour un plat : Poulet, Burger, Pizza, sinon sa famille (Poisson, Shawarma, Grillades…). Pour une boisson ou un extra : le titre de sa rubrique" },
            prix,
          },
          required: ['nom', 'type', 'categorie', 'prix'],
          additionalProperties: false,
        },
      },
    },
    ['plats']
  ),
  fn('confirm_menu', 'Le marchand vient de confirmer la liste récapitulée (« oui », « c’est ça ») : enregistre les plats. Seulement après sa confirmation, jamais avant.'),
  fn(
    'commande_disponible',
    "Le marchand confirme que la commande est disponible ET a confirmé le numéro sur lequel il est payé : le paiement part tout de suite et la commande passe en cours. Seulement après ces deux confirmations.",
    { commande, numeroPaiement: { type: 'string', description: 'Numéro Mobile Money confirmé par le marchand pour CETTE commande' } },
    ['commande', 'numeroPaiement']
  ),
  fn('commande_prix', "Le marchand annonce un prix plus cher pour le plat d'une commande.", { commande, prixUnitaire: { type: 'integer', description: 'Nouveau prix d’UNE portion, en FCFA' } }, ['commande', 'prixUnitaire']),
  fn('commande_emballage', "Le marchand demande un prix pour l'emballage d'une commande, en plus des plats.", { commande, prixEmballage: { type: 'integer', description: "Prix de l'emballage pour TOUTE la commande, en FCFA" } }, ['commande', 'prixEmballage']),
  fn('commande_indisponible', "Le marchand dit que le plat d'une commande n'est pas disponible.", { commande }, ['commande']),
  fn('commande_prete', 'Le marchand dit que la commande est prête : notre livreur va passer la récupérer.', { commande }, ['commande']),
  fn('plat_disponible', "Le marchand répond à une demande de disponibilité (« demandesDisponibilite »), pas à une commande.", { demande: { type: 'string', description: 'Identifiant de la demande' }, disponible: { type: 'boolean' } }, ['demande', 'disponible']),
  fn(
    'alert_admin',
    "Prévient l'équipe Yaammoo : le marchand veut parler à quelqu'un, pose une question que tu ne peux pas traiter, ou refuse.",
    { resume: { type: 'string' } },
    ['resume']
  ),
];

const handlers = {
  propose_menu: async (ctx, { plats }) => {
    const r = await relayMenu.proposeMenu(ctx.relay, plats);
    if (r.error) return r;
    return { ok: true, plats: r.plats, ...(r.dejaPresents?.length ? { dejaPresents: r.dejaPresents } : {}), info: 'Récapitule la liste au marchand et demande-lui de confirmer.' };
  },
  confirm_menu: async ctx => {
    // Relu en base : la liste en attente peut avoir changé depuis le début du tour.
    const relay = await repos.relayShops.getByFastFood(ctx.relay.fastFoodId);
    const r = await relayMenu.createMenus(relay);
    if (r.error) return r;
    return { ok: true, crees: r.crees.length, ...(r.echecs.length ? { echecs: r.echecs } : {}), info: 'Remercie-le simplement ; dis que tu reviendras vers lui pour commander.' };
  },
  commande_disponible: (ctx, { commande: ref, numeroPaiement }) => relayOrders.confirmAvailable(ctx.phone, ref, numeroPaiement),
  commande_prix: (ctx, { commande: ref, prixUnitaire }) => relayOrders.reportPrice(ctx.phone, ref, prixUnitaire),
  commande_emballage: (ctx, { commande: ref, prixEmballage }) => require('./relayPackaging.service').reportPackaging(ctx.phone, ref, prixEmballage),
  commande_indisponible: (ctx, { commande: ref }) => relayOrders.reportUnavailable(ctx.phone, ref),
  commande_prete: (ctx, { commande: ref }) => relayOrders.markReady(ctx.phone, ref),
  plat_disponible: async (ctx, { demande, disponible }) => {
    const { answer, openForRelayPhone } = require('../order/dishChoice/dishAsks.service');
    const ask = (await openForRelayPhone(ctx.phone)).find(a => a.id === String(demande));
    if (!ask) return { error: 'Aucune demande ouverte avec cet identifiant.' };
    const r = await answer(ask.id, disponible === true);
    return r.ok ? { ok: true, info: disponible === true ? 'Dis-lui de ne rien préparer pour le moment.' : 'Remercie-le.' } : { error: r.message };
  },
  alert_admin: async (ctx, { resume }) => {
    const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');
    const shop = await repos.fastfoods.getById(ctx.relay.fastFoodId);
    const alert = await alertAdmins({ source: 'merchant', sourcePhone: ctx.phone, fastFoodId: ctx.relay.fastFoodId, who: `Marchand de la boutique relais ${shop?.name || ctx.relay.fastFoodId}`, summary: String(resume || '').slice(0, 400) });
    return alert ? { ok: true, info: "L'équipe est prévenue : dis-le sans promettre de délai." } : { error: "L'alerte n'a pas pu partir." };
  },
};

/** Exécute un appel d'outil du modèle. Renvoie toujours un objet (erreur comprise). */
exports.run = (ctx, name, rawArgs) => runTool(handlers, ctx, name, rawArgs);
