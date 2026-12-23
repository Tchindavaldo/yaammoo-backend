// ============================================================================
// callParties — qui parle à qui, et ce que chaque téléphone reçoit
// ============================================================================
const repos = require('../../repositories');
const { callPayload } = require('./callCredentials');

/** « Prénom Nom », ou chaîne vide : l'app affiche alors « Votre livreur » / « Votre client ». */
const displayName = identity =>
  [identity?.prenom, identity?.nom]
    .map(part => String(part || '').trim())
    .filter(Boolean)
    .join(' ');

/** Même repli que les autres messages quand la commande n'a pas encore de numéro lisible. */
const orderLabelOf = order => order.orderNumber || String(order.id).slice(-6).toUpperCase();

/**
 * Ce que reçoit chaque côté pour cet appel.
 * @param {{ call: object, order: object, settings: object, exclusive: boolean }} p
 *   `exclusive` : l'appelé n'a qu'un téléphone (voir callCredentials)
 * @returns {Promise<{ caller: object, callee: object }>}
 */
const payloadsFor = async ({ call, order, settings, exclusive }) => {
  const identities = await repos.users.getUserIdentities([call.callerId, call.calleeId]);
  const nameOf = userId => displayName(identities.find(i => i.id === userId));
  const calleeRole = call.callerRole === 'driver' ? 'client' : 'driver';
  const common = { call, orderLabel: orderLabelOf(order), settings, exclusive };
  return {
    caller: callPayload({ ...common, side: 'caller', userId: call.callerId, peer: { name: nameOf(call.calleeId), role: calleeRole } }),
    callee: callPayload({ ...common, side: 'callee', userId: call.calleeId, peer: { name: nameOf(call.callerId), role: call.callerRole } }),
  };
};

module.exports = { displayName, orderLabelOf, payloadsFor };
