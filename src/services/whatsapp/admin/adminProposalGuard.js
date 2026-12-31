// Garde-fous de l'agent admin sur ses propositions (vécu le 25/12/2026 : le modèle ÉCRIVAIT
// « [Boutons : Confirmer / Annuler] » sans appeler propose_admin_action ; rien n'était en attente,
// et « Confirmer » ramenait la même proposition).
//  - fausse proposition : refusée, ou transformée en vraie demande avec de vrais boutons ;
//  - « Confirmer » écrit : exécuté par le code, sans passer par le modèle.
// Utilisé par adminAgent.service.js. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const actions = require('./adminActions.service');
const { checkText } = require('./adminMenuPhotos');
const resentFiles = require('./resentFiles');
const { norm, QUESTIONS } = require('../outreach/outreachTexts');

const FAKE_RE =
  /\[\s*boutons?\s*:|confirmer\s*\/\s*annuler|(souhaitez|voulez)[- ]vous que je (l['’]|le |lui )?\s*(envoie|transmette)|je vous propose d['’](envoyer|écrire)|voici (la|le|votre) (nouvelle |nouveau )?(proposition|texte|message|réponse)/i;
const QUOTE_RE = /«\s*([^»]+?)\s*»/g;

/** Nom sans précision entre parenthèses : « Dolcezza (Bastos) » -> « dolcezza ». */
const shortName = c => norm(String(c.name).replace(/\([^)]*\)/g, ' ')) || norm(c.name);

/** Le message exact et son destinataire (restaurant ou marchand invité) d'une proposition écrite en texte ; null si l'un des deux n'est pas certain. */
const readProposal = async text => {
  const quotes = [...text.matchAll(QUOTE_RE)].map(m => m[1].trim());
  if (quotes.length !== 1 || quotes[0].length < 10) return null;
  const around = ` ${norm(text.replace(QUOTE_RE, ' '))} `;
  const isNamed = c => c.name && around.includes(` ${shortName(c)} `);
  const named = (await repos.waOutreach.list()).filter(c => c.firstSentAt && !c.stoppedAt && isNamed(c));
  const invited = (await repos.waRecruits.list(200)).filter(r => isNamed(r) && !named.some(c => c.phone === r.phone));
  if (named.length + invited.length !== 1) return null;
  if (invited.length) return { action: 'recruit_reply', params: { marchand: invited[0].phone, text: quotes[0] } };
  const fixed = Object.keys(QUESTIONS).find(k => norm(QUESTIONS[k].text) === norm(quotes[0]));
  return { action: 'outreach_reply', params: { restaurant: named[0].phone, ...(fixed ? { question: fixed } : { text: quotes[0] }) } };
};

/** Contrôle de la réponse finale du modèle (converse `finalize`) : aucune proposition sans vrais boutons. */
exports.finalize = async (ctx, text) => {
  const files = resentFiles.checkText(ctx, text); // fichiers renvoyés : le code dit ce qui est parti
  if (files) return files;
  if (ctx.flags.replied || !FAKE_RE.test(text)) return checkText(ctx, text); // photos annoncées = photos posées
  const proposal = await readProposal(text);
  if (proposal) {
    const r = await actions.propose({ phone: ctx.phone, ...proposal });
    if (r.ok) {
      ctx.flags.replied = true;
      return { drop: true };
    }
    return { error: `Rien n'a été proposé : ${r.error} Explique-le en une phrase à l'administrateur, sans écrire de proposition ni de boutons.` };
  }
  return {
    error:
      "Message non envoyé : tu as ÉCRIT une proposition au lieu d'appeler propose_admin_action. Aucun bouton n'existe et rien n'est en attente. Appelle maintenant propose_admin_action (message à un restaurant : outreach_reply { restaurant, text } ; à un marchand invité : recruit_reply { marchand, text }).",
  };
};

const CONFIRM_RE = /^(je )?confirm(er|e|ez)( l envoi)?$/;
const YES_RE = /^(oui|ok|d accord|vas y|allez y|envoie|oui envoie|oui confirme|oui je confirme|c est bon)$/;

/**
 * « Confirmer » écrit au lieu du clic : l'action du message cité, sinon la seule en attente.
 * Un simple « oui » ne vaut qu'en réponse au message à boutons. null = laissé au modèle.
 */
exports.confirmedAction = async event => {
  const said = norm(event.text);
  const explicit = CONFIRM_RE.test(said);
  if (!explicit && !YES_RE.test(said)) return null;
  const ref = event.replyTo?.reference;
  if (ref?.startsWith('adm_')) return ref.slice(4);
  if (!explicit || event.replyTo) return null;
  const open = await repos.waAdminActions.openByPhone(event.from);
  return open.length === 1 ? open[0].id : null;
};
