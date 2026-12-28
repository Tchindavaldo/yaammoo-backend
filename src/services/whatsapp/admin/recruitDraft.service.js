// Marchand invité (recruit_invite) : ses messages sont transmis à l'administrateur avec 2 ou 3
// réponses PROPOSÉES (texte, vidéo d'installation). RIEN n'est envoyé au marchand ici (décision du
// 28/12/2026) : l'administrateur choisit, corrige ou dicte, puis confirme (recruit_reply,
// recruitAdmin.js). Utilisé par recruitAgent.service.js. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { chat } = require('../../ai/openrouter.client');
const { fn } = require('../ai/agentLoop');
const { historyMessages, VOICE_RULE } = require('../ai/agentPrompt');
const { waitImages, attachRecentImages } = require('../ai/merchantImages');
const { tellAdmin } = require('../outreach/outreach.service');
const { readable } = require('../outreach/outreachTexts');
const recruits = require('./recruit.service');

const MAX_REPLIES = 3;
const STATUS = {
  invited: 'invité, sans réponse',
  replied: 'en conversation',
  trying: "essaie l'application",
  shop_created: 'dit avoir créé sa boutique',
  wants_whatsapp: 'veut gérer sa boutique par WhatsApp',
  declined: 'a refusé',
};

const RULES = `Un marchand du Cameroun, sans boutique, répond sur WhatsApp à Yaammoo (application de commande de repas) qui l'a invité à vendre ses plats. Tu n'écris PAS au marchand : tu prépares des réponses pour l'administrateur de Yaammoo, qui choisira. Appelle l'outil proposer, une seule fois.

But : l'aider à essayer l'application, puis à créer sa boutique, une étape à la fois.
Repli, SEULEMENT s'il refuse l'application ou dit ne pas pouvoir l'utiliser : le mode WhatsApp (il reçoit et gère ses commandes ici ; sa boutique se crée quand même dans l'application).

Règles des réponses :
- 2 ou 3 réponses vraiment différentes, la meilleure en premier. Chacune : un texte complet prêt à envoyer, une vidéo d'installation (sa clé exacte, prise dans videos), ou les deux (le texte part d'abord).
- Pour installer l'application ou créer la boutique, propose la vidéo qui correspond, sauf s'il l'a déjà reçue.
- Texte : français simple, une à trois phrases courtes, vouvoiement, pas d'emoji, une seule question. Pas de « Bonjour » dans une conversation déjà commencée. Réponds d'abord à ce qu'il demande.
- N'invente rien : ni lien, ni prix, ni frais, ni fonctionnalité, ni délai. Une question dont tu n'as pas la réponse : mets-la dans aSavoir, et propose un texte qui dit que l'équipe Yaammoo revient vers lui.
- Il refuse ou est agacé : un court message poli de fin, sans relance.
${VOICE_RULE}`;

const TOOL = fn(
  'proposer',
  "Réponses proposées à l'administrateur, et où en est le marchand.",
  {
    reponses: {
      type: 'array',
      items: {
        type: 'object',
        properties: { texte: { type: 'string', description: 'Texte complet prêt à envoyer' }, video: { type: 'string', description: "Clé d'une vidéo de la liste videos" } },
        additionalProperties: false,
      },
    },
    statut: { type: 'string', enum: Object.keys(STATUS).filter(s => s !== 'invited'), description: 'Seulement si son dernier message le montre' },
    note: { type: 'string', description: "Une phrase utile à Yaammoo (objection, ville, type de cuisine, nom de sa boutique), s'il vient de la donner" },
    aSavoir: { type: 'string', description: "Question à laquelle seul l'administrateur peut répondre" },
  },
  ['reponses']
);

const parse = call => {
  try {
    const a = call?.function?.arguments;
    return typeof a === 'string' ? JSON.parse(a) : a || null;
  } catch {
    return null;
  }
};

/** Réponses du modèle -> celles que l'administrateur peut vraiment envoyer. */
const usable = (list, videos) => {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    const text = typeof r?.texte === 'string' ? r.texte.trim().slice(0, 700) : '';
    const video = videos.find(v => v.key === r?.video) || null;
    if (text || video) out.push({ text, video });
    if (out.length === MAX_REPLIES) break;
  }
  return out;
};

/** Réponses proposées par le modèle, null s'il n'a rien donné après 2 essais. N'envoie rien. */
const draft = async (recruit, history, ai) => {
  const videos = await recruits.listVideos();
  const state = { marchand: recruit.name, avancement: STATUS[recruit.status] || recruit.status, note: recruit.note, videos };
  const system = `${RULES}\n\nÉtat actuel (JSON) :\n${JSON.stringify(state)}`;
  const messages = attachRecentImages([{ role: 'system', content: system }, ...historyMessages(history)], history);
  for (let i = 0; i < 2; i += 1) {
    const r = await chat({ models: ai.models, messages, tools: [TOOL], timeoutMs: ai.timeoutMs });
    const a = r.ok ? parse(r.message.tool_calls?.find(t => t.function?.name === 'proposer')) : null;
    if (a) return { ...a, replies: usable(a.reponses, videos) };
    console.warn(`⚠️ [RECRUTEMENT] ${recruit.phone} : pas de réponse proposée (${r.error || 'outil non appelé'})`);
  }
  return null;
};

const replyLine = (r, i) => `${i + 1}. ${[r.text && `« ${r.text} »`, r.video && `(vidéo « ${r.video.titre} », clé ${r.video.key})`].filter(Boolean).join(' puis ')}`;

// Dernier message déjà transmis, par numéro. Perdu au redémarrage : on repart alors de ses
// messages arrivés après notre dernier envoi.
const reported = new Map();
const time = m => new Date(m.createdAt).getTime();
const unreported = (phone, history) => {
  const since = reported.get(phone);
  const rows = since ? history.filter(m => time(m) > since) : history.slice(history.map(m => m.direction).lastIndexOf('out') + 1);
  return rows.filter(m => m.direction === 'in');
};

/** Transmet à l'administrateur les nouveaux messages du marchand, mot pour mot. Ne lève jamais. */
exports.report = async (phone, ai) => {
  try {
    await waitImages(phone);
    const recruit = await repos.waRecruits.get(phone);
    if (!recruit) return;
    const sinceIso = new Date(Date.now() - ai.retentionDays * 864e5).toISOString();
    const history = await repos.waConversations.listByPhone(phone, { sinceIso, limit: ai.historyMax });
    const rows = unreported(phone, history);
    if (!rows.length) return;

    // Un modèle en panne n'empêche jamais de transmettre le message.
    const d = ai.enabled ? await draft(recruit, history, ai).catch(e => console.error(`❌ [RECRUTEMENT] réponses proposées ${phone} : ${e.message}`)) : null;
    const status = recruits.STATUSES.includes(d?.statut) ? d.statut : recruit.status === 'invited' ? 'replied' : recruit.status;
    const note = typeof d?.note === 'string' && d.note.trim() ? d.note.trim().slice(0, 300) : undefined;
    if (status !== recruit.status || note) await repos.waRecruits.upsert({ phone, status, note });

    const name = recruit.name || phone;
    const known = note || recruit.note;
    const proposals = d?.replies.length
      ? `Je ne lui ai rien répondu. Réponses possibles pour ${name} :\n${d.replies.map(replyLine).join('\n')}\n\nDites-moi laquelle envoyer, corrigez-la, ou dictez la vôtre.`
      : 'Je ne lui ai rien répondu : dites-moi quoi écrire.';
    const lines = [
      `${name} (marchand invité) a répondu.`,
      '',
      ...rows.map(m => `${name} : ${readable(m.body)}`),
      '',
      `Point : ${STATUS[status] || status}${known ? ` ; ${known}` : ''}.`,
      `Numéro : ${phone}`,
      ...(d?.aSavoir ? [`À savoir : ${String(d.aSavoir).trim().slice(0, 300)}`] : []),
      '',
      proposals,
    ];
    await tellAdmin({ phone, name, who: `Marchand invité ${name}`, sentBy: recruit.invitedBy }, lines.join('\n'));
    reported.set(phone, time(rows[rows.length - 1]));
  } catch (e) {
    console.error(`❌ [RECRUTEMENT] compte rendu ${phone} : ${e.message}`);
  }
};
