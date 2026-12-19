// Outils de l'agent IA du support : my_orders (lecture seule, statuts sans montants) et
// escalate_to_admin (alerte WhatsApp aux super-administrateurs, fil passe en `pending`).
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
    "Transmet la demande à l'équipe Yaammoo (elle répondra dans ce même chat). Pour tout ce que tu ne peux pas régler toi-même.",
    {
      resume: { type: 'string', description: 'Le problème en une phrase' },
      details: { type: 'string', description: 'Contexte utile : n° de commande, ce qui a été dit, ce que la personne demande' },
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

  escalate_to_admin: async (ctx, { resume, details }) => {
    const who = `${ctx.thread.client?.nom || [ctx.user?.prenom, ctx.user?.nom].filter(Boolean).join(' ') || 'Un utilisateur'} (support, ${ctx.thread.topic || 'message'})`;
    const alert = await alertAdmins({ source: 'support', threadId: ctx.thread.id, who, summary: resume, details: details || '' });
    if (!alert) return { error: "L'équipe n'a pas pu être prévenue : dis à la personne de réessayer plus tard." };
    ctx.flags.escalated = true;
    // Fil en attente d'un humain : l'agent ne repond plus tant que l'equipe n'a pas clos / rouvert.
    await repos.supportThreads.updateThread(ctx.thread.id, { status: 'pending' });
    return { ok: true, info: "L'équipe Yaammoo est prévenue : dis-le à la personne, sans promettre de délai." };
  },
};

exports.run = (ctx, name, args) => runTool(handlers, ctx, name, args);
