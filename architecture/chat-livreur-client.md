# Chat livreur <-> client

Le livreur et le client d'une commande s'écrivent, texte ou note vocale, pour se mettre
d'accord sur l'endroit de livraison. Côté app : `yaammoo-frontend/architecture/chat-livreur-client.md`.
L'appel vocal est dans [calls.md](./calls.md) ; le chat avec une boutique ou l'administration
dans [support.md](./support.md).

## Règles

- **Une conversation par couple livreur / client**, pas par commande : un panier de trois
  plats (trois commandes) ou une seconde livraison le lendemain continue la même discussion.
  Chaque message garde la commande d'où il est parti (`order_id`).
- On entre toujours **par une commande** (`/chat/:orderId/…`) : elle prouve qui parle à qui.
  L'identité vient du jeton Firebase, l'auteur n'est jamais lu dans le corps.
- **Écrire** : tant que ce livreur a une commande à remettre à ce client (`pending`,
  `processing`, `finished`, `delivering`). Ensuite `chat_closed`.
- **Lire** : les deux personnes, toujours (`canWrite: false` après la livraison).
- Non lus = messages de l'autre arrivés après ma dernière lecture (`driver_read_at` /
  `client_read_at`). Écrire vaut lecture. Aucun compteur stocké.
- Un livreur qui a commandé pour lui-même n'a personne à qui écrire (`not_participant`).

## Routes (`firebaseAuth`)

| Route | Effet | Réponse `data` |
|---|---|---|
| `GET /chat` | Messages non lus du compte, demandés quand une page de commandes s'ouvre (jamais à l'ouverture de l'app) | `[{ driverId, clientId, unread }]` (conversations avec du nouveau seulement) |
| `GET /chat/:orderId/messages?before=` | 40 messages, du plus récent au plus ancien ; `before` = `createdAt` du plus ancien affiché | `{ driverId, clientId, side, canWrite, peer: { role, name, reachable }, messages, hasMore }` |
| `POST /chat/:orderId/messages` | Envoie un message | 201, le message |
| `POST /chat/:orderId/read` | Tout est lu | `{ driverId, clientId, unread: 0 }` |

Refus : `{ success: false, code, message }` avec `unauthenticated` 401, `order_not_found` 404,
`not_participant` 403, `no_driver` 409, `chat_closed` 409. L'app traduit par `code`.

`peer.reachable` : l'autre a une app qui peut le prévenir (jeton push, ou app ouverte). `false`
pour un livreur qui ne travaille que par WhatsApp : l'app propose alors de l'appeler.

### Message

`{ id, orderId, author: driver|client, kind: text|voice, text, audioUrl, durationMs, localId, createdAt }`

Payload d'envoi (`src/interface/chatFields.js`) :

| Champ | Règle |
|---|---|
| `localId` | requis, 64 caractères max : identifiant donné par l'app |
| `text` | 2 000 caractères max |
| `audioUrl` + `durationMs` | note vocale déposée par `POST /image/upload` (dossier `voiceNotes`) ; seule une adresse de ce dossier est acceptée ; 5 minutes max |

Un message porte **un texte ou une note vocale**, jamais les deux.

**Rejouable** : `UNIQUE (chat_id, local_id)`. Si la réponse s'est perdue, l'app renvoie le
même `localId` et reçoit le message déjà enregistré, sans double ni seconde notification.

## Temps réel et notification

`services/chat/chatEvents.js`, en parallèle de la réponse HTTP :

1. **Socket `chatMessage`** `{ data: { driverId, clientId, message, unread } }` aux deux
   comptes (R24 : le message lui-même), et aux seuls téléphones qui ont prouvé leur compte
   ([socket-events.md](./socket-events.md), « Compte prouvé »). `unread` = non lus de celui
   qui reçoit (0 pour l'auteur, dont un second téléphone peut être ouvert).
2. **Push** au destinataire : « Votre livreur Paul », texte ou « Note vocale (0:12) ». Type
   `chat_message`, son `message`, pile par conversation sur iPhone (`threadId`). `route` mène à une
   page existante pour une app sans chat ; une app à jour ouvre la conversation avec
   `orderId`.
3. **Page Notifications** : l'app la charge à l'ouverture, jamais ses conversations. Un
   message toujours pas lu 10 s après son envoi (`NOTICE_DELAY_MS`) y laisse une ligne
   « Nouveau message », sans seconde push. **Une seule ligne par conversation non lue** :
   seul le plus ancien message non lu l'écrit. L'app la passe en « lu » quand la conversation
   s'ouvre. Elle garde `orderId`, `driverId`, `clientId` et `route`, mais **pas le texte du
   message** : `GET /notification/user` se lit sans jeton.

Le socket n'est pas rejoué : l'app relit la conversation ouverte à la reconnexion.

## Tables (migration 112)

- `chats` : `driver_id`, `client_id` (uniques ensemble), `driver_read_at`, `client_read_at`.
- `chat_messages` : `chat_id`, `order_id`, `author`, `kind`, `text`, `audio_url`,
  `duration_ms`, `local_id`, `created_at`.
- Fonction `chat_unread_counts(compte)` : les non lus de toutes les conversations d'un compte.
- Compte supprimé : ses conversations partent avec lui (`ON DELETE CASCADE`).

## Fichiers

| Fichier | Rôle |
|---|---|
| `routes/chatRoutes.js`, `routes/docs/chatRoutes.docs.js` | Routes, Swagger |
| `controllers/chat/chat.controller.js` | Entrées HTTP (enveloppe `controllers/handleRequest.js`, commune aux appels) |
| `services/chat/chat.service.js` | Droits, lecture, envoi |
| `services/chat/chatEvents.js` | Socket, push, ligne de la page Notifications |
| `services/chat/chatRules.js` | Statuts ouverts, refus, aperçu, forme du message |
| `repositories/supabase/chats.repo.js` | Tables `chats`, `chat_messages` |
| `interface/chatFields.js`, `utils/validator/validateChat.js` | Payloads |
