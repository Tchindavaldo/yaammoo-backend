// Réponses PROPOSÉES à l'administrateur pour un restaurant démarché (mode manuel, migration 117).
// Le modèle lit la conversation et propose 2 ou 3 réponses ; RIEN n'est envoyé au restaurant ici :
// l'administrateur choisit, corrige ou dicte, puis confirme (admin/outreachAdmin.js, outreach_reply).
// L'adresse, la récupération et le délai de préparation donnés par le restaurant sont enregistrées au passage.
// Utilisé par outreachAgent.service.js. Doc : architecture/whatsapp-outreach.md.
const repos = require('../../../repositories');
const { chat } = require('../../ai/openrouter.client');
const { fn } = require('../ai/agentLoop');
const { historyMessages, VOICE_RULE } = require('../ai/agentPrompt');
const { waitImages, attachRecentImages } = require('../ai/merchantImages');
const outreach = require('./outreach.service');
const tools = require('./outreachTools');
const texts = require('./outreachTexts');

const MAX_REPLIES = 3;

const RULES = `Un restaurant du Cameroun répond sur WhatsApp à Yaammoo, un service qui commande des repas pour ses clients. Tu n'écris PAS au restaurant : tu prépares des réponses pour l'administrateur de Yaammoo, qui choisira. Appelle l'outil proposer, une seule fois.

Déroulé, dans cet ordre, une étape à la fois. « prochaineEtape » dit où on en est (ce qu'il vient d'écrire peut déjà y répondre : passe alors à la suivante) :
1. Notre livreur peut-il venir récupérer une commande sur place ? Si oui, dans quelle ville et quel quartier. Reste léger : un quartier suffit, ne demande pas plus d'une fois et n'insiste jamais sur l'emplacement ; sans réponse, passe à la suite.
2. Délai de préparation (inutile s'il refuse la récupération). Recopie cette question mot pour mot, après un mot court comme « C'est noté. » : « ${texts.PREP_QUESTION} » C'est NOUS qui passons la commande et NOTRE livreur qui vient : le restaurant n'envoie personne.
3. question « application » : lui proposer d'intégrer son restaurant dans notre application. Intéressé : question « presentation », puis question « essai » s'il veut l'installer.
4. SEULEMENT s'il n'est pas intéressé par l'application, option de secours : question « menu_logo » (utiliser son nom, son logo et son menu ; commandes transmises sur WhatsApp).
5. Accord obtenu à l'étape 4 : lui demander son menu avec les prix et une photo du logo.
S'il pose une question ou veut discuter, réponds-lui d'abord : le déroulé reprend après.

Règles des réponses :
- La première fait avancer à la prochaine étape, après un mot sur ce qu'il vient de dire. Une autre répond seulement à ce qu'il dit, sans nouvelle question.
- 2 ou 3 réponses vraiment différentes, la meilleure en premier. Chacune est SOIT un texte complet prêt à envoyer, SOIT une question fixe (application, presentation, essai, menu_logo) que Yaammoo rédige.
- Texte : français simple, une à trois phrases courtes, vouvoiement, pas d'emoji. « Bonjour » seulement si nous ne l'avons pas encore dit : le premier message le disait déjà, sauf si lui vient de saluer. Une seule question par réponse.
- Écris naturellement, comme dans une conversation normale : pas de présentation d'assistant, pas de « répondez STOP ». L'administrateur valide chaque message : c'est l'équipe Yaammoo qui écrit. Si le restaurant demande qui écrit, réponds « l'équipe Yaammoo, nous commandons des repas pour nos clients ». N'invente ni prénom ni identité, et n'affirme rien de faux s'il demande si c'est un robot.
- Avant son accord (accordPresentation), aucun texte ne parle de l'application, d'inscription ni d'avoir plus de clients : utilise la question fixe.
- N'invente rien : ni commande en cours, ni prix, ni date, ni promesse. Ne dis jamais que son menu ou son logo est affiché.
- Il refuse ou est agacé : propose un court message poli de fin, sans relance.
- « consigneAdministrateur » : suis-la.
${VOICE_RULE}`;

const TOOL = fn(
  'proposer',
  "Réponses proposées à l'administrateur, et ce que le restaurant vient d'apprendre à Yaammoo.",
  {
    reponses: {
      type: 'array',
      items: {
        type: 'object',
        properties: { texte: { type: 'string', description: 'Texte complet prêt à envoyer' }, question: { type: 'string', enum: Object.keys(texts.QUESTIONS) } },
        additionalProperties: false,
      },
    },
    ville: { type: 'string', description: 'Seulement si le restaurant vient de la donner ou de la confirmer' },
    quartier: { type: 'string', description: 'Idem' },
    repere: { type: 'string', description: 'Idem' },
    autresPointsDeVente: { type: 'string', description: "Ses autres boutiques, ou « aucun », s'il l'a dit" },
    livreurPeutRecuperer: { type: 'boolean', description: "S'il l'a dit" },
    delaiPreparation: { type: 'string', description: "Au bout de combien de temps une commande est prête, s'il vient de le dire : « 30 min »" },
    accordEcrit: { type: 'string', description: "Ses mots exacts, s'il vient d'accepter PAR ÉCRIT la présentation ou l'usage de son menu ou logo" },
  },
  ['reponses']
);

/** Questions fixes encore possibles pour ce restaurant (une seule fois chacune). */
const possible = (c, question, consent) =>
  ({
    application: !c.appAskedAt && !c.appConsentAt,
    presentation: !c.appPresentedAt && !!(c.appConsentAt || consent),
    essai: !!c.appPresentedAt && c.status !== 'app',
    menu_logo: !c.mediaAskedAt && !c.menuConsentAt && !c.logoConsentAt,
  })[question] === true;

/** Réponses du modèle -> celles que l'administrateur peut vraiment envoyer, texte exact. */
const usable = (c, list, consent) => {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    const text = typeof r?.texte === 'string' ? r.texte.trim().slice(0, 500) : '';
    if (r?.question) {
      if (possible(c, r.question, consent) && !out.some(x => x.question === r.question)) out.push({ question: r.question });
    } else if (text && (c.appConsentAt || c.mediaAskedAt || !texts.isPitch(text))) out.push({ text });
    if (out.length === MAX_REPLIES) break;
  }
  return out;
};

const parse = call => {
  try {
    const a = call?.function?.arguments;
    return typeof a === 'string' ? JSON.parse(a) : a || null;
  } catch {
    return null;
  }
};

/** Enregistre ce que le restaurant vient de dire (adresse, points de vente, récupération). */
const saveFacts = async (phone, a) => {
  const ctx = { phone, flags: {} };
  const { ville, quartier, repere, autresPointsDeVente } = a;
  if ([ville, quartier, repere, autresPointsDeVente].some(v => typeof v === 'string' && v.trim())) await tools.run(ctx, 'save_location', { ville, quartier, repere, autresPointsDeVente });
  if (typeof a.livreurPeutRecuperer === 'boolean') await tools.run(ctx, 'save_pickup', { possible: a.livreurPeutRecuperer });
  if (typeof a.delaiPreparation === 'string' && a.delaiPreparation.trim()) await tools.run(ctx, 'save_prep_time', { delai: a.delaiPreparation });
};

/**
 * Propose des réponses au dernier message du restaurant. Ne lève jamais et n'envoie rien.
 * Renvoie { replies: [{ text } | { question }], consent } ou null.
 */
exports.draft = async (phone, ai) => {
  try {
    await waitImages(phone);
    const c = await repos.waOutreach.get(phone);
    if (!c || c.stoppedAt) return null;
    const sinceIso = new Date(Date.now() - ai.retentionDays * 864e5).toISOString();
    const history = await repos.waConversations.listByPhone(phone, { sinceIso, limit: ai.historyMax });
    const system = `${RULES}\n\nÉtat actuel (JSON) :\n${JSON.stringify(outreach.stateOf(c))}`;
    const messages = attachRecentImages([{ role: 'system', content: system }, ...historyMessages(history)], history);
    for (let i = 0; i < 2; i += 1) {
      const r = await chat({ models: ai.models, messages, tools: [TOOL], timeoutMs: ai.timeoutMs });
      const a = r.ok ? parse(r.message.tool_calls?.find(t => t.function?.name === 'proposer')) : null;
      if (a) {
        await saveFacts(phone, a);
        const consent = typeof a.accordEcrit === 'string' && (await outreach.quoted(phone, a.accordEcrit)) ? a.accordEcrit.trim().slice(0, 300) : null;
        const replies = usable(c, a.reponses, consent);
        // Rien d'utilisable : la question de la prochaine étape, d'après ce qui vient d'être enregistré.
        const fallback = replies.length ? null : texts.defaultReply((await repos.waOutreach.get(phone)) || c);
        return { replies: fallback ? [fallback] : replies, consent };
      }
      console.warn(`⚠️ [DEMARCHAGE] ${phone} : pas de réponse proposée (${r.error || 'outil non appelé'})`);
    }
  } catch (e) {
    console.error(`❌ [DEMARCHAGE] réponses proposées ${phone} : ${e.message}`);
  }
  // Modèle indisponible : la question de la prochaine étape, sans interprétation de son message.
  const c = await repos.waOutreach.get(phone).catch(() => null);
  const reply = c && texts.defaultReply(c);
  return reply ? { replies: [reply], consent: null } : null;
};
