// ============================================================================
// Appels vocaux livreur <-> client — routes `/call`
// ============================================================================
// Deux gardes en amont :
//   firebaseAuth  lancer un appel, appel entrant, téléphones : compte = req.user.uid
//   callSecret    pendant l'appel (module natif) : req.callId, req.callSide
// Un client toléré sans jeton (`req.legacyNoAuth`) n'a pas de `req.user` : le service
// répond alors 401, jamais un appel anonyme.
// ============================================================================
const v = require('../../utils/validator/validateCall');
const { startCall, getIncomingCall } = require('../../services/call/startCall.service');
const { syncCall, acceptCall, endCall } = require('../../services/call/callLifecycle.service');
const { registerCallDevice, removeCallDevice } = require('../../services/call/callDevices.service');

const send = (res, { status, data, code, message }) => (status < 300 ? res.status(status).json({ success: true, data }) : res.status(status).json({ success: false, code, message, ...(data ? { data } : {}) }));

/** Valide le corps, appelle le service, traduit le résultat en réponse HTTP. */
const handle = (name, validate, service) => async (req, res) => {
  try {
    const payload = req.body || {};
    const errors = validate ? validate(payload) : [];
    if (errors.length > 0) return res.status(400).json({ success: false, message: errors });
    return send(res, await service(req, payload));
  } catch (error) {
    console.error(`${name}:`, error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.startCallController = handle('startCall', v.validateStartCall, (req, payload) => startCall(req.user?.uid, payload));
exports.getIncomingCallController = handle('getIncomingCall', null, req => getIncomingCall(req.user?.uid));
exports.registerCallDeviceController = handle('registerCallDevice', v.validateCallDevice, (req, payload) => registerCallDevice(req.user?.uid, payload));
exports.removeCallDeviceController = handle('removeCallDevice', v.validateDeviceOnly, (req, payload) => removeCallDevice(req.user?.uid, payload));

exports.syncCallController = handle('syncCall', v.validateCallSync, (req, payload) => syncCall(req.callId, req.callSide, payload));
exports.acceptCallController = handle('acceptCall', v.validateDeviceOnly, (req, payload) => acceptCall(req.callId, req.callSide, payload));
exports.endCallController = handle('endCall', v.validateCallEnd, (req, payload) => endCall(req.callId, req.callSide, payload));
