# Boutiques relais (troisième option, migration 108)

Le marchand n'utilise ni l'app ni le mode boutique WhatsApp. Un agent WhatsApp à part
(l'**agent relais**, chantiers suivants) lui commande comme un client pour le compte des
clients de l'app ; Yaammoo le paie par mobile money et notre livreur récupère la commande.
Cadrage complet : document « Yaammoo : troisième option, l'agent relais WhatsApp »
(décisions du 22 et 23/12/2026).

Ce fichier couvre le **socle serveur** (chantier 1). Agent relais, commandes et argent :
à venir.

## Ce qui est public, ce qui ne l'est pas

| Donnée | Où | Servie à l'app |
|---|---|---|
| Alias (nom affiché) | `fastfoods.name` | oui |
| Marqueur « restaurant partenaire » | `fastfoods.extra_data.relayShop = true` (champ `relayShop` de la boutique) | oui |
| Vrai nom, numéro WhatsApp du marchand | table `relay_shops` | **jamais** |

La boutique n'a ni `number` ni `whatsappNumber` : le numéro du marchand ne vit que dans
`relay_shops.merchant_phone` (E.164, unique).

## Création — `POST /fastfood/admin/relay` (admin)

Corps : `merchantPhone`, `alias` (requis), `realName`, `orderLeadTime`, `cities`,
`openTime`, `closeTime`, `platformDeliveryZones`, `platformExpressZones` ; tout autre champ
est refusé. Service : `services/relay/relayShop.service.js` (`createRelayShop`).

1. Numéro normalisé, refusé s'il est réservé à l'autre environnement (`wa_reserved_phones`).
2. Zones contrôlées comme `PATCH /fastfood/:id/delivery` (`buildDeliveryPatch`) : régime
   `platform` refusé sans zone (la course ne serait pas payée).
3. Refus `409` si le numéro a déjà une boutique relais, ou **déjà un compte Yaammoo** (son code
   de connexion partirait à l'administrateur, le compte serait bloqué pour son propriétaire).
4. Ligne `relay_shops` écrite d'abord (id de boutique généré), puis compte `ph_<numéro>`
   (`createPhoneAccount`, comme les livreurs ajoutés par WhatsApp), puis la boutique
   (`createFastfoodService`) : nom = alias, `pickupAllowed: false`, `orderLeadTime` = celui
   donné, sinon `relay_default_lead_minutes` (20). Enfin `deliveryBy: 'platform'`, zones et
   `relayShop: true`, puis `broadcastFastfoodViews`.
5. Réponse `201 { success, message, fastFood, relay }`.

La boutique est visible tout de suite (aucun masquage), dès son premier plat disponible.

`GET /fastfood/admin/relay` (admin) : liste (`fastFoodId`, `alias`, `merchantPhone`,
`realName`, `status`, `createdAt`).

## Connexion au compte d'une boutique relais

Tant que `relay_shops.status = 'alias'`, le code de connexion du numéro du marchand part au
numéro `settings_app.relay_login_code_phone` (l'administrateur), jamais au marchand
(`loginCodeTarget`, appelé par `services/auth/phoneAuth.service.js` aux deux étapes) :

- `POST /auth/phone/request` : délai de renvoi, envoi Bird et trace de coût sur le numéro de
  l'administrateur ; la réponse reste identique (`phoneNumber` = numéro du marchand) ;
- `POST /auth/phone/verify` : Bird vérifie le code sur le numéro de l'administrateur, puis la
  connexion ouvre le compte du marchand. Rien n'est marqué vérifié (ni `phoneVerified`, ni
  WhatsApp vérifié) : le numéro du marchand n'est pas prouvé par cette connexion ;
- `relay_login_code_phone` vide ou invalide : connexion refusée (« Connexion impossible pour ce
  numéro pour le moment »), avertissement dans les journaux.

Statut `claimed` (le marchand reprend sa boutique, à venir) : connexion normale, alias retiré.

## Heure limite des créneaux (tous les régimes)

`utils/validator/validateOrderLeadTime.js`, appelé par `postTransaction.service` AVANT le
paiement : une livraison au créneau (`delivery.status === true`, `type: 'time'`) dont l'heure
limite est passée est refusée (`400`, message clair). Heure limite = heure du créneau moins
`orderLeadTime` de la boutique ; boutique relais sans délai propre :
`relay_default_lead_minutes`. Boutique normale sans délai : aucun contrôle (comme l'app).
Heure de Douala (UTC+1). Express et retrait : non concernés.

Raison : l'app ne vérifie qu'au CHOIX du créneau ; un client qui paie après l'heure limite
passait. Pour une boutique relais, l'agent envoie au marchand les commandes d'un créneau à
son heure limite : une commande arrivée après ne serait jamais transmise.

## Réglages (`settings_app`, migration 108)

| Clé | Défaut | Rôle |
|---|---|---|
| `relay_login_code_phone` | `""` | numéro qui reçoit les codes des comptes relais ; saisi en base, jamais dans le dépôt ; `""` = connexion refusée |
| `relay_default_stock` | `20` | stock d'un plat créé par l'agent relais (migration 109) |
| `relay_default_lead_minutes` | `20` | délai de commande en avance d'une boutique relais sans délai propre |
| `home_min_available_menus` | passé à `0` | une boutique paraît au home dès son premier plat disponible ; sans plat, elle reste absente ([fastfood-pagination.md](./fastfood-pagination.md)) |

Lecture : `settings.service.getRelaySettings()`. Modification : `PATCH /settings/<clé>`.

## Livraison validée par le QR du client seulement

Comme une boutique WhatsApp : `delivering -> delivered` sans QR est refusé
(`updateOrders.service.js`, `relayShop === true`). Le livreur valide en
scannant le QR du client ; l'app lui montre « Scanner » au lieu de « Terminer »
(frontend, `driver/hooks/useShopScanOnly.ts`, lu sur `GET /fastFood/:id`).

## Agent relais : création de la boutique (migration 109)

Agent WhatsApp **à part** (`services/relay/`), même boucle que les autres agents
(`ai/agentLoop.js`), même journal (`wa_conversation_messages`, auteur `relay`).

1. **Création par le super-administrateur** : il donne à l'agent admin le numéro du
   marchand, l'alias, les créneaux et prix de chaque zone (et l'express), le délai.
   Action `relay_create` (boutons Confirmer / Annuler, `adminActions.service.js`) :
   `checkRelayShop` avant de proposer, puis `createRelayShop` et `requestMenu`.
2. **Premier message** (`relayMenu.service.requestMenu`) : « Bonjour, quel est le menu du
   jour ? ». Hors fenêtre de 24 h (premier contact), Meta refuse le message libre :
   template `yam_relais_menu_jour` (même texte, aucun paramètre), à soumettre une fois par
   numéro WhatsApp : `node scripts/submit-relay-template.js` sur la machine Fly.
   `menu_state` -> `menu_requested`.
3. **Réponse du marchand** (`relayAgent.service.js`) : texte libre ou photo d'un numéro de
   `relay_shops` (statut `alias`, ni admin ni boutique WhatsApp), après l'agent admin et
   avant l'agent de recrutement. Photo : rangée dans le storage (`merchantImages.js`) et
   montrée au modèle. L'agent parle comme un client ; s'il est questionné, il dit être
   l'assistant de Yaammoo et propose qu'un membre de l'équipe appelle (`alert_admin`).
   Il ne prétend jamais être une personne.
4. **Liste à confirmer** : `propose_menu` contrôle chaque plat (nom, prix lisible,
   `validateMenuPrices`), écarte ceux déjà présents, garde la liste dans
   `relay_shops.pending_menu` (`menu_proposed`) ; l'agent la récapitule au marchand.
5. **Création** : sur son « oui », `confirm_menu` -> `createMenus` : liste close AVANT
   d'agir (`menu_created`, un second « oui » ne recrée rien), plats créés par
   `postMenuService` avec l'image provisoire (`ai_default_menu_image_url`) et le stock
   `relay_default_stock` (20, le marchand ne le donne pas). Un plat déjà présent est gardé
   tel quel : les menus ne sont jamais supprimés ; de nouveaux plats annoncés plus tard
   repassent par la même liste.
6. **Alerte** au super-administrateur (`alertAdmins`, source `merchant`) : boutique
   créée, plats, photos à ajouter.

Suivi par l'agent admin : `relay_list` (boutiques relais et état du menu),
`relay_conversation` (30 derniers messages avec le marchand).

Pas encore : notes vocales du marchand relais (non écoutées), commandes.

## À venir (chantiers suivants)

- Part du livreur relais (60 % de la course, réglable) : chantier argent, avec
  [money-rules.md](./money-rules.md).
- Agent relais, commandes : groupées à l'heure limite, relances, bascule vers une autre
  boutique, paiement du marchand dès la disponibilité confirmée.

## Fichiers

```
schema/migrations/108_relay_shops.sql
src/repositories/supabase/relayShops.repo.js
src/services/relay/relayShop.service.js         création, liste, loginCodeTarget
src/controllers/relay/relayShop.controller.js
src/routes/fastfoodRoutes.js                    POST / GET /fastfood/admin/relay
src/routes/docs/fastfoodRoutes.docs.js          Swagger
src/utils/validator/validateOrderLeadTime.js    heure limite au paiement
src/services/auth/phoneAuth.service.js          code des comptes relais
schema/migrations/109_relay_agent.sql           état du menu, relay_default_stock
src/services/relay/relayAgent.service.js        agent relais (aiguillage, consignes)
src/services/relay/relayAgentTools.js           propose_menu, confirm_menu, alert_admin
src/services/relay/relayMenu.service.js         premier message, liste, création des plats
src/services/whatsapp/admin/adminActions.service.js  action relay_create
src/services/whatsapp/admin/adminTools.js       relay_list, relay_conversation
scripts/submit-relay-template.js                template yam_relais_menu_jour
```
