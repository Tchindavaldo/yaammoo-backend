// Textes FIXES du démarchage WhatsApp (migration 115) : modèles du premier message, questions
// d'accord, présentation de l'application, et contrôles de texte (STOP, présentation
// commerciale). Le modèle IA ne rédige jamais ces textes : ils portent l'accord du restaurant.
// Doc : architecture/whatsapp-outreach.md.
const relayMenu = require('../../relay/relayMenu.service');

/** Modèles Meta du premier message, par ouverture (scripts/submit-outreach-template.js). */
exports.OPENINGS = {
  menu: { template: relayMenu.TEMPLATE, text: relayMenu.FIRST_MESSAGE },
  adresse: {
    template: 'yam_demarchage_adresse',
    text: "Bonjour, ici l'assistant de Yaammoo. Si nous passons une commande chez vous et que notre livreur vient la récupérer, où se trouve votre restaurant : quelle ville, quel quartier et près de quel repère ? Répondez STOP pour ne plus recevoir de message.",
  },
};

exports.INTRO = "Ici l'assistant de Yaammoo, un service qui commande des repas pour ses clients.";
exports.STOP_LINE = 'Répondez STOP pour ne plus recevoir de message.';
/** Première réponse à un restaurant : dit qui écrit et comment arrêter. */
exports.firstReply = text => `${/yaammoo/i.test(text) ? '' : `${exports.INTRO}\n`}${text}\n\n${exports.STOP_LINE}`;

exports.APP_QUESTION = 'Yaammoo a aussi une application pour les restaurants. Puis-je vous la présenter en quelques lignes ?';
exports.APP_PRESENTATION =
  "Merci. Yaammoo est une application de commande de repas au Cameroun. Vous y mettez vos plats, vous recevez les commandes et vous suivez les livraisons depuis votre téléphone. Le but : vous amener plus de clients et vous simplifier la gestion.\n\nVoulez-vous l'essayer ? Je vous guide pas à pas.";
exports.MEDIA_QUESTION = "Pas de souci. Autorisez-vous Yaammoo à montrer votre menu et votre logo à ses clients ? Vous n'avez rien à installer : les commandes vous arrivent ici, sur WhatsApp, et notre livreur passe les récupérer.";
exports.MEDIA_THANKS = "Merci, c'est noté. Pouvez-vous m'envoyer votre menu avec les prix, et une photo de votre logo ?";
exports.APP_NEXT = 'Parfait. Avez-vous un téléphone Android ou un iPhone ?';

/** Messages fixes que l'administrateur peut faire envoyer (outreach_reply { question }) : ce que c'est, et le texte. */
exports.QUESTIONS = {
  application: { label: "demander la permission de présenter l'application", text: exports.APP_QUESTION },
  presentation: { label: "envoyer la présentation de l'application", text: exports.APP_PRESENTATION },
  essai: { label: "l'aider à essayer l'application", text: exports.APP_NEXT },
  menu_logo: { label: "demander l'accord pour son menu et son logo", text: exports.MEDIA_QUESTION },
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
