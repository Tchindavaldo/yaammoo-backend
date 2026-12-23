// Documentation Swagger de `callRoutes.js`. Aucun code ici : commentaires lus par swagger-jsdoc.

/**
 * @swagger
 * tags:
 *   - name: Calls
 *     description: Appels vocaux livreur <-> client dans l'app, pendant la livraison
 * components:
 *   schemas:
 *     CallCredentials:
 *       type: object
 *       description: Ce qu'un téléphone reçoit pour un appel (réponse, push, appel entrant). Que des chaînes.
 *       properties:
 *         type: { type: string, example: call }
 *         callId: { type: string, format: uuid }
 *         userId: { type: string, description: Compte destinataire }
 *         orderId: { type: string }
 *         orderLabel: { type: string, example: DLA-MA2-0012 }
 *         side: { type: string, enum: [caller, callee] }
 *         peerName: { type: string, description: "Nom de l'autre personne, vide si inconnu" }
 *         peerRole: { type: string, enum: [driver, client] }
 *         provider: { type: string, example: agora }
 *         appId: { type: string }
 *         channel: { type: string }
 *         token: { type: string, description: "Jeton Agora, valable pour ce canal seulement" }
 *         uid: { type: string, example: "1" }
 *         secret: { type: string, description: Valeur à renvoyer dans x-call-secret }
 *         ringSeconds: { type: string, example: "30" }
 *         maxSeconds: { type: string, example: "900" }
 *         exclusive: { type: string, enum: ["0", "1"], description: "1 : un seul téléphone sonne chez l'appelé" }
 *         peerPhone: { type: string, example: "+237690000000", description: "Appelant seulement : numéro de l'autre, vide si inconnu" }
 *         phoneFallbackSeconds: { type: string, example: "15", description: "Appelant seulement : sans signal après ce délai, proposer l'appel par téléphone (0 = jamais)" }
 *     CallState:
 *       type: object
 *       properties:
 *         callId: { type: string, format: uuid }
 *         orderId: { type: string }
 *         status: { type: string, enum: [ringing, accepted, ended] }
 *         endReason:
 *           type: string
 *           nullable: true
 *           enum: [hangup, declined, busy, cancelled, no_answer, unreachable, lost, max_duration, replaced, failed]
 *         remoteRinging: { type: boolean, description: Le téléphone de l'appelé sonne vraiment }
 *         answeredDeviceId: { type: string, nullable: true }
 *         acceptedAt: { type: string, format: date-time, nullable: true }
 *         endedAt: { type: string, format: date-time, nullable: true }
 *         durationSeconds: { type: integer, nullable: true }
 */

/**
 * @swagger
 * /call:
 *   post:
 *     summary: Appeler l'autre personne de la livraison
 *     description: >
 *       Réservé au livreur attribué et au client de la commande, au statut `delivering`.
 *       La sonnerie part aussitôt (push VoIP sur iPhone, message FCM sur Android).
 *     tags: [Calls]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderId, deviceId]
 *             properties:
 *               orderId: { type: string }
 *               deviceId: { type: string }
 *     responses:
 *       201:
 *         description: Appel créé, le téléphone peut rejoindre la conversation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/CallCredentials' }
 *       401: { description: "`unauthenticated`" }
 *       403: { description: "`not_participant` : ni le livreur ni le client de cette commande" }
 *       404: { description: "`order_not_found`" }
 *       409: { description: "`not_delivering`, `callee_unreachable` (avec `data` : `peerPhone`, `peerName`, `peerRole`, pour l'appel par téléphone), `incoming_call`, `caller_busy` ou `callee_busy`" }
 *       429: { description: "`too_many_calls` (settings_app.call_max_per_order)" }
 *       503: { description: "`calls_disabled` : appels coupés ou Agora non configuré" }
 */

/**
 * @swagger
 * /call/incoming:
 *   get:
 *     summary: Appel qui sonne en ce moment pour le compte connecté
 *     tags: [Calls]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Identifiants de l'appel, ou `data` null si rien ne sonne
 */

/**
 * @swagger
 * /call/device:
 *   post:
 *     summary: Déclarer ce téléphone comme capable de sonner
 *     tags: [Calls]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceId, platform, token]
 *             properties:
 *               deviceId: { type: string }
 *               platform: { type: string, enum: [ios, android] }
 *               token: { type: string, description: Jeton VoIP (iPhone) ou FCM (Android) }
 *               appVersion: { type: string, example: 1.3.0 }
 *     responses:
 *       200:
 *         description: "`data.enabled` : l'app montre ou cache le bouton d'appel"
 */

/**
 * @swagger
 * /call/device/remove:
 *   post:
 *     summary: Retirer ce téléphone (déconnexion)
 *     tags: [Calls]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceId]
 *             properties:
 *               deviceId: { type: string }
 *     responses:
 *       200: { description: Téléphone retiré }
 */

/**
 * @swagger
 * /call/{callId}/sync:
 *   post:
 *     summary: Signe de vie du téléphone pendant l'appel, avec l'état réel en réponse
 *     tags: [Calls]
 *     security:
 *       - callSecret: []
 *     parameters:
 *       - { in: path, name: callId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceId, phase]
 *             properties:
 *               deviceId: { type: string }
 *               phase: { type: string, enum: [ringing, connecting, connected] }
 *     responses:
 *       200:
 *         description: État de l'appel
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/CallState' }
 *       401: { description: "`invalid_secret`" }
 *       404: { description: "`call_not_found`" }
 */

/**
 * @swagger
 * /call/{callId}/accept:
 *   post:
 *     summary: Décrocher (appelé seulement)
 *     tags: [Calls]
 *     security:
 *       - callSecret: []
 *     parameters:
 *       - { in: path, name: callId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceId]
 *             properties:
 *               deviceId: { type: string }
 *     responses:
 *       200: { description: Décroché sur ce téléphone }
 *       403: { description: "`not_callee`" }
 *       409: { description: "`call_ended` ou `answered_elsewhere`, avec l'état de l'appel dans `data`" }
 */

/**
 * @swagger
 * /call/{callId}/end:
 *   post:
 *     summary: Refuser, annuler ou raccrocher
 *     description: La raison enregistrée dépend de l'état réel (avant la réponse, « raccroché » devient refusé ou annulé).
 *     tags: [Calls]
 *     security:
 *       - callSecret: []
 *     parameters:
 *       - { in: path, name: callId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deviceId, reason]
 *             properties:
 *               deviceId: { type: string }
 *               reason: { type: string, enum: [hangup, cancelled, no_answer, declined, busy, lost, max_duration, failed] }
 *     responses:
 *       200: { description: État de l'appel }
 */
