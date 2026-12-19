// Outils de l'agent IA du support : my_orders (lecture seule, statuts sans montants) et
// escalate_to_admin (fil mis EN SUSPENS `pending`, visible par le super-admin ; alerte WhatsApp
// seulement si `urgent`).
// `ctx` = { thread, user, flags }. Doc : architecture/support.md.
const repos = require('../../../repositories');
const { fn, runTool } = require('../../whatsapp/ai/agentLoop');
const { alertAdmins } = require('../../whatsapp/admin/adminAlerts.service');
const msg = require('../../whatsapp/merchantMessages');

const when = iso => (iso ? new Date(iso).toLocaleString('fr-FR', { timeZone: 'Africa/Douala', dateStyle: 'short', timeStyle: 'short' }) : null);

exports.definitions = [
  fn('my_orders', "Les 5 dernières commandes de la personne : n°, boutique, plats, statut, date. Pas de montants.", {}),
  fn(
    'escalate_to_admin',
    "Met la demande en suspens pour l'équipe Yaammoo (elle répondra dans ce même chat). Pour tout ce que tu ne peux pas régler toi-même. urgent = true SEULEMENT pour un cas critique à régler tout de suite (argent débité sans commande, sécurité, compte piraté, blocage grave) : l'administrateur est alors prévenu directement sur WhatsApp ; sinon il consulte les fils en suspens quand il veut.",
    {
      resume: { type: 'string', description: 'Le problème en une phrase' },
      details: { type: 'string', description: 'Contexte utile : n° de commande, ce qui a été dit, ce que la personne demande' },
      urgent: { type: 'boolean', description: 'true = cas critique, alerte WhatsApp immédiate (rare)' },
    },
    ['resume']
  ),
];

const handlers = {
  my_orders: async ctx => {
    const orders = (await repos.orders.getByUser(ctx.thread.userId)) || [];
    orders.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const out = [];
    for (const o of orders.slice(0, 5)) {
      const shop = await repos.fastfoods.getById(o.fastFoodId).catch(() => null);
      out.push({ numero: msg.ref(o), boutique: shop?.name || null, plats: msg.plats(o), statut: msg.statusLabel(o.status), creeeLe: when(o.createdAt), demandeAnnulation: o.cancelRequest?.status || null });
    }
    return { commandes: out, total: orders.length };
  },

  escalate_to_admin: async (ctx, { resume, details, urgent }) => {
    // Fil en attente d'un humain : l'agent ne repond plus, l'equipe le voit par l'agent admin.
    await repos.supportThreads.updateThread(ctx.thread.id, { status: 'pending' });
    ctx.flags.escalated = true;
    if (urgent === true) {
      const who = `${ctx.thread.client?.nom || [ctx.user?.prenom, ctx.user?.nom].filter(Boolean).join(' ') || 'Un utilisateur'} (support URGENT, ${ctx.thread.topic || 'message'})`;
      await alertAdmins({ source: 'support', threadId: ctx.thread.id, who, summary: resume, details: details || '' });
    }
    return { ok: true, info: "La demande est en suspens pour l'équipe Yaammoo : dis-le à la personne, sans promettre de délai." };
  },
};

exports.run = (ctx, name, args) => runTool(handlers, ctx, name, args);
