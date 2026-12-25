// Outils de l'agent de démarchage WhatsApp (migration 115). Les questions d'accord et la
// présentation de l'application sont des textes fixes envoyés par outreach.service ; un accord
// écrit doit citer un message réellement reçu. `ctx` = { phone, event, flags }.
// Utilisé par outreachAgent.service.js. Doc : architecture/whatsapp-outreach.md.
const repos = require('../../../repositories');
const { fn, runTool } = require('../ai/agentLoop');
const outreach = require('./outreach.service');
const { isPitch } = require('./outreachTexts');

const accord = { type: 'string', description: "Ses mots exacts, copiés de son message, qui donnent l'accord" };

exports.definitions = [
  fn(
    'save_location',
    "Enregistre l'adresse que le restaurant vient de donner ou de confirmer, et ses autres points de vente.",
    {
      ville: { type: 'string' },
      quartier: { type: 'string' },
      repere: { type: 'string', description: 'Point de repère proche' },
      autresPointsDeVente: { type: 'string', description: 'Quartiers de ses autres boutiques, ou « aucun »' },
    },
    []
  ),
  fn('save_pickup', 'Note si notre propre livreur peut venir récupérer une commande sur place.', { possible: { type: 'boolean' } }, ['possible']),
  fn('save_prep_time', 'Note au bout de combien de temps une commande est prête, tel que le restaurant le dit.', { delai: { type: 'string', description: 'Court : « 30 min », « 1 h le midi »' } }, ['delai']),
  fn('ask_app_permission', 'Envoie LA question fixe « seriez-vous intéressé par notre application ? » avec ses boutons. Une seule fois.'),
  fn('present_app', "Envoie l'explication fixe de l'application, quand il vient de dire PAR ÉCRIT qu'elle l'intéresse, ou qu'il demande lui-même à la découvrir.", { accord }, ['accord']),
  fn('app_interested', "Il veut essayer l'application déjà présentée : passe la main à l'agent qui le guide."),
  fn('ask_menu_logo_permission', "Il ne veut pas de l'application : envoie LA question fixe « d'accord pour votre nom, votre logo et votre menu ? » avec ses boutons. Une seule fois."),
  fn('record_menu_logo_permission', 'Il vient de répondre PAR ÉCRIT à la question sur son menu et son logo : enregistre ce qu’il autorise.', { menu: { type: 'boolean' }, logo: { type: 'boolean' }, accord }, ['menu', 'logo', 'accord']),
  fn('stop_contact', "Il refuse, est agacé ou ne veut plus de messages : arrête tout, définitivement. N'écris rien ensuite.", { raison: { type: 'string' } }, ['raison']),
  fn('alert_admin', "Prévient l'équipe Yaammoo : il veut parler à une personne, ou pose une question à laquelle tu ne peux pas répondre.", { resume: { type: 'string' } }, ['resume']),
];

const clean = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const NO_QUOTE = 'accord refusé : ces mots ne sont pas dans ses messages. Copie sa phrase exacte, ou pose-lui la question.';
const DONE = 'Message envoyé par Yaammoo : ta réponse finale est vide.';

/** Un envoi fait par l'outil : le modèle n'a plus rien à écrire. */
const replied = async (ctx, result) => {
  const r = await result;
  if (r.ok) ctx.flags.replied = true;
  return r.ok ? { ok: true, info: DONE } : r;
};
const fresh = ctx => repos.waOutreach.get(ctx.phone);

const handlers = {
  save_location: async (ctx, { ville, quartier, repere, autresPointsDeVente }) => {
    const patch = { city: clean(ville, 60), area: clean(quartier, 80), landmark: clean(repere, 160), outlets: clean(autresPointsDeVente, 300) };
    const before = await fresh(ctx);
    const after = { ...before, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
    if (outreach.hasAddress(after)) patch.locationOkAt = new Date().toISOString();
    await repos.waOutreach.update(ctx.phone, patch);
    return { ok: true, adresse: outreach.place(after), ...(outreach.hasAddress(after) ? {} : { info: 'Quartier inconnu : tu peux le demander une fois, légèrement, sans insister.' }) };
  },
  save_prep_time: async (ctx, { delai }) => {
    const prepTime = clean(delai, 80);
    if (!prepTime) return { error: 'delai requis.' };
    await repos.waOutreach.update(ctx.phone, { prepTime });
    return { ok: true };
  },
  save_pickup: async (ctx, { possible }) => {
    await repos.waOutreach.update(ctx.phone, { pickupOk: possible === true });
    return { ok: true };
  },
  ask_app_permission: async ctx => {
    const c = await fresh(ctx);
    if (!c.introducedAt) return { error: "Réponds-lui d'abord et présente-toi ; tu poseras cette question ensuite." };
    return replied(ctx, outreach.askApp(c));
  },
  present_app: async (ctx, { accord: quote }) => {
    const c = await fresh(ctx);
    if (!(await outreach.quoted(ctx.phone, quote))) return { error: NO_QUOTE };
    // Sans question posée, seule sa propre demande sur l'application vaut accord.
    if (!c.appAskedAt && !isPitch(quote)) return { error: "Pose d'abord la question avec ask_app_permission." };
    return replied(ctx, outreach.presentApp(c, outreach.proof({ ...ctx.event, button: null, quote })));
  },
  app_interested: async ctx => {
    const c = await fresh(ctx);
    if (!c.appPresentedAt) return { error: "L'application ne lui a pas encore été présentée." };
    return replied(ctx, outreach.handToRecruit(c));
  },
  ask_menu_logo_permission: async ctx => {
    const c = await fresh(ctx);
    if (!c.introducedAt) return { error: "Réponds-lui d'abord et présente-toi." };
    return replied(ctx, outreach.askMedia(c));
  },
  record_menu_logo_permission: async (ctx, { menu, logo, accord: quote }) => {
    const c = await fresh(ctx);
    if (!c.mediaAskedAt) return { error: "Pose d'abord la question avec ask_menu_logo_permission." };
    if (menu !== true && logo !== true) return { error: "Aucun accord : s'il refuse, appelle stop_contact." };
    if (!(await outreach.quoted(ctx.phone, quote))) return { error: NO_QUOTE };
    await outreach.recordMedia(c, { menu: menu === true, logo: logo === true }, outreach.proof({ ...ctx.event, button: null, quote }));
    return { ok: true, info: 'Remercie-le et demande ce qui manque : son menu avec les prix, une photo de son logo.' };
  },
  stop_contact: async (ctx, { raison }) => {
    await outreach.stop(await fresh(ctx), `refus : ${clean(raison, 180) || 'non précisé'}`);
    ctx.flags.replied = true;
    return { ok: true, info: "Tout est arrêté. N'écris rien : ta réponse finale est vide." };
  },
  alert_admin: async (ctx, { resume }) => {
    const c = await fresh(ctx);
    await outreach.tellAdmin(c, `${c.name} a besoin de vous : ${clean(resume, 400) || 'il veut parler à une personne'}\nNuméro : ${c.phone}`);
    return { ok: true, info: "L'équipe est prévenue : dis-le sans promettre de délai." };
  },
};

/** Exécute un appel d'outil du modèle. Renvoie toujours un objet (erreur comprise). */
exports.run = (ctx, name, rawArgs) => runTool(handlers, ctx, name, rawArgs);
