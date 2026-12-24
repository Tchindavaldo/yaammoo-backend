// ============================================================================
// callSecret — garde des routes appelées par le module NATIF pendant un appel
// ============================================================================
// Une push peut réveiller le téléphone écran verrouillé, sans JS donc sans jeton
// Firebase. La preuve d'identité est alors la clé d'appel reçue avec l'appel
// (`x-call-secret`), valable pour CET appel et CE côté seulement.
// ============================================================================
const { sideOfSecret } = require('../services/call/callCredentials');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Pose `req.callId` et `req.callSide` (`caller` | `callee`). */
module.exports = function callSecret(req, res, next) {
  // iOS écrit les UUID en majuscules.
  const callId = String(req.params.callId || '').toLowerCase();
  const side = UUID.test(callId) ? sideOfSecret(callId, req.get('x-call-secret')) : null;
  if (!side) return res.status(401).json({ success: false, code: 'invalid_secret', message: 'Appel non autorisé.' });
  req.callId = callId;
  req.callSide = side;
  return next();
};
