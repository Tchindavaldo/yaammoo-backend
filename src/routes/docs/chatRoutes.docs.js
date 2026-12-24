// Documentation Swagger de `chatRoutes.js`. Aucun code ici : commentaires lus par swagger-jsdoc.

/**
 * @swagger
 * tags:
 *   name: Chat
 *   description: Conversation du livreur et du client d'une commande (texte et notes vocales)
 */

/**
 * @swagger
 * components:
 *   schemas:
 *     ChatMessage:
 *       type: object
 *       properties:
 *         id: { type: string }
 *         orderId: { type: string, nullable: true, description: Commande depuis laquelle le message est parti }
 *         author: { type: string, enum: [driver, client] }
 *         kind: { type: string, enum: [text, voice] }
 *         text: { type: string, description: Vide pour une note vocale }
 *         audioUrl: { type: string, nullable: true }
 *         durationMs: { type: integer, nullable: true }
 *         localId: { type: string, description: Identifiant donné par l'app qui a envoyé le message }
 *         createdAt: { type: string, format: date-time }
 *     ChatRefusal:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, enum: [unauthenticated, order_not_found, not_participant, no_driver, chat_closed] }
 *         message: { type: string }
 */

/**
 * @swagger
 * /chat:
 *   get:
 *     summary: Messages non lus du compte connecté, par conversation
 *     description: Seules les conversations qui ont des messages non lus sont rendues.
 *     tags: [Chat]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Conversations avec des messages non lus
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       driverId: { type: string }
 *                       clientId: { type: string }
 *                       unread: { type: integer, example: 2 }
 *       401: { description: Connexion requise }
 */

/**
 * @swagger
 * /chat/{orderId}/messages:
 *   get:
 *     summary: Messages de la conversation du livreur et du client de cette commande
 *     description: >
 *       Une seule conversation par couple livreur / client, quelle que soit la commande.
 *       40 messages par page, du plus récent au plus ancien. Lisible par les deux personnes,
 *       même après la livraison (`canWrite` vaut alors `false`).
 *     tags: [Chat]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: string } }
 *       - in: query
 *         name: before
 *         schema: { type: string, format: date-time }
 *         description: createdAt du plus ancien message déjà affiché
 *     responses:
 *       200:
 *         description: Page de messages et état de la conversation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 data:
 *                   type: object
 *                   properties:
 *                     driverId: { type: string }
 *                     clientId: { type: string }
 *                     side: { type: string, enum: [driver, client], description: Le compte connecté }
 *                     canWrite: { type: boolean }
 *                     peer:
 *                       type: object
 *                       properties:
 *                         role: { type: string, enum: [driver, client] }
 *                         name: { type: string }
 *                         reachable: { type: boolean, description: Son app peut le prévenir }
 *                     messages:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/ChatMessage' }
 *                     hasMore: { type: boolean }
 *       400: { description: Date `before` invalide }
 *       401: { description: Connexion requise }
 *       403: { description: Ni le livreur ni le client de la commande }
 *       404: { description: Commande introuvable }
 *       409: { description: Aucun livreur attribué (`no_driver`) }
 *   post:
 *     summary: Envoyer un texte ou une note vocale
 *     description: >
 *       Rejouable : le même `localId` rend le message déjà enregistré, sans double ni seconde
 *       notification. La note vocale est d'abord déposée par `POST /image/upload`
 *       (dossier `voiceNotes`).
 *     tags: [Chat]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [localId]
 *             properties:
 *               localId: { type: string, maxLength: 64 }
 *               text: { type: string, maxLength: 2000, description: Texte, ou bien audioUrl et durationMs }
 *               audioUrl: { type: string }
 *               durationMs: { type: number, maximum: 310000 }
 *     responses:
 *       201:
 *         description: Message enregistré
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 data: { $ref: '#/components/schemas/ChatMessage' }
 *       400: { description: Payload invalide }
 *       401: { description: Connexion requise }
 *       403: { description: Ni le livreur ni le client de la commande }
 *       404: { description: Commande introuvable }
 *       409:
 *         description: Aucun livreur (`no_driver`) ou livraison terminée (`chat_closed`)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ChatRefusal' }
 */

/**
 * @swagger
 * /chat/{orderId}/read:
 *   post:
 *     summary: La conversation est ouverte à l'écran, tout est lu
 *     tags: [Chat]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Lecture enregistrée
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 data:
 *                   type: object
 *                   properties:
 *                     driverId: { type: string }
 *                     clientId: { type: string }
 *                     unread: { type: integer, example: 0 }
 *       401: { description: Connexion requise }
 *       403: { description: Ni le livreur ni le client de la commande }
 *       404: { description: Commande introuvable }
 *       409: { description: Aucun livreur attribué (`no_driver`) }
 */
