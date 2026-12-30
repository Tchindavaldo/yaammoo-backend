# Architecture — BACKEND (Yaammoo API)

Documentation d'architecture du backend Node.js / Express / Supabase / Socket.io.
(Firebase conservé pour auth, push, storage uniquement.)

> **Convention** : mettre à jour le fichier concerné dès qu'un service/route/controller est modifié.
> Pour la doc frontend, voir [`yaammoo/architecture/README.md`](../../yaammoo/architecture/README.md).

---

## Index des features

### Métier (Features)

| Fichier                                                  | Feature                                                                                                                                                     | Status |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| [users.md](./users.md)                                   | Utilisateurs — registration, auth, profile, **isMarchand recalculé**                                                                                        | ✅     |
| [auth-phone.md](./auth-phone.md)                         | **Auth par numéro (Bird)** — OTP WhatsApp/SMS (Bird, ou numéro WhatsApp de Yaammoo avec Bird en secours), cooldown facturé, custom token Firebase, suivi des coûts                                                     | ✅     |
| [merchants.md](./merchants.md)                           | Marchands — creation boutique, config heures livraison, **suppression admin (soft delete + purge 30j)**                                                     | ✅     |
| [menus-detailed.md](./menus-detailed.md)                 | Menus — catalogue produits, stock, extras, boissons                                                                                                         | ✅     |
| [orders.md](./orders.md)                                 | Commandes — routes `/order`, rank queue, stock, transitions statut, **délégation livreur**, livraison sans scan                                                                  | ✅     |
| [staff.md](./staff.md)                                   | **Employés** — création par numéro, rôle créé avec l'employé, permissions par boutique, gardes `staffGuard` / `requireFastfoodPermission` | ✅     |
| [drivers.md](./drivers.md)                               | Livreurs — candidatures `/driver`, `user.driverId` vs `order.driverId`, listes                                                                              | ✅     |
| [calls.md](./calls.md)                                   | **Appels vocaux livreur <-> client** (Agora, app à app, pendant la course) — routes `/call`, clé d'appel `x-call-secret`, push VoIP / FCM, états, historique `calls`, réglages `settings_app` | ✅     |
| [chat-livreur-client.md](./chat-livreur-client.md)       | **Chat livreur <-> client** (texte et notes vocales) — routes `/chat`, une conversation par couple, envoi rejouable (`localId`), socket `chatMessage`, tables `chats` / `chat_messages` | ✅     |
| [deliveries.md](./deliveries.md)                         | ⚠️ Conception jamais implémentée (routes `/delivery` absentes) — le suivi réel est dans geolocation.md                                                      | ❌     |
| [analytics.md](./analytics.md)                           | **Statistiques d'usage (admin)** — présence socket (`analytics_connections`), `POST /analytics/events` (sessions, scroll du home, boutiques vues, entonnoir, recherches, bannières), `GET /analytics/*` | ✅     |
| [geolocation.md](./geolocation.md)                       | **Géolocalisation** — `distanceKm` des boutiques (`/fastfood/all`), position boutique, **suivi livreur** (`POST /driver/location`, `GET /driver/tracking/:orderId`, socket `driverLocationUpdated`, `driver_positions`) | ✅     |
| [pricing.md](./pricing.md)                               | **Tarification (hub)** — composition du prix affiché, **marge par palier**, **la course n'est jamais dans le prix du plat**, `settings` modifiables à chaud | ✅     |
| [pricing-delivery-modes.md](./pricing-delivery-modes.md) | Qui livre (`deliveryBy`), **arrondi au pas dans les deux régimes**, grilles, cascade                                                                        | ✅     |
| [pricing-fees.md](./pricing-fees.md)                     | Les deux frais : frais de **paiement par agrégateur** (DigiKUNTZ 5 % tout compris / pawaPay dépôt + commission MW + réserve, `paymentFees.js`) vs frais de **retrait kiosque** MTN/Orange | ✅     |
| [pricing-settlement.md](./pricing-settlement.md)         | Vérité comptable — `order_settlements` (l'argent) + `order_deliveries` (la course), à emporter, déclenchement                                               | ✅     |
| [money-rules.md](./money-rules.md)                       | **ARGENT — règles obligatoires (R22)** : les deux niveaux, tous les frais, sources de vérité. Injecté par hook                                       | ✅     |
| [app-errors.md](./app-errors.md)                         | **Journal des erreurs** — table `app_errors` (règlement, crédit, pré-check paiement)                                                                        | ✅     |
| [pricing-roles.md](./pricing-roles.md)                   | Quel prix pour quel rôle — client / livreur / marchand, sockets menu, `rawPrice`                                                                            | ✅     |
| [pricing-margin-risk.md](./pricing-margin-risk.md)       | **Risque de marge** (régime fastfood) — pourquoi le plafond vaut 1400, balayage exhaustif, pertes acceptées, table pour relever le plafond                  | ✅     |
| [pricing-platform-delivery.md](./pricing-platform-delivery.md) | **Régime plateforme** — le fondu, asymétrie fondu/course, bandes de marge, **pourquoi une gratuité n'y coûte rien**, zones express habillées          | ✅     |
| [pricing-free-delivery-cost.md](./pricing-free-delivery-cost.md) | **Coût d'une livraison OFFERTE** — cas dépliés étape par étape, **quand on perd et quand on gagne**, seuils, minimum de plats, où c'est tracé       | ✅     |
| [ratings.md](./ratings.md)                               | Notes & Avis — table polymorphe `ratings`, note plat/livreur, moyennes pré-calculées                                                                        | ✅     |
| [order-cancel.md](./order-cancel.md)                     | **Annulation payée** (remboursement payout, `merchant_debit`, `order_refunds`) + **groupage** des départs déjà payés | ✅     |
| [payment.md](./payment.md)                               | Paiements — MobileWallet, `/transaction` → `/pay`, **agrégateur actif** (`settings_deployment.payment_aggregator`), `ussd_code`, verdict double canal (webhook HTTP + socket), idempotence | ✅     |
| [payment-amount-check.md](./payment-amount-check.md)     | **Contrôle du montant** — recalcul serveur du `total`, livraison offerte (bonus) vs déduction panier groupé                                                 | ✅     |
| [transactions.md](./transactions.md)                     | Transactions — historique paiements, portefeuille marchand, remboursements                                                                                  | ✅     |
| [wallet.md](./wallet.md)                                 | Portefeuille marchand/livreur — **deux soldes MTN / Orange**, pawaPay seul affiché, devis + prédiction d'opérateur, retraits interréseau `/wallet`, **transfert admin de marge plateforme**, **versement automatique d'une commande livrée** (boutique WhatsApp) | ✅     |
| [legal.md](./legal.md)                                   | Conditions d'utilisation et confidentialité en base (versions), acceptation `/legal` | ✅     |
| [cities.md](./cities.md)                                 | Villes de livraison (communes du Cameroun) `GET /cities`, renommage répercuté aux boutiques, retrait = inactive | ✅     |
| [bonus.md](./bonus.md)                                   | **Bonus (hub)** — fidélité par paliers, modèle de données, routes, `criteria` / `status_view`, une réclamation = une ligne (`is_current`)                   | ✅     |
| [bonus-lifecycle.md](./bonus-lifecycle.md)               | Réclamation, livraison manuelle des accès, `rewardCredentials`, décrément du solde, code & consommation                                                     | ✅     |
| [bonus-netflix.md](./bonus-netflix.md)                   | **Comptes Netflix des bonus** — ouverts et payés par Qezaly, livrés automatiquement, codes et rappels en push, remise à zéro entre deux clients, `POST /qezaly/webhook` | ✅     |
| [bonus-delivery-offer.md](./bonus-delivery-offer.md)     | Livraison offerte — armement, consommation à `POST /order`, `deliveryOffer`                                                                                 | ✅     |
| [bonus-definition.md](./bonus-definition.md)             | Validation de la définition, autorisation, résolution de la cible, performance                                                                              | ✅     |
| [notifications.md](./notifications.md)                   | Notifications — FCM/APNs/Expo dispatcher, image, routes `/notification`, stockage Supabase                                                                  | ✅     |
| [notifications-broadcast.md](./notifications-broadcast.md) | **Notifications boutique** — plans (`settings_notification`), quota atomique, audiences clients / ville / tous, diffusion asynchrone                     | ✅     |
| [user-location.md](./user-location.md)                   | **Localisation des users** — `POST /user/location`, tout dans `user_locations` (rien sur `users`), capture app fermée                                          | ✅     |
| [whatsapp.md](./whatsapp.md)                             | **WhatsApp marchands** — module de rauval-backend, réception signée `POST /whatsapp/webhook`, client d'envoi, flux marchands (boutique WhatsApp : commande, Accepter/Refuser, suivi, versement à la livraison), `PATCH /fastfood/:id/whatsapp-orders`, `PUT /fastfood/:id/payout-number` | ✅     |
| [whatsapp-ai.md](./whatsapp-ai.md)                       | **Agents IA WhatsApp** (OpenRouter) — texte libre du marchand et de ses **livreurs**, historique `wa_conversation_messages`, outils, propositions confirmées (`wa_ai_pending_actions`), courses confiées au livreur (fiche, départ, versement sur son OM / MoMo), réglages `settings_app.ai_*`, **menu du jour** (prix boutique, disponibilité, création de plats, photos lues), **push boutique**, **agent admin** (alertes, super-actions confirmées), **notes vocales transcrites** (Confirmer / Corriger) | ✅     |
| [whatsapp-outreach.md](./whatsapp-outreach.md)           | **Démarchage des restaurants** (migration 115) — agent à part piloté par le super agent admin : premier message confirmé, réponses proposées à l'administrateur et jamais envoyées sans sa validation (migration 117), accords datés (application, menu, logo), STOP, compte rendu de chaque message, numéro d'envoi réglable | ✅     |
| [relay-shops.md](./relay-shops.md)                       | **Boutiques relais** (troisième option, migration 108) — boutique sous alias, `POST`/`GET /fastfood/admin/relay`, table privée `relay_shops`, code de connexion envoyé à l'administrateur (`relay_login_code_phone`), heure limite des créneaux contrôlée au paiement, `relay_default_lead_minutes` | ✅     |
| [support.md](./support.md)                               | Chat support client (fils, messages, socket `support.message`, agent IA)                                                                                            | ✅     |
| [socket-events.md](./socket-events.md)                   | Événements Socket.io — émetteurs, destinataires, rooms, **compte prouvé** (`prove_user`, exigé pour le chat et les appels)                                  | ✅     |
| [auth.md](./auth.md)                                     | Authentification — middleware Bearer, routes `/auth`, Firebase tokens                                                                                       | ✅     |
| [banners.md](./banners.md)                                 | **Banners** — carrousel pub du home, table `banners`, CRUD admin, `/banner`, injection dans `/fastfood/all`, réordonnancement auto                       | ✅     |
| [images.md](./images.md)                                   | **Images** — upload, corbeille `image_trash` (effacement après 60 j, `image_trash_retention_days`), restauration admin `/image/admin/trash`                | ✅     |
| [fastfood-pagination.md](./fastfood-pagination.md)         | **`GET /fastfood/all` paginé** — curseur `(created_at, id)`, recherche `?q=`, jointure anti-boutique-vide, rétrocompatibilité, réglages d'affichage `clientSettings` (`settings_client`), **mode volume des builds de test** (tableau `test_app_version`)                            | ✅     |

### Infrastructure (Patterns & Configuration)

| Fichier                                                      | Sujet                                                               | Status |
| ------------------------------------------------------------ | ------------------------------------------------------------------- | ------ |
| [structure.md](./structure.md)                               | Arborescence `src/` (app, server, routes, controllers, services)    | ✅     |
| [validation-errors.md](./validation-errors.md)               | Validation données, error handling, HTTP codes, logging             | ✅     |
| [config-secrets.md](./config-secrets.md)                     | Variables d'env, secrets, DB provider router, configuration par env | ✅     |
| [webhooks-integration.md](./webhooks-integration.md)         | Webhooks entrants, signature verification, intégrations externes    | ✅     |
| [performance-optimization.md](./performance-optimization.md) | N+1 prevention, caching, indexes, pagination, monitoring            | ✅     |

---

## Stack

- **Runtime** : Node.js + Express
- **DB** : **Supabase** (PostgreSQL) — couche données pures. Firestore retiré.
- **Auth** : Firebase Auth (`admin.auth()`) — conservé
- **Push** : Dispatcher hybride — `firebase-admin.messaging()` (FCM) + Expo Push API
- **Realtime** : Socket.io (rooms par `userId` et `fastFoodId`)
- **Storage** : Firebase Storage (bucket) + Supabase (images via Multer)
- **Doc API** : Swagger (`/api-docs`)
- **Deploy** : Docker + Fly.io — GitHub Action manuelle `.github/workflows/fly-deploy.yml` (choix `always-on` / `auto-stop`, secret `FLY_API_TOKEN`)
- **Deploy TEST** : app Fly `yaammoo-backend-dev` (`fly.dev.toml`, base de test, auto-stop), GitHub Action `.github/workflows/fly-deploy-dev.yml` lancée depuis `dev` uniquement (secret `FLY_API_TOKEN_DEV`)

## Structure racine

```
BACKEND/
├── Dockerfile, fly.toml, fly.dev.toml  # Deploy (prod, test)
├── CLAUDE.md                           # Consignes projet (obligatoire lire avant)
├── architecture/                       # Ce dossier — documentation features
├── src/
│   ├── app.js                          # Express app + montage routes
│   ├── server.js                       # HTTP server + Socket.io
│   ├── socket.js                       # getIO() singleton
│   ├── config/                         # firebase, supabase, multer, swagger, db provider
│   ├── middlewares/                    # authMiddleware (Bearer), optionalAuthMiddleware
│   ├── routes/                         # Déclaration routes Express
│   ├── controllers/                    # Entrées HTTP (validation → service)
│   ├── services/                       # Logique métier orchestratrice
│   ├── repositories/                   # Accès DB (Supabase, abstrait par mappers)
│   │   ├── supabase/                   # Impl. Supabase (seule impl.) — dont settings,
│   │   │                               #   orderSettlements, orderDeliveries
│   │   ├── index.js                    # Point d'entrée stable repos.*
│   │   ├── mappers.js                  # Conversions camelCase ↔ snake_case (users, fastfoods, menus,
│   │   │                               #   orders, transactions, withdrawals) + réexport des suivants
│   │   ├── mapperUtils.js              # toIso / toDate
│   │   ├── bonusMappers.js             # bonus, bonusRequest
│   │   ├── contentMappers.js           # notification, driverApplication, banner, supportThread/Message
│   │   └── staffMappers.js             # staffRole, staffMember
│   ├── interface/                      # Définitions champs/schémas
│   └── utils/                          # validator/, helpers, supabaseKeepAlive
└── scripts/                            # Migration, cleanup, etc.
```

## Patterns clés

**Repository Pattern** : Services appellent `repos.users.getById()` → Supabase (impl. unique)  
**Mapper Pattern** : Conversions automatiques camelCase ↔ snake_case en read/write  
**Controller → Service** : Controllers valident + transforment ; Services orchestrent logique métier + appels repo  
**Socket Rooms** : `app:<appId>`, `<userId>` (sans préfixe), `<fastFoodId>` (sans préfixe)  
**Prix affiché ≠ prix stocké** : le catalogue garde les prix du fastfood ; livraison, marge et frais sont ajoutés **à la lecture**, jamais en base — comme `isMarchand`. Voir [pricing.md](./pricing.md)  
**Réglages métier en base**, pas dans `.env` : ils doivent basculer à chaud. Répartis par catégorie depuis la migration 046 — `settings_pricing`, `settings_delivery`, `settings_withdrawal`, `settings_deployment`, `settings_auth`, puis `settings_notification` (053), `settings_client` et `settings_test` (055), `settings_app` (072 : réglages de fonctionnement du backend — rétentions, purges, boutiques masquées) (l'ancienne table `settings` unique a été supprimée). La catégorie d'une clé est déclarée dans `KEY_CATEGORY`, jamais déduite de son préfixe. Voir [pricing.md](./pricing.md)  
**Les secrets restent en variable d'environnement** (`.env` en local, secrets Fly en production) : clés d'API, credentials. Aucun secret dans les tables `settings_*`

---

## Points d'attention connus

| Sujet                   | À savoir                                                                                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Boissons                | Rattachées à la **boutique** (`fastfoods.drinks`, migration 062), réinjectées dans `menu.drink` à la lecture. Voir [menus-detailed.md](./menus-detailed.md) |
| Prix d'un menu          | C'est **`prices[]`** (`{price, description}`, N lignes) qui fait foi. `prix1/prix2/prix3` existent dans le mapper mais sont **NULL sur toute la base**                                                                                                        |
| Une commande            | = **UN plat** × `quantity`. Un panier de 3 plats = 3 commandes, reliées par `orders.group_id`                                                                                                                                                       |
| Zones de livraison      | Un même lieu a **deux tarifs** : `deliveryHours[].periodicZones` (par créneau) et `expressZones` (boutique, **sans heure**, migration 073). Toujours filtrer par `orders.delivery.type`                                                              |
| Livraison dans le prix  | Régime **`fastfood`** : le plat ne porte que la **marge** (par palier), calé sur un multiple de 500 vers le haut ; la course s'ajoute au total. Régime **`platform`** : la zone périodique est fondue dans le plat. Voir [pricing.md](./pricing.md) |
| Frais de paiement       | **Inclus** dans les prix affichés. Aucune ligne de frais n'est jamais présentée au user                                                                                                                                                             |
| Les **deux** frais      | `payment_fee_percent` (5 %) = commission de l'**agrégateur** MobileWallet ; `withdrawal_fee_*` = frais de l'**opérateur** MTN/Orange au retrait. Ne pas appeler le premier « commission MTN »                                                       |
| Le résidu de la cascade | C'est **`platform_margin`**, jamais `items_real` : le fastfood touche son prix exact (`rawPrice` figés) dans les deux régimes                                                                                                                       |
| `platform_revenues`     | Table **posée d'avance, pas encore alimentée** — socle pour les revenus hors commandes (flyers, abonnements…)                                                                                                                                       |
| `pickupAllowed`         | « le client peut venir récupérer sur place ». **N'exclut pas la livraison** — ex-`pickupOnly`, dont le nom disait l'inverse                                                                                                                         |
