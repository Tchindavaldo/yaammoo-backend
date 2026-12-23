// ============================================================================
// callLifecycle — vie d'un appel après sa création
// ============================================================================
//   ringing ──(l'appelé décroche)──> accepted ──(l'un raccroche)──> ended
//      └────(refus, annulation, pas de réponse, injoignable)──────────^
//
// Appelé par le module NATIF des téléphones, avec la clé d'appel (`x-call-secret`).
// Tout est rejouable : un téléphone renvoie sa demande tant qu'il n'a pas de réponse.
// ============================================================================
const repos = require('../../repositories');
const { endReasonFor } = require('./callRules');
const { callState, emitCallUpdated, notifyMissedCall } = require('./callEvents');

const NOT_FOUND = { status: 404, code: 'call_not_found', message: 'Appel introuvable.' };
const ok = call => ({ status: 200, data: callState(call) });

/** Raisons qui ne concernent que CE téléphone : un autre du même compte peut répondre. */
const ONE_PHONE_REASONS = ['busy', 'failed', 'no_answer'];

/**
 * Termine l'appel s'il est encore dans l'état lu.
 * @returns {Promise<object|null>} l'appel terminé, ou null si son état a changé entre-temps
 */
const finishCall = async (call, { reason, by }) => {
  const ended = await repos.calls.end(call.id, { reason, by, from: call.status });
  if (!ended) return null;
  emitCallUpdated(ended);
  notifyMissedCall(ended).catch(err => console.warn(`[call] appel manqué ${ended.id} : ${err.message}`));
  return ended;
};

/**
 * `POST /call/:callId/sync` — signe de vie du téléphone, réponse = état réel de l'appel.
 * C'est ainsi que chaque téléphone apprend que l'autre a décroché ou raccroché, même
 * sans socket (app réveillée en arrière-plan).
 */
const syncCall = async (callId, side, { deviceId, phase }) => {
  let call = await repos.calls.touch(callId, side);
  if (!call) {
    const ended = await repos.calls.getById(callId);
    return ended ? ok(ended) : NOT_FOUND;
  }

  let changed = null;
  if (phase === 'ringing' && side === 'callee' && !call.rangAt) {
    changed = await repos.calls.markRinging(callId);
  } else if (phase === 'connected' && call.status === 'ringing') {
    // Les deux s'entendent déjà : le message « décroché » de l'appelé s'est perdu.
    changed = await repos.calls.accept(callId, side === 'callee' ? deviceId : null);
  } else if (phase === 'connected' && side === 'callee' && !call.calleeDeviceId) {
    changed = await repos.calls.claimDevice(callId, deviceId);
  }
  if (changed) emitCallUpdated(changed);
  return ok(changed || call);
};

/** `POST /call/:callId/accept` — l'appelé décroche ; un seul de ses téléphones l'emporte. */
const acceptCall = async (callId, side, { deviceId }) => {
  if (side !== 'callee') return { status: 403, code: 'not_callee', message: 'Seule la personne appelée peut décrocher.' };

  const accepted = (await repos.calls.accept(callId, deviceId)) || (await repos.calls.claimDevice(callId, deviceId));
  if (accepted) {
    emitCallUpdated(accepted);
    return ok(accepted);
  }

  const call = await repos.calls.getById(callId);
  if (!call) return NOT_FOUND;
  if (call.status === 'accepted' && call.calleeDeviceId === deviceId) return ok(call);
  return call.status === 'ended' ? { status: 409, code: 'call_ended', message: 'Cet appel est terminé.', data: callState(call) } : { status: 409, code: 'answered_elsewhere', message: 'Appel pris sur un autre téléphone.', data: callState(call) };
};

/** Fin demandée par un téléphone de l'appelé qui ne doit pas couper les autres. */
const concernsOnlyThisPhone = async (call, side, { deviceId, reason }) => {
  if (side !== 'callee') return false;
  if (call.status === 'accepted') return !!call.calleeDeviceId && call.calleeDeviceId !== deviceId;
  if (!ONE_PHONE_REASONS.includes(reason)) return false;
  return (await repos.callDevices.getByUser(call.calleeId)).length > 1;
};

/** `POST /call/:callId/end` — refuser, annuler ou raccrocher : la raison dépend de l'état réel. */
const endCall = async (callId, side, { deviceId, reason }) => {
  // Deux essais : l'autre peut décrocher entre la lecture et l'écriture.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const call = await repos.calls.getById(callId);
    if (!call) return NOT_FOUND;
    if (call.status === 'ended' || (await concernsOnlyThisPhone(call, side, { deviceId, reason }))) return ok(call);
    const ended = await finishCall(call, { reason: endReasonFor(call, side, reason), by: side });
    if (ended) return ok(ended);
  }
  return ok(await repos.calls.getById(callId));
};

module.exports = { finishCall, syncCall, acceptCall, endCall };
