// ============================================================================
// ringCallee — fait sonner TOUS les téléphones de l'appelé
// ============================================================================
// iPhone : push VoIP (Apple l'exige pour afficher CallKit). Android : message FCM
// haute priorité + socket `callIncoming` pour l'app déjà ouverte.
// ============================================================================
const repos = require('../../repositories');
const { sendVoipPush } = require('../notification/APNS/sendVoipPush.service');
const { sendCallPush } = require('../notification/FCM/sendCallPush.service');
const { emitCallIncoming, isOnline } = require('./callEvents');
const { finishCall } = require('./callLifecycle.service');

const SENDERS = { ios: sendVoipPush, android: sendCallPush };

/**
 * @param {{ call: object, devices: object[], payload: object, ttlSeconds: number }} p
 *   `ttlSeconds` : au-delà, une push en retard ne doit plus faire sonner le téléphone.
 *   Aucun téléphone joignable : l'appel se termine tout de suite (`unreachable`), au
 *   lieu de laisser l'appelant attendre une sonnerie qui n'existe pas.
 */
exports.ringCallee = async ({ call, devices, payload, ttlSeconds }) => {
  emitCallIncoming(call);

  const results = await Promise.all(devices.map(async device => ({ device, ...(await SENDERS[device.platform]({ token: device.token, payload, ttlSeconds })) })));

  results.filter(r => !r.sent).forEach(r => console.warn(`[call] ${call.id} : ${r.device.platform} ne sonne pas (${r.reason})`));
  await repos.callDevices.removeByTokens(results.filter(r => r.stale).map(r => r.device.token)).catch(err => console.warn(`[call] jetons morts : ${err.message}`));

  const bySocket = devices.some(d => d.platform === 'android') && isOnline(call.calleeId);
  if (!bySocket && !results.some(r => r.sent)) await finishCall(call, { reason: 'unreachable', by: 'system' });
};
