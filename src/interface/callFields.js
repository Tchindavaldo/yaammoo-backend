// Payloads des appels livreur <-> client. Voir architecture/calls.md.
const { CLIENT_END_REASONS } = require('../services/call/callRules');

/** Identifiant stable du téléphone, le même que `POST /user/push-token/add`. */
const deviceId = { type: 'string', required: true, maxLength: 200 };

/** `POST /call` — lancer un appel. L'appelant est le compte du jeton Firebase. */
exports.startCallFields = {
  orderId: { type: 'string', required: true, maxLength: 128 },
  deviceId,
};

/** `POST /call/device` — téléphone qui sait sonner. */
exports.callDeviceFields = {
  deviceId,
  platform: { type: 'string', required: true, allowedValues: ['ios', 'android'] },
  // iPhone : jeton VoIP (PushKit). Android : jeton FCM.
  token: { type: 'string', required: true, maxLength: 4096 },
  appVersion: { type: 'string', required: false, maxLength: 20 },
};

/** `POST /call/device/remove` — déconnexion ; `POST /call/:callId/accept` — décrocher. */
exports.deviceOnlyFields = { deviceId };

/** `POST /call/:callId/sync` — signe de vie d'un téléphone pendant l'appel. */
exports.callSyncFields = {
  deviceId,
  // ringing : il sonne (appelé) ou attend (appelant) ; connecting : il a décroché ;
  // connected : il entend l'autre.
  phase: { type: 'string', required: true, allowedValues: ['ringing', 'connecting', 'connected'] },
};

/** `POST /call/:callId/end` — refuser, annuler ou raccrocher. */
exports.callEndFields = {
  deviceId,
  reason: { type: 'string', required: true, allowedValues: CLIENT_END_REASONS },
};
