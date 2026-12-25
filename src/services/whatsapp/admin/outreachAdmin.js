// Démarchage WhatsApp côté SUPER AGENT ADMIN (migration 115) : outils de lecture et de réglage
// (liste, conversation, modèles, ajout, consigne) et actions confirmées par l'administrateur
// (premier message, message dicté, reprise). Fusionnés dans adminTools.js et adminActions.service.js.
// L'administrateur ne parle jamais directement au restaurant : tout passe par outreach/.
// Doc : architecture/whatsapp-outreach.md.
const repos = require('../../../repositories');
const { fn } = require('../ai/agentLoop');
const { sendText } = require('../merchantChannel');
const { windowOpen } = require('./adminAlerts.service');
const outreach = require('../outreach/outreach.service');
const { isPitch, norm } = require('../outreach/outreachTexts');

const when = iso => (iso ? new Date(iso).toLocaleString('fr-FR', { timeZone: 'Africa/Douala', dateStyle: 'short', timeStyle: 'short' }) : null);
const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const STATUS = {
  to_contact: 'à contacter',
  contacted: 'contacté, sans réponse',
  talking: 'en conversation',
  app: "essaie l'application",
  relay_ok: 'accord menu / logo',
  failed: 'premier message non livré',
  stopped: 'arrêté (STOP ou refus)',
};
const phoneParam = { type: 'string', description: 'Numéro du restaurant, ou son nom exact (outreach_list)' };

/** Restaurant par numéro ou par nom. Renvoie { contact } ou { error }. */
const find = async ref => {
  const { toE164 } = require('./recruit.service');
  const phone = await toE164(ref);
  const byPhone = phone && (await repos.waOutreach.get(phone));
  if (byPhone) return { contact: byPhone };
  const wanted = norm(ref);
  const all = wanted ? await repos.waOutreach.list() : [];
  const exact = all.filter(c => norm(c.name) === wanted);
  const found = exact.length ? exact : all.filter(c => norm(c.name).includes(wanted));
  if (found.length === 1) return { contact: found[0] };
  return {
    error: found.length
      ? `Plusieurs restaurants : ${found
          .slice(0, 8)
          .map(c => `${c.name} ${c.phone}`)
          .join(', ')}.`
      : `Restaurant « ${ref} » introuvable (outreach_list, ou outreach_add).`,
  };
};

exports.definitions = [
  fn('outreach_list', 'Restaurants à démarcher et leur avancement : adresse, accords, réponses. Donne aussi le plafond du jour.', {
    statut: { type: 'string', enum: Object.keys(STATUS) },
    adresse: { type: 'string', enum: ['connue', 'inconnue'] },
    quartier: { type: 'string' },
  }),
  fn('outreach_conversation', "Conversation de l'agent de démarchage avec un restaurant (40 derniers messages) et preuves de ses accords.", { restaurant: phoneParam }, ['restaurant']),
  fn('outreach_templates', "Numéro WhatsApp d'envoi du démarchage et état des modèles du premier message chez Meta (APPROVED = utilisable, ABSENT = jamais soumis sur ce numéro)."),
  fn(
    'outreach_add',
    'Inscrit des restaurants à démarcher. Rien ne leur est envoyé.',
    {
      restaurants: {
        type: 'array',
        items: {
          type: 'object',
          properties: { telephone: { type: 'string' }, nom: { type: 'string' }, ville: { type: 'string' }, quartier: { type: 'string' }, repere: { type: 'string' } },
          required: ['telephone', 'nom'],
          additionalProperties: false,
        },
      },
    },
    ['restaurants']
  ),
  fn(
    'outreach_guide',
    "Règle l'agent de démarchage pour UN restaurant : mode auto (il continue seul et rend compte) ou manuel (il ne répond plus, l'administrateur dicte), et consigne à suivre.",
    { restaurant: phoneParam, mode: { type: 'string', enum: ['auto', 'manuel'] }, consigne: { type: 'string', description: 'Consigne en une phrase ; chaîne vide = effacer' } },
    ['restaurant']
  ),
];

exports.handlers = {
  outreach_list: async (ctx, { statut, adresse, quartier }) => {
    const all = await repos.waOutreach.list();
    const list = all.filter(c => (!statut || c.status === statut) && (!adresse || (adresse === 'connue') === outreach.hasAddress(c)) && (!quartier || norm(c.area).includes(norm(quartier))));
    const compte = {};
    for (const c of all) compte[STATUS[c.status]] = (compte[STATUS[c.status]] || 0) + 1;
    const { dailyCap, remaining } = await outreach.remainingToday();
    return {
      total: all.length,
      compte,
      plafond: { parJour: dailyCap, encoreAujourdhui: remaining },
      restaurants: list
        .slice(0, 50)
        .map(c => ({
          nom: c.name,
          telephone: c.phone,
          adresse: outreach.place(c) || 'inconnue',
          statut: STATUS[c.status],
          mode: c.mode === 'manual' ? 'manuel' : 'auto',
          point: c.firstSentAt ? outreach.progress(c) : null,
          contacteLe: when(c.firstSentAt),
          erreur: c.lastError,
        })),
      ...(list.length > 50 ? { suite: `${list.length - 50} de plus : filtre par quartier ou statut.` } : {}),
    };
  },

  outreach_conversation: async (ctx, { restaurant }) => {
    const { contact: c, error } = await find(restaurant);
    if (error) return { error };
    const rows = await repos.waConversations.listByPhone(c.phone, { sinceIso: new Date(Date.now() - 90 * 864e5).toISOString(), limit: 40 });
    return {
      restaurant: { nom: c.name, telephone: c.phone, statut: STATUS[c.status], point: outreach.progress(c), consigne: c.guidance },
      accords: { application: c.appConsentProof, menuLe: when(c.menuConsentAt), logoLe: when(c.logoConsentAt), menuEtLogo: c.mediaConsentProof },
      messages: rows.map(m => ({ de: m.direction === 'in' ? c.name : 'agent', texte: String(m.body).slice(0, 600), le: when(m.createdAt) })),
    };
  },

  outreach_templates: async () => outreach.senderState(),

  outreach_add: async (ctx, { restaurants }) => {
    const { toE164 } = require('./recruit.service');
    const added = [];
    const ignored = [];
    for (const r of Array.isArray(restaurants) ? restaurants.slice(0, 50) : []) {
      const phone = await toE164(r?.telephone);
      const name = text(r?.nom, 80);
      if (!phone || !name) {
        ignored.push(`${name || r?.telephone || '?'} : ${phone ? 'nom manquant' : 'numéro invalide'}`);
        continue;
      }
      const isNew = await repos.waOutreach.add({ phone, name, city: text(r.ville, 60) || undefined, area: text(r.quartier, 80) || undefined, landmark: text(r.repere, 160) || undefined, source: 'administrateur' });
      if (isNew) added.push(name);
      else ignored.push(`${name} : numéro déjà dans la liste`);
    }
    return { ok: true, ajoutes: added, ignores: ignored };
  },

  outreach_guide: async (ctx, { restaurant, mode, consigne }) => {
    const { contact: c, error } = await find(restaurant);
    if (error) return { error };
    if (c.stoppedAt) return { error: `${c.name} a demandé l'arrêt : plus aucun message.` };
    const patch = {};
    if (mode) patch.mode = mode === 'manuel' ? 'manual' : 'auto';
    if (typeof consigne === 'string') patch.guidance = text(consigne, 500);
    if (!Object.keys(patch).length) return { error: 'mode ou consigne requis.' };
    await repos.waOutreach.update(c.phone, patch);
    return { ok: true, restaurant: c.name, mode: (patch.mode || c.mode) === 'manual' ? 'manuel' : 'auto', consigne: patch.guidance === undefined ? c.guidance : patch.guidance };
  },
};

/** Super-actions (adminActions.service) : rien ne part sans Confirmer. `detail` = message envoyé avant les boutons. */
exports.actions = {
  outreach_send: {
    check: async p => {
      const { toE164 } = require('./recruit.service');
      const phones = Array.isArray(p.phones) && p.phones.length ? await Promise.all(p.phones.map(async x => (await toE164(x)) || String(x))) : null;
      const plan = await outreach.planSend({ ...p, phones });
      if (plan.error) return { error: plan.error };
      const n = plan.recipients.length;
      return { detail: outreach.planText(plan), summary: `Envoyer le premier message à ${n} restaurant${n > 1 ? 's' : ''} (liste ci-dessus)`, params: { recipients: plan.recipients } };
    },
    run: (p, admin) => outreach.sendFirst(p.recipients, admin),
  },

  outreach_reply: {
    check: async p => {
      const { contact: c, error } = await find(p.restaurant);
      if (error) return { error };
      if (c.stoppedAt) return { error: `${c.name} a demandé l'arrêt : plus aucun message.` };
      if (!(await windowOpen(c.phone))) return { error: `${c.name} n'a pas écrit depuis 24 h : WhatsApp refuse un message libre.` };
      if (p.question) {
        if (!['application', 'menu_logo'].includes(p.question)) return { error: 'question : application ou menu_logo.' };
        return { summary: `Demander à ${c.name} ${p.question === 'application' ? "la permission de lui présenter l'application" : "l'accord pour utiliser son menu et son logo"}`, params: { phone: c.phone, question: p.question } };
      }
      const body = text(p.text, 1500);
      if (!body) return { error: 'text requis (le message exact), ou question.' };
      if (!c.appConsentAt && isPitch(body)) return { error: `${c.name} n'a pas encore accepté qu'on lui présente l'application : propose d'abord outreach_reply { restaurant, question: "application" }.` };
      return { detail: `Message pour ${c.name} (${c.phone}) :\n${body}`, summary: `Envoyer ce message à ${c.name}`, params: { phone: c.phone, text: body } };
    },
    run: async (p, admin) => {
      const c = await repos.waOutreach.get(p.phone);
      if (!c || c.stoppedAt) return "Non envoyé : ce restaurant a demandé l'arrêt.";
      if (!(await windowOpen(c.phone))) return `Non envoyé : ${c.name} n'a pas écrit depuis 24 h.`;
      if (!c.sentBy) await repos.waOutreach.update(c.phone, { sentBy: admin });
      if (p.question) {
        const r = await (p.question === 'application' ? outreach.askApp(c) : outreach.askMedia(c));
        return r.ok ? `Question envoyée à ${c.name}.` : `Non envoyée : ${r.error}`;
      }
      const r = await sendText(c.phone, p.text, 'ai');
      return r.ok ? `Message envoyé à ${c.name}.` : `Échec de l'envoi : ${r.data?.message || r.status}`;
    },
  },

  outreach_reopen: {
    check: async p => {
      const { contact: c, error } = await find(p.restaurant);
      if (error) return { error };
      if (!c.stoppedAt) return { error: `${c.name} n'est pas arrêté.` };
      const last = await repos.waConversations.lastInboundAt(c.phone);
      if (!last || new Date(last) <= new Date(c.stoppedAt)) return { error: `${c.name} n'a pas réécrit depuis son arrêt : la reprise doit venir de lui.` };
      return { summary: `Reprendre la conversation avec ${c.name}, qui a réécrit le ${when(last)}`, params: { phone: c.phone } };
    },
    run: async p => {
      const c = await repos.waOutreach.update(p.phone, { status: 'talking', stoppedAt: null, stopReason: null, mode: 'manual' });
      return `Conversation reprise avec ${c.name}, en mode manuel : dictez-moi la réponse.`;
    },
  },
};

/** Consignes ajoutées au message système du super agent. */
exports.RULES = `- Démarcher des restaurants : tu ne leur écris jamais toi-même ; l'agent de démarchage leur parle et rend compte de chaque message ici. « démarche / contacte les restaurants (de tel quartier, sans adresse, tels noms) » = outreach_list, puis propose_admin_action outreach_send { phones? | cible?: "sans_adresse" | "avec_adresse" | "tous", quartier?, ouverture?: "menu" | "adresse", max? }. ouverture absente = « quel est le menu du jour » si l'adresse est connue, demande d'adresse sinon. Yaammoo lui montre la liste complète avant les boutons ; n'envoie jamais sans son ordre.
- Il dicte une réponse à un restaurant démarché : outreach_reply { restaurant, text } avec SES mots, sans rien ajouter ; pour demander la permission de présenter l'application ou l'accord menu / logo : outreach_reply { restaurant, question: "application" | "menu_logo" }. « je réponds moi-même » / « laisse-le continuer » : outreach_guide mode manuel / auto. Une orientation (« parle-lui d'abord du livreur ») : outreach_guide consigne.
- Restaurant arrêté (STOP ou refus) : plus aucun message. outreach_reopen { restaurant } seulement s'il a réécrit depuis.
- « Le modèle est-il validé ? », « quel numéro écrit ? » : outreach_templates. Plafond par jour : réglage outreach_daily_cap ; numéro d'envoi : outreach_sender (main ou dedicated).
- Accord menu et logo obtenu : propose-lui relay_create avec le numéro du restaurant (sans cet accord, l'action est refusée pour un restaurant démarché).
- recruit_invite (invitation à vendre sur l'app) : seulement pour un marchand qui a demandé à être contacté ; pour un restaurant qui ne nous connaît pas, c'est le démarchage.`;
