# Structure globale — BACKEND/src

## Arborescence

```
src/
├── app.js                     # Express : middlewares CORS/JSON + monte toutes les routes
├── server.js                  # http.createServer(app) + initialise Socket.io
├── socket.js                  # export getIO() — singleton ; events reçus : services/socket
│
├── config/
│   ├── firebase.js            # init firebase-admin + export { db, admin }
│   ├── multer.js              # multer memory storage (upload images)
│   ├── swagger.js             # swagger-jsdoc config
│   └── serviceAccountKey.js   # clé service Firebase (ne pas commit)
│
├── middlewares/
│   └── authMiddleware.js      # vérifie Bearer token Firebase → req.user
│
├── routes/                    # un fichier par feature, monté dans app.js
│   ├── authRoutes.js          → /auth
│   ├── userRoutes.js          → /user
│   ├── fastfoodRoutes.js      → /fastfood
│   ├── menuRoutes.js          → /menu
│   ├── orderRoutes.js         → /order
│   ├── notificationRoutes.js  → /notification
│   ├── transactionRoutes.js   → /transaction
│   ├── bonusRoute.js          → /bonus
│   ├── bonusRequestRoute.js   → /bonusRequest
│   ├── imageRoutes.js         → /image
│   ├── smsRoutes.js           → /sms (WhatsApp)
│   ├── supportRoutes.js       → /support (chat support client/marchand)
│   ├── bannersRoutes.js        → /banner (publicité carrousel home)
│   ├── paymentPageRoutes.js   → /payment-page (page HTML paiement, WebView app)
│   └── docs/                  # Blocs Swagger sortis d'un fichier de routes trop long
│                              #   (ex. fastfoodRoutes.docs.js), listés dans config/swagger.js
│
├── controllers/               # HTTP → service
│   ├── auth/
│   ├── banners/
│   ├── bonus/ bonusRequest/
│   ├── fastfood/
│   ├── images/
│   ├── menu/
│   ├── notifications/
│   │   ├── request/           # postNotification, getNotifications, markAsRead…
│   │   ├── broadcast/         # notifications envoyées par les boutiques
│   │   ├── FCM/               # sendPushNotification.controller
│   │   └── whatsapp/
│   ├── order/
│   ├── support/               # threads, messages, markRead
│   ├── transaction/
│   └── user/
│
├── services/                  # Logique métier
│   ├── auth/
│   ├── banners/
│   ├── bonus/ bonusRequest/
│   ├── call/                  # appels vocaux livreur <-> client (calls.md)
│   ├── chat/                  # chat livreur <-> client (chat-livreur-client.md)
│   ├── fastfood/
│   ├── images/                # upload + delete Supabase
│   ├── menu/                  # dont shopDrinks.js : boissons de la boutique → menu.drink
│   ├── notification/
│   │   ├── request/           # postNotification.service, get, markAsRead
│   │   ├── broadcast/         # plan + quota, envoi, diffusion (notifications-broadcast.md)
│   │   ├── FCM/               # sendPushNotification (dispatcher), sendExpoPushNotification
│   │   ├── helpers/           # notifyOrderEvent, cleanStaleTokens, getUserTokens
│   │   ├── socket/            # event reçu isReadNotification
│   │   └── whatsapp/
│   ├── order/                 # createOrder, updateOrders, settleDelivery, rankQueue…
│   ├── pricing/               # deliveryPricing (prix affiché), deliverySplit (répartition course),
│   │                          #   paymentFees (frais de paiement PAR agrégateur), withdrawalFees,
│   │                          #   menuPriceGuard, deliveryOffer* (pricing*.md)
│   ├── settings/              # settings.service (lecture/écriture) + settings.keys (clés, tables, replis)
│   ├── socket/                # accountHandler (join_user, prove_user), provenSockets (émettre aux seuls
│   │                          #   comptes prouvés), listen (écoute d'un event) — socket-events.md
│   ├── support/               # fils + messages, emitSupportMessage, notifySupportMessage
│   ├── transaction/           # mobilewalletService, mwVerdict, creditMerchant/Driver, webhookPayout
│   ├── wallet/                # withdraw.service, withdrawQuote.service (wallet.md)
│   └── user/                  # userService (push tokens) + userLocation.service (user-location.md)
│
├── interface/                 # Définitions champs Firestore (schemas logiques)
│
│   (hors src/) public/payment/index.html  # Page servie par /payment-page
│
└── utils/
    ├── geo.js                 # haversineKm, isValidPoint (geolocation.md)
    ├── validator/             # validateOrder, validateNotificationData, validateUser…
    │                          #   + validateFieldRules (générique, positions user / livreur)
    ├── flattenNotifications.js
    ├── paymentAggregator.js   # agrégateurs connus (actif en base), agrégateurs du wallet
    ├── mobileNetwork.js       # normalisation MTN / ORANGEMONEY (payment.md, wallet.md)
    └── supabaseKeepAlive.js   # multi-projets : KEEPALIVE_<NOM>_SUPABASE_URL/KEY (KEY = service_role)
```

---

## Montage des routes (app.js)

```js
app.use('/auth', authRoutes);
app.use('/user', userRoutes);
app.use('/fastfood', fastfoodRoutes);
app.use('/menu', menuRoutes);
app.use('/order', orderRoutes);
app.use('/notification', notificationRoutes);
app.use('/transaction', transactionRoutes);
app.use('/bonus', bonusRoutes);
app.use('/bonusRequest', bonusRequestRoutes);
app.use('/image', imageRoutes);
app.use('/sms', smsRoutes);
app.use('/support', supportRoutes);
app.use('/driver', driverRoutes);
app.use('/call', callRoutes);              // appels vocaux livreur <-> client (calls.md)
app.use('/chat', chatRoutes);              // chat livreur <-> client (chat-livreur-client.md)
app.use('/banner', bannersRoutes);
app.use('/payment-page', paymentPageRoutes);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
```

## Convention des couches

| Couche                      | Responsabilité                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| **route**                   | Déclare path + verbe + swagger doc, pointe sur 1 controller                               |
| **controller**              | Parse `req`, vérifie présence des params, appelle service, retourne `res.status().json()` |
| **service**                 | Logique métier : Firestore, socket, push, transactions                                    |
| **helpers** (dans services) | Fonctions partagées entre services (ex: `notifyOrderEvent`)                               |
| **utils/validator**         | Fonctions pures → retournent `errors[]`                                                   |
