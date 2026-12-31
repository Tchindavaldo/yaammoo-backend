# Bonus Netflix — comptes livrés automatiquement (Qezaly)

> **Prérequis** : [bonus.md](./bonus.md) et [bonus-lifecycle.md](./bonus-lifecycle.md).
> Contrat complet côté Qezaly : `qezaly-backend/API.md`, section « Partenaires ».

Les comptes Netflix appartiennent à **Yaammoo**. Qezaly ouvre, paie (carte, offre Mobile, 1 mois)
et sécurise les comptes. Il ne reçoit **ni nom, ni numéro, ni identifiant de client** : seule la
base Yaammoo sait qui utilise quel compte. Un compte sert à plusieurs clients, **l'un après
l'autre**, jamais à deux en même temps.

## Quels bonus

`isAutomaticNetflix` : `type = netflix`, bonus de la plateforme (`fastFoodId` null),
`requiresRewardCredentials`, critère autre que `status_view` (l'administrateur regarde d'abord la
vidéo), et Qezaly configuré (`QEZALY_*`, [config-secrets.md](./config-secrets.md)). Sinon :
livraison à la main, inchangée. Le client a tout le compte : `requiresProfile = false`.

Les anciennes réclamations en attente ne partent jamais toutes seules : seule une **nouvelle**
réclamation peut débiter la carte.

## Plafond mensuel (décision du 31/12/2026, migration 124)

`settings_app.netflix_bonus_monthly_cap` (20, modifiable à chaud, 0 = aucun) : réclamations de
bonus Netflix automatiques par mois, au calendrier du Cameroun (`monthlyCap.service`). Contrôlé dans
`claimBonus`, avant toute écriture : au-delà, 409 « réclamez-le à partir du 1er … », rien n'est
consommé et le client réclame le mois suivant. Les prolongations d'un client déjà servi ne comptent
pas ; la livraison à la main non plus. L'administrateur est prévenu quand la dernière place est prise.
Deux réclamations à la même seconde peuvent dépasser le plafond d'une unité.

## Vie d'un compte (`netflix_accounts`, migration 123)

| État | Sens | Suite |
|---|---|---|
| `preparing` | Réservé à une réclamation, abonnement en cours | Actif : accès envoyés au client → `in_use` |
| `in_use` | Chez un client jusqu'à `ends_at`, prolongé si besoin | Fin du bonus : client prévenu → `securing` |
| `securing` | Nouveau mot de passe, tous les appareils déconnectés | Fait → `free` ; 3 échecs → `blocked` |
| `free` | Prêt pour un autre client | Réservé par la prochaine réclamation |
| `blocked` | Non sécurisé : jamais redonné | Administrateur prévenu |

**Choix du compte** (`assignAccount.service`), un compte libre passant toujours avant un nouveau :

| Compte libre | Exemple (bonus de 30 jours) | Ce qui se passe |
|---|---|---|
| Payé pour tout le bonus | 31 jours restants | Donné tel quel, aucun débit |
| Trop court, plus de 7 jours restants | 23 jours restants | Donné tout de suite, puis **prolongé d'un mois** 7 jours avant la coupure |
| 7 jours ou moins, ou terminé | 5 jours restants | **Réabonné d'abord** (les 5 jours sont gardés), puis donné |
| Aucun | | Nouveau compte |

**Prolongation** (`extendAccount.service`) : même compte, même e-mail, un mois de plus, répétée tant
que l'abonnement finit avant le bonus. Le renouvellement n'étant pas encore
coupé, Netflix débite et prolonge tout seul ; s'il l'était, l'agent réabonne. 7 jours : Qezaly refuse de réabonner plus tôt. Si le mot de passe a changé, le
client reçoit le nouveau. Les jours restants après le bonus servent au client suivant.

- `ends_at` = fin du bonus, **au plus tard un jour avant la fin payée** (`bonusEnd`). Ce jour-là : mot
  de passe changé et tous les appareils déconnectés, avant que le client puisse relancer l'abonnement
  avec notre carte. Un mois payé exprès pour lui vaut « 1 mois » même s'il est plus court que le bonus
  (3 jours au plus, février) : le client a environ 29 jours sur un mois de 31, 27 en février.
- La fin payée (`paid_until`) est la date affichée par Netflix, lue par l'agent de Qezaly à l'activation.
  `ends_at` est écrite dans la réclamation (`validityEndsAt`) : `expiresAt`, lu par l'app, la suit.
- Renouvellement chez Netflix : coupé par Qezaly **2 jours avant la fin payée**, pas dès l'activation.
- Débit unique : `order_reference` (tirée au hasard) est renvoyée telle quelle à chaque réessai.
- `updateFrom(id, état attendu, …)` : deux traitements ne prennent jamais le même compte.
- `netflix_account_uses` garde qui a utilisé quel compte, et quand. Le mot de passe n'est que dans
  la réclamation du client, comme pour une livraison à la main.

## Code

| Fichier | Rôle |
|---|---|
| `services/netflix/assignAccount.service.js` | Réclamation → réserve un compte |
| `services/netflix/monthlyCap.service.js` | Plafond du mois |
| `services/netflix/accountLifecycle.service.js` | `advanceAccount` : fait l'étape suivante, rejouable |
| `services/netflix/extendAccount.service.js` | Abonnement plus court que le bonus : un mois de plus |
| `services/netflix/accountEvents.service.js` | Événements reçus → notification au client |
| `services/netflix/qezaly.client.js` | Appels signés, vérification de signature |
| `services/bonus/deliverCredentials.service.js` | Remise des accès, commune avec la livraison à la main |
| `utils/netflixAccountsJob.js` | Toutes les 10 min : fins de bonus, prolongations, réessais, événements perdus |

Backend de test en auto-stop : la tâche ne tourne que machine allumée.

## Webhook `POST /qezaly/webhook`

Signature : `X-Partner-Signature: sha256=HMAC_SHA256(secret, "<X-Partner-Timestamp>.POST./qezaly/webhook.<corps brut>")`,
5 minutes maximum. Même calcul pour nos appels, avec `X-Partner` et le chemin complet (`/api/partners/…`).
Réponses : 200 `{ success, handled }`, 400, 401, 500 (Qezaly renvoie, 3 essais).

| `event` | Effet |
|---|---|
| `account.changed` | Relit le compte chez Qezaly et avance (en arrière-plan) |
| `account.code` | Code ou lien de connexion → push au client **qui a le compte en ce moment** |
| `account.reminder` | Étapes 1 et 2 → push, si le bonus finit avec l'abonnement (écart de 3 jours au plus). Étape 3 ignorée : la fin du bonus est annoncée par `accountLifecycle` |

Compte chez personne (`free`, `securing`…) : rien n'est envoyé. Un code n'est jamais journalisé.

## Alertes au super-administrateur (WhatsApp, source `netflix`)

- Netflix bloque l'ouverture ou le réabonnement (une alerte ; réparé dans Qezaly, la livraison repart seule).
- Netflix refuse la prolongation du compte d'un client en cours.
- Qezaly ne répond pas après 3 essais pour un client qui attend ou à prolonger, ou 24 h après la fin d'un bonus.
- Remise à zéro impossible après 3 essais.
- Aucun compte n'a pu être préparé : livrer à la main.
- Plafond du mois atteint.
