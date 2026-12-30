// Réception des événements de Qezaly. Montée AVANT express.json dans app.js : la signature
// X-Partner-Signature se vérifie sur le corps brut.
const express = require('express');
const { receiveQezalyEvent } = require('../controllers/netflix/webhook.controller');

const router = express.Router();

/**
 * @swagger
 * /qezaly/webhook:
 *   post:
 *     summary: Événement de Qezaly sur un compte Netflix de bonus (état, code de connexion, rappel)
 *     description: |
 *       Appelé uniquement par Qezaly (pas par l'app). Signé :
 *       X-Partner-Signature = "sha256=" + HMAC-SHA256(QEZALY_PARTNER_SECRET, "<X-Partner-Timestamp>.POST./qezaly/webhook.<corps>").
 *       Un horodatage de plus de 5 minutes est refusé. Champs : interface/qezalyWebhookFields.js.
 *     tags:
 *       - Bonus
 *     parameters:
 *       - in: header
 *         name: X-Partner-Timestamp
 *         required: true
 *         schema: { type: string }
 *       - in: header
 *         name: X-Partner-Signature
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [event, account_id]
 *             properties:
 *               event: { type: string, enum: [account.changed, account.code, account.reminder] }
 *               account_id: { type: string }
 *               kind: { type: string, enum: [code, link] }
 *               code: { type: string }
 *               link: { type: string }
 *               stage: { type: integer, enum: [1, 2, 3] }
 *               paid_until: { type: string, format: date-time }
 *     responses:
 *       200: { description: "Reçu ({ success, handled })" }
 *       400: { description: JSON ou événement invalide }
 *       401: { description: Signature absente, invalide ou expirée }
 *       500: { description: "Erreur pendant le traitement : Qezaly renvoie l'événement" }
 */
router.post('/', express.raw({ type: 'application/json', limit: '100kb' }), receiveQezalyEvent);

module.exports = router;
