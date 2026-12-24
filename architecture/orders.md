# Backend — Services Commandes, Rank Queue, Stock

## Structure des routes

```
BACKEND/src/
├── app.js                              # Express app — monte les routes
├── server.js                           # HTTP + Socket.io init
├── socket.js                           # getIO() singleton
├── routes/orderRoutes.js               # Toutes les routes /order
├── controllers/order/
│   ├── createOrder.js                  # POST /order
│   ├── updateOrder.js                  # PUT /order (commande unique)
│   ├── updateOrdersConstroller.js      # PUT /order/tabs/:userId (bulk)
│   ├── updateOrdersField.controller.js # PUT /order/update-field
│   ├── updateOrdersRankByDate.js       # PUT /order/update-rank-by-date/:fastFoodId
│   ├── getOrders.js                    # GET /order/all/:fastFoodId
│   ├── getUsersOrders.js               # GET /order/user/all/:userId
│   └── getDriverOrders.js              # GET /order/driver/:driverId
└── services/order/
    ├── createOrder.js                  # Logique création + rank + stock + transaction
    ├── driverOrders.service.js         # Délégation livreur : assign + progression statut
    ├── updateOrders.service.js         # Logique mise à jour bulk + transitions statut + rank
    ├── updateOrder.js                  # Logique mise à jour commande unique
    ├── rankQueue.service.js            # assignRank, reindexQueue, reserveRank, resetCounter
    ├── updateOrdersField.service.js    # Mise à jour d'un champ spécifique sur N commandes
    └── updateOrdersRankByDate.service.js # Re-rank full par date (utilitaire admin)
```

---

## Routes

> **Toutes protégées** (`firebaseAuth` + `authorize`) : qui peut faire quoi →
> [staff.md](./staff.md#gardes-middlewaresstaffpermissionmiddlewarejs--toujours-après-firebaseauth).

| Méthode | Path                                     | Controller                | Description                                                       |
| ------- | ---------------------------------------- | ------------------------- | ----------------------------------------------------------------- |
| GET     | `/order/all/:fastFoodId`                 | `getOrders`               | Commandes d'une boutique (statuts marchand only, voir ci-dessous) |
| GET     | `/order/user/all/:userId`                | `getUsersOrders`          | Commandes d'un client                                             |
| GET     | `/order/driver/:driverId`                | `getDriverOrders`         | Commandes assignées à un livreur                                  |
| POST    | `/order`                                 | `createOrder`             | Créer une commande                                                |
| PUT     | `/order`                                 | `updateOrder`             | Mettre à jour une commande (champs libres). Tout changement de `status` est délégué à `updateOrders` (machine à états : rank, notifications, crédit livreur) |
| PUT     | `/order/tabs/:userId`                    | `updateOrdersConstroller` | Passer N commandes au statut suivant                              |
| PUT     | `/order/update-field`                    | `updateOrdersField`       | Mettre à jour un champ sur N commandes                            |
| PUT     | `/order/update-rank-by-date/:fastFoodId` | `updateOrdersRankByDate`  | Re-rank admin par date                                            |

---

## createOrder.js (service)

**Chemin** : `BACKEND/src/services/order/createOrder.js`

**⚠️ Validation** : `createOrderService` appelle `validateOrder(order)` en tout début.
La validation est ainsi **impossible à contourner**, quel que soit l'appelant
(HTTP `POST /order` OU flux paiement `mwVerdictService` / `postTransaction.service`).
Avant, la validation n'existait que dans le controller → les achats confirmés après
paiement (qui appellent directement le service) échappaient au validateur.

**Champs `delivery`** (déclarés dans `interface/orderFields.js`) : `status`, `date`,
`type` (`express|time`), `time`, `zone`, `prix`, `location`, `phone`, `voiceNoteUri`,
`record`, `note`. Tout champ non déclaré = rejet `Champ non autorisé`.

`voiceNoteUri` = URL **publique** de la note vocale, envoyée au préalable sur
`POST /image/upload` (champ fichier `image`, champ `folder=voiceNotes`). Les apps
d'avant la 1.1.0 y mettaient l'URI locale du téléphone (`file://`), illisible
ailleurs. Dossiers du stockage : `src/services/storage/storageFolders.js`
(`menus`, `shops`, `banners`, `voiceNotes`, `bonusProofs` ; `fastFood/` = ancien
dossier des apps qui n'envoient pas `folder`). Rangement de l'existant :
`scripts/reorganize-storage.js` (simulation par défaut, `--apply` pour exécuter).

### Heure de récupération (retrait)

Quand `delivery.status !== true`, `delivery.time` porte **l'heure de récupération** :
celle à laquelle le client viendra chercher sa commande sur place (HH:MM, même
champ que l'heure de livraison programmée — aucun champ supplémentaire). Champ
**optionnel** : ajout purement additif ignoré par les anciennes apps, R11 non
concerné. Le format HH:MM est validé pour tous dès qu'une heure est présente.
Zéro impact : course (`deliveryGroupKey` → `null` en retrait), `total` (pas de
`delivery.prix`), DB (colonne JSONB — pas de migration).

### Livraison — numéro, et description ou note vocale, obligatoires

Décision du 24/12/2026, pour une commande livrée (`delivery.status === true`) :
`delivery.phone` est **obligatoire**, ainsi que `delivery.note` (description du lieu) **ou**
`voiceNoteUri` (note vocale). `delivery.location` est facultative et ne suffit jamais seule.

Contrôle : `validateDeliveryContact()` (`utils/validator/validateDeliveryContact.js`), dans
`postTransaction.service` **avant tout paiement** (400, message affichable). Jamais dans
`validateOrder`, qui tourne aussi après l'encaissement (un refus = client payé sans commande)
et à l'ajout au panier (informations pas encore demandées).

### Téléphone de contact — requis en retrait

`delivery.phone` est **requis pour une commande en retrait** (`delivery.status !== true`) :
le marchand doit pouvoir joindre le client quand la commande est prête à récupérer.
Validé dans `validateOrder.js`. En livraison, il est contrôlé avant le paiement (section
précédente).

### Bonus livraison offerte

`POST /order` accepte un champ d'entrée **`bonusCode`** (string à la racine, non
persisté ; il est retiré avant l'écriture, et le bonus appliqué est restitué via
`deliveryOffer`). Le backend retrouve le bonus **et son type** à partir du code
seul (`repos.bonusRequests.findByCode`) : aucun `type` fourni par le client n'est
utilisé. (Le champ objet `bonus: { type, code }` d'origine a été retiré.)

1. **Avant création** — `resolveDeliveryBonus()` : un code fourni mais invalide
   fait échouer la commande en `400`. Sans `bonusCode`, on retombe sur le bonus
   éventuellement **armé** par le user (`GET /fastfood/all` l'expose déjà).
2. **Après création réussie** — `consumeDeliveryBonus()` : `usageCount++`,
   `armed = false`. **Pas de commande = pas de consommation.**

> ⚠️ `delivery.prix` n'est **jamais** forcé à 0. La gratuité est portée par
> `deliveryOffer` dans la commande renvoyée ; le front décide de l'affichage.

Détail complet du modèle : [bonus-delivery-offer.md](./bonus-delivery-offer.md).

**Arbitrage campagne / bonus** : si une campagne globale (`delivery_free_mode`)
est active, elle prime et le bonus n'est **pas** consommé.

### ⚠️ Une commande = UN plat — ce que `quantity` désigne

| Terme          | Ce que c'est                                                                  |
| -------------- | ----------------------------------------------------------------------------- |
| **commande**   | **UN** plat (`menu`), ses extras, ses boissons, sa livraison                  |
| **`quantity`** | le nombre d'**exemplaires de ce plat** — jamais un nombre de plats différents |
| **panier**     | **plusieurs commandes**, reliées par `groupId`                                |

Un panier de 3 plats différents = **3 commandes**, chacune avec son `quantity`.
Trois fois le même plat = **1 commande** avec `quantity: 3`.

C'est structurant : une règle métier qui compte « le nombre de plats » doit dire
si elle parle de `quantity` (dans une commande) ou du nombre de commandes du
panier — les deux ne se valent pas. Voir
[bonus-delivery-offer.md](./bonus-delivery-offer.md#la-gratuité-doit-rester-finançable).

### Composition et contrôle du `total` — AVANT le paiement

`order.total` (et `amount` racine) sont **fournis par le client** et **recalculés**
côté serveur avant MobileWallet. Formule :
`total = plat×quantity + Σ extras cochés + Σ (drinks cochés × quantite) + delivery.prix`,
où `delivery.prix` n'est ajouté **que si la livraison est livrée ET non offerte**
(offert = verdict serveur bonus/campagne).

Détail complet (recalcul item, offert vs non offert, déduction panier groupé, tous
les cas) : **[payment-amount-check.md](./payment-amount-check.md)**.

### `total` selon le lecteur — marchand vs client

`GET /order/all/:fastFoodId` ne sert **pas** les mêmes montants que les deux
autres routes de lecture : le marchand y voit ses **prix réels** et
`total` = ce qu'il encaisse, avec `customerTotal` = ce que le client a payé.
Client et livreur gardent les prix affichés.

Bascule : `services/order/toMerchantView.js`. Détail des champs, rôle par rôle et
règle « une seule course par départ » :
**[pricing-roles.md](./pricing-roles.md#ce-que-chaque-rôle-voit)**.

### Statuts servis au marchand (filtre)

`GET /order/all/:fastFoodId` ne renvoie que les statuts :
`pending`, `processing`, `finished`, `delivering`, `delivered`.

Sont **exclus** :

- `pendingToBuy` — panier client non validé, la boutique n'a pas à le voir ;
- `cancelByUser` / `cancelByFastFood` — commandes annulées.

Le filtre est appliqué **côté DB** dans `services/order/getOrders.js`
(constante `MERCHANT_VISIBLE_STATUS`, via `repos.orders.query({ fastFoodId, status })`).
`repos.orders.getByFastFood` reste sans filtre : les stats
(`getFastFoodDeliveryStats.service.js`) et les notes menu en ont besoin.

### Panier libre — aucune contrainte d'uniformité

Le panier est **libre** : un user peut mélanger modes, dates et créneaux, y
compris **chez une même boutique**. Chaque combinaison distincte est simplement
une **course distincte**, et le groupement de `validatePaymentAmount` facture
exactement le bon nombre de courses. Il n'y a donc rien à interdire.

> Historique : un validateur `validateCartDelivery` imposait `type`/`date`/`time`
> identiques par boutique. Il a été **supprimé** — il bloquait des paniers
> parfaitement facturables (ex. un plat en express + un plat programmé chez le
> même marchand). La clé de groupe porte désormais elle-même toute la
> distinction. Voir [payment-amount-check.md](./payment-amount-check.md).

### Livraison express — jamais d'heure

`validateExpressDelivery()` (`utils/validator/validateExpressDelivery.js`),
appelé dans `postTransaction.service` **avant tout appel à MobileWallet** : une
fois le montant encaissé, refuser une commande obligerait à rembourser.

Règle : une commande livrée en `delivery.type === 'express'` ne peut **pas**
porter de `delivery.time`. L'express signifie « dès que c'est prêt » — il n'y a
pas de créneau. Un `time` présent = contradiction → **400**. Pour choisir un
créneau, le front doit utiliser `type: 'time'`.

- Commandes en retrait (`delivery.status !== true`) → ignorées.
- `delivery.date` reste **requis pour tous les modes** (cf. `orderFields.js`) :
  seul `time` est refusé en express.

### `groupId` — commandes d'un même panier

Une commande = un plat, donc un panier de 3 plats arrive chez le marchand comme
3 commandes. `groupId` (migration 022) leur est attribué **au passage en
`pending`**, uniquement si le lot en compte plusieurs, pour les réafficher
ensemble : un seul client, une seule livraison.

> À distinguer de `order_deliveries.delivery_group_id`, qui groupe par
> (panier, **boutique**) pour la comptabilité : un panier peut couvrir deux
> boutiques — deux courses, mais un seul panier côté client.

### `deliveryGroupId` / `courseBilled` — qui porte la course

Le livreur ne se déplace qu'**une fois par boutique**, mais le panier produit
une commande par plat. Sans indication, le front affiche N frais de livraison
pour une seule course. Les GET commandes exposent donc deux champs, lus depuis
`order_deliveries` (migration 021) :

| Champ             | Type    | Sens                                                                    |
| ----------------- | ------- | ----------------------------------------------------------------------- |
| `deliveryGroupId` | string  | Commandes du même panier partageant un **même départ**                  |
| `courseBilled`    | boolean | `true` sur **une seule** commande du groupe : celle qui porte la course |

**Règle de groupage** — un « départ », c'est la clé
`services/pricing/deliveryGroupKey.js` :

```
fastFoodId | zone | type | date            (+ | time  si type === 'time')
```

Cette clé est **partagée** avec `validatePaymentAmount` : le nombre de courses
versées est exactement celui facturé au user. Une commande en retrait
(`delivery.status !== true`) retourne `null` — aucune course, aucun groupe.

> ⚠️ Corrigé : `settleDelivery` groupait sur le seul `fastFoodId`. C'était juste
> tant qu'un validateur imposait zone/date/créneau identiques par boutique, mais
> ce validateur a été supprimé (panier libre). Un panier avec un plat en express
> et un autre programmé le lendemain dans une autre zone était alors facturé
> **2 courses** au user et n'en versait qu'**1**, l'écart tombant silencieusement
> en marge plateforme.

Lecture front : parmi les commandes partageant un `deliveryGroupId`, une seule a
`courseBilled: true` — les autres sont couvertes par elle.

- Servis par les **trois** GET : `/order/user/all/:userId`, `/order/all/:fastFoodId`,
  `/order/driver/:driverId` (service `services/order/enrichOrdersWithCourse.js`,
  une seule lecture DB par requête).
- **Absents** — pas `null` — si la commande est à emporter (`delivery.status !== true`)
  ou antérieure à la migration 021 : il n'y a alors aucune course.
- Les montants de `order_deliveries` (`realPrice`, `chargedPrice`,
  `platformMargin`) restent comptables et ne sont **jamais** exposés.
- Ajout purement additif : aucun champ existant modifié, R11 ne s'applique pas.

### Règlement livraison — au passage en `pending`

`settleDeliveryService()` écrit la répartition réelle des montants —
`order_settlements` (une ligne par commande, toujours) et `order_deliveries`
(uniquement si livrée) — et consomme le bonus. Il est déclenché **quand la commande
devient payée**, jamais à la mise au panier :

- **Panier** → `updateOrders`, transition `pendingToBuy → pending`. Le lot arrive
  en un seul appel → **une seule course par boutique**, bonus consommé une fois.
- **Achat direct** → `createOrderService`, uniquement si `status === 'pending'`.

`orders.delivery` n'est ni modifié ni supprimé — aucune rupture pour les apps en
production. Voir [pricing.md](./pricing.md).

**Flux** :

1. Si `status === 'pending'` → `reserveRank()` pour obtenir un rank avant création
2. `db.collection('orders').add(orderData)` — crée la commande
3. Si `status === 'pending'` et `menu.id` défini :
   - Relit le document menu en DB (évite race condition)
   - Si `menuData.stock` est un `number` :
     - Si `stock < quantity` → rollback (delete commande) + return `{ error: "..." }`
     - Sinon → décrémente `stock`, émet `globalMenuUpdated` via socket
4. Crée une transaction associée (`postTransactionService`)
5. Retourne `{ id, ...orderData }`

**Émissions socket à la création** :

- `newUserOrder` → client (`order.userId`) via `reliableEmit` (fiable, rejeu au reconnect).
  Payload `{ message, data: order }`. ⚠️ Le front doit appeler `ack()`.
- `newFastFoodOrders` → marchand (`fastFood.userId`) via `reliableEmit` si `status === 'pending'`.
  Payload `{ message, data: [order] }`.
- Le controller (`controllers/order/createOrder.js`) émet en plus `newFastFoodOrder`
  (singulier, brut) au marchand si `status !== 'pendingToBuy'`.

**Erreur stock** : le controller vérifie `orderData?.error` → `400` avec le message.

---

## updateOrders.service.js

**Chemin** : `BACKEND/src/services/order/updateOrders.service.js`

**Signature** : `updateOrders(orders: array|object, userId: string)`

**Transitions de statut autoritaires** (basées sur le statut DB `prevStatus`) :

```
pendingToBuy → pending
pending      → processing
processing   → finished
finished     → delivering
delivering   → delivered
```

Les cancels (`cancelByUser`, `cancelByFastFood`) passent tels quels depuis le client.

**Gestion du rank** :

- Order quitte une file rankée (`pending`/`processing`) → `reindexOps` schedulé + `rank` supprimé du doc
- Order entre dans une file rankée → `assignRank()` attribue un rank atomique via transaction Firestore

**Décrémentation stock** (transition `pendingToBuy → pending`) :

```js
const qty = Number(updateData.quantity ?? prevData.quantity) || 1;
// updateData.quantity = payload client (prioritaire)
// prevData.quantity = fallback si absent du payload
```

- Relit le menu en DB (race condition)
- Si stock insuffisant → return `{ success: false, message: "..." }`
- Émet `globalMenuUpdated` via `io.emit()` (tous les appareils)

**Cleanup sur `finished`** :

- Supprime `clientId` et `periodKey` du doc Firestore (FieldValue.delete())
- Émet `removePeriodKeyDelivering` / `removeClientIdDelivering` aux clients

**Socket emissions** après mise à jour :

- `newFastFoodOrders` → marchand (si commandes passent à `pending`)
- `userOrderUpdated` → client concerné
- `fastFoodOrderUpdated` → marchand
- `newPeriodKeyDelivering` / `newClientIdDelivering` → client + marchand (statut `delivering`)

---

## Numéro de commande et numéro de groupe (migration 107, 20/12/2026)

`services/order/orderNumber.service.js`. Posé **au paiement**, quand la commande arrive
chez le marchand (`pendingToBuy → pending` dans `updateOrders`, achat direct `pending` dans
`createOrder`). Au passage en `delivering` (ou `delivered` sans numéro), seule une commande
encore sans numéro en reçoit un (commandes payées avant le 20/12/2026) : jamais de second
numéro. Différent du `rank` (file du jour) et de l'id.

- **Commande** `orderNumber` : `<VILLE>-<JJ><r>-<0001>`, ex. `DLA-MA2-0012` = 12ᵉ commande
  du 2ᵉ mardi du mois à Douala. JJ = LU MA ME JE VE SA DI ; r = rang du jour dans le mois
  (`ceil(jour/7)`) ; compteur par ville et par date de livraison
  (`order_number_counters`, RPC `next_order_counter`, scope `order:<VILLE>:<date>`).
- **VILLE** = `cities.code` (3 lettres, uniques, 330 villes ; 14 grandes fixées : DLA,
  YDE, BFM, BDA, BTA, EBW, EDE, GOU, KBI, KBA, LMB, MVR, NGE, NKS) de `delivery.city`
  (champ optionnel envoyé par l'app), sinon de la 1re ville de la boutique, sinon `CMR`.
- **Groupe** `groupNumber` : `<VILLE>-<JJ><r>-G<001>` = n-ième groupage du jour dans la
  ville (scope `group:<VILLE>:<date>`). Posé quand au moins 2 commandes du même client et
  de la même boutique ont la même clé (même règle que l'app `orderGroupKey` : date +
  créneau / express / sur place + zone) : au paiement parmi les commandes `pending`
  (`assignNumbers(orders, { groupStatus: 'pending' })`), puis au départ parmi les
  `delivering`. Réutilisé si l'une d'elles en a déjà un.
- Affichage (app) : listes client et marchand dès que le numéro existe. WhatsApp : `msg.ref` montre le
  numéro s'il existe, sinon la fin de l'id ; les deux sont acceptés en entrée
  (`getByOrderNumber`, `shortRef`).
- Échec d'attribution : journalisé, la commande reste sans numéro.

## Validation de livraison par QR code

Le QR code de l'app client **prouve la remise** (boutique WhatsApp : il déclenche aussi le
versement de la part du marchand, voir la fin de cette section). Code secret de 6
caractères par commande, calculé (HMAC de l'id avec `DELIVERY_CODE_SECRET`), jamais
stocké, donc absent des vues marchand (`services/order/deliveryCode.service.js`).

- `GET /order/:orderId/delivery-code` (client de la commande) → `{ code, text, whatsappLink }`.
  `whatsappLink` = `https://wa.me/<numéro Yaammoo>?text=LIVRÉ <orderId> <code>` (numéro lu
  dans le module WhatsApp, `GET /me`). C'est le contenu du QR.
- Marchand ou livreur **sans** l'app : il scanne avec l'appareil photo, WhatsApp s'ouvre, il
  envoie (`merchantOrders.service`, `onText`, numéro de l'expéditeur passé en `senderPhone`).
- Marchand ou livreur **avec** l'app : `POST /order/:orderId/confirm-delivery { code }`.
- **Seul celui qui livre valide** (décision du 16/11/2026, contrôle dans `confirmDelivery`,
  quelle que soit la route) : commande confiée à un livreur -> **lui seul** (son compte,
  `req.user.uid === order.driverId`, ou son numéro WhatsApp) ; sinon la boutique (compte
  avec `orders.deliver`, ou son numéro WhatsApp). Un code **valide** envoyé par quelqu'un
  d'autre : `403`, trace `app_errors` (`scope = 'delivery_code'`, `wrong_sender`), alerte
  WhatsApp à la boutique et au livreur (boutique WhatsApp). Rien n'est validé ni versé.
- **Boutique WhatsApp : « livrée » uniquement par le QR** (décision du 16/11/2026), ou par la
  réception confirmée par le client puis libérée par le super-admin (« Livraison sans scan ») :
  `updateOrders` refuse `delivering -> delivered` sans `viaDeliveryCode` (posé par
  `confirmDelivery` seul) : bouton d'avance de l'app, `PUT /order` du livreur ou du marchand
  -> échec « Livraison à valider en scannant le QR code du client. ». Boutiques de l'app :
  le bouton reste (leur argent est dans le portefeuille, le scan y est facultatif).
- Les deux canaux passent par `confirmDelivery.service` : code vérifié, statut `delivering`
  exigé (409 sinon), puis `updateOrders` (`delivering → delivered`, crédit livreur inchangé).
  Déjà livrée : `200 alreadyDelivered`.
- Boutique WhatsApp (`whatsappOrders`) : versement automatique de la part du marchand à la
  validation (sur le numéro OM / MoMo du livreur si la commande lui est confiée), quel que soit le canal (`orderPayout.service`, [wallet.md](./wallet.md),
  « Versement automatique d'une commande »). La réponse porte `payout`
  (`{ status: pending|skipped|failed, sentAmount, fee, phone, network }`) ; un rescan d'une
  commande déjà livrée relance un versement échoué. Boutique normale : aucune transaction.

## Livraison sans scan (client injoignable, décision du 20/12/2026)

Boutique WhatsApp : le livreur arrive, le téléphone du client est éteint, le QR ne peut pas
être scanné. Il repart ; la commande reste `delivering`. Code :
`services/order/receiptCheck.service.js` (+ `receiptCheckNotify.js`,
`whatsapp/clientReceipt.service.js`). État dans `order.receiptCheck` (extra_data, **aucune
migration**) : `{ status, claimedAt, claimedBy?, askedAt?, threadId?, waPhone?, waSent?,
answeredAt?, answeredVia?, releasedAt?, payout? }`.

| Étape | Qui | Canal | `receiptCheck.status` |
|---|---|---|---|
| Réclamation | marchand | agent de sa boutique WhatsApp : `unscanned_orders` (commandes en livraison d'un jour) puis `claim_unscanned` (celles qu'il désigne) ; alerte aux super-admins avec la part boutique | `claimed` |
| Question | super-admin | agent admin, action confirmée `receipt_ask` : notification `order_receipt_check` (page Notifications, Oui / Non), message du support dans un fil « Confirmation de réception », template WhatsApp `yam_confirmation_reception` | `asked` |
| Réponse | client | `POST /order/:orderId/receipt-check { received }` (Oui / Non de la notification), réponse écrite à l'agent du support (`confirm_receipt`), boutons WhatsApp `<orderId>:rcpt_yes|rcpt_no` (seulement du numéro questionné) ; alerte aux super-admins | `confirmed` / `denied` |
| Libération | super-admin | action confirmée `receipt_release` (commandes `confirmed` seulement) : `updateOrders` `delivering -> delivered` avec `viaClientConfirmation`, puis `confirmDelivery.payoutOf` (même versement qu'après un scan) | `released` |

- `denied` ou sans réponse : rien ne bouge, le super-admin décide (`order_cancel`, relance par `receipt_ask`).
- Un scan du QR entre-temps livre la commande normalement ; la réclamation est ignorée
  (`receipt_claims` ne liste que les commandes encore `delivering`).
- Le client lit `receiptCheck` sur la commande (socket `userOrderUpdated`) : la page Notifications
  de l'app montre Oui / Non sur la notification `order_receipt_check` tant que `status = asked`
  (rien sur l'écran de la commande, choix du 20/12/2026).

---

## Délégation à un livreur (driver)

**Chemin** : `BACKEND/src/services/order/driverOrders.service.js`

Canal **parallèle** à la state machine autoritaire (`updateOrders.service`). Piloté par
le frontend : le fastFood délègue une commande à un livreur, qui la fait ensuite progresser.

### Modèle de données

- **`order.driverId`** : id du livreur assigné. Colonne dédiée `orders.driver_id`
  (migration `009_orders_driver_id.sql`, index `idx_orders_driver`). Mappé dans
  `mappers.js` (`order.toSupabase`/`fromSupabase`) + déclaré dans `interface/orderFields.js`.
- **`user.driverId`** : identifie un livreur. **Pas de colonne dédiée** : porté par
  `users.extra_data` (pass-through du mapper user). `GET /user/:uid` le renvoie tel quel ;
  le front en dérive `isDriver`.

### Endpoints (tous via `PUT /order`, branché dans `updateOrderService`)

> ⚠️ Le front **n'envoie jamais de statut** pour le livreur. On distingue assignation
> et progression selon que la commande est **déjà assignée à ce livreur** ou non.

| Payload                            | Condition                             | Effet                                                                                                            | Events                                                                                                                           |
| ---------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `{ id, driverId }`                 | `order.driverId` absent ≠ `driverId`  | **Assignation** par le fastFood : pose `driver_id`                                                               | `driverOrderAssigned` (→ nouveau `driverId`) + `userOrderUpdated` + `fastFoodOrderUpdated`                                       |
| `{ id, driverId }`                 | `order.driverId` présent ≠ `driverId` | **Réassignation** à un autre livreur : repose `driver_id`                                                        | `driverOrderRemoved` (→ **ancien** `driverId`) + `driverOrderAssigned` (→ nouveau) + `userOrderUpdated` + `fastFoodOrderUpdated` |
| `{ id, driverId: null }` (ou `''`) | `order.driverId` présent              | **Reprise « moi-même »** par le fastFood : vide `driver_id`                                                      | `driverOrderRemoved` (→ **ancien** `driverId`) + `userOrderUpdated` + `fastFoodOrderUpdated`                                     |
| `{ id, driverId }`                 | `order.driverId` === `driverId`       | **Avance** par le livreur : délègue à `updateOrders.service` (machine à états) → `finished→delivering→delivered` | `driverOrderUpdated` (→ `driverId`) + `userOrderUpdated` + `fastFoodOrderUpdated` (émis par `updateOrders`)                      |

> `driverOrderRemoved` porte un payload **minimal** `{ data: { orderId } }` : le front livreur n'a
> besoin que de l'`orderId` pour purger la commande de sa liste localement (garde-fou du filtrage
> backend, qui ne renvoie déjà que `driver_id === ce livreur` via `GET /order/driver/:driverId`).

- **Avance livreur** (`driverAdvanceStatus`) : autorisée uniquement si `order.status` ∈
  `finished`|`delivering` (sinon **409**), et si `order.driverId === driverId` (sinon **403**).
  Le statut est décidé par la **même machine à états** que le reste — jamais posé en dur.
  Boutique WhatsApp ou relais (`relayShop`) : `delivering -> delivered` refusé ici, seul le QR du client valide
  (« Validation de livraison par QR code »).
- `getDriverOrders(driverId)` → `repos.orders.getByDriver()` → `GET /order/driver/:driverId`.
- **Socket livreur** : le livreur est un user ; `driverId` = son uid. Il reçoit ses events sur
  sa room `uid` déjà rejointe via `join_user` (comme client/marchand) — pas de `join_driver`.
- Le controller `updateOrder` renvoie désormais le bon code HTTP en cas d'échec
  (`result.code` : 400/403/404), sinon 200 avec la shape historique `{ message, data: result }`.

---

## rankQueue.service.js

**Chemin** : `BACKEND/src/services/order/rankQueue.service.js`

**Collection Firestore** : `rankCounters` — documents `{fastFoodId}_{deliveryDate}_{status}`

### `reserveRank({ fastFoodId, deliveryDate, status })`

- Transaction Firestore : lit le compteur, incrémente, retourne le nouveau rank
- Utilisé à la **création** d'une commande `pending` (avant le `add()`)

### `assignRank({ fastFoodId, deliveryDate, status, orderRef, extraUpdate? })`

- Transaction Firestore : incrémente compteur + update le doc commande avec le rank
- Utilisé lors d'une **transition** vers `pending` ou `processing`

### `reindexQueue({ fastFoodId, deliveryDate, status, removedRank, fastFoodUserId? })`

- Query toutes les commandes de la file avec `rank > minRank`
- Batch update : décrémente de 1 par rank supprimé inférieur
- Décrémente le compteur de la file
- Émet socket `userOrderUpdated` (clients) + `ordersRankUpdated` + `fastFoodOrderUpdated` (marchand)
- Envoie push FCM aux clients si file ≤ 20 commandes (anti-spam)

### `resetCounter({ fastFoodId, deliveryDate, status, value })`

- Réinitialise le compteur à une valeur donnée (utilitaire admin)

---

## Gestion du stock — règles métier

| Déclencheur                                              | Service                   | Comportement                             |
| -------------------------------------------------------- | ------------------------- | ---------------------------------------- |
| Commande directe (home) status `pending`                 | `createOrder.js`          | Décrémente + rollback si insuffisant     |
| Panier → `pending` (transition `pendingToBuy → pending`) | `updateOrders.service.js` | Décrémente + return error si insuffisant |
| Ajout au panier (`pendingToBuy`)                         | —                         | Aucune décrémentation                    |
| `menu.stock` non défini                                  | —                         | Commande passe librement                 |

**Race condition** : dans les deux cas, le stock est relu depuis Firestore juste avant la décrémentation (pas de confiance au stock reçu du client).

**Socket** : `io.emit('globalMenuUpdated', { menuId, menu })` → tous les appareils → `useSocketEvents.ts` → `refreshFastFoods()`

---

## Validator

**Chemin** : `BACKEND/src/utils/validator/validateOrder.js`

Appelé dans `updateOrders.service.js` avant chaque traitement. Retourne un tableau d'erreurs `{ field, message }`.
