// Numéro OM / MoMo de la BOUTIQUE WhatsApp : tant qu'il n'est pas validé, l'agent IA et les
// boutons de commande sont bloqués (décision du 19/12/2026). Utilisé par ai/agentTools.js,
// ai/merchantAgent.service.js et merchantOrders.service.js. Doc : architecture/whatsapp-ai.md.
const dir = require('./driver/driverDirectory');

/** true si le propriétaire de la boutique a au moins un numéro OM / MoMo validé. */
exports.shopPayoutReady = async shop => (shop?.userId ? dir.hasPayoutNumber(shop.userId) : false);

/** Demande envoyée au marchand tant que son numéro n'est pas validé. */
exports.ASK =
  "Avant de continuer, envoyez votre numéro Orange Money ou MTN MoMo : c'est là que la boutique reçoit ses versements. Si c'est ce numéro WhatsApp, répondez simplement « mon numéro de paiement est celui-ci » ; sinon, envoyez le numéro et renvoyez ici le code reçu par SMS.";
