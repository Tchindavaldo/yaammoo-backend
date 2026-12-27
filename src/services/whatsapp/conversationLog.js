// Journal de la conversation WhatsApp avec chaque boutique et chaque livreur (table
// wa_conversation_messages, migration 090) : tout message reçu du numéro d'une boutique
// WhatsApp ou d'un de ses livreurs, et tout message que Yaammoo envoie (merchantChannel.send).
// Les agents IA relisent ce journal à chaque réponse (services/whatsapp/ai/). Ne lève jamais :
// un échec d'écriture est journalisé.
// Doc : architecture/whatsapp-ai.md.
const repos = require('../../repositories');

// Libellés lisibles des templates envoyés au marchand (le texte exact vit chez Meta).
const TEMPLATE_LABEL = {
  yam_nouvelle_commande: 'Nouvelle commande (n°, plats, livraison, montant ; boutons Accepter / Refuser)',
  yam_rappel_commande: 'Rappel : commande sans réponse (n°, plats, minutes ; boutons Accepter / Refuser)',
  yam_commande_livree: 'Commande livrée depuis l’app (n°, plats)',
  yam_statut_commande: 'Demande du statut (n°, plats ; boutons En attente / En cours / Terminée / Livraison en cours / Livrée)',
  yam_demande_annulation: "Demande d'annulation du client (n°, plats ; boutons Accepter / Refuser l'annulation)",
  yam_livraison_livreur: 'Course confiée au livreur (boutique, n°, plats, livraison ; bouton Je pars en livraison)',
  yam_livreur_ajoute: 'Livreur ajouté par la boutique (boutique)',
  yam_menu_du_jour: 'Menu du jour à confirmer (boutique ; bouton Voir mon menu)',
  yam_marchand_invitation: 'Invitation à créer sa boutique (prénom)',
  yam_alerte_admin: 'Alerte aux administrateurs (qui, problème ; bouton Voir)',
  yam_relais_boutique_prete: "Boutique prête, demande d'accord au restaurant (boutique, lien ; boutons Oui / Non)",
  yam_relais_menu_jour: 'Bonjour, quel est le menu du jour ?',
  yam_demarchage_livreur: 'Bonjour. Si nous passons une commande chez vous, est-ce que notre livreur peut venir la récupérer sur place ? Si oui, vous êtes dans quelle ville et quel quartier ?',
};

/** Texte lisible d'un message envoyé (corps du module WhatsApp). */
const outboundText = body => {
  if (body.type === 'text') return body.text?.body || '';
  if (body.type === 'interactive') {
    const buttons = (body.interactive?.buttons || []).map(b => b.title).join(' / ');
    return `${body.interactive?.body || ''}${buttons ? `\n[Boutons : ${buttons}]` : ''}`;
  }
  if (body.type === 'document') return `[${body.reference?.startsWith('outreachfwd_') ? "Document d'un restaurant transmis" : 'Vidéo envoyée en document'} : ${body.document?.caption || ''}]`;
  if (body.type === 'video') return `[Vidéo envoyée : ${body.video?.caption || ''}]`;
  if (['image', 'audio', 'sticker', 'location'].includes(body.type) && body.reference?.startsWith('outreachfwd_')) return `[Fichier d'un restaurant transmis : ${body[body.type]?.caption || body.type}]`;
  if (body.type === 'template') {
    const t = body.template || {};
    return `[Modèle ${TEMPLATE_LABEL[t.name] || t.name}] ${(t.bodyParams || []).join(' | ')}`;
  }
  return `[${body.type}]`;
};

/**
 * Message cité, gardé court : début ET fin (un compte rendu de démarchage porte ses réponses
 * numérotées à la fin). Sans citation imbriquée ni parenthèse, qui fermerait « (en réponse à : …) ».
 */
const shortQuote = quoted => {
  const q = quoted
    .replace(/^\(en réponse à : [^)]*\)\s*/, '')
    .replace(/\(/g, '[')
    .replace(/\)/g, ']');
  return q.length > 900 ? `${q.slice(0, 200)} … ${q.slice(-650)}` : q;
};

/** Ce que dit un message non texte : légende, emoji, lieu, contacts partagés. */
const detailOf = event => {
  if (event.media) return [event.media.caption, event.media.filename].filter(Boolean).join(' ');
  if (event.reaction) return event.reaction.emoji || 'retirée';
  if (event.location) return [event.location.name, event.location.address, `${event.location.latitude}, ${event.location.longitude}`].filter(Boolean).join(', ');
  const contacts = Array.isArray(event.raw?.contacts) ? event.raw.contacts : [];
  return contacts.map(c => [c.name?.formatted_name, ...(c.phones || []).map(p => p.phone)].filter(Boolean).join(' ')).join(' ; ');
};

/** Texte lisible d'un message reçu (événement du module). `quoted` : texte du message cité. */
const inboundText = (event, quoted = null) => {
  if (event.button?.id) return `[Clic bouton « ${event.button.title || ''} »] (${event.button.id})`;
  // Réponse à un message précis (ex. le nom d'un plat en réponse à sa photo).
  const reply = quoted ? `(en réponse à : ${shortQuote(quoted)}) ` : '';
  if (event.type === 'text') return `${reply}${event.text || ''}`;
  const detail = detailOf(event);
  return `${reply}[${event.type}]${detail ? ` ${detail}` : ''}`;
};

/** Texte du message cité par `event.replyTo` (journal), null sinon. */
const quotedText = async event => {
  if (!event.replyTo?.messageId) return null;
  try {
    return (await repos.waConversations.getByMessageId(event.replyTo.messageId))?.body || null;
  } catch {
    return null;
  }
};

const add = async row => {
  try {
    await repos.waConversations.add(row);
  } catch (e) {
    console.error(`❌ [WHATSAPP] journal de conversation (${row.phone}) : ${e.message}`);
  }
};

/** Message envoyé à une boutique. `author` : 'system' (flux automatiques) ou 'ai'. */
exports.logOutbound = (body, { author = 'system', messageId = null } = {}) => add({ phone: body.to, direction: 'out', author, kind: body.type, body: outboundText(body), messageId });

/** Message reçu : journalisé seulement s'il vient d'un super-administrateur, du numéro d'une boutique WhatsApp, d'un de ses livreurs, d'un marchand approché, d'un marchand relais ou d'un restaurant démarché. */
exports.logInbound = async event => {
  let author = null;
  try {
    // Chargés ici : merchantChannel charge ce fichier.
    const { shopsOfPhone } = require('./merchantChannel');
    const { driverOfPhone } = require('./driver/driverDirectory');
    const { isAdminPhone } = require('./admin/adminAlerts.service');
    // Super-administrateur d'abord : son agent passe avant celui d'une boutique (migration 098).
    if (await isAdminPhone(event.from)) author = 'admin';
    else if ((await shopsOfPhone(event.from)).length) author = 'merchant';
    else if (await driverOfPhone(event.from)) author = 'driver';
    else if (await repos.waRecruits.get(event.from)) author = 'recruit';
    // Marchand d'une boutique relais (agent relais, migration 109).
    else if (await repos.relayShops.getByPhone(event.from).catch(() => null)) author = 'relay';
    // Restaurant démarché (migration 115), même arrêté : l'administrateur voit ce qu'il écrit.
    else if (await repos.waOutreach.get(event.from).catch(() => null)) author = 'outreach';
  } catch (e) {
    return console.error(`❌ [WHATSAPP] journal de conversation (${event.from}) : ${e.message}`);
  }
  if (!author) return;
  await add({ phone: event.from, direction: 'in', author, kind: event.button?.id ? 'button' : event.type, body: inboundText(event, await quotedText(event)), messageId: event.messageId });
};
