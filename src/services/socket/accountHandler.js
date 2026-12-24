// ============================================================================
// accountHandler — le compte d'un téléphone sur le socket (`join_user`, `prove_user`)
// ============================================================================
// join_user(userId)      l'app dit quel compte elle suit : room du compte, présence, rejeu
//                        des événements manqués. Rien ne prouve ce compte ; accepté tant que
//                        des versions de l'app qui ne savent pas le prouver sont en service
//                        (`socket_auth_min_app_version`).
// prove_user({ token })  l'app prouve son compte (jeton Firebase). Le chat et les appels ne
//                        partent que vers ces téléphones (provenSockets.js).
// ============================================================================
const { admin } = require('../../config/firebase');
const { proveUserFields } = require('../../interface/socketFields');
const { validateFieldRules } = require('../../utils/validator/validateFieldRules');
const { compareVersions } = require('../../utils/appVersion');
const { replayUndelivered } = require('../../utils/reliableEmit');
const presence = require('../analytics/presence.service');
const { signalIncomingCall } = require('../call/incomingCall.service');
const { getSettings, KEYS } = require('../settings/settings.service');
const { isProven } = require('./provenSockets');
const listen = require('./listen');

let reading = null;

/**
 * Toutes les versions de l'app encore acceptées savent-elles prouver leur compte ? Après un
 * redémarrage, toutes les apps se reconnectent ensemble : elles partagent une seule lecture.
 */
const isProofRequired = () => {
  reading ??= getSettings()
    .then(settings => compareVersions(settings[KEYS.MIN_APP_VERSION], settings[KEYS.SOCKET_AUTH_MIN_APP_VERSION]) >= 0)
    .finally(() => {
      reading = null;
    });
  return reading;
};

/** Compte de ce jeton, ou `null` (absent, mal formé, expiré, falsifié). */
const accountOfToken = async payload => {
  if (validateFieldRules(proveUserFields, payload || {}).length > 0) return null;
  try {
    return (await admin.auth().verifyIdToken(payload.token)).uid;
  } catch {
    return null;
  }
};

module.exports = (socket, io) => {
  const openAccount = userId => {
    // Parti pendant une attente : rejoindre maintenant laisserait un compte « en ligne » pour toujours.
    if (!socket.connected) return;
    socket.join(userId);
    // Statistiques : qui est connecté, quand, combien de fois.
    presence.onJoinUser(socket, userId);
    // Reprise : rejouer les events fiables manqués pendant la déconnexion.
    replayUndelivered(io, userId).catch(e => console.warn('[socket] replay error:', e.message));
  };

  listen(socket, 'join_user', async userId => {
    if (typeof userId !== 'string' || !userId) return;
    const proofRequired = await isProofRequired();
    // Lu après l'attente : la preuve a pu arriver entre-temps. Un téléphone qui a prouvé un
    // compte ne peut plus en suivre un autre.
    const allowed = socket.data.provenUserId ? isProven(socket, userId) : !proofRequired;
    if (allowed) openAccount(userId);
  });

  listen(socket, 'prove_user', async (payload, ack) => {
    const userId = await accountOfToken(payload);
    if (userId && socket.connected) {
      socket.data.provenUserId = userId;
      // Autre compte suivi avant la preuve : ce téléphone n'en reçoit plus rien.
      [...socket.rooms].filter(room => room !== socket.id && room !== userId).forEach(room => socket.leave(room));
      if (!socket.rooms.has(userId)) openAccount(userId);
      signalIncomingCall(socket, userId).catch(e => console.warn('[socket] appel entrant :', e.message));
    }
    if (typeof ack === 'function') ack({ success: !!userId });
  });
};
