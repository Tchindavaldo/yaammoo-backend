// ============================================================================
// callRules — règles pures des appels livreur <-> client (aucun accès base)
// ============================================================================
// Voir architecture/calls.md. Les textes sont en français : l'app traduit par `code`.
// ============================================================================

/** Marge laissée aux téléphones pour terminer eux-mêmes un appel avant le serveur. */
const RING_GRACE_SECONDS = 10;
const MAX_DURATION_GRACE_SECONDS = 30;
/** Conversation sans signe de vie d'AUCUN téléphone (ils en envoient un toutes les 15 s). */
const LOST_AFTER_SECONDS = 60;

/** Raisons qu'un téléphone peut donner à `POST /call/:callId/end`. */
const CLIENT_END_REASONS = ['hangup', 'cancelled', 'no_answer', 'declined', 'busy', 'lost', 'max_duration', 'failed'];

/** Refus de `POST /call`, par code. */
const REFUSALS = {
  unauthenticated: { status: 401, message: 'Connexion requise.' },
  calls_disabled: { status: 503, message: 'Les appels sont momentanément indisponibles.' },
  order_not_found: { status: 404, message: 'Commande introuvable.' },
  not_participant: { status: 403, message: 'Seuls le livreur et le client de cette commande peuvent s’appeler.' },
  not_delivering: { status: 409, message: 'L’appel est possible seulement pendant la livraison.' },
  callee_unreachable: { status: 409, message: 'Cette personne ne peut pas encore recevoir d’appel dans l’application.' },
  incoming_call: { status: 409, message: 'Cette personne est en train de vous appeler.' },
  caller_busy: { status: 409, message: 'Vous êtes déjà en appel.' },
  callee_busy: { status: 409, message: 'Cette personne est déjà en appel.' },
  too_many_calls: { status: 429, message: 'Trop d’appels pour cette commande.' },
};

/** @param {object} [data] complément utile à l'app (ex. numéro à appeler par téléphone) */
const refuse = (code, data) => ({ ...REFUSALS[code], code, ...(data ? { data } : {}) });

/** Rôle du compte dans la livraison : `driver`, `client`, ou null (étranger à la commande). */
const callerRoleOf = (order, uid) => {
  if (!uid) return null;
  if (order.driverId && order.driverId === uid) return 'driver';
  return order.userId === uid ? 'client' : null;
};

/** Un appel n'est possible que pendant la course, avec un livreur attribué. */
const isCallable = order => order.status === 'delivering' && !!order.driverId;

const secondsSince = (date, now) => (now - new Date(date).getTime()) / 1000;

/**
 * Temps laissé au téléphone appelé pour commencer à sonner (réseau lent). La sonnerie
 * elle-même se compte ensuite à partir de ce premier signal : elle dure toujours
 * `ringSeconds`, même quand il arrive tard.
 */
const signalWindowSeconds = ({ ringSeconds, phoneFallbackSeconds }) => phoneFallbackSeconds + ringSeconds;

/**
 * Appel en cours qui ne peut plus l'être (téléphones éteints, app tuée, message
 * perdu) : raison de fin, ou null s'il est vivant.
 */
const deadReason = (call, settings, now = Date.now()) => {
  const { ringSeconds, maxMinutes } = settings;
  if (call.status === 'ringing') {
    const limit = call.rangAt ? ringSeconds : signalWindowSeconds(settings);
    return secondsSince(call.rangAt || call.createdAt, now) > limit + RING_GRACE_SECONDS ? 'no_answer' : null;
  }
  if (call.status !== 'accepted') return null;
  if (secondsSince(call.acceptedAt, now) > maxMinutes * 60 + MAX_DURATION_GRACE_SECONDS) return 'max_duration';
  const lastSign = [call.acceptedAt, call.callerSeenAt, call.calleeSeenAt].filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0];
  return secondsSince(lastSign, now) > LOST_AFTER_SECONDS ? 'lost' : null;
};

/**
 * Raison enregistrée quand un téléphone termine l'appel : elle dépend de l'état réel.
 * Avant la réponse, « raccroché » par l'appelant = annulé, par l'appelé = refusé ; après la
 * réponse, « refusé » ou « annulé » (message en retard) = raccroché.
 */
const endReasonFor = (call, side, asked) => {
  const reason = CLIENT_END_REASONS.includes(asked) ? asked : 'hangup';
  if (call.status === 'accepted') return ['lost', 'max_duration', 'failed'].includes(reason) ? reason : 'hangup';
  if (side === 'callee') return ['busy', 'failed', 'no_answer'].includes(reason) ? reason : 'declined';
  return ['no_answer', 'failed'].includes(reason) ? reason : 'cancelled';
};

module.exports = { CLIENT_END_REASONS, refuse, callerRoleOf, isCallable, signalWindowSeconds, deadReason, endReasonFor };
