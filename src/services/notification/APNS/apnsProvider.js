// ============================================================================
// apnsProvider — connexion HTTP/2 unique vers Apple (clé .p8, variables APNS_*)
// ============================================================================
// Partagée par les notifications (sendApnsPush) et la sonnerie des appels
// (sendVoipPush) : la même clé .p8 sert aux deux, seul le `topic` change.
// ============================================================================

const apn = require('@parse/node-apn');
const path = require('path');

let provider = null;

exports.getProvider = () => {
  if (provider) return provider;

  const keyId = process.env.APNS_KEY_ID;
  const teamId = process.env.APNS_TEAM_ID;
  const production = process.env.APNS_PRODUCTION === 'true';

  if (!keyId || !teamId) {
    throw new Error('[APNS] APNS_KEY_ID et APNS_TEAM_ID sont requis dans .env');
  }

  // Priorité: APNS_KEY_CONTENT (Fly.io / prod) puis APNS_KEY_PATH (local dev)
  let key;
  if (process.env.APNS_KEY_CONTENT) {
    key = process.env.APNS_KEY_CONTENT.replace(/\\n/g, '\n');
  } else if (process.env.APNS_KEY_PATH) {
    const keyPath = process.env.APNS_KEY_PATH;
    key = path.isAbsolute(keyPath) ? keyPath : path.join(process.cwd(), keyPath);
  } else {
    throw new Error('[APNS] Définis APNS_KEY_CONTENT (prod) OU APNS_KEY_PATH (local)');
  }

  provider = new apn.Provider({
    token: { key, keyId, teamId },
    production,
  });

  return provider;
};

/** Identifiant de l'app iOS, cible (`topic`) des pushes. */
exports.bundleId = () => process.env.APNS_BUNDLE_ID || 'com.rauval.yaammoo';

/** Raison d'échec renvoyée par Apple pour un appareil. */
exports.failureReason = fail => fail.response?.reason || fail.error?.message || 'unknown';
