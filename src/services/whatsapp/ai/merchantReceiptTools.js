// Outils « livraison sans scan » de l'agent IA du MARCHAND WhatsApp (décision du 20/12/2026) :
// le client était injoignable, le QR n'a pas pu être scanné, la commande est restée « en
// livraison ». Le marchand liste ces commandes pour un jour (unscanned_orders) et réclame
// celles qu'il a bien remises (claim_unscanned) : l'équipe Yaammoo fait confirmer la réception
// par le client puis libère la part (order/receiptCheck.service.js). Aucun statut ne change ici.
// `ctx` = { phone, shops, orders (vue marchand, en cours), flags }. Doc : architecture/whatsapp-ai.md.
const { fn } = require('./agentLoop');
const { resolveRefs, viewOf, deliveryDay, dayFmt } = require('./agentOrders');
const receiptCheck = require('../../order/receiptCheck.service');

const STATE = {
  claimed: 'réclamée, en attente de la confirmation du client',
  asked: 'question posée au client, en attente de sa réponse',
  confirmed: 'le client confirme l’avoir reçue, en attente du versement',
  denied: 'le client dit ne pas l’avoir reçue, l’équipe Yaammoo décide',
};

exports.NAMES = ['unscanned_orders', 'claim_unscanned'];

exports.definitions = [
  fn(
    'unscanned_orders',
    "Commandes encore « en livraison » d'UN jour de livraison (aujourd'hui par défaut) : celles qu'il a pu remettre sans scanner le QR du client (téléphone du client éteint). Avec leur part boutique et l'état d'une réclamation déjà faite.",
    { jour: { type: 'string', description: "AAAA-MM-JJ ; absent = aujourd'hui" } }
  ),
  fn(
    'claim_unscanned',
    "Réclame à Yaammoo des commandes livrées sans scan du QR (client injoignable) : l'équipe Yaammoo fait confirmer la réception par le client, puis verse la part de la boutique. Seulement les commandes que le marchand désigne lui-même, après lui avoir montré la liste (unscanned_orders).",
    { refs: { type: 'array', items: { type: 'string' }, description: 'Numéros de commande désignés par le marchand' } },
    ['refs']
  ),
];

exports.handlers = {
  unscanned_orders: async (ctx, { jour }) => {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(jour || '')) ? jour : dayFmt.format(new Date());
    const byShop = new Map(ctx.shops.map(s => [s.id, s.name]));
    const list = ctx.orders.filter(o => o.status === 'delivering' && deliveryDay(o) === day);
    return {
      jour: day,
      commandes: list.map(o => ({ ...viewOf(o, byShop.get(o.fastFoodId)), reclamation: STATE[o.receiptCheck?.status] || null })),
      info: list.length ? 'Demande-lui lesquelles il a bien remises avant de réclamer.' : 'Aucune commande en livraison ce jour-là.',
    };
  },

  claim_unscanned: async (ctx, { refs }) => {
    const { found, missing } = resolveRefs(refs, ctx.orders);
    const r = await receiptCheck.claim({ shops: ctx.shops, orderIds: found.map(o => o.id), phone: ctx.phone });
    await ctx.reload();
    return {
      reclamees: r.claimed,
      refusees: [...r.refused, ...missing.map(ref => ({ ref, raison: 'commande introuvable parmi les commandes en cours' }))],
      info: r.claimed.length ? "Réclamation transmise à l'équipe Yaammoo : elle fait confirmer la réception par le client, puis la part est versée. Dis-le au marchand, sans promettre de délai." : 'Rien n’a été réclamé.',
    };
  },
};
