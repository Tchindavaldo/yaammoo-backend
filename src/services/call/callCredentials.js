// ============================================================================
// callCredentials — ce dont un téléphone a besoin pour UN appel
// ============================================================================
// - jeton Agora : autorise un seul canal (celui de l'appel), pour une durée limitée ;
// - clé d'appel : secret propre à l'appel ET au côté (appelant / appelé). Le module natif
//   l'envoie dans `x-call-secret` pour répondre, refuser ou raccrocher sans jeton
//   Firebase : une push peut réveiller l'app sans que le JS (donc la session) tourne.
//
// La clé n'est pas stockée : elle est RECALCULÉE (HMAC signé par le certificat Agora).
// ⚠️ Ces valeurs ne partent JAMAIS par socket : `join_user` ne vérifie pas l'identité.
//   Elles passent par la réponse de `POST /call`, la push, ou `GET /call/incoming`.
// ============================================================================
const crypto = require('crypto');
const { RtcTokenBuilder, RtcRole } = require('agora-token');
const { AGORA_APP_ID, AGORA_APP_CERTIFICATE } = require('../../config/agora');
const { signalWindowSeconds } = require('./callRules');

/** Identifiants Agora des deux côtés, dans le canal propre à l'appel. */
const SIDE_UID = { caller: 1, callee: 2 };
/** Le jeton survit un peu à la durée max : une reconnexion en fin d'appel reste possible. */
const TOKEN_MARGIN_SECONDS = 120;

const callSecret = (callId, side) => crypto.createHmac('sha256', AGORA_APP_CERTIFICATE).update(`yaammoo-call:${callId}:${side}`).digest('base64url');

const sameSecret = (a, b) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/** Côté (`caller` | `callee`) à qui appartient cette clé, ou null si elle est fausse. */
exports.sideOfSecret = (callId, secret) => {
  if (!AGORA_APP_CERTIFICATE || typeof secret !== 'string' || !secret) return null;
  return Object.keys(SIDE_UID).find(side => sameSecret(secret, callSecret(callId, side))) || null;
};

/**
 * Tout ce qu'un côté reçoit pour cet appel. Que des CHAÎNES : FCM n'accepte rien
 * d'autre, et le module natif lit ainsi la même forme partout.
 * @param {object} p
 * @param {'caller'|'callee'} p.side
 * @param {string} p.userId compte destinataire : l'app l'ignore si un autre est connecté
 * @param {{ name: string, role: string, phone?: string }} p.peer personne à l'autre bout
 *   (`phone` : appelant seulement, pour le repli par téléphone)
 * @param {boolean} p.exclusive un seul téléphone sonne : il peut rejoindre la
 *   conversation sans attendre l'accord du serveur (réponse plus rapide)
 */
exports.callPayload = ({ call, side, userId, peer, orderLabel, settings, exclusive }) => {
  // Au pire : dernier instant pour commencer à sonner, sonnerie entière, conversation entière.
  const ttl = signalWindowSeconds(settings) + settings.ringSeconds + settings.maxMinutes * 60 + TOKEN_MARGIN_SECONDS;
  const token = RtcTokenBuilder.buildTokenWithUid(AGORA_APP_ID, AGORA_APP_CERTIFICATE, call.id, SIDE_UID[side], RtcRole.PUBLISHER, ttl, ttl);
  if (!token) throw new Error('Jeton Agora vide : vérifier AGORA_APP_ID et AGORA_APP_CERTIFICATE');
  return {
    type: 'call',
    callId: call.id,
    userId,
    orderId: call.orderId,
    orderLabel: orderLabel || '',
    side,
    peerName: peer.name || '',
    peerRole: peer.role,
    provider: 'agora',
    appId: AGORA_APP_ID,
    channel: call.id,
    token,
    uid: String(SIDE_UID[side]),
    secret: callSecret(call.id, side),
    ringSeconds: String(settings.ringSeconds),
    maxSeconds: String(settings.maxMinutes * 60),
    exclusive: exclusive ? '1' : '0',
    ...(side === 'caller' ? { peerPhone: peer.phone || '', phoneFallbackSeconds: String(settings.phoneFallbackSeconds) } : {}),
  };
};
