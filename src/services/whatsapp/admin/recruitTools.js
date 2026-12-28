// Outils de l'agent de recrutement WhatsApp, en mode AUTO seulement (outreach_auto) : vidéos
// d'installation, statut du marchand, alerte aux administrateurs. `ctx` = { phone, recruit, flags }.
// Utilisé par admin/recruitAgent.service.js. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { fn, runTool } = require('../ai/agentLoop');
const recruit = require('./recruit.service');
const { alertAdmins } = require('./adminAlerts.service');

exports.definitions = [
  fn('list_install_videos', "Vidéos d'installation disponibles (clé, titre, quand l'envoyer)."),
  fn('send_install_video', "Envoie au marchand une vidéo d'installation, directement comme vidéo WhatsApp.", { key: { type: 'string', description: 'Clé donnée par list_install_videos' } }, ['key']),
  fn('set_recruit_status', 'Note où en est le marchand.', { status: { type: 'string', enum: recruit.STATUSES }, note: { type: 'string', description: 'Une phrase utile à Yaammoo (objection, ville, type de cuisine…)' } }, ['status']),
  fn('request_whatsapp_mode', "Le marchand veut gérer sa boutique par WhatsApp (au lieu de, ou en plus de, l'app) : prévient le super agent admin, qui passera sa boutique en mode WhatsApp. À appeler seulement quand sa boutique est créée dans l'app (ou qu'il en donne le nom) ; son numéro WhatsApp doit être celui de cette conversation.", { shopName: { type: 'string', description: 'Nom de sa boutique dans l\'app' } }, ['shopName']),
  fn('alert_admin', "Prévient l'équipe Yaammoo d'une question ou d'une demande que tu ne peux pas traiter.", { resume: { type: 'string' } }, ['resume']),
];

const handlers = {
  list_install_videos: async () => ({ videos: await recruit.listVideos() }),
  send_install_video: (ctx, { key }) => recruit.sendVideo({ phone: ctx.phone, key }),
  set_recruit_status: async (ctx, { status, note }) => {
    if (!recruit.STATUSES.includes(status)) return { error: 'Statut inconnu.' };
    await repos.waRecruits.upsert({ phone: ctx.phone, status, note: typeof note === 'string' ? note.slice(0, 300) : undefined });
    // Venu du démarchage (migration 115) : l'app ne lui convient pas -> accord menu et logo, une fois.
    const outreach = status === 'declined' ? await repos.waOutreach.get(ctx.phone).catch(() => null) : null;
    if (outreach && !outreach.stoppedAt && !outreach.mediaAskedAt) {
      const r = await require('../outreach/outreach.service').askMedia(outreach);
      if (r.ok) {
        ctx.flags.replied = true;
        return { ok: true, info: 'Yaammoo lui a demandé son accord pour son menu et son logo : ta réponse finale est vide.' };
      }
    }
    return { ok: true };
  },
  request_whatsapp_mode: async (ctx, { shopName }) => {
    const name = String(shopName || '').trim().slice(0, 80);
    if (!name) return { error: 'Nom de la boutique manquant.' };
    await repos.waRecruits.upsert({ phone: ctx.phone, status: 'wants_whatsapp', note: `Veut le mode WhatsApp pour « ${name} »` });
    const who = `Marchand ${ctx.recruit?.name || ctx.phone}`;
    const alert = await alertAdmins({ source: 'merchant', sourcePhone: ctx.phone, who, summary: `${who} veut le mode WhatsApp pour sa boutique « ${name} »`, details: `Numéro WhatsApp ${ctx.phone}. À faire : find_shop « ${name} », vérifier que son numéro WhatsApp est ${ctx.phone}, puis proposer shop_whatsapp { fastFoodId, enabled: true }.` });
    return alert ? { ok: true, info: "Le super agent est prévenu et passera la boutique en mode WhatsApp après vérification. Dis-le au marchand sans promettre de délai ; il recevra un message sur ce numéro." } : { error: "L'alerte n'a pas pu partir." };
  },

  alert_admin: async (ctx, { resume }) => {
    const who = `Marchand approché ${ctx.recruit?.name || ctx.phone}`;
    const alert = await alertAdmins({ source: 'merchant', sourcePhone: ctx.phone, who, summary: resume });
    return alert ? { ok: true, info: "L'équipe est prévenue : dis-le sans promettre de délai." } : { error: "L'alerte n'a pas pu partir." };
  },
};

/** Exécute un appel d'outil du modèle. Renvoie toujours un objet (erreur comprise). */
exports.run = (ctx, name, rawArgs) => runTool(handlers, ctx, name, rawArgs);
