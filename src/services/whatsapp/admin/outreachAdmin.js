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
const resentFiles = require('./resentFiles');
const { RULES: RELAY_RULES, pageCount } = require('./relayAdmin');
const { isPitch, norm, nextStep, readable, QUESTIONS, PREP_QUESTION } = require('../outreach/outreachTexts');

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

/** Restaurants qui ont répondu (3 derniers jours) : derniers messages et point, dans l'état du super agent. */
exports.inProgress = async () => {
  const sinceIso = new Date(Date.now() - 3 * 864e5).toISOString();
  const list = (await repos.waOutreach.list()).filter(c => c.firstSentAt && !c.stoppedAt && !['to_contact', 'failed'].includes(c.status));
  const out = [];
  for (const c of list.slice(0, 40)) {
    const rows = await repos.waConversations.listByPhone(c.phone, { sinceIso, limit: 8 });
    if (!rows.some(m => m.direction === 'in')) continue;
    out.push({
      restaurant: c.name,
      telephone: c.phone,
      dejaSu: outreach.progress(c),
      prochaineEtape: nextStep(c),
      menuRecu: await pageCount(c.phone).then(n => (n ? `${n} page(s)` : 'non')),
      derniersMessages: rows.map(m => `${m.direction === 'in' ? 'lui' : 'nous'} : ${readable(m.body).slice(0, 300)}`),
    });
    if (out.length === 12) break;
  }
  return out;
};

exports.definitions = [
  fn('outreach_list', 'Restaurants à démarcher et leur avancement : adresse, accords, réponses. Donne aussi le plafond du jour.', {
    statut: { type: 'string', enum: Object.keys(STATUS) },
    adresse: { type: 'string', enum: ['connue', 'inconnue'] },
    quartier: { type: 'string' },
  }),
  fn('outreach_conversation', "Conversation de l'agent de démarchage avec un restaurant (40 derniers messages) et preuves de ses accords.", { restaurant: phoneParam }, ['restaurant']),
  fn(
    'outreach_files',
    "Renvoie ICI, à l'administrateur, les fichiers originaux reçus d'un restaurant démarché (note vocale, photo, menu PDF, vidéo). À appeler dès qu'il demande à recevoir ou revoir un fichier (« renvoie-moi le vocal et le menu de Loumia » = types audio et document). Le résultat dit seul ce qui est parti : ne le contredis jamais. Rien n'est envoyé au restaurant.",
    { restaurant: phoneParam, types: { type: 'array', items: { type: 'string', enum: resentFiles.TYPES }, description: 'TOUS les types demandés : audio = vocal, document = PDF ou menu en fichier, image = photo, video ; absent = tous' } },
    ['restaurant']
  ),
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
    "Règle l'agent de démarchage pour UN restaurant : mode manuel (il propose des réponses, rien ne part sans validation), et consigne à suivre. Mode auto : propose_admin_action outreach_auto.",
    { restaurant: phoneParam, mode: { type: 'string', enum: ['manuel'] }, consigne: { type: 'string', description: 'Consigne en une phrase ; chaîne vide = effacer' } },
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
      restaurants: list.slice(0, 50).map(c => ({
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

  outreach_files: async (ctx, { restaurant, types }) => {
    const { contact: c, error } = await find(restaurant);
    if (error) return { error };
    return resentFiles.resend(ctx, c, types);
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
    // Mode auto = messages envoyés sans validation : jamais sans son bouton Confirmer.
    if (mode && mode !== 'manuel') return { error: 'Mode auto : propose_admin_action outreach_auto { restaurant }.' };
    if (mode) patch.mode = 'manual';
    if (typeof consigne === 'string') patch.guidance = text(consigne, 500);
    if (!Object.keys(patch).length) return { error: 'mode ou consigne requis.' };
    await repos.waOutreach.update(c.phone, patch);
    return { ok: true, restaurant: c.name, mode: (patch.mode || c.mode) === 'manual' ? 'manuel' : 'auto', consigne: patch.guidance === undefined ? c.guidance : patch.guidance };
  },
};

/** Super-actions (adminActions.service) : rien ne part sans Confirmer. `detail` = message envoyé avant les boutons. */
exports.actions = {
  outreach_auto: {
    check: async p => {
      const { contact: c, error } = await find(p.restaurant);
      if (error) return { error };
      if (c.stoppedAt) return { error: `${c.name} a demandé l'arrêt : plus aucun message.` };
      return { summary: `Laisser l'agent répondre SEUL à ${c.name} : ses messages partiront sans votre validation`, params: { phone: c.phone } };
    },
    run: async p => {
      const c = await repos.waOutreach.update(p.phone, { mode: 'auto' });
      return `L'agent répond maintenant seul à ${c?.name || p.phone}. Pour reprendre la main, dites « repasse en manuel ».`;
    },
  },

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
        const q = QUESTIONS[p.question];
        if (!q) return { error: `question : ${Object.keys(QUESTIONS).join(', ')}.` };
        if (p.question === 'essai' && !c.appPresentedAt) return { error: "L'application ne lui a pas encore été présentée." };
        // Accord écrit : ses mots exacts, retrouvés dans un message réellement reçu.
        const accord = p.question === 'presentation' && !c.appConsentAt ? text(p.accord, 300) : null;
        if (p.question === 'presentation' && !c.appConsentAt) {
          if (!c.appAskedAt && !isPitch(accord)) return { error: "Propose-lui d'abord l'application : question application." };
          if (!(await outreach.quoted(c.phone, accord))) return { error: `${c.name} n'a pas encore accepté : accord = ses mots exacts, copiés de son message.` };
        }
        return { detail: `Message pour ${c.name} (${c.phone}) :\n${q.text}`, summary: `${c.name} : ${q.label}${accord ? ` (il a écrit « ${accord} »)` : ''}`, params: { phone: c.phone, question: p.question, accord } };
      }
      const body = text(p.text, 1500);
      if (!body) return { error: 'text requis (le message exact), ou question.' };
      if (!c.appConsentAt && !c.mediaAskedAt && isPitch(body)) return { error: `${c.name} n'a pas encore accepté qu'on lui présente l'application : propose d'abord outreach_reply { restaurant, question: "application" }.` };
      return { detail: `Message pour ${c.name} (${c.phone}) :\n${body}`, summary: `Envoyer ce message à ${c.name}`, params: { phone: c.phone, text: body } };
    },
    run: async (p, admin) => {
      const c = await repos.waOutreach.get(p.phone);
      if (!c || c.stoppedAt) return "Non envoyé : ce restaurant a demandé l'arrêt.";
      if (!(await windowOpen(c.phone))) return `Non envoyé : ${c.name} n'a pas écrit depuis 24 h.`;
      if (!c.sentBy) await repos.waOutreach.update(c.phone, { sentBy: admin });
      if (p.question) {
        const send = {
          application: () => outreach.askApp(c),
          presentation: () => outreach.presentApp(c, outreach.proof({ quote: p.accord })),
          essai: () => outreach.handToRecruit(c),
          menu_logo: () => outreach.askMedia(c),
        }[p.question];
        const r = await send();
        return r.ok ? `Message envoyé à ${c.name}.` : `Non envoyé : ${r.error}`;
      }
      const r = await sendText(c.phone, p.text, 'ai');
      if (r.ok && !c.introducedAt) await repos.waOutreach.update(c.phone, { introducedAt: new Date().toISOString() });
      return r.ok ? `Message envoyé à ${c.name}.` : `Échec de l'envoi : ${r.data?.message || r.status}`;
    },
  },

  // Accord écrit pour le menu et / ou le logo : gardé avec sa preuve. Rien n'est envoyé.
  outreach_consent: {
    check: async p => {
      const { contact: c, error } = await find(p.restaurant);
      if (error) return { error };
      if (c.stoppedAt) return { error: `${c.name} a demandé l'arrêt.` };
      if (!c.mediaAskedAt) return { error: "Demande-lui d'abord l'accord : outreach_reply, question menu_logo." };
      const what = [p.menu === true && 'son menu', p.logo === true && 'son logo'].filter(Boolean).join(' et ');
      if (!what) return { error: 'menu ou logo : true requis.' };
      const accord = text(p.accord, 300);
      if (!(await outreach.quoted(c.phone, accord))) return { error: 'accord : ses mots exacts, copiés de son message.' };
      return { summary: `Enregistrer l'accord de ${c.name} pour ${what} (il a écrit « ${accord} »)`, params: { phone: c.phone, menu: p.menu === true, logo: p.logo === true, accord } };
    },
    run: async p => {
      const c = await repos.waOutreach.get(p.phone);
      if (!c || c.stoppedAt) return "Non enregistré : ce restaurant a demandé l'arrêt.";
      await outreach.recordMedia(c, { menu: p.menu, logo: p.logo }, outreach.proof({ quote: p.accord }));
      return `Accord de ${c.name} enregistré.`;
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
      return `Conversation reprise avec ${c.name}. Rien ne part sans votre validation : dictez-moi la réponse.`;
    },
  },
};

/** Consignes ajoutées au message système du super agent. */
exports.RULES = `- Démarcher des restaurants : c'est l'administrateur qui décide de tout, rien n'est automatique et il n'y a pas de limite par jour (il veut tous les faire le même jour : cible "tous", sans discuter). « démarche / contacte les restaurants (de tel quartier, sans adresse, tels noms, tous) » = outreach_list, puis propose_admin_action outreach_send { phones? | cible?: "sans_adresse" | "avec_adresse" | "tous", quartier?, ouverture?: "retrait" | "menu", max? }. ouverture absente = « retrait » : salutation, notre livreur peut-il récupérer une commande sur place, et dans quel quartier. « menu » (quel est le menu du jour) seulement s'il le demande. Yaammoo lui montre la liste complète avant les boutons ; n'envoie jamais sans son ordre.
- Un restaurant répond : l'administrateur reçoit son message avec des réponses proposées, numérotées ; rien n'est parti. « la 1 », « envoie la deuxième » = propose_admin_action outreach_reply { restaurant, text } avec le texte EXACT de cette proposition, sans les guillemets, prise dans le compte rendu dont il parle (plusieurs restaurants en attente et doute sur lequel : demande-lui le nom). S'il la corrige : garde la proposition qu'il a choisie, change SEULEMENT ce qu'il demande, et appelle propose_admin_action tout de suite avec le texte corrigé. S'il dicte, SES mots, fautes de frappe corrigées, sans rien ajouter. S'il veut d'autres idées, propose-les ici et attends son choix.
- Pour un restaurant, ne demande JAMAIS par écrit « Souhaitez-vous que je l'envoie ? » : propose_admin_action montre déjà le texte exact et les boutons Confirmer / Annuler. Une nouvelle version annule la précédente.
- Qui fait quoi : NOUS passons la commande, le RESTAURANT la prépare, NOTRE livreur va la chercher chez lui. Le restaurant n'envoie jamais de livreur. Question du délai, mot pour mot : « ${PREP_QUESTION} »
- Une correction porte sur le restaurant dont le nom est en tête du message cité, et sur le sujet de ce message : une question sur l'adresse reste une question sur l'adresse, ne la remplace pas par une autre étape. Ses messages sont tapés vite ou dictés : cherche le sens, et si tu ne comprends pas, pose UNE question courte au lieu de deviner.
- Avant d'écrire à un restaurant, lis demarchageEnCours (état ci-dessous) : ce qu'il a déjà dit ne se redemande pas. Si l'administrateur croit qu'une information manque alors qu'elle y est, dis-le-lui en citant le message du restaurant. Pas de « Bonjour » dans une conversation déjà commencée.
- Déroulé d'une conversation, une étape à la fois : 1. récupération sur place par notre livreur, et quartier (sans insister) ; 2. au bout de combien de temps une commande est prête ; 3. proposer l'application ; 4. s'il n'est pas intéressé, option de secours : son nom, son logo et son menu, commandes transmises sur WhatsApp. L'administrateur peut sauter une étape ou discuter.
- Proposition entre parenthèses (proposer l'application, option de secours…) = message fixe, au lieu de text : outreach_reply { restaurant, question: "application" (proposer l'application) | "presentation" (expliquer comment elle marche ; s'il s'est dit intéressé par écrit, ajoute accord = ses mots exacts) | "essai" (il veut l'installer) | "menu_logo" (option de secours : nom, logo et menu) }. Il accepte par écrit pour son menu ou son logo : outreach_consent { restaurant, menu, logo, accord: ses mots exacts }.
- Tu peux proposer de toi-même un message à un restaurant quand il y en a un d'utile (il attend une réponse, une étape suit) : toujours par propose_admin_action, JAMAIS envoyé sans son Confirmer. Pas pendant qu'il fait autre chose (photos, réglages), ni si la fenêtre de 24 h est fermée : dans ces cas, n'en parle que s'il le demande. S'il répond qu'il ne l'a pas demandé : cancel_admin_action si besoin, et n'insiste pas.
- outreach_auto { restaurant } (l'agent répond seul à ce restaurant, sans validation) : SEULEMENT s'il le demande clairement ; ne le propose jamais. Reprendre la main : outreach_guide mode manuel. Une orientation pour les réponses proposées (« parle-lui d'abord du livreur ») : outreach_guide consigne.
- Restaurant arrêté (STOP ou refus) : plus aucun message. outreach_reopen { restaurant } seulement s'il a réécrit depuis.
- « Le modèle est-il validé ? », « quel numéro écrit ? » : outreach_templates. Tout couper : réglage outreach_daily_cap à 0 (1000 = sans limite) ; numéro d'envoi : outreach_sender (main ou dedicated).
${RELAY_RULES}
- recruit_invite (invitation à vendre sur l'app) : seulement pour un marchand qui a demandé à être contacté ; pour un restaurant qui ne nous connaît pas, c'est le démarchage.`;
