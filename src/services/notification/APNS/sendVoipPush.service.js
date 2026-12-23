// ============================================================================
// sendVoipPush — fait SONNER un iPhone (push VoIP, écran d'appel CallKit)
// ============================================================================
// Règles d'Apple : `apns-push-type: voip`, topic `<bundle>.voip`, priorité 10, et une
// push VoIP = un appel affiché. Ne JAMAIS en envoyer une pour annuler ou modifier un
// appel : le téléphone apprend la fin par le réseau (`POST /call/:callId/sync`).
// Expiration = durée de la sonnerie : un réseau revenu à temps fait encore sonner,
// jamais un appel déjà fini.
// ============================================================================

const apn = require('@parse/node-apn');
const { getProvider, bundleId, failureReason } = require('./apnsProvider');

/**
 * @param {{ token: string, payload: object, ttlSeconds: number }} p
 * @returns {Promise<{ sent: boolean, stale?: boolean, reason?: string }>}
 */
exports.sendVoipPush = async ({ token, payload, ttlSeconds }) => {
  const notification = new apn.Notification();
  notification.topic = `${bundleId()}.voip`;
  notification.pushType = 'voip';
  notification.priority = 10;
  notification.expiry = Math.floor(Date.now() / 1000) + ttlSeconds;
  notification.payload = payload;

  try {
    const response = await getProvider().send(notification, [token]);
    if (response.sent.length > 0) return { sent: true };
    const reason = failureReason(response.failed[0] || {});
    // Même règle que sendApnsPush : seul `Unregistered` dit que l'app n'est plus là ;
    // `BadDeviceToken` peut venir d'une mauvaise configuration du serveur.
    return { sent: false, stale: reason === 'Unregistered', reason };
  } catch (err) {
    return { sent: false, reason: err.message };
  }
};
