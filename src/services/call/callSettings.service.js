// ============================================================================
// Réglages des appels (`settings_app`, migration 111), modifiables à chaud
// ============================================================================
const { getSettings, KEYS } = require('../settings/settings.service');
const { FALLBACKS } = require('../settings/settings.keys');
const { isAgoraConfigured } = require('../../config/agora');

/**
 * @returns {Promise<{ enabled: boolean, ringSeconds: number, maxMinutes: number, maxPerOrder: number, phoneFallbackSeconds: number }>}
 *   `phoneFallbackSeconds` : attente du signal « ça sonne » avant de proposer l'appel par
 *   téléphone ; 0 = jamais proposé.
 */
exports.getCallSettings = async () => {
  const s = await getSettings();
  // Une durée nulle rendrait tout appel impossible : pour couper, c'est `calls_enabled`.
  const positive = key => (Number(s[key]) > 0 ? Number(s[key]) : FALLBACKS[key]);
  const orZero = key => (Number(s[key]) >= 0 ? Number(s[key]) : FALLBACKS[key]);
  return {
    enabled: s[KEYS.CALLS_ENABLED] === true && isAgoraConfigured(),
    ringSeconds: positive(KEYS.CALL_RING_SECONDS),
    maxMinutes: positive(KEYS.CALL_MAX_MINUTES),
    maxPerOrder: positive(KEYS.CALL_MAX_PER_ORDER),
    phoneFallbackSeconds: orZero(KEYS.CALL_PHONE_FALLBACK_SECONDS),
  };
};
