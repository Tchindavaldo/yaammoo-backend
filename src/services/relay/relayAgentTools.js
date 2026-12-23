// Outils de l'agent relais (migration 109) : plats lus dans le menu du marchand, création
// après sa confirmation, alerte à l'équipe. `ctx` = { phone, relay, flags }.
// Utilisé par relayAgent.service.js. Doc : architecture/relay-shops.md.
const repos = require('../../repositories');
const { fn, runTool } = require('../whatsapp/ai/agentLoop');
const relayMenu = require('./relayMenu.service');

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
    "Garde les plats que tu as lus dans le message ou la photo du marchand, en attendant qu'il confirme la liste. N'enregistre rien dans l'app. Après l'appel, récapitule-lui la liste (plats et prix) et demande-lui si c'est bien ça.",
    {
      plats: {
        type: 'array',
        items: {
          type: 'object',
          properties: { nom: { type: 'string' }, categorie: { type: 'string', description: 'Ex. Poulet, Poisson, Boissons (si évident)' }, prix },
          required: ['nom', 'prix'],
          additionalProperties: false,
        },
      },
    },
    ['plats']
  ),
  fn('confirm_menu', 'Le marchand vient de confirmer la liste récapitulée (« oui », « c’est ça ») : enregistre les plats. Seulement après sa confirmation, jamais avant.'),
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
  alert_admin: async (ctx, { resume }) => {
    const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');
    const shop = await repos.fastfoods.getById(ctx.relay.fastFoodId);
    const alert = await alertAdmins({ source: 'merchant', sourcePhone: ctx.phone, fastFoodId: ctx.relay.fastFoodId, who: `Marchand de la boutique relais ${shop?.name || ctx.relay.fastFoodId}`, summary: String(resume || '').slice(0, 400) });
    return alert ? { ok: true, info: "L'équipe est prévenue : dis-le sans promettre de délai." } : { error: "L'alerte n'a pas pu partir." };
  },
};

/** Exécute un appel d'outil du modèle. Renvoie toujours un objet (erreur comprise). */
exports.run = (ctx, name, rawArgs) => runTool(handlers, ctx, name, rawArgs);
