# Socket Events — Backend

## Infrastructure

- **Serveur** : `BACKEND/src/socket.js` — singleton `getIO()` retourne l'instance Socket.io
- **Init** : `BACKEND/src/server.js` crée le `http.Server` et wrappe Socket.io dessus
- **Rooms** : chaque utilisateur (client, marchand **ou livreur**) a sa room, nommée par son `userId`, rejointe par `join_user` ou `prove_user` (`services/socket/accountHandler.js`). Le marchand utilise le même `userId` que son compte user (stocké dans `fastfoods.userId`), et le livreur sa room `uid` (= `driverId`) — **pas de room dédiée ni de `join_driver`**. Les events de délégation (`driverOrderAssigned`, `driverOrderUpdated`) sont émis vers `io.to(driverId)`.
- **Présence** : rejoindre un compte ouvre aussi une ligne `analytics_connections`, fermée au `disconnect` (statistiques admin, voir [analytics.md](./analytics.md)).
- **Event reçu d'une app** : toujours `listen(socket, event, handler)` (`services/socket/listen.js`), jamais `socket.on`. ⚠️ Une erreur non captée dans un event arrête le serveur pour tout le monde (vécu : `isReadNotification` sans contenu).

---

## Compte prouvé (`prove_user`)

`join_user` croit l'app sur parole : un tiers qui connaît l'id d'un compte peut suivre sa
room. `prove_user` porte le jeton Firebase, que le serveur vérifie.

| Event reçu | Contenu | Effet |
| ---------- | ------- | ----- |
| `join_user` | `userId` | Rejoint la room du compte, sans preuve. Refusé pour un autre compte que celui déjà prouvé, et refusé à tous une fois la preuve exigée |
| `prove_user` | `{ token }` (`interface/socketFields.js`), réponse `{ success }` | Rejoint la room si besoin, quitte celle de tout autre compte, et signale un appel qui sonne en ce moment (`callIncoming`) |
| `isReadNotification` | `{ userId, notificationId, notificationIdGroup }` | Marque une notification lue ; ignoré sans preuve. Aucune version de l'app ne l'envoie (elle passe par `PUT /notification/markAsRead`) |

- **Réservé aux téléphones prouvés** : `chatMessage`, `callIncoming`, `callUpdated`, émis par
  `emitToProven` (`services/socket/provenSockets.js`). Les autres events partent à la room.
- **L'app** envoie la preuve une fois l'accueil affiché, en arrière-plan, puis à chaque
  connexion : jamais pendant le splash.
- **Exiger la preuve pour tout** (R11) : `settings_deployment.socket_auth_min_app_version`
  (1.2.1, migration 113) = première version qui l'envoie. Dès que `platform_min_app_version`
  l'atteint, `join_user` sans preuve n'ouvre plus rien. Avant, rien ne change pour les
  versions déjà installées. Nettoyage ce jour-là : la clé et `isProofRequired`.

---

## Émission FIABLE (reprise après déconnexion)

Socket.io est fire-and-forget : un event émis pendant que l'utilisateur est hors ligne est
**perdu**. Pour les events importants, on utilise une **outbox persistée + rejeu + ACK natif**.

- **Helper** : `src/utils/reliableEmit.js` → `reliableEmit(io, userId, event, payload)`.
  1. Persiste l'event dans `outbox_events` (`delivered_at = null`).
  2. Émet avec l'**ACK natif Socket.io** (`io.to(userId).timeout(...).emit(event, body, cb)`).
  3. Si le client appelle le callback → `delivered_at` renseigné. Sinon (hors ligne) → reste à rejouer.
- **Rejeu** : quand un téléphone rejoint le compte (`join_user` / `prove_user`),
  `replayUndelivered(io, userId)` ré-émet les events non délivrés (`accountHandler.js`).
- **Dédoublonnage côté front** : chaque payload porte `__eventId` (+ `__replay: true` au rejeu).
  Le front **doit appeler le callback ACK** reçu en 2ᵉ argument du handler, et ignorer un
  `__eventId` déjà traité (le live et le rejeu peuvent se chevaucher).
- **Purge** : `repos.outboxEvents.purge()` (toutes les 6h) supprime les events délivrés et les
  non délivrés > **7 jours** (`OUTBOX_PURGE_INTERVAL_MS`, TTL en dur 7j).
- **Table** : `outbox_events` (migration `005_outbox_events.sql`).

### Events fiabilisés (persistés + rejoués)

| Event                                                             | Source                                                                      | Cible                     |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------- |
| `wallet.credited`                                                 | `services/transaction/creditMerchant.service.js`, `creditDriver.service.js` | marchand **ou livreur**   |
| `wallet.withdrawal`                                               | `services/wallet/withdraw.service.js`                                       | marchand                  |
| `payment.settled`                                                 | `services/transaction/mwVerdictService.js`                                  | client                    |
| `newFastFoodOrders`                                               | `services/order/createOrder.js`, `services/order/updateOrders.service.js`   | marchand                  |
| `userOrderUpdated`                                                | `updateOrders.service.js`, `updateOrder.js`                                 | client                    |
| `fastFoodOrderUpdated`                                            | `updateOrders.service.js`, `updateOrder.js`                                 | marchand                  |
| `driverOrderAssigned` / `driverOrderUpdated`                      | `services/order/driverOrders.service.js`                                    | livreur                   |
| `newFastFoodMenu` / `fastFoodMenuUpdated` / `fastFoodMenuDeleted` | `services/menu/*`                                                           | marchand                  |
| `menuRatingUpdated`                                               | `services/rating/rateMenu.service.js`                                       | marchand + user           |
| `driverRatingUpdated`                                             | `services/rating/rateDriver.service.js`                                     | livreur + user + marchand |
| `bonus.reward_credentials`                                        | `services/bonus/rewardCredentialsBonus.service.js`                          | client                    |
| `bonus.redeemed`                                                  | `services/bonus/applyDeliveryBonus.service.js`                              | client                    |
| `bonus.armed` / `bonus.disarmed`                                  | `services/bonus/armBonus.service.js`                                        | client                    |
| `support.message`                                                 | `services/support/emitSupportMessage.js`                                    | client + marchand         |

> Les broadcasts catalogue (`globalMenu*`) restent **fire-and-forget** : le front recharge le
> catalogue (GET) à la reconnexion plutôt que de rejouer des events à tous. Les events de file
> d'attente fins (`*Rank*`, `*PeriodKey*`, `*ClientId*`) restent aussi fire-and-forget
> (recalculés au re-fetch).

### Côté frontend (à implémenter)

```js
socket.on('wallet.credited', (data, ack) => {
  if (seen.has(data.__eventId)) return ack?.(); // déjà traité (live/replay)
  seen.add(data.__eventId);
  // ... mettre à jour le store global (pas seulement la page courante)
  ack?.(); // confirme la réception → le backend marque l'event délivré
});
```

Le même pattern (`ack?.()` + dédoublonnage `__eventId`) s'applique à tous les events fiabilisés.

---

## Événements émis par le backend

> **Principe** : chaque event porte sa donnée complète dans le payload. Le front met
> à jour son store **directement avec le `data` reçu — sans refetch HTTP**. Les seuls
> events "minces" (`payment.settled`, `isRead`, `*PeriodKey*`, `*ClientId*`) portent
> un flag/identifiant qui EST la donnée (rien d'autre à transporter).

### Commandes — client

| Event               | Destination                                                          | Émetteur                                       | Payload                               |
| ------------------- | -------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------- |
| `newUserOrder`      | `userId` client                                                      | `services/order/createOrder.js` (reliableEmit) | `{ message, data: order }`            |
| `userOrderUpdated`  | `userId` client                                                      | `updateOrders.service.js`                      | `{ data: order }`                     |
| `userOrdersUpdated` | `userId` client                                                      | `updateOrdersField.service.js`                 | `{ message, field, orders: order[] }` |
| `support.message`   | `userId` client **et** `fastFoodId` boutique (si le fil en vise une) | `services/support/emitSupportMessage.js`       | `{ threadId, thread, message }`       |

### Commandes — marchand

| Event                   | Destination                    | Émetteur                                                    | Payload                                                                                                                                 |
| ----------------------- | ------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `newFastFoodOrder`      | `userId` marchand              | `controllers/order/createOrder.js`                          | `{ message, data: order }`                                                                                                              |
| `newFastFoodOrders`     | `userId` marchand              | `updateOrders.service.js`                                   | `{ message, data: order[] }`                                                                                                            |
| `fastFoodOrderUpdated`  | `userId` marchand              | `updateOrders.service.js`                                   | `{ data: order }` — **vue marchand** (prix réels + `customerTotal`, cf. [pricing-roles.md](./pricing-roles.md#ce-que-chaque-rôle-voit)) |
| `fastFoodOrdersUpdated` | `userId` marchand              | `updateOrdersField.service.js`                              | `{ message, field, orders: order[] }`                                                                                                   |
| `ordersRankUpdated`     | `userId`/`fastFoodId` marchand | `updateOrdersRankByDate.service.js`, `rankQueue.service.js` | `{ message, orders: order[] }` — **vue marchand**                                                                                       |

### Délégation livreur (driver)

Émis depuis `services/order/driverOrders.service.js` (reliableEmit). Cible : room `driverId`
(= uid du livreur, rejointe via `join_user`). En parallèle, le client et le marchand reçoivent
`userOrderUpdated` / `fastFoodOrderUpdated`.

| Event                              | Destination                     | Déclencheur                                                                                                      | Payload                          |
| ---------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `driverOrderAssigned`              | `driverId` (livreur)            | `PUT /order { id, driverId }` (assignation par le fastFood)                                                      | `{ data: order }`                |
| `driverOrderUpdated`               | `driverId` (livreur)            | `PUT /order { id, driverId }` (avance auto finished→delivering→delivered)                                        | `{ data: order }`                |
| `driverOrderRemoved`               | **ancien** `driverId` (livreur) | `PUT /order { id, driverId }` — réassignation à un autre livreur, ou reprise « moi-même » (`driverId` vide/null) | `{ data: { orderId } }`          |
| `driverApplicationCreated`         | `userId` marchand               | `POST /driver/apply` (candidature créée/relancée)                                                                | `{ data: application }`          |
| `driverApplicationDecided`         | `userId` candidat               | `PUT /driver/applications/:id` (accepté/refusé)                                                                  | `{ data: application }`          |
| `driverRemoved`                    | `userId` livreur                | `DELETE /driver/:driverId?fastFoodId=`                                                                           | `{ data: { fastFoodId }, role }` |
| `merchantDriverApplicationDecided` | `userId` marchand               | `PUT /driver/applications/:id` (écho marchand)                                                                   | `{ data: application }`          |
| `merchantDriverRemoved`            | `userId` marchand               | `DELETE /driver/:driverId?fastFoodId=` (écho marchand)                                                           | `{ data: { driverId } }`         |

> `driverApplicationCreated`/`Decided` déclenchent aussi **push + notif BD** (`newNotification`)
> via `notifyOrderEvent` → `postNotificationService`.

### Suivi du livreur (position en course)

Émis par `services/driver/driverLocation.service.js` à chaque `POST /driver/location`
(~10 s pendant une course). **Fire-and-forget** : une position périmée n'a pas de
valeur, le client relit l'état par `GET /driver/tracking/:orderId`. Détail :
[geolocation.md](./geolocation.md).

| Event                   | Destination                                                  | Payload                                                                                         |
| ----------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `driverLocationUpdated` | `userId` de chaque client ayant une commande `delivering` du livreur | `{ data: { driverId, latitude, longitude, accuracy, speed, heading, capturedAt, orderIds[] } }` |

### Appels vocaux livreur <-> client

Émis par `services/call/callEvents.js`, **fire-and-forget**, vers les seuls téléphones qui
ont **prouvé leur compte** : les téléphones relisent l'état par `POST /call/:callId/sync`.
⚠️ Exception à R24 : `callIncoming` n'est qu'un signal, les identifiants d'appel ne passent
que par la push ou une requête authentifiée. Détail : [calls.md](./calls.md).

| Event          | Destination                   | Payload                                                                                                                                     |
| -------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `callIncoming` | `userId` de l'appelé          | `{ data: { callId, orderId } }` → l'app Android appelle `GET /call/incoming`. Émis au lancement de l'appel, et à un téléphone qui se connecte pendant qu'il sonne (`services/call/incomingCall.service.js`) |
| `callUpdated`  | `userId` appelant ET appelé   | `{ data: { callId, orderId, status, endReason, remoteRinging, answeredDeviceId, acceptedAt, endedAt, durationSeconds } }`                       |

### Chat livreur <-> client

Émis par `services/chat/chatEvents.js`, **fire-and-forget**, vers les seuls téléphones qui
ont **prouvé leur compte** : l'app relit la conversation ouverte à la reconnexion. Un message
resté non lu laisse aussi une ligne dans la page Notifications (`newNotification`, type
`chat_message`). Détail : [chat-livreur-client.md](./chat-livreur-client.md).

| Event         | Destination                    | Payload                                                                                                                                                    |
| ------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chatMessage` | `userId` livreur ET client     | `{ data: { driverId, clientId, message: { id, orderId, author, kind, text, audioUrl, durationMs, localId, createdAt }, unread } }` (`unread` 0 pour l'auteur) |

### Notes / Avis (ratings)

Émis depuis `services/rating/*` (reliableEmit). La moyenne va au store du front sans refetch.
Détails feature : [ratings.md](./ratings.md).

| Event                 | Destination                                              | Déclencheur               | Payload                                                 |
| --------------------- | -------------------------------------------------------- | ------------------------- | ------------------------------------------------------- |
| `menuRatingUpdated`   | `userId` marchand + `userId` auteur                      | `POST /menu/:id/rating`   | `{ data: { menuId, ratingAvg, ratingCount, value } }`   |
| `driverRatingUpdated` | `driverId` livreur + `userId` auteur + `userId` marchand | `POST /driver/:id/rating` | `{ data: { driverId, ratingAvg, ratingCount, value } }` |

### Livraisons (client + marchand)

| Event                       | Émetteur                  | Payload         |
| --------------------------- | ------------------------- | --------------- |
| `newPeriodKeyDelivering`    | `updateOrders.service.js` | `{ periodKey }` |
| `removePeriodKeyDelivering` | `updateOrders.service.js` | `{ periodKey }` |
| `newClientIdDelivering`     | `updateOrders.service.js` | `{ clientId }`  |
| `removeClientIdDelivering`  | `updateOrders.service.js` | `{ clientId }`  |

### Menus / Stock

| Event                 | Destination          | Émetteur                                           | Payload                         |
| --------------------- | -------------------- | -------------------------------------------------- | ------------------------------- |
| `newMenu`             | `fastFoodId`         | `controllers/menu/postMenu.controller.js`          | `{ message, data: menu }`       |
| `newGlobalMenu`       | **tous** (`io.emit`) | `services/menu/postMenu.service.js`                | `{ message, menu }`             |
| `newFastFoodMenu`     | `userId` marchand    | `services/menu/postMenu.service.js`                | `{ message, menu }`             |
| `globalMenuUpdated`   | **tous** (`io.emit`) | `updateMenu.service.js`, `updateOrders.service.js` | `{ message, menuId, menu }`     |
| `fastFoodMenuUpdated` | `userId` marchand    | `updateMenu.service.js`                            | `{ message, menuId, menu }`     |
| `globalMenuDeleted`   | **tous** (`io.emit`) | `deleteMenu.service.js`                            | `{ message, fastFood, menuId }` |
| `fastFoodMenuDeleted` | `userId` marchand    | `deleteMenu.service.js`                            | `{ message, fastFood, menuId }` |

### Paiement & Wallet

| Event               | Destination                   | Émetteur                                            | Payload                                                                                                                                                                                                                                                                 |
| ------------------- | ----------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment.settled`   | `userId` client               | `mwVerdictService.js`                               | `{ status, message, transaction_id, amount, source }` — `message` = texte exact MobileWallet (null si absent)                                                                                                                                                                                                                            |
| `newTransaction`    | `userId` (client ou marchand) | `postTransaction.service.js`, `mwVerdictService.js` | `{ message, data: transaction }`                                                                                                                                                                                                                                        |
| `wallet.credited`   | `userId` marchand             | `creditMerchant.service.js`                         | `{ transactionId, type:'merchant_credit', direction:'payin', amount, grossAmount, network, name, fastFoodId, relatedOrderId, createdAt }` — `amount` = `order_settlements.items_real`, pas le prix client ; `network` = solde crédité (`MTN` \| `ORANGEMONEY`). Émis **seulement** si le crédit compte dans le portefeuille (pawaPay) ; `mwCommission` / `yaammooFee` retirés (cf. [wallet.md](./wallet.md)) |
| `wallet.credited`   | `uid` **livreur**             | `creditDriver.service.js`                           | même forme, `type:'driver_credit'` — `amount` = `order_settlements.driver_amount`, `network` = réseau du paiement de la commande. Émis **à la livraison**, uniquement pour les boutiques en `deliveryBy = 'platform'` (cf. [pricing.md](./pricing.md))                                                                 |
| `wallet.withdrawal` | `userId` marchand             | `withdraw.service.js`, `webhookPayout.service.js`   | `{ withdrawalId, type:'withdrawal', direction:'payout', amount, fee, status, network, sourceNetwork, newBalance?, newBalances?:{ mtn, orange }, reason?, message? }` — `message` (échec) = texte exact MobileWallet à afficher — `amount` = reçu, `fee` = frais interréseau (0 même réseau), `sourceNetwork` = solde débité                                                                                                                                                                |
| `wallet.debited` | `userId` marchand | `smsFee.service.js` | `{ type:'sms_fee', amount, network, newBalance, newBalances:{ mtn, orange }, newBreakdown, createdAt }` — débit hors retrait (frais SMS), soldes absolus |

### Bonus (fidélité)

| Event                      | Destination                             | Émetteur                                                              | Payload                                                                                                                    |
| -------------------------- | --------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `bonus.stats_updated`      | `userId` client                         | `services/bonus/emitBonusStats.js`                                    | `{ data: { bonusStats: { <bonusId>: {day,week,month} } } }`                                                                |
| `bonus.claimed`            | `userId` client                         | `services/bonus/claimBonus.service.js`                                | `{ data: { bonusId, requestId, requestStatus, code, claimedAt, startsAt, expiresAt, proofVideoUrl } }`                     |
| `bonus.flyer_downloaded`   | `userId` client                         | `services/bonus/downloadFlyer.service.js`                             | `{ data: { bonusId, flyerUrl, downloadedAt, lastDownloadedAt, downloadCount, claimDelayHours, claimableAt, postWindow } }` |
| `bonus.activation_changed` | **broadcast global** (tous les sockets) | `services/bonus/broadcastBonusActivation.js`                          | `{ data: { bonusId, active, type, name, fastFoodId, fastFoodName, changedAt } }`                                           |
| `bonus.created`            | **broadcast global** (tous les sockets) | `services/bonus/postBonus.service.js`                                 | **aucun payload**                                                                                                          |
| `bonus.reward_credentials` | `userId` client                         | `services/bonus/rewardCredentialsBonus.service.js` (**reliableEmit**) | `{ data: { bonusId, requestId, requestStatus, code, rewardCredentials, claimedAt, startsAt, expiresAt } }`                 |
| `bonus.armed`              | `userId` client                         | `services/bonus/armBonus.service.js`                                  | `{ data: { bonusId, armed:true, disarmedBonusIds, deliveryOffer } }`                                                       |
| `bonus.disarmed`           | `userId` client                         | `services/bonus/armBonus.service.js`                                  | `{ data: { bonusId, armed:false, disarmedBonusIds:[], deliveryOffer:null } }`                                              |
| `bonus.redeemed`           | `userId` client                         | `services/bonus/applyDeliveryBonus.service.js`                        | `{ data: { bonusId, code, usageCount, usageLimit, remainingUses, redeemed } }`                                             |

- `bonus.redeemed` : émis à **chaque consommation d'une utilisation** (`usageCount++`),
  par l'unique chemin de consommation — `consumeDeliveryBonus` (commande avec
  livraison offerte). Porte le nouveau `usageCount`/`remainingUses` — c'est le seul
  event qui suit le compteur d'utilisations. **Fiabilisé via `reliableEmit`**
  (rejoué au `join_user`) pour que tous les appareils du user restent synchronisés.
- Les bonus `requiresRewardCredentials` (Netflix…) **n'émettent pas** `bonus.redeemed` :
  leur contrepartie est la livraison des identifiants, signalée par
  `bonus.reward_credentials` + push. Cycle fermé à l'expiration, sans compteur.
- `bonus.flyer_downloaded` : émis par `GET /bonus/:id/flyer`. `claimableAt` vaut
  `postWindow.end + claimDelayHours` sur un bonus à campagne (`criteria.schedule`),
  et `downloadedAt + claimDelayHours` sur un bonus sans campagne. Sert aux autres
  appareils du user à afficher le même compte à rebours ; `postWindow` porte le
  créneau de publication (`null` sans campagne). `proofVideoUrl` sur
  `bonus.claimed` n'est renseigné que pour un bonus `status_view`.
- `bonus.created` : émis à la création (`POST /bonus`), **sans payload** — c'est un
  simple signal « la liste a changé ». Le front réagit par un `GET /bonus/all`, seul
  capable de renvoyer les bonus **enrichis pour le user courant** (soldes,
  `requestStatus`…) : un payload de définition brute créerait une seconde source
  de vérité, incomplète.
- `bonus.activation_changed` : **`io.emit` global**, pas de room — un bonus activé
  ou désactivé change ce que tous les users voient. Accompagné d'un **push** à tous
  les users (`broadcastBonusActivation`). Émis uniquement sur un **changement réel**
  de `active` via `PATCH /bonus/:id` (un PATCH qui renvoie la même valeur ne diffuse rien).
  ⚠️ La room `app:<appId>` mentionnée ailleurs n'existe pas côté serveur : aucun
  `socket.join` ne la crée (cf. `services/socket/accountHandler.js`).
- `bonus.stats_updated` fait **seule autorité sur les soldes** : `bonus.claimed` n'en
  porte pas, pour éviter deux sources contradictoires.
- `bonus.armed` / `bonus.disarmed` : deux events **distincts**, émis par
  `POST` / `DELETE /bonus/:id/arm`, avec le **même payload que la réponse HTTP**.
  L'appareil appelant est déjà à jour par cette réponse : les events servent aux
  **autres appareils** du user, qui afficheraient sinon un armement périmé.
  `disarmedBonusIds` liste les bonus désarmés par recouvrement (exclusivité) —
  le front doit les repasser à non-armés ; il est toujours vide sur
  `bonus.disarmed`, l'exclusivité ne jouant qu'à l'armement.
  **Fiabilisés via `reliableEmit`** : rejoués au `join_user` si l'appareil était
  hors ligne ; le front doit ACK pour arrêter le rejeu (cf. § Events fiables).
- `bonus.reward_credentials` livre les accès des bonus `requiresRewardCredentials`
  (Netflix, clé…). `rewardCredentials` est un objet **libre** ; si le bonus est
  `requiresProfile`, il contient en plus `profile: { name, code }` (le profil
  nominatif et son code d'accès). Réémis à l'identique si un admin **corrige** des
  identifiants déjà livrés. Cf. [bonus.md](./bonus.md).
- `startsAt` porte le **départ de la validité** (`expiresAt = startsAt + claimDuration`),
  distinct de `claimedAt` (date du claim). Sur `bonus.claimed` d'un bonus
  `requiresRewardCredentials`, `startsAt` et `expiresAt` valent `null` : la
  réclamation est `pending`, rien n'expire avant livraison. C'est
  `bonus.reward_credentials` qui les renseigne (date de livraison), permettant au
  front de rafraîchir les dates sans re-GET. Figé à la première livraison : une
  correction d'identifiants ne prolonge pas la validité. Cf.
  [bonus.md § Départ de validité](./bonus.md).

### Notifications

| Event             | Destination              | Émetteur                             | Payload                      |
| ----------------- | ------------------------ | ------------------------------------ | ---------------------------- |
| `newNotification` | `userId` ou `fastFoodId` | `postNotification.service.js`        | `{ notification: {...} }`    |
| `isRead`          | `userId`                 | `markNotificationAsRead.services.js` | `{ notificationId, userId }` |

### Fastfood

| Event             | Destination          | Émetteur                              | Payload                 |
| ----------------- | -------------------- | ------------------------------------- | ----------------------- |
| `newFastfood`     | **tous** (`io.emit`) | `services/fastfood/createFastFood.js` | `{ message, fastFood }` |
| `fastfoodUpdated` | **tous** (`io.emit`) | `services/fastfood/fastfoodsChanged.js` (`broadcastFastfoodViews`) | `{ message, fastFood, reason }` — VUE HOME complète de la boutique (prix affichés, zones du régime effectif, menus, vignettes, note). `deliveryOffer` joint seulement si c'est la campagne globale (sinon absent : bonus du user conservé). Émis par `updateFastFood`, `PATCH /fastfood/:id/delivery`, `PATCH /fastfood/delivery`. L'app applique, sans GET |
| `fastfoodsHidden` | **tous** (`io.emit`) | idem | `{ ids, reason }` — boutiques modifiées devenues invisibles au home : l'app les retire |
| `fastfoodsChanged` | **tous** (`io.emit`) | `services/fastfood/fastfoodsChanged.js` | `{ ids: null, reason }` — réglage GLOBAL modifié (`PATCH /settings` : prix, livraison, retrait, `platform_delivery_all`, `hidden_fastfood_ids`) : tout le catalogue change, l'app relance en silence son rafraîchissement de premier plan (`refreshLoadedSilently`) |
| `fastfoodsDeleted` | **tous** (`io.emit`) | `services/fastfood/deleteFastfood.service.js` | `{ ids: string[] }` |

`fastfoodsDeleted` : suppression admin (soft delete). Le front retire ces
boutiques du home sans refresh — elles sont déjà invisibles côté API. Voir
[merchants.md](./merchants.md#suppression-admin-dune-boutique-soft-delete).

---

## Règles d'adressage

- Par défaut : `io.to(userId).emit(...)` — une room par utilisateur.
- Broadcast global (`io.emit`) : `newGlobalMenu`, `globalMenuUpdated`, `globalMenuDeleted`, `newFastfood`, `fastfoodUpdated`, `fastfoodsChanged`, `fastfoodsHidden`, `fastfoodsDeleted`.
- Le `userId` marchand est stocké dans le document `fastfoods` → champ `userId`.

## Récepteurs côté client

Voir la doc frontend : `yaammoo/architecture/socket-events-client.md`.

## Panier recalculé (`repriceCart.service`)

À chaque `fastfoodUpdated` / `fastfoodsHidden` / `fastfoodsChanged`, et à chaque modification ou suppression d'un plat (`updateMenu`, `deleteMenu`), les commandes `pendingToBuy` des boutiques concernées sont recalculées aux prix actuels, enregistrées, puis émises au client : `userOrderUpdated { data: order }` (room `<userId>`, fiable). `order.needsReview: true` = plat supprimé, prix choisi, extra/boisson coché, zone ou créneau disparus (le reste est mis à jour, paiement refusé). Boutique fermée ou plat seulement indisponible : panier non touché.
Filet : `GET /order/user/all/:userId` recalcule aussi le panier AVANT de répondre (`withRepricedCart`) : socket raté, app fermée ou modification faite en base sont rattrapés à l'ouverture et au retour au premier plan.


## `order.refund` (client)

Remboursement d'une commande annulée (cf. order-cancel.md) : `{ orderId, refundId, amount, feesKept, status: 'pending'|'completed'|'failed' }`.
