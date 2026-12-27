// Textes FIXES du démarchage WhatsApp (migration 115) : modèles du premier message, questions
// d'accord, présentation de l'application, et contrôles de texte (STOP, présentation
// commerciale). Le modèle IA ne rédige jamais ces textes : ils portent l'accord du restaurant.
// Doc : architecture/whatsapp-outreach.md.
const relayMenu = require('../../relay/relayMenu.service');

/** Modèles Meta du premier message, par ouverture (scripts/submit-outreach-template.js). */
exports.OPENINGS = {
  retrait: {
    template: 'yam_demarchage_livreur',
    text: 'Bonjour. Si nous passons une commande chez vous, est-ce que notre livreur peut venir la récupérer sur place ? Si oui, vous êtes dans quelle ville et quel quartier ?',
  },
  menu: { template: relayMenu.TEMPLATE, text: relayMenu.FIRST_MESSAGE },
};
exports.DEFAULT_OPENING = 'retrait';

/** Mode auto seulement (aucune validation humaine) : la première réponse dit qui écrit. */
exports.autoFirstReply = text => (/yaammoo/i.test(text) ? text : `Ici l'assistant de Yaammoo, un service qui commande des repas pour ses clients.\n${text}`);

exports.APP_QUESTION = 'Nous avons une application, Yaammoo, où nous intégrons des restaurants et où les clients passent leurs commandes. Seriez-vous intéressé pour y ajouter le vôtre ?';
exports.APP_PRESENTATION =
  "Merci. Voici comment ça se passe : vous installez l'application, vous y mettez votre menu avec vos prix, et vous y recevez les commandes. Vous gérez vous-même vos plats, vos commandes et vos livreurs.\n\nVoulez-vous l'essayer ? Je vous guide pas à pas.";
/** Option de secours : l'application ne l'intéresse pas. */
exports.MEDIA_QUESTION =
  "Pas de souci. Il y a une autre possibilité, sans rien installer : seriez-vous d'accord que nous utilisions votre nom, votre logo et votre menu avec les prix dans notre application ? Dès qu'un client commande, nous vous transmettons la commande ici, sur WhatsApp, et notre livreur passe la récupérer pour la livrer au client.";
exports.MEDIA_THANKS = "Merci, c'est noté. Pouvez-vous m'envoyer votre menu avec les prix, et une photo de votre logo ?";
/** Boutique relais déjà créée à son nom : lien, fonctionnement, demande de confirmation (relay_confirm). */
exports.shopReady = (name, link) =>
  `Bonjour. Nous avons préparé la boutique « ${name} » dans notre application Yaammoo, avec votre menu et vos prix. Vous pouvez la voir ici :\n${link}\n\nDès qu'un client commande, nous vous transmettons la commande ici, sur WhatsApp. Quand vous la confirmez, nous vous payons directement par Mobile Money, puis notre livreur passe la récupérer. Vous n'avez rien à installer.\n\nÊtes-vous d'accord ? S'il y a une erreur, dites-le-nous et nous la corrigeons. Si vous n'êtes pas d'accord, nous retirons la boutique.`;
/** Même demande quand sa fenêtre de 24 h est fermée : modèle Meta ({{1}} = boutique, {{2}} = lien), boutons Oui / Non. */
exports.SHOP_TEMPLATE = {
  name: 'yam_relais_boutique_prete',
  text: "Bonjour. Suite à notre échange sur WhatsApp, votre boutique « {{1}} » est prête dans notre application Yaammoo, avec votre menu et vos prix. Vous pouvez la voir ici : {{2}} . Les commandes vous arrivent sur WhatsApp, nous vous payons par Mobile Money quand vous les confirmez, puis notre livreur passe. Êtes-vous d'accord ? Sinon, nous retirons la boutique.",
  buttons: ["Oui, d'accord", 'Non'],
};
exports.shopTemplateText = (name, link) => exports.SHOP_TEMPLATE.text.replace('{{1}}', () => name).replace('{{2}}', () => link);
exports.APP_NEXT = 'Parfait. Avez-vous un téléphone Android ou un iPhone ?';

/** Délai de préparation : phrase fixe, les modèles inversaient le sens (« quand envoyez-vous le livreur ? », vécu le 25/12/2026). */
exports.PREP_QUESTION = 'Lorsque nous passons une commande chez vous, au bout de combien de temps est-elle prête, pour que nous envoyions notre livreur la récupérer ?';
exports.PICKUP_QUESTION = 'Est-ce que notre livreur peut venir récupérer une commande chez vous ? Si oui, vous êtes dans quel quartier ?';

/** Réponse par défaut (aucune proposition du modèle) : la question de la prochaine étape. null = rien à proposer. */
exports.defaultReply = c => {
  if (c.stoppedAt || c.appAskedAt || c.appConsentAt || c.appPresentedAt || c.mediaAskedAt || c.menuConsentAt || c.logoConsentAt || c.status === 'app') return null;
  if (c.pickupOk === null || c.pickupOk === undefined) return { text: `Merci. ${exports.PICKUP_QUESTION}` };
  if (c.pickupOk && !c.prepTime) return { text: `C'est noté. ${exports.PREP_QUESTION}` };
  return { question: 'application' };
};

const READABLE = { image: '[photo]', video: '[vidéo]', document: '[document]', audio: '[note vocale]', voice: '[note vocale]', sticker: '[autocollant]', location: '[position]', contacts: '[contact]', reaction: '[réaction]' };
/** Ligne du journal lisible par une personne : sans message cité, sans adresse d'image ni identifiant. */
exports.readable = body =>
  String(body || '')
    .replace(/^\(en réponse à : [^)]*\)\s*/, '')
    .replace(/\[(image|video|document|audio|voice|sticker|location|contacts|reaction)( https?:[^\]]*)?\]/g, (m, kind) => READABLE[kind])
    .replace(/ \(\+\d+:ot_\w+\)$/, '')
    .trim();

/** Messages fixes que l'administrateur peut faire envoyer (outreach_reply { question }) : ce que c'est, et le texte. */
exports.QUESTIONS = {
  application: { label: "proposer l'application", text: exports.APP_QUESTION },
  presentation: { label: "expliquer comment marche l'application", text: exports.APP_PRESENTATION },
  essai: { label: "l'aider à installer l'application", text: exports.APP_NEXT },
  menu_logo: { label: 'option de secours : son accord pour son nom, son logo et son menu', text: exports.MEDIA_QUESTION },
};

/**
 * Prochaine étape du déroulé guidé, d'après ce qui est déjà su : récupération sur place (et où),
 * délai de préparation, application, puis option de secours. null = plus rien à demander.
 */
exports.nextStep = c => {
  if (c.menuConsentAt || c.logoConsentAt) return 'demander son menu avec les prix et une photo de son logo';
  if (c.status === 'app') return "l'aider à installer l'application";
  if (c.mediaAskedAt) return 'attendre son accord pour son nom, son logo et son menu';
  if (c.appPresentedAt) return "l'aider à installer l'application ; s'il n'est pas intéressé, option de secours (question menu_logo)";
  if (c.appConsentAt) return "expliquer comment marche l'application (question presentation)";
  if (c.appAskedAt) return "attendre sa réponse sur l'application ; s'il n'est pas intéressé, option de secours (question menu_logo)";
  if (c.pickupOk === null || c.pickupOk === undefined) return 'savoir si notre livreur peut récupérer une commande sur place, et dans quel quartier';
  if (c.pickupOk && !c.prepTime) return 'demander au bout de combien de temps une commande est prête';
  return "proposer l'application (question application)";
};

const norm = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
exports.norm = norm;

const STOP_RE =
  /^(stop( .{0,40})?|arret(e|er|ez)( tout| de .*| moi| svp| merci)?|desabonn\w*( .*)?|desinscri\w*( .*)?|ne (me |m )?(contactez|contacte|ecrivez|ecris|derangez) plus.*|(merci de )?ne plus (me |m )?(contacter|ecrire|deranger).*|laissez moi( tranquille)?)$/;
/** Demande nette d'arrêt : traitée par le code, sans passer par le modèle. */
exports.isStop = text => STOP_RE.test(norm(text));

const PITCH_RE = /\b(appli|applis|application|applications|app|telecharg\w*|inscri\w*|installer|installez|play ?store|app ?store|plus de clients|nouveaux clients|plus de ventes|vos ventes|visibilite|partenaires?|partenariat)\b/;
/** Le texte parle-t-il de l'application ou d'une offre ? Interdit avant l'accord du restaurant. */
exports.isPitch = text => PITCH_RE.test(norm(text));
