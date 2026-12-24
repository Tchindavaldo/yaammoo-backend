// ============================================================================
// Téléphones qui savent sonner — `POST /call/device`, `POST /call/device/remove`
// ============================================================================
// L'app s'enregistre à la connexion et à chaque ouverture, et se retire à la
// déconnexion : un compte déconnecté ne doit plus sonner sur ce téléphone.
// ============================================================================
const repos = require('../../repositories');
const { refuse } = require('./callRules');
const { getCallSettings } = require('./callSettings.service');

/** @returns {Promise<{ status: number, data?: { enabled: boolean } }>} `enabled` : l'app montre ou cache le bouton d'appel */
exports.registerCallDevice = async (uid, payload) => {
  if (!uid) return refuse('unauthenticated');
  await repos.callDevices.save(uid, payload);
  const { enabled } = await getCallSettings();
  return { status: 200, data: { enabled } };
};

exports.removeCallDevice = async (uid, { deviceId }) => {
  if (!uid) return refuse('unauthenticated');
  await repos.callDevices.remove(uid, deviceId);
  return { status: 200, data: { removed: true } };
};
