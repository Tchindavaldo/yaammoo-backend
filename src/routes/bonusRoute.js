// src/routes/bonusRoute.js
const express = require('express');
const firebaseAuth = require('../middlewares/authMiddleware');
const { getBonusController } = require('../controllers/bonus/getBonus.controller');
const { postBonusController } = require('../controllers/bonus/postBonus.controller');
const { claimBonusController } = require('../controllers/bonus/claimBonus.controller');
const { patchBonusController } = require('../controllers/bonus/patchBonus.controller');
const { rewardCredentialsBonusController } = require('../controllers/bonus/rewardCredentialsBonus.controller');
const { armBonusController, disarmBonusController } = require('../controllers/bonus/armBonus.controller');
const { verifyBonusCodeController } = require('../controllers/bonus/verifyBonusCode.controller');
const { downloadFlyerController } = require('../controllers/bonus/downloadFlyer.controller');
const upload = require('../config/multer');

const route = express.Router();

/**
 * @swagger
 * /bonus:
 *   post:
 *     summary: Crée un bonus (définition uniquement)
 *     description: >
 *       Seule la DÉFINITION est persistée. Les champs dépendant de
 *       l'utilisateur (`bonusStats`, `requestStatus`, compteurs…) sont
 *       recalculés au GET et sont rejetés ici.
 *       **Autorisation** : un bonus de boutique (`fastFoodId`) ne peut être créé
 *       que par le marchand propriétaire (ou un admin) ; un bonus plateforme
 *       (sans `fastFoodId`) est réservé aux admins.
 *     tags:
 *       - Bonus
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - type
 *               - name
 *               - criteria
 *               - claimDuration
 *               - usageLimit
 *             properties:
 *               type:
 *                 type: string
 *                 description: Chaîne libre (netflix, free_delivery, free_meal, discount…)
 *                 example: netflix
 *               name:
 *                 type: string
 *                 example: 1 mois Netflix offert
 *               description:
 *                 type: string
 *               criteria:
 *                 type: object
 *                 description: >
 *                   `period` est toujours requis. `target` est requis pour
 *                   `order_count` et `amount_spent`, et doit être null/absent
 *                   pour `status_view` (bonus sans palier de commandes).
 *                 required:
 *                   - kind
 *                   - period
 *                 properties:
 *                   kind:
 *                     type: string
 *                     enum: [order_count, amount_spent, status_view]
 *                   target:
 *                     type: number
 *                     nullable: true
 *                     example: 50000
 *                   period:
 *                     type: string
 *                     enum: [day, week, month]
 *                   schedule:
 *                     type: object
 *                     nullable: true
 *                     description: >
 *                       Campagne datée, `status_view` **uniquement** (rejeté sur les
 *                       autres kinds). Le flyer se retire le jour `downloadDate`,
 *                       se poste le jour `postDate` (défaut J+1) dans `postWindow`,
 *                       et le claim s'ouvre à `postWindow.end + claimDelayHours`.
 *                     required:
 *                       - downloadDate
 *                       - postWindow
 *                     properties:
 *                       downloadDate: { type: string, example: '2026-08-05' }
 *                       postDate:
 *                         type: string
 *                         example: '2026-08-06'
 *                         description: Optionnel, défaut `downloadDate + 1`. Jamais antérieur à `downloadDate`.
 *                       postWindow:
 *                         type: object
 *                         required: [start, end]
 *                         properties:
 *                           start: { type: string, example: '18:00' }
 *                           end: { type: string, example: '21:00' }
 *                       timezone:
 *                         type: string
 *                         example: Africa/Douala
 *                         description: Optionnel, défaut `Africa/Douala`.
 *               fastFoodId:
 *                 type: string
 *                 description: >
 *                   Optionnel. Si omis, déduit du compte appelant (sa boutique).
 *                   Pour un **admin**, l'omettre crée un bonus **plateforme**
 *                   même si son compte possède une boutique.
 *                   `fastFoodName` n'est jamais envoyé : le serveur le résout
 *                   depuis la boutique.
 *               active:
 *                 type: boolean
 *                 default: true
 *               claimDuration:
 *                 type: number
 *                 description: Validité du code après réclamation (jours)
 *                 example: 30
 *               usageLimit:
 *                 type: number
 *                 description: Nombre d'utilisations autorisées du code
 *                 example: 3
 *     responses:
 *       201:
 *         description: Bonus créé
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data: { type: object }
 *       400:
 *         description: Définition invalide
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 errors:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       field: { type: string }
 *                       message: { type: string }
 *       401:
 *         description: Token manquant ou invalide
 *       403:
 *         description: Pas propriétaire de la boutique, ou bonus plateforme sans droits admin
 *       404:
 *         description: FastFood non trouvé
 */
route.post('', firebaseAuth, postBonusController);

/**
 * @swagger
 * /bonus/all:
 *   get:
 *     summary: Liste tous les bonus, enrichis pour l'utilisateur courant
 *     description: >
 *       Retourne la définition de chaque bonus fusionnée avec les données
 *       propres à l'utilisateur authentifié : progression `bonusStats`
 *       (calculée depuis ses commandes), compteurs et état de sa demande.
 *     tags:
 *       - Bonus
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Liste des bonus enrichis
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: string, example: bns_123 }
 *                       type: { type: string, example: netflix }
 *                       name: { type: string }
 *                       description: { type: string }
 *                       criteria:
 *                         type: object
 *                         properties:
 *                           kind: { type: string, enum: [order_count, amount_spent, status_view] }
 *                           firstOrder: { type: boolean, description: 'Bonus de bienvenue : première commande livrée, une fois par client (order_count, target 1)' }
 *                           target: { type: number }
 *                           period: { type: string, enum: [day, week, month] }
 *                           schedule:
 *                             type: object
 *                             nullable: true
 *                             description: >
 *                               Campagne brute, servie **aux admins uniquement**.
 *                               Retirée pour un user non-admin, qui reçoit
 *                               `campaignSchedule` à la place.
 *                       fastFoodId: { type: string, nullable: true }
 *                       fastFoodName: { type: string, nullable: true }
 *                       active: { type: boolean }
 *                       claimDuration: { type: number, description: validité du code (jours) }
 *                       canDownload:
 *                         type: boolean
 *                         description: >
 *                           Le flyer peut-il encore être retiré (bonus actif et
 *                           `downloadDate` non passée) ? Toujours `false` sans `flyerUrl`.
 *                       canUpload:
 *                         type: boolean
 *                         description: >
 *                           Les trois conditions du claim sont-elles réunies : délai
 *                           post-publication écoulé (`postWindowEnd + claimDelayHours`),
 *                           flyer téléchargé, et téléchargement pas encore consommé par
 *                           une réclamation ? Le front active alors l'envoi de la vidéo
 *                           preuve. Indicatif : le claim revérifie tout.
 *                       campaignSchedule:
 *                         type: object
 *                         nullable: true
 *                         description: >
 *                           Calendrier résolu, servi **aux users non-admins**
 *                           (`null` pour un admin ou un bonus sans campagne).
 *                         properties:
 *                           downloadDate: { type: string, example: '2026-08-05' }
 *                           postDate: { type: string, example: '2026-08-06' }
 *                           postWindowStart: { type: string, format: date-time }
 *                           postWindowEnd: { type: string, format: date-time }
 *                       usageLimit: { type: number }
 *                       createdAt: { type: string, format: date-time }
 *                       bonusStats:
 *                         type: object
 *                         properties:
 *                           day: { type: object, properties: { count: { type: number }, amount: { type: number } } }
 *                           week: { type: object, properties: { count: { type: number }, amount: { type: number } } }
 *                           month: { type: object, properties: { count: { type: number }, amount: { type: number } } }
 *                       fastFoodBonusCount: { type: number }
 *                       totalClaimedCount: { type: number }
 *                       userClaimedCount: { type: number }
 *                       requestStatus: { type: string, enum: [none, pending, approved] }
 *                       claimedAt: { type: string, format: date-time, nullable: true }
 *                       startsAt:
 *                         type: string
 *                         format: date-time
 *                         nullable: true
 *                         description: >
 *                           Départ de la fenêtre de validité, porte `expiresAt`. Égal à
 *                           `claimedAt`, sauf pour un bonus `requiresRewardCredentials` où
 *                           il vaut la date de livraison des identifiants (null tant que la
 *                           réclamation est `pending`).
 *                       usageCount: { type: number }
 *                       redeemed: { type: boolean }
 *                       armed:
 *                         type: boolean
 *                         description: >-
 *                           Bonus armé pour la prochaine commande éligible
 *                           (POST /bonus/{id}/arm). Armer ne consomme rien.
 *                       code: { type: string, nullable: true, description: code de réclamation actif }
 *                       expiresAt: { type: string, format: date-time, nullable: true }
 *                       expired: { type: boolean }
 *                       remainingUses: { type: number, nullable: true, description: "usageLimit − usageCount ; null si pas de limite" }
 *                       rewardCredentials:
 *                         type: object
 *                         nullable: true
 *                         description: Identifiants livrés pour les bonus `requiresRewardCredentials`.
 *       401:
 *         description: Token manquant ou invalide
 */
route.get('/all', firebaseAuth, getBonusController);

/**
 * @swagger
 * /bonus/{id}/claim:
 *   post:
 *     summary: Réclamer un bonus (fidélité) pour l'utilisateur courant
 *     description: >
 *       Réclamation auto-approuvée : le backend vérifie que le palier
 *       (`criteria.target` sur `criteria.period`) est atteint via les commandes
 *       du user (ou `status_view` = toujours éligible, sans palier), puis enregistre une
 *       réclamation `approved`. Une seule réclamation active par bonus.
 *     tags:
 *       - Bonus
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Id du bonus à réclamer
 *     requestBody:
 *       required: false
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               proofVideo:
 *                 type: string
 *                 format: binary
 *                 description: >
 *                   Vidéo attestant la publication du flyer en statut WhatsApp.
 *                   **Requise** pour un bonus `criteria.kind = status_view`,
 *                   inutile pour les autres.
 *     responses:
 *       201:
 *         description: Bonus réclamé
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     bonusId: { type: string }
 *                     requestStatus: { type: string, enum: [none, pending, approved] }
 *                     claimedAt: { type: string, format: date-time, nullable: true }
 *                     userClaimedCount: { type: number }
 *       400:
 *         description: >
 *           Bonus inactif, palier non atteint, ou — pour `status_view` — flyer
 *           non téléchargé, preuve déjà envoyée pour ce téléchargement (il faut
 *           re-télécharger le flyer pour ouvrir un nouveau cycle), délai
 *           `claimDelayHours` non écoulé, ou vidéo absente.
 *       401:
 *         description: Token manquant ou invalide
 *       404:
 *         description: Bonus non trouvé
 *       409:
 *         description: Réclamation déjà active pour ce bonus
 */
// `upload.single` accepte aussi bien un claim JSON vide (aucun fichier) qu'un
// claim multipart portant la preuve vidéo.
route.post('/:id/claim', firebaseAuth, upload.single('proofVideo'), claimBonusController);

/**
 * @swagger
 * /bonus/{id}/flyer:
 *   get:
 *     summary: Télécharger le flyer d'un bonus et démarrer le délai d'attente
 *     description: >
 *       Renvoie `flyerUrl` et **horodate** le téléchargement. Avec une campagne
 *       (`criteria.schedule`), le retrait n'est ouvert que le jour `downloadDate`
 *       — mais autant de fois que voulu dans la journée — et le claim n'est
 *       accepté qu'à `postWindow.end + claimDelayHours` (le temps que le statut
 *       WhatsApp reste publié). `downloadedAt` est figé au premier téléchargement.
 *       Émet le socket `bonus.flyer_downloaded` sur la room du user.
 *     tags:
 *       - Bonus
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Flyer téléchargé
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     bonusId: { type: string }
 *                     flyerUrl: { type: string }
 *                     downloadedAt: { type: string, format: date-time }
 *                     lastDownloadedAt: { type: string, format: date-time }
 *                     downloadCount: { type: number }
 *                     claimDelayHours: { type: number }
 *                     claimableAt: { type: string, format: date-time }
 *                     postWindow:
 *                       type: object
 *                       nullable: true
 *                       description: Créneau de publication (null si pas de campagne)
 *                       properties:
 *                         date: { type: string, example: '2026-08-06' }
 *                         start: { type: string, format: date-time }
 *                         end: { type: string, format: date-time }
 *                         timezone: { type: string, example: Africa/Douala }
 *       400:
 *         description: Bonus inactif, ou date de retrait passée (`download_closed`)
 *       401:
 *         description: Token manquant ou invalide
 *       404:
 *         description: Bonus non trouvé ou sans flyer
 */
route.get('/:id/flyer', firebaseAuth, downloadFlyerController);

/**
 * @swagger
 * /bonus/{id}:
 *   patch:
 *     summary: Modifie un bonus (mise à jour partielle)
 *     description: >
 *       Seuls les champs fournis sont modifiés. **Autorisation** identique à la
 *       création : marchand propriétaire de la boutique du bonus, ou admin
 *       (obligatoire pour un bonus plateforme).
 *       `active: false` retire le bonus de l'affichage — il n'existe pas de
 *       suppression, afin de ne pas orpheliner les codes déjà distribués.
 *       Les réclamations déjà effectuées ne sont pas affectées rétroactivement.
 *       `fastFoodName` reste résolu par le serveur.
 *     tags:
 *       - Bonus
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               type: { type: string }
 *               name: { type: string }
 *               description: { type: string }
 *               criteria:
 *                 type: object
 *                 description: >
 *                   **Fusionné** avec l'existant sur trois niveaux (`criteria`,
 *                   `criteria.schedule`, `criteria.schedule.postWindow`) : envoyer
 *                   le seul champ à changer suffit, les autres sont conservés.
 *                   `"schedule": null` supprime explicitement la campagne.
 *                 properties:
 *                   kind: { type: string, enum: [order_count, amount_spent, status_view] }
 *                   firstOrder: { type: boolean, description: 'Bonus de bienvenue : première commande livrée, une fois par client (order_count, target 1)' }
 *                   target: { type: number }
 *                   period: { type: string, enum: [day, week, month] }
 *                   schedule: { type: object, nullable: true }
 *               fastFoodId: { type: string, nullable: true }
 *               active: { type: boolean }
 *               requiresRewardCredentials: { type: boolean }
 *               requiresProfile: { type: boolean }
 *               flyerUrl: { type: string }
 *               claimDelayHours: { type: number }
 *               claimDuration: { type: number }
 *               usageLimit: { type: number }
 *             example:
 *               criteria:
 *                 schedule:
 *                   postDate: '2026-08-09'
 *     responses:
 *       200:
 *         description: Bonus mis à jour
 *       400:
 *         description: Modification invalide ou aucun champ fourni
 *       401:
 *         description: Token manquant ou invalide
 *       403:
 *         description: Pas propriétaire, ou bonus plateforme sans droits admin
 *       404:
 *         description: Bonus, FastFood ou utilisateur non trouvé
 *       409:
 *         description: >
 *           `criteria` a été modifié par quelqu'un d'autre depuis la lecture
 *           (verrou optimiste) — recharger le bonus puis réessayer.
 */
route.patch('/:id', firebaseAuth, patchBonusController);

/**
 * @swagger
 * /bonus/request/{id}/reward-credentials:
 *   post:
 *     summary: Livre une réclamation en attente (identifiants Netflix, clé…)
 *     description: >
 *       Réservé aux bonus marqués `requiresRewardCredentials`, dont le claim reste
 *       `pending` au lieu d'être auto-approuvé. Fournir les identifiants passe
 *       la réclamation en `approved` et délivre le code au user.
 *       **Autorisation** : admin pour un bonus plateforme, marchand
 *       propriétaire pour un bonus de boutique.
 *       Le user est notifié par socket (`bonus.reward_credentials`, room `<userId>`) et
 *       par push. Les identifiants sont ensuite exposés dans `GET /bonus/all`.
 *       Le solde a déjà été décrémenté au claim : la livraison n'y touche pas.
 *       **Correction** : si la réclamation est déjà `approved`, l'appel remplace
 *       les identifiants au lieu de livrer (code, `claimedAt`, `usageCount` et
 *       `redeemed` conservés ; socket réémis).
 *     tags:
 *       - Bonus
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: id du bonus_request (pas du bonus)
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [rewardCredentials]
 *             properties:
 *               rewardCredentials:
 *                 type: object
 *                 description: >
 *                   Identifiants livrés, forme libre selon le type de bonus.
 *                   Si le bonus est marqué **`requiresProfile`** : `profile` est
 *                   OBLIGATOIRE et doit porter le nom du profil attribué au user
 *                   ainsi que son code d'accès — les identifiants de compte seuls
 *                   ne suffisent pas à entrer sur le profil. Sinon → 400.
 *                 properties:
 *                   profile:
 *                     type: object
 *                     description: Profil nominatif attribué au user (bonus `requiresProfile` uniquement).
 *                     required: [name, code]
 *                     properties:
 *                       name:
 *                         type: string
 *                         description: Nom du profil sur le compte.
 *                         example: "Profil 3"
 *                       code:
 *                         type: string
 *                         description: Code d'accès propre à ce profil.
 *                         example: "4821"
 *                 example:
 *                   login: user@netflix.com
 *                   password: "s3cr3t"
 *                   profile:
 *                     name: "Profil 3"
 *                     code: "4821"
 *     responses:
 *       200:
 *         description: Bonus livré (code + identifiants renvoyés)
 *       400:
 *         description: >
 *           rewardCredentials manquant ou invalide, ou `profile {name, code}`
 *           absent sur un bonus `requiresProfile`.
 *       401:
 *         description: Token manquant ou invalide
 *       403:
 *         description: Pas propriétaire, ou bonus plateforme sans droits admin
 *       404:
 *         description: Réclamation, bonus ou utilisateur non trouvé
 *       409:
 *         description: Aucune réclamation à livrer ou à corriger
 */
route.post('/request/:id/reward-credentials', firebaseAuth, rewardCredentialsBonusController);

/**
 * @swagger
 * /bonus/verify:
 *   post:
 *     summary: Vérifie un code bonus (lecture seule)
 *     description: >-
 *       Contrôle la validité d'un code **sans rien consommer ni écrire**. Sert à
 *       l'écran de commande : le front affiche la livraison comme offerte avant
 *       même que la commande soit passée, sans risquer de brûler une utilisation
 *       si le user quitte l'écran.
 *
 *       **La propriété du code n'est pas vérifiée** : un code peut circuler entre
 *       utilisateurs, le code lui-même fait foi.
 *
 *       ⚠️ Ne fait jamais autorité : `POST /order` rejoue tous les contrôles.
 *     tags:
 *       - Bonus
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code:
 *                 type: string
 *                 example: YAM-7K3F9QW2
 *               fastFoodId:
 *                 type: string
 *                 description: >-
 *                   Boutique visée. Fourni, la correspondance est testée (un bonus
 *                   de boutique ne vaut que chez elle ; un bonus plateforme partout).
 *                   Omis, ce contrôle est ignoré.
 *     responses:
 *       200:
 *         description: >-
 *           Vérification effectuée. `data.valid` porte le verdict — un code
 *           invalide répond 200, pas une erreur HTTP.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     valid: { type: boolean }
 *                     reason:
 *                       type: string
 *                       description: Motif si invalide
 *                       enum: [code_not_found, not_claimed, expired, exhausted, wrong_fastfood, bonus_inactive, bonus_not_free_delivery]
 *                     bonusId: { type: string }
 *                     bonusName: { type: string }
 *                     type: { type: string }
 *                     fastFoodId: { type: string, nullable: true }
 *                     expiresAt: { type: string, format: date-time, nullable: true }
 *                     remainingUses: { type: number, nullable: true }
 *                     deliveryOffer:
 *                       $ref: '#/components/schemas/DeliveryOffer'
 *       400:
 *         description: Code manquant
 */
route.post('/verify', firebaseAuth, verifyBonusCodeController);

/**
 * @swagger
 * /bonus/{id}/arm:
 *   post:
 *     summary: Arme un bonus livraison offerte pour la prochaine commande
 *     description: >-
 *       Déclare que ce bonus doit s'appliquer à la prochaine commande éligible.
 *       **Aucune utilisation n'est consommée** : la consommation n'a lieu qu'à la
 *       création effective d'une commande.
 *
 *       L'état est **persisté** : il survit à la fermeture de l'app, et
 *       `GET /fastfood/all` renvoie ensuite `deliveryOffer` sur les boutiques
 *       concernées. (L'armement depuis l'écran de commande, lui, reste local au
 *       front et ne passe pas par cette route.)
 *
 *       Réservé aux bonus de type `free_delivery` déjà réclamés, non expirés et
 *       non épuisés. Armer un bonus en désarme automatiquement tout autre qui le
 *       recouvre (même boutique, ou l'un des deux plateforme).
 *
 *       Émet le socket `bonus.armed` sur la room `<userId>` (même payload que
 *       `data`), via reliableEmit, pour synchroniser les autres appareils du user.
 *     tags:
 *       - Bonus
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *         description: Id du bonus à armer
 *     responses:
 *       200:
 *         description: Bonus armé
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     bonusId: { type: string }
 *                     armed: { type: boolean }
 *                     disarmedBonusIds:
 *                       type: array
 *                       items: { type: string }
 *                       description: Bonus désarmés car recouvrants
 *                     deliveryOffer:
 *                       $ref: '#/components/schemas/DeliveryOffer'
 *       400:
 *         description: Bonus inactif, non `free_delivery`, expiré ou épuisé
 *       401:
 *         description: Token manquant ou invalide
 *       404:
 *         description: Bonus non trouvé ou non réclamé
 *   delete:
 *     summary: Désarme un bonus
 *     description: >-
 *       Toujours autorisé, même sur un bonus expiré ou épuisé — sinon un bonus
 *       armé devenu inutilisable resterait armé indéfiniment.
 *
 *       Émet le socket `bonus.disarmed` sur la room `<userId>` avec `armed: false`
 *       et `deliveryOffer: null`, pour synchroniser les autres appareils du user.
 *     tags:
 *       - Bonus
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Bonus désarmé
 *       401:
 *         description: Token manquant ou invalide
 *       404:
 *         description: Bonus non trouvé ou non réclamé
 */
route.post('/:id/arm', firebaseAuth, armBonusController);
route.delete('/:id/arm', firebaseAuth, disarmBonusController);

module.exports = route;
