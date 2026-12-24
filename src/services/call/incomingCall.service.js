// ============================================================================
// incomingCall — l'appel qui sonne en ce moment pour un compte
// ============================================================================
// L'app ne demande jamais d'elle-même « m'appelle-t-on ? » : le serveur la prévient
// (`callIncoming`), au lancement de l'appel ou quand elle se connecte pendant qu'il sonne.
//
// ⚠️ Chargé par socket.js : rien ici ne doit charger `../../socket` (boucle de modules).
// ============================================================================
const repos = require('../../repositories');
const { refuse, deadReason } = require('./callRules');
const { getCallSettings } = require('./callSettings.service');
const { calleePayload } = require('./callParties');

const ringingCallOf = async (uid, settings) => {
  if (!settings.enabled) return null;
  const active = await repos.calls.getActiveByUsers([uid]);
  return active.find(call => call.calleeId === uid && call.status === 'ringing' && !deadReason(call, settings)) || null;
};

/** `GET /call/incoming` — de quoi sonner, ou null. L'app Android le demande sur le signal `callIncoming` : la push peut tarder. */
exports.getIncomingCall = async uid => {
  if (!uid) return refuse('unauthenticated');
  const settings = await getCallSettings();
  const call = await ringingCallOf(uid, settings);
  if (!call) return { status: 200, data: null };

  const [order, devices] = await Promise.all([repos.orders.getById(call.orderId), repos.callDevices.getByUser(uid)]);
  if (!order) return { status: 200, data: null };
  return { status: 200, data: await calleePayload({ call, order, settings, exclusive: devices.length <= 1 }) };
};

/** Téléphone qui vient de prouver son compte : s'il est appelé en ce moment, il l'apprend tout de suite. */
exports.signalIncomingCall = async (socket, uid) => {
  const call = await ringingCallOf(uid, await getCallSettings());
  if (call) socket.emit('callIncoming', { data: { callId: call.id, orderId: call.orderId } });
};
