// ============================================================================
// sendCallPush — fait SONNER un Android (message FCM de données, haute priorité)
// ============================================================================
// Aucun bloc `notification` : c'est le module natif d'appel qui affiche l'appel et
// joue la sonnerie, app fermée comprise. Durée de vie = durée de la sonnerie : un
// message retardé au-delà est jeté par Google, jamais affiché après coup.
// ============================================================================

const { admin } = require('../../../config/firebase');

/** Le jeton n'existe plus : app désinstallée ou réinstallée. */
const STALE_CODES = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'];

/**
 * @param {{ token: string, payload: Record<string, string>, ttlSeconds: number }} p
 * @returns {Promise<{ sent: boolean, stale?: boolean, reason?: string }>}
 */
exports.sendCallPush = async ({ token, payload, ttlSeconds }) => {
  try {
    await admin.messaging().send({ token, data: payload, android: { priority: 'high', ttl: ttlSeconds * 1000 } });
    return { sent: true };
  } catch (err) {
    const reason = err.code || err.message;
    return { sent: false, stale: STALE_CODES.includes(err.code) || /not found|NotRegistered/i.test(err.message || ''), reason };
  }
};
