// Annulation par le client d'une commande de boutique relais (décision du 23/12/2026).
// Le marchand relais n'a pas l'app : personne ne peut répondre à une demande d'annulation.
// - Commande pas encore envoyée au marchand (demande relais `waiting`, heure limite pas
//   atteinte) : annulation directe, règle client (orderCancel.service).
// - Commande déjà passée au marchand (envoyée, confirmée, prête, ou basculée) : refusée,
//   le marchand est payé dès qu'il confirme.
// Utilisé par updateOrders (PUT /order cancelByUser) et le devis GET /order/cancel-quote.
// Ne charge que les repositories : pas de dépendance circulaire avec updateOrders.
// Doc : architecture/relay-shops.md (« Annulation par le client »).
const repos = require('../../repositories');

const SENT = 'Cette commande est déjà passée au restaurant : elle ne peut plus être annulée.';

/** Message de refus si la commande est déjà passée au marchand, sinon null (lecture seule). */
exports.relayCancelRefusal = async orderId => {
  const open = await repos.relayOrders.getOpenByOrder(orderId);
  if (open) return open.state === 'waiting' ? null : SENT;
  return (await repos.relayOrders.listByOrder(orderId)).some(r => r.state !== 'cancelled') ? SENT : null;
};

/**
 * Avant l'annulation : close la demande relais en attente, pour qu'aucun envoi ne parte
 * ensuite. Renvoie le message de refus si la commande est déjà passée au marchand (ou
 * vient de partir), sinon null.
 */
exports.closeRelayBeforeCancel = async orderId => {
  const refusal = await exports.relayCancelRefusal(orderId);
  if (refusal) return refusal;
  const open = await repos.relayOrders.getOpenByOrder(orderId);
  if (!open) return null;
  const closed = await repos.relayOrders.update(open.id, { state: 'cancelled', note: 'annulée par le client avant envoi' }, ['waiting']);
  return closed ? null : SENT;
};
