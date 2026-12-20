// Outils de l'agent de recrutement WhatsApp (marchand approché, sans boutique) : vidéos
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
  fn('alert_admin', "Prévient l'équipe Yaammoo d'une question ou d'une demande que tu ne peux pas traiter.", { resume: { type: 'string' } }, ['resume']),
];

const handlers = {
  list_install_videos: async () => ({ videos: await recruit.listVideos() }),
  send_install_video: (ctx, { key }) => recruit.sendVideo({ phone: ctx.phone, key }),
  set_recruit_status: async (ctx, { status, note }) => {
    if (!recruit.STATUSES.includes(status)) return { error: 'Statut inconnu.' };
    await repos.waRecruits.upsert({ phone: ctx.phone, status, note: typeof note === 'string' ? note.slice(0, 300) : undefined });
    return { ok: true };
  },
  alert_admin: async (ctx, { resume }) => {
    const who = `Marchand approché ${ctx.recruit?.name || ctx.phone}`;
    const alert = await alertAdmins({ source: 'merchant', sourcePhone: ctx.phone, who, summary: resume });
    return alert ? { ok: true, info: "L'équipe est prévenue : dis-le sans promettre de délai." } : { error: "L'alerte n'a pas pu partir." };
  },
};

/** Exécute un appel d'outil du modèle. Renvoie toujours un objet (erreur comprise). */
exports.run = (ctx, name, rawArgs) => runTool(handlers, ctx, name, rawArgs);
