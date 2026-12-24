// ============================================================================
// Appels vocaux livreur <-> client — routes `/call`
// ============================================================================
// Deux gardes en amont :
//   firebaseAuth  lancer un appel, appel entrant, téléphones : compte = req.user.uid
//   callSecret    pendant l'appel (module natif) : req.callId, req.callSide
// Un client toléré sans jeton (`req.legacyNoAuth`) n'a pas de `req.user` : le service
// répond alors 401, jamais un appel anonyme.
// ============================================================================
const { handleRequest } = require('../handleRequest');
const v = require('../../utils/validator/validateCall');
const { startCall } = require('../../services/call/startCall.service');
const { getIncomingCall } = require('../../services/call/incomingCall.service');
const { syncCall, acceptCall, endCall } = require('../../services/call/callLifecycle.service');
const { registerCallDevice, removeCallDevice } = require('../../services/call/callDevices.service');

exports.startCallController = handleRequest('startCall', v.validateStartCall, (req, payload) => startCall(req.user?.uid, payload));
exports.getIncomingCallController = handleRequest('getIncomingCall', null, req => getIncomingCall(req.user?.uid));
exports.registerCallDeviceController = handleRequest('registerCallDevice', v.validateCallDevice, (req, payload) => registerCallDevice(req.user?.uid, payload));
exports.removeCallDeviceController = handleRequest('removeCallDevice', v.validateDeviceOnly, (req, payload) => removeCallDevice(req.user?.uid, payload));

exports.syncCallController = handleRequest('syncCall', v.validateCallSync, (req, payload) => syncCall(req.callId, req.callSide, payload));
exports.acceptCallController = handleRequest('acceptCall', v.validateDeviceOnly, (req, payload) => acceptCall(req.callId, req.callSide, payload));
exports.endCallController = handleRequest('endCall', v.validateCallEnd, (req, payload) => endCall(req.callId, req.callSide, payload));
