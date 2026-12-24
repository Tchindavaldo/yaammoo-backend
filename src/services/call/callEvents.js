// ============================================================================
// callEvents — état public d'un appel, sockets et notification d'appel manqué
// ============================================================================
// Ces événements ne partent que vers les téléphones qui ont prouvé leur compte
// (provenSockets.js). Jeton Agora et clé d'appel n'y passent pas pour autant : la push ou
// une requête authentifiée (callCredentials.js). C'est l'exception à la règle « le socket
// envoie la donnée » (R24) : `callIncoming` n'est qu'un signal.
// ============================================================================
const repos = require('../../repositories');
const { getIO } = require('../../socket');
const { notifyOrderEvent } = require('../notification/helpers/notifyOrderEvent');
const { emitToProven, hasProvenSocket } = require('../socket/provenSockets');
const { nameFor,orderLabelOf } = require('./callParties');

/** Fins qui laissent à l'appelé un appel manqué (jamais décroché, et pas refusé). */
const MISSED_REASONS = ['no_answer', 'cancelled', 'busy', 'unreachable', 'failed'];

const emitTo = (userId, event, data) => {
  if (!userId) return;
  try {
    emitToProven(getIO(), userId, event, { data });
  } catch (err) {
    console.warn(`[call] socket ${event} : ${err.message}`);
  }
};

/** État d'un appel : réponses HTTP et socket `callUpdated`. */
const callState = call => ({
  callId: call.id,
  orderId: call.orderId,
  status: call.status,
  endReason: call.endReason,
  remoteRinging: !!call.rangAt,
  answeredDeviceId: call.calleeDeviceId,
  acceptedAt: call.acceptedAt,
  endedAt: call.endedAt,
  durationSeconds: call.durationSeconds,
});

/** Prévient les deux comptes d'un changement d'état. */
const emitCallUpdated = call => [call.callerId, call.calleeId].forEach(userId => emitTo(userId, 'callUpdated', callState(call)));

/** Signale un appel entrant : l'app Android ouverte va le chercher (`GET /call/incoming`). */
const emitCallIncoming = call => emitTo(call.calleeId, 'callIncoming', { callId: call.id, orderId: call.orderId });

/** Le compte a-t-il une app ouverte, joignable tout de suite ? */
const isOnline = userId => {
  try {
    return hasProvenSocket(getIO(), userId);
  } catch {
    return false;
  }
};

/** « Appel manqué » : notification enregistrée et push, comme les autres événements d'une commande. */
const notifyMissedCall = async call => {
  if (!call.calleeId || call.acceptedAt || !MISSED_REASONS.includes(call.endReason)) return;
  const [[caller], order] = await Promise.all([repos.users.getUserIdentities([call.callerId].filter(Boolean)), repos.orders.getById(call.orderId)]);
  const fromDriver = call.callerRole === 'driver';
  const who = [fromDriver ? 'Votre livreur' : 'Votre client', nameFor(call.callerRole, caller)].filter(Boolean).join(' ');
  const link = { orderId: call.orderId, route: fromDriver ? '/(tabs)/cart?section=finished' : '/account/driver-orders' };
  await notifyOrderEvent({
    targetUserId: call.calleeId,
    type: 'missed_call',
    title: 'Appel manqué',
    body: `${who} a essayé de vous appeler (commande ${orderLabelOf(order || { id: call.orderId })}).`,
    ...link,
    // Gardé aussi dans la page Notifications : « Voir la commande » y marche après un rechargement.
    stored: link,
  });
};

module.exports = { callState, emitCallUpdated, emitCallIncoming, isOnline, notifyMissedCall };
