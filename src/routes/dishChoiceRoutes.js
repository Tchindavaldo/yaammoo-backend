// Commande non disponible : le client choisit un autre plat. Doc : architecture/dish-choice.md.
const express = require('express');
const firebaseAuth = require('../middlewares/authMiddleware');
const { getDishChoice, chooseDish, cancelDishChoice, getDishAsk, confirmDishAsk } = require('../controllers/order/dishChoice.controller');

const router = express.Router();

/**
 * @swagger
 * tags:
 *   - name: DishChoice
 *     description: Commande non disponible, plats proposés au client
 * /dish-choice/{choiceId}:
 *   get:
 *     summary: Proposition du client connecté (3 plats au plus)
 *     tags: [DishChoice]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: choiceId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "{ success, choice }" }
 *       404: { description: Proposition introuvable }
 * /dish-choice/{choiceId}/choose:
 *   post:
 *     summary: Prend un plat ; la différence est remboursée, la commande part au restaurant
 *     tags: [DishChoice]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: choiceId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [key]
 *             properties:
 *               key: { type: string, description: "options[].key" }
 *               drinks:
 *                 type: array
 *                 description: Boissons prises à la place de celles qui manquent (absent = sans boisson, remboursé)
 *                 items: { type: object, properties: { name: { type: string }, quantity: { type: integer } } }
 *     responses:
 *       200: { description: "{ success, message, refund, order, choice }" }
 *       409: { description: "Plat plus disponible ou proposition terminée ; `choice` à jour" }
 * /dish-choice/{choiceId}/cancel:
 *   post:
 *     summary: Annule la commande ; remboursement complet, livraison comprise
 *     tags: [DishChoice]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: choiceId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "{ success, message, choice }" }
 * /dish-choice/ask/{askId}:
 *   get:
 *     summary: État d'une demande de disponibilité (propriétaire de la boutique)
 *     tags: [DishChoice]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: askId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "{ success, state }" }
 * /dish-choice/ask/{askId}/confirm:
 *   post:
 *     summary: Le restaurant confirme que le plat est disponible
 *     tags: [DishChoice]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: askId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: "{ success, state, message }" }
 *       409: { description: Demande terminée }
 */
router.get('/ask/:askId', firebaseAuth, getDishAsk);
router.post('/ask/:askId/confirm', firebaseAuth, confirmDishAsk);
router.get('/:choiceId', firebaseAuth, getDishChoice);
router.post('/:choiceId/choose', firebaseAuth, chooseDish);
router.post('/:choiceId/cancel', firebaseAuth, cancelDishChoice);

module.exports = router;
