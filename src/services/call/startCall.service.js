// ============================================================================
// startCall — le livreur ou le client lance un appel (`POST /call`)
// ============================================================================
// L'identité vient du jeton Firebase, jamais du corps. L'appel n'est possible qu'entre
// le livreur ATTRIBUÉ et le client de la commande, pendant la course.
// ============================================================================
const crypto = require('crypto');
const repos = require('../../repositories');
const { refuse, callerRoleOf, isCallable, signalWindowSeconds, deadReason } = require('./callRules');
const { getCallSettings } = require('./callSettings.service');
const { calleeOf, callerPayload, calleePayload } = require('./callParties');
const { finishCall } = require('./callLifecycle.service');
const { watchActiveCalls } = require('./callSweep.service');
const { ringCallee } = require('./ringCallee.service');

/**
 * Appels déjà en cours de l'une des deux personnes. Un appel mort, ou lancé depuis CE
 * téléphone (app relancée après un arrêt brutal), est terminé au passage.
 * @returns {Promise<string|null>} code de refus
 */
const conflictOf = async ({ uid, calleeId, deviceId, settings }) => {
  for (const call of await repos.calls.getActiveByUsers([uid, calleeId])) {
    const side = call.callerId === uid ? 'caller' : call.calleeId === uid ? 'callee' : null;
    const dead = deadReason(call, settings);
    if (dead) {
      await finishCall(call, { reason: dead, by: 'system' });
    } else if (side && call[`${side}DeviceId`] === deviceId) {
      await finishCall(call, { reason: 'replaced', by: side });
    } else if (side === 'callee' && call.status === 'ringing') {
      // On m'appelle : si c'est cette personne, il faut répondre ; sinon je reste libre d'appeler.
      if (call.callerId === calleeId) return 'incoming_call';
    } else {
      return side ? 'caller_busy' : 'callee_busy';
    }
  }
  return null;
};

/**
 * @param {string|undefined} uid compte connecté
 * @param {{ orderId: string, deviceId: string }} payload
 * @returns {Promise<{ status: number, code?: string, message?: string, data?: object }>}
 */
exports.startCall = async (uid, { orderId, deviceId }) => {
  if (!uid) return refuse('unauthenticated');
  const settings = await getCallSettings();
  if (!settings.enabled) return refuse('calls_disabled');

  const order = await repos.orders.getById(orderId);
  if (!order) return refuse('order_not_found');
  const callerRole = callerRoleOf(order, uid);
  if (!callerRole) return refuse('not_participant');
  if (!isCallable(order)) return refuse('not_delivering');

  const calleeId = callerRole === 'driver' ? order.userId : order.driverId;
  if (!calleeId || calleeId === uid) return refuse('callee_unreachable');
  const [devices, callee] = await Promise.all([repos.callDevices.getByUser(calleeId), calleeOf({ order, calleeId, callerRole, settings })]);
  // Aucun téléphone qui sait sonner (ancienne app, livreur WhatsApp) : l'app propose tout de
  // suite l'appel par téléphone.
  if (devices.length === 0) return refuse('callee_unreachable', { peerPhone: callee.phone, peerName: callee.name, peerRole: callee.role });

  const conflict = await conflictOf({ uid, calleeId, deviceId, settings });
  if (conflict) return refuse(conflict);
  if ((await repos.calls.countByOrder(orderId)) >= settings.maxPerOrder) return refuse('too_many_calls');

  // Jetons préparés AVANT l'écriture : une erreur ne laisse pas d'appel fantôme.
  const draft = { id: crypto.randomUUID(), orderId, callerId: uid, calleeId, callerRole, callerDeviceId: deviceId };
  const common = { call: draft, order, settings, exclusive: devices.length === 1 };
  const forCaller = callerPayload({ ...common, callee });
  const forCallee = await calleePayload(common);
  const call = await repos.calls.create(draft);
  if (!call) return refuse('incoming_call');

  // L'appelant reçoit sa réponse tout de suite : la sonnerie part en parallèle.
  watchActiveCalls();
  ringCallee({ call, devices, payload: forCallee, ttlSeconds: signalWindowSeconds(settings) }).catch(err => console.error(`[call] sonnerie ${call.id} : ${err.message}`));
  return { status: 201, data: forCaller };
};

/**
 * `GET /call/incoming` — l'appel qui sonne en ce moment pour ce compte, ou null. Sert à
 * l'app Android ouverte quand la push tarde (socket `callIncoming`, retour au premier plan).
 */
exports.getIncomingCall = async uid => {
  if (!uid) return refuse('unauthenticated');
  const settings = await getCallSettings();
  const active = settings.enabled ? await repos.calls.getActiveByUsers([uid]) : [];
  const call = active.find(c => c.calleeId === uid && c.status === 'ringing' && !deadReason(c, settings));
  if (!call) return { status: 200, data: null };

  const [order, devices] = await Promise.all([repos.orders.getById(call.orderId), repos.callDevices.getByUser(uid)]);
  if (!order) return { status: 200, data: null };
  return { status: 200, data: await calleePayload({ call, order, settings, exclusive: devices.length <= 1 }) };
};
