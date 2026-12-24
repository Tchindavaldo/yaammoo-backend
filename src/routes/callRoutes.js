// Appels vocaux livreur <-> client (architecture/calls.md). Swagger : docs/callRoutes.docs.js.
const express = require('express');
const firebaseAuth = require('../middlewares/authMiddleware');
const callSecret = require('../middlewares/callSecretMiddleware');
const { startCallController, getIncomingCallController, registerCallDeviceController, removeCallDeviceController, syncCallController, acceptCallController, endCallController } = require('../controllers/call/call.controller');

const router = express.Router();

// L'app connectée (jeton Firebase)
router.post('/', firebaseAuth, startCallController);
router.get('/incoming', firebaseAuth, getIncomingCallController);
router.post('/device', firebaseAuth, registerCallDeviceController);
router.post('/device/remove', firebaseAuth, removeCallDeviceController);

// Le module natif pendant l'appel (clé d'appel `x-call-secret`)
router.post('/:callId/sync', callSecret, syncCallController);
router.post('/:callId/accept', callSecret, acceptCallController);
router.post('/:callId/end', callSecret, endCallController);

module.exports = router;
