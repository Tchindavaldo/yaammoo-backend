# Feature — Support (chat client)

Chat entre un client et l'equipe yaammoo, ouvert depuis **Settings → Contactez-nous**
cote frontend. Un fil peut concerner une boutique ou la plateforme.

> **Regle** : `fastfood_id` / `fastFoodId` **NULL = demande adressee a la
> plateforme yaammoo**. Le frontend affiche alors « yaammoo » en titre du fil,
> sinon le nom de la boutique.

Chaque fil renvoye porte **les deux interlocuteurs**, chacun servant de titre de
son cote : `fastFood` (`{ id, nom }` ou `null`) pour le client, et `client`
(`{ id, nom }`, nom reconstitue depuis `users.prenom` + `users.nom`) pour la
boutique. Les deux viennent de jointures dans `THREAD_SELECT`.

## Tables (migrations `034_support_threads.sql` + `035_support_threads_fks.sql`)

> ⚠️ Les jointures `fastfoods` / `users` du repository exigent de **vraies cles
> etrangeres** : sans elles PostgREST renvoie `PGRST200`. C'est l'objet de la
> migration 035, qui termine par `NOTIFY pgrst, 'reload schema'`.

| Table              | Colonnes                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `support_threads`  | `id`, `user_id`, `fastfood_id` (nullable), `topic`, `title`, `status`, `unread_count`, `support_unread_count`, `last_message`, `created_at`, `updated_at` |
| `support_messages` | `id`, `thread_id` (FK cascade), `author`, `text`, `created_at`                                                                                            |

- `topic` : `question` \| `probleme` \| `assistance` \| `suggestion` \| `discussion`
- `status` : `open` \| `pending` \| `closed`
- `author` : `user` \| `support`

## Routes (`/support`)

> **Toutes protégées** (`firebaseAuth` + `authorize`) — voir [staff.md](./staff.md).

| Verbe | Path                                           | Role                                                                                        |
| ----- | ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| GET   | `/support/threads?userId=`                     | Fils d'un client (sans messages), plus recent d'abord                                       |
| GET   | `/support/threads?fastFoodId=`                 | Fils recus par une boutique                                                                 |
| GET   | `/support/threads?scope=platform`              | Fils adresses a la plateforme yaammoo (back-office)                                         |
| POST  | `/support/threads`                             | Cree un fil **et son premier message** (`userId`, `topic`, `text`, `fastFoodId?`, `title?`) |
| GET   | `/support/threads/:id/messages`                | Messages du fil, ordre chronologique                                                        |
| POST  | `/support/threads/:id/messages`                | Message dans un fil existant (`userId`, `text`, `author?`)                                  |
| PATCH | `/support/threads/:id/status` | **Admin** : `{ status: open\|pending\|closed }` ; `open` rend la main a l'agent IA (il repond au dernier message sans reponse) |
| PATCH | `/support/threads/:id/read?side=user\|support` | Remet a 0 le compteur du cote indique (`user` par defaut)                                   |

`title` est le resume du fil : deduit de la premiere ligne du premier message
(tronquee a 60 caracteres) quand il n'est pas fourni.

## Compteurs de non-lus

Deux compteurs symetriques : `unread_count` (client) et `support_unread_count`
(boutique / back-office). Chaque message incremente celui d'en face et remet a
zero celui de son auteur, qui vient forcement de lire le fil.

| Message de | `unread_count` | `support_unread_count` |
| ---------- | -------------- | ---------------------- |
| `user`     | remis a 0      | +1                     |
| `support`  | +1             | remis a 0              |

## Socket

| Evenement         | Room           | Payload                                     |
| ----------------- | -------------- | ------------------------------------------- |
| `support.message` | `<userId>`     | `{ threadId, thread, message }`             |
| `support.message` | `<fastFoodId>` | idem, seulement si le fil vise une boutique |

Emis a chaque creation de fil et a chaque message (voir
`services/support/emitSupportMessage.js`). Une erreur d'emission est logguee
mais ne fait jamais echouer l'ecriture en base. Les fils sans boutique
(plateforme yaammoo) n'ont pas de room marchand : le back-office lit en HTTP.

## Push notifications

`services/support/notifySupportMessage.js`, appele apres chaque message :

| Message de                | Destinataire                                                |
| ------------------------- | ----------------------------------------------------------- |
| `user`                    | proprietaire de la boutique concernee (`fastfoods.user_id`) |
| `user`, fil sans boutique | agent IA du support (section ci-dessous), **aucune alerte WhatsApp systematique** |
| `support`                 | **personne** : aucune push, la reponse arrive par le socket (decision du 20/12/2026) |

Type `Support`, route `support/<threadId>` pour le deep-linking. Une erreur
d'envoi est logguee sans faire echouer l'ecriture.

## Agent IA du support (19/12/2026)

Fils **sans boutique** (clients et marchands qui ecrivent a yaammoo) : un agent IA repond
dans l'app (`services/support/ai/`, modeles `ai_models`, actif si `ai_enabled`). Il lit le fil
(30 derniers messages) et repond comme `support` (socket `support.message` **sans push**, decision du 20/12/2026 ; aucun
changement de format : les apps existantes l'affichent telle quelle).

- Outils : `my_orders` (5 dernieres commandes de la personne, statuts, sans montants) et
  `escalate_to_admin` : le fil passe en `pending` (en suspens) et la personne est prevenue que
  l'equipe repondra dans l'app. **Pas de WhatsApp par defaut** (decision du 19/12/2026 : pas
  des centaines de messages) ; le super-admin consulte les fils en suspens par son agent
  WhatsApp (`support_threads`, accueil) ou, plus tard, ses interfaces admin. Seul un cas
  **critique** (`urgent: true` : argent debite sans commande, securite...) envoie l'alerte
  WhatsApp directe aux super-admins (`alertAdmins`, avec `threadId`).
- Fil `pending` : l'agent **continue de repondre** (etat `enSuspens` dans son prompt : il aide sur le
  simple, ne re-escalade pas le meme sujet, rappelle qu'un humain repondra) : la personne ne parle
  jamais dans le vide. Rien n'est envoye sur WhatsApp.
- **Sortie du suspens** : `PATCH /support/threads/:id/status` `{ status: 'open' }` (admin), ou, par
  WhatsApp, l'agent admin (« reprends la main ») avec l'outil `support_resume` (sans confirmation).
  Le fil repasse `open` et, si le dernier message est celui de l'utilisateur, l'agent y repond tout de suite.
- La reponse de l'admin (WhatsApp, agent admin, action `support_reply`) revient dans le chat de l'app.
- IA coupee ou echec du modele : le fil passe en `pending` et la personne recoit un accuse unique
  (« Votre message est bien recu… ») ; sans alerte WhatsApp.
- Livraison sans scan ([orders.md](./orders.md)) : la question « Avez-vous bien reçu la commande ? » arrive
  dans un fil `Confirmation de réception` (message `support`). L'état de l'agent porte `questionsReception`
  (commandes `asked` du client) ; sa réponse claire est notée par l'outil `confirm_receipt`.
- Socket `support.typing` `{ threadId, typing }` (room `<userId>`) : « yaammoo ecrit… » pendant la redaction.

## Fichiers

```
src/
├── routes/supportRoutes.js
├── controllers/support/          # get/post threads, get/post messages, markRead
├── services/support/             # un service par operation + emitSupportMessage.js + notifySupportMessage.js
├── services/support/ai/          # agent IA : supportAgent.service, supportAgentPrompt, supportAgentTools
├── repositories/supabase/supportThreads.repo.js
├── interface/supportFields.js    # champs autorises + enums
└── utils/validator/validateSupport.js
```
