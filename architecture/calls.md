# Appels vocaux livreur <-> client

Appel d'app à app, par internet, entre le **livreur attribué** et le **client** d'une
commande, uniquement pendant la course (`delivering`). La voix passe par **Agora** ; ce
serveur ne fait que la signalisation (qui appelle qui, sonnerie, état, historique).
Si l'autre est injoignable par internet, l'appelant peut l'appeler **par téléphone**
(voir « Repli par téléphone »).

Côté app : `yaammoo-frontend/architecture/calls.md` (module natif, écrans, permissions).

## Déroulé

```
appelant                     serveur                        appelé
POST /call ───────────────> contrôles, ligne `calls`
  <── identifiants d'appel   push VoIP (iPhone) / FCM (Android) ──> sonne
rejoint le canal Agora                                      /sync ringing
/sync (2 s) <── remoteRinging: true                         décroche
                             <──────────────── POST /accept   rejoint le canal
/sync <── accepted           socket callUpdated (les deux)
        ──────────── conversation, voix par Agora ────────────
raccroche ── POST /end ───>  ended                          /sync ou socket : ended
```

Les deux téléphones confirment l'état par `/sync` (2 s en sonnerie, 15 s en
conversation) : une app réveillée écran verrouillé n'a ni JS ni socket.

## Routes

| Route | Garde | Rôle |
|---|---|---|
| `POST /call` `{ orderId, deviceId }` | Bearer | Lance l'appel → `201`, identifiants |
| `GET /call/incoming` | Bearer | Appel qui sonne pour ce compte, ou `null`. Demandé par l'app Android sur le signal `callIncoming`, jamais à l'ouverture |
| `POST /call/device` `{ deviceId, platform, token, appVersion }` | Bearer | Ce téléphone sait sonner → `{ enabled }` (bouton d'appel montré ou caché). Une fois par compte et par adresse de push, puis une fois par semaine au plus : l'app garde la date |
| `POST /call/device/remove` `{ deviceId }` | Bearer | Déconnexion |
| `POST /call/:callId/sync` `{ deviceId, phase }` | `x-call-secret` | Signe de vie → état réel. `phase` : `ringing`, `connecting`, `connected` |
| `POST /call/:callId/accept` `{ deviceId }` | `x-call-secret` | Décrocher (appelé). `409 call_ended` / `answered_elsewhere` |
| `POST /call/:callId/end` `{ deviceId, reason }` | `x-call-secret` | Refuser (`declined`, `busy`), annuler ou raccrocher |

Champs : `src/interface/callFields.js`. Toutes les routes `x-call-secret` sont
**rejouables** : un téléphone renvoie sa demande tant qu'il n'a pas de réponse.

**Refus de `POST /call`** (`code`, texte français dans `message`, traduit par l'app) :
`unauthenticated` 401, `not_participant` 403, `order_not_found` 404, `not_delivering`,
`callee_unreachable`, `incoming_call`, `caller_busy`, `callee_busy` 409,
`too_many_calls` 429, `calls_disabled` 503.

### Identifiants d'appel (réponse de `POST /call`, push, `GET /call/incoming`)

Que des **chaînes** (FCM n'accepte rien d'autre) :

| Champ | Valeur |
|---|---|
| `type` | `call` |
| `callId` | UUID, aussi nom du canal Agora et identifiant CallKit |
| `userId` | compte destinataire : l'app ignore l'appel si un autre compte est connecté |
| `orderId`, `orderLabel` | commande, numéro lisible |
| `side` | `caller` ou `callee` |
| `peerName`, `peerRole` | personne à l'autre bout (`peerName` vide si inconnu, et **toujours vide pour un livreur** : le client voit seulement « Votre livreur », jamais son nom ; appel manqué compris), `driver` ou `client` |
| `provider`, `appId`, `channel`, `token`, `uid` | connexion Agora (`uid` : `1` appelant, `2` appelé) |
| `secret` | clé d'appel, à renvoyer dans `x-call-secret` |
| `ringSeconds`, `maxSeconds` | durées à respecter par le téléphone |
| `exclusive` | `1` : l'appelé n'a qu'un téléphone, il rejoint le canal sans attendre la réponse de `/accept` ; `0` : il attend, un autre a peut-être décroché |
| `peerPhone`, `phoneFallbackSeconds` | **appelant seulement** : numéro E.164 de l'autre (`''` si inconnu) et attente avant de proposer l'appel par téléphone |

### Repli par téléphone

L'appelant qui n'a reçu aucun signal « ça sonne » (`remoteRinging`) après
`call_phone_fallback_seconds` voit « injoignable par internet » et un bouton qui ouvre
l'app Téléphone avec le **vrai numéro** : appel de l'opérateur, sans masquage, à sa charge.
L'appel par internet continue d'essayer pendant ce temps. Le refus `callee_unreachable`
(ancienne app, livreur WhatsApp sans l'app) porte `data: { peerPhone, peerName, peerRole }` :
le bouton est proposé tout de suite.

- Numéro du **client** : `order.delivery.phone`, sinon `order.userData.phoneNumber`, sinon
  `users.numero`. Numéro du **livreur** : `users.numero` (`callParties.js`).
- ⚠️ Le numéro ne va qu'à l'appelant (réponse de `POST /call`), jamais à l'appelé, jamais par
  push ni par socket.
- Réglage à `0` : rien n'est proposé, le numéro n'est pas envoyé.

### Lien WhatsApp (`services/whatsapp/driver/driverCallLink.js`)

La fiche d'un livreur de boutique WhatsApp **parti en livraison** porte un lien par commande :
`<APP_LINK_URL>/shop/<fastFoodId>?call=<orderId>`. Il ouvre l'app sur la page d'appel du
client ; **rien ne part tout seul**, la page attend le bouton « Appeler ».

- Adresse `/shop/…` : déjà associée à l'app (iPhone et Android), donc aucun changement du
  site. Sans l'app, elle ouvre la boutique.
- Envoyé seulement si le livreur a un téléphone dans `user_call_devices` (app installée et
  connectée, avec les appels) et si les appels sont activés. Sinon la fiche part sans lien :
  le numéro du client y figure déjà.
- Envoyé au départ : bouton « Je pars en livraison », agent IA (`start_delivery`), et fiche
  redemandée pendant la course.

### État (`/sync`, `/accept`, `/end`, socket `callUpdated`)

`{ callId, orderId, status, endReason, remoteRinging, answeredDeviceId, acceptedAt, endedAt, durationSeconds }`

`durationSeconds` est **calculé** : `ended_at − accepted_at`, `null` si jamais décroché.

| `endReason` | Sens |
|---|---|
| `hangup` | raccroché après avoir parlé |
| `declined` / `busy` | refusé / téléphone de l'appelé déjà pris |
| `cancelled` / `no_answer` | l'appelant a raccroché avant la réponse / personne n'a répondu |
| `unreachable` | aucun téléphone de l'appelé joignable |
| `lost` / `max_duration` / `failed` | réseau perdu / durée maximum / échec technique |
| `replaced` | l'appelant a relancé un appel depuis le même téléphone |

La raison enregistrée dépend de l'**état réel** (`endReasonFor`), pas seulement de ce que
dit le téléphone : « raccroché » avant la réponse devient `cancelled` ou `declined`.

## Sécurité

- **Identité** : `POST /call` prend le compte du jeton Firebase ; le rôle se déduit de
  `order.driverId` / `order.userId`. Personne d'autre (marchand compris) ne peut appeler.
- **Jeton Agora** : un canal par appel, durée = attente du signal + sonnerie + durée max +
  2 min. Le certificat ne quitte jamais le serveur.
- **Clé d'appel** (`x-call-secret`) : HMAC-SHA256 du certificat Agora sur
  `callId` + côté. Non stockée, valable pour cet appel et ce côté. Elle existe parce
  qu'une push peut réveiller l'app sans JS, donc sans jeton Firebase.
- **Socket** : `callIncoming` et `callUpdated` ne partent que vers les téléphones qui ont
  prouvé leur compte ([socket-events.md](./socket-events.md), « Compte prouvé »).
- ⚠️ **Exception à R24** : jeton et clé ne partent **jamais** par socket, seulement par la
  push ou une requête authentifiée. `callIncoming` n'est qu'un signal, l'app va chercher
  l'appel par `GET /call/incoming`.
- Changer `AGORA_APP_CERTIFICATE` invalide les appels en cours, rien d'autre.

## Sonnerie (`ringCallee.service.js`)

Tous les téléphones de l'appelé sonnent ; le premier qui décroche gagne (écriture
conditionnelle), les autres l'apprennent par l'état.

- **iPhone** : push VoIP (`sendVoipPush`), topic `<bundle>.voip`, même clé `.p8` que les
  notifications (`apnsProvider`). Règle d'Apple : une push VoIP = un écran d'appel.
  Jamais de push pour annuler : la fin passe par `/sync` et le socket.
- **Android** : FCM **données seulement**, haute priorité (`sendCallPush`), plus le
  socket `callIncoming` pour l'app ouverte. App ouverte pendant que ça sonne : le même
  signal part dès qu'elle a prouvé son compte (`signalIncomingCall`), sans qu'elle demande.
- **Durée** : le téléphone appelé a `call_phone_fallback_seconds` + `call_ring_seconds` pour
  commencer à sonner (réseau lent ; c'est aussi l'expiration des pushes), puis sonne
  `call_ring_seconds` à partir de ce premier signal, même arrivé tard.
- Aucun téléphone atteint → `unreachable` tout de suite.
- Jeton refusé (app désinstallée) → retiré de `user_call_devices`.
- `busy`, `failed`, `no_answer` d'un téléphone n'arrêtent pas les autres.

**Appel manqué** : jamais décroché et pas refusé → notification `missed_call`
(« Appel manqué ») à l'appelé, enregistrée et poussée. Elle garde `orderId` et `route` :
« Voir la commande » marche aussi depuis la page Notifications. L'app l'apprend donc à
l'ouverture par la liste des notifications, sans requête pour les appels.

## Tables (migration 111)

- **`calls`** : une ligne par appel, gardée comme historique (litiges). États
  `ringing → accepted → ended`, écrits sous condition. Index unique : **un seul appel en
  cours par commande** ; si les deux s'appellent en même temps, le second reçoit
  `incoming_call` et son téléphone sonne.
- **`user_call_devices`** : téléphones qui savent sonner. Clé = `device_id`, un téléphone
  appartient au dernier compte connecté. Séparée de `user_push_tokens` (jeton VoIP
  différent sur iPhone, anciennes apps incapables d'afficher un appel). C'est aussi la
  compatibilité ascendante (R11) : personne sur une ancienne version n'est appelé, l'appelant
  reçoit `callee_unreachable`.

## Appels morts (`callSweep.service.js`)

Toutes les 15 s, **seulement** quand un appel est en cours : sonnerie dépassée de 10 s →
`no_answer` ; durée max dépassée de 30 s → `max_duration` ; aucun signe des deux
téléphones pendant 60 s → `lost`. Repris au démarrage du serveur.

## Réglages (`settings_app`, à chaud)

| Clé | Rôle | Valeur initiale |
|---|---|---|
| `calls_enabled` | interrupteur général | `true` |
| `call_ring_seconds` | sonnerie avant « pas de réponse » | 30 |
| `call_max_minutes` | durée maximum d'une conversation | 15 |
| `call_max_per_order` | appels maximum par commande | 20 |
| `call_phone_fallback_seconds` | sans signal après ce délai, l'app propose l'appel par téléphone (0 = jamais) | 15 |

Sans `AGORA_APP_ID` et `AGORA_APP_CERTIFICATE` (32 caractères hexadécimaux chacun), les
appels sont coupés : `calls_disabled`, bouton caché.

## Coût

Agora facture la minute **par participant** : une conversation à deux compte double. La
durée max et le nombre d'appels par commande bornent la dépense. Tarif à jour :
https://www.agora.io/en/pricing/voice-calling/

## Fichiers

| Fichier | Rôle |
|---|---|
| `src/routes/callRoutes.js`, `routes/docs/callRoutes.docs.js` | routes, Swagger |
| `src/controllers/call/call.controller.js` | HTTP |
| `src/middlewares/callSecretMiddleware.js` | garde `x-call-secret` |
| `src/services/call/callRules.js` | règles pures (refus, rôles, raisons de fin) |
| `src/services/call/startCall.service.js` | lancer |
| `src/services/call/incomingCall.service.js` | appel qui sonne en ce moment pour un compte (`GET /call/incoming`, signal à la connexion) |
| `src/services/call/ringCallee.service.js` | sonnerie |
| `src/services/call/callLifecycle.service.js` | sync, décrocher, terminer |
| `src/services/call/callSweep.service.js` | appels morts |
| `src/services/call/callCredentials.js`, `callParties.js` | jeton, clé, identifiants |
| `src/services/call/callEvents.js` | état, sockets, appel manqué |
| `src/services/call/callDevices.service.js`, `callSettings.service.js` | téléphones, réglages |
| `src/repositories/supabase/calls.repo.js`, `callDevices.repo.js` | base |
| `src/config/agora.js` | identifiants Agora |
| `src/services/whatsapp/driver/driverCallLink.js` | lien d'appel de la fiche WhatsApp du livreur |
