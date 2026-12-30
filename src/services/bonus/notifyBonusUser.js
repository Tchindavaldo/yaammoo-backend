// Notification « Bonus » à un client : page Notifications, push et socket.
// Utilisé par claimBonus, deliverCredentials et services/netflix/. Ne lève jamais.
const repos = require('../../repositories');
const { postNotificationService } = require('../notification/request/postNotification.service');

/** @returns {Promise<boolean>} false : client introuvable ou envoi en échec */
exports.notifyBonusUser = async (userId, { title, body }) => {
  try {
    const user = await repos.users.getUserByIdSafe(userId);
    if (!user) return false;
    const { fcm, apns } = repos.users.collectUserTokens(user);
    const sent = await postNotificationService({ data: { title, body, type: 'Bonus' }, tokens: fcm, apnsTokens: apns, userId });
    return sent.success;
  } catch (err) {
    console.error('Bonus: notification échouée (non bloquant):', err.message);
    return false;
  }
};
