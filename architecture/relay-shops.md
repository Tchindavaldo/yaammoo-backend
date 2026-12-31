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
| Autres points de vente (numéro, adresse, quartiers) | table `relay_outlets` | adresse et position, au livreur de la commande seulement |

## Livraison : une seule grille par ville (décision du 25/12/2026)

`settings_app.relay_delivery_grid` (migration 119, `services/relay/relayGrid.js`) :
`{ "Yaoundé": { ouverture, fermeture, delai, creneaux, express, lieux: { quartier: prix } } }`.

- Posée **à la lecture** sur chaque boutique relais de la ville (`fastfoods.repo`) : les zones
  enregistrées sur la boutique ne servent que si sa ville n'a pas de grille. Changer la grille
  change toutes les boutiques relais d'un coup (signal `fastfoodsChanged`).
- Les départs qui ne sont pas après l'ouverture de la boutique (`openTime`) sont retirés pour elle seule
  (`openSlots`) : ouverte à 11:00, elle n'a pas le départ de 10:00 (décision du 28/12/2026).
- Modifiée par l'agent admin (`relay_grid`, avec Confirmer) ou `PATCH /settings/relay_delivery_grid`
  (type `grid`, contrôlé). Seul `delai` / `ouverture` / `fermeture` est recopié à la création.
- **Prix** : composé comme chez une boutique qui livre elle-même (marge par palier, arrondi vers
  le haut), course payée **à part** au tarif de la grille, express au tarif réel. La boutique
  reste `deliveryBy: 'platform'` : la course va au livreur et à la plateforme
  ([money-rules.md](./money-rules.md)).
- Prix de menu : pas de contrôle « prix refusé » (`menuPriceGuard`), le prix est celui du restaurant.

La boutique n'a ni `number` ni `whatsappNumber` : le numéro du marchand ne vit que dans
`relay_shops.merchant_phone` (E.164, unique).

## Création — `POST /fastfood/admin/relay` (admin)

Corps : `merchantPhone`, `alias` (requis), `realName`, `orderLeadTime`, `cities`,
`openTime`, `closeTime`, `platformDeliveryZones`, `platformExpressZones` (ces deux-là : ville sans grille seulement) ; tout autre champ
est refusé. Service : `services/relay/relayShop.service.js` (`createRelayShop`).

1. Numéro normalisé, refusé s'il est réservé à l'autre environnement (`wa_reserved_phones`).
2. Zones de la grille de la ville (`cities[0]`, absente = seule ville de la grille), contrôlées comme `PATCH /fastfood/:id/delivery` (`buildDeliveryPatch`) : régime
   `platform` refusé sans zone (la course ne serait pas payée).
3. Refus `409` si le numéro a déjà une boutique relais, ou **déjà un compte Yaammoo** (son code
   de connexion partirait à l'administrateur, le compte serait bloqué pour son propriétaire).
4. Ligne `relay_shops` écrite d'abord (id de boutique généré), puis compte `ph_<numéro>`
   (`createPhoneAccount`, comme les livreurs ajoutés par WhatsApp), puis la boutique
   (`createFastfoodService`) : nom = alias, `pickupAllowed: false`, `orderLeadTime` = celui
   donné, sinon celui de la grille, sinon `relay_default_lead_minutes` (20). Enfin `deliveryBy: 'platform'`, zones et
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

Statut `claimed` (passage en pro, ci-dessous) : connexion normale, code au numéro du gérant.

## Passage en pro (décision du 28/12/2026)

Action `relay_claim { boutique }` du super agent admin, confirmée (`relay/relayClaim.service.js`) :

- `relayShop: false`, `deliveryBy: 'fastfood'` : le **restaurant livre** par défaut, avec ses propres
  zones (vides au départ : aucune livraison avant qu'il les entre). L'administrateur passe en
  livraison Yaammoo comme pour toute boutique (`PATCH /fastfood/:id/delivery`, ou
  `platform_delivery_all`) : les zones de la grille sont enregistrées sur la boutique au passage ;
- statut `claimed` : codes au numéro du gérant, l'agent relais ne lui écrit plus ;
- téléphones connectés pendant le relais : sessions révoquées (jeton en cours valable 1 h au plus),
  notifications retirées ;
- gardés : nom, plats, photos, commandes, solde (montré avant de confirmer). Aucun message au gérant.

Refusé avec une commande en cours, un paiement commencé depuis moins d'une heure, ou un solde
négatif dû à un remboursement (coût de Yaammoo en relais, il bloquerait la boutique normale).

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
| `relay_packaging_price` | `200` | emballage ajouté aux plats d'une boutique qui n'en propose pas, gardé par la plateforme (migration 122, 0 = aucun) |
| `relay_driver_share_percent` | `60` | part de la course du livreur relais (migration 110) |
| `relay_reminder_minutes` / `relay_switch_minutes` / `relay_cancel_minutes` / `relay_followup_minutes` | `5` / `10` / `15` / `10` | délais de l'agent relais (migration 110) |
| `relay_client_choice_minutes` | `20` | temps laissé au client pour choisir un plat de remplacement, puis annulation et remboursement (migration 126). ⚠️ Réglage posé d'avance : la proposition de plats au client n'est pas encore codée |
| `relay_default_lead_minutes` | `20` | délai de commande en avance d'une boutique relais sans délai propre |
| `home_min_available_menus` | passé à `0` | une boutique paraît au home dès son premier plat disponible ; sans plat, elle reste absente ([fastfood-pagination.md](./fastfood-pagination.md)) |

Lecture : `settings.service.getRelaySettings()`. Modification : `PATCH /settings/<clé>`.

## Livraison validée par le QR du client seulement

Comme une boutique WhatsApp : `delivering -> delivered` sans QR est refusé
(`updateOrders.service.js`, `relayShop === true`). Le livreur valide en
scannant le QR du client ; l'app lui montre « Scanner » au lieu de « Terminer »
(frontend, `driver/hooks/useShopScanOnly.ts`, lu sur `GET /fastFood/:id`).

Restaurant venu du démarchage (migration 115, [whatsapp-outreach.md](./whatsapp-outreach.md)) :
`relay_create` est refusé après un STOP.

## Boutique au vrai nom, avant sa confirmation (décision du 25/12/2026)

La boutique reste en mode relais, mais l'`alias` est d'abord le **vrai nom** du restaurant. Ordre :
`relay_create`, `relay_menu`, puis `relay_confirm { boutique }` : message fixe
(`outreachTexts.shopReady`) avec le lien (`settings_app.shop_link_base_url` + id, défaut dans
`settings.keys.js`), les commandes sur WhatsApp et le paiement Mobile Money quand il confirme une
commande ; boutons Oui / Non. Refusé sans plat créé, hors fenêtre de 24 h, ou si l'accord est déjà donné.

- Tant qu'il n'a pas donné son accord (`menu_consent_at`), le démarchage garde la conversation
  (réponses validées par l'administrateur), sauf commande en cours : `relay/relayOwner.js`.
- Oui : accord daté, l'agent relais prend la suite. Non ou STOP : plus aucun message et boutique
  masquée (`hidden_fastfood_ids`). ⚠️ La boutique est commandable dès ses premiers plats, avant sa réponse.

## Menu déjà reçu (décision du 25/12/2026)

Le super-administrateur décide ; l'agent de démarchage ne fait que rapporter
(`whatsapp/admin/relayAdmin.js`).

- `relay_create` : si le restaurant a envoyé des photos, un PDF (ou un texte avec des prix) dans les 14
  derniers jours, aucun message ne lui est envoyé (pas de « quel est le menu du jour ? »).
- `relay_menu { boutique, seulement?, plats? }` : chaque photo est lue à part par plusieurs
  modèles de familles différentes (`relay/receivedMenu.service.js`) : prix majoritaire, et tout
  désaccord est signalé « à vérifier ». Un menu PDF est lu en entier par les Gemini de
  `ai_audio_models` (`receivedPdf.pdfModels`), avec le même vote. Les plats sont contrôlés (`relayMenu.checkPlats`), la liste
  complète est montrée, puis Confirmer / Annuler. La liste montrée est exactement celle créée. Pages
  non lues et plats écartés sont dits. Boutique sous un autre nom et sans accord : le nom du
  restaurant est retiré des plats.

### Plats, boissons, extras (`relay/menuSorting.js`)

Une ligne de la carte n'est pas toujours un plat (vécu le 25/12/2026 : 14 boissons et 2 portions
de frites créées comme plats chez la première boutique). Chaque ligne a un `type` :

| `type` | Quoi | Où |
|---|---|---|
| `plat` | le reste, combos et desserts compris | `menus`, avec une `category` jamais vide |
| `boisson` | tout ce qui se boit | `fastfoods.drinks` (`menuIds: null` = proposée avec chaque plat) |
| `extra` | accompagnement, supplément, sauce | `menus.extra` de chaque plat (« Suppléments pizza » : pizzas seulement) |

- Type : rubrique claire, puis nom, puis avis majoritaire des modèles (`sortLine`). Le type donné par
  l'administrateur (`relay_menu { plats: [{ nom, type, … }] }`) l'emporte. Emballage ou gamelle avec un prix : extra (voir « Emballage »).
- Catégorie (`categoryOf`) : `Poulet`, `Burger` ou `Pizza` (valeurs exactes des onglets du home), sinon
  la rubrique sans « Nos » (« Shawarmas ») ; rubrique vague (« Menus composés ») : aliment principal lu.
- Boisson ou extra à plusieurs tailles : une entrée par taille (« Coca (1 l) »).
- Enregistrement (`createMenus`) : boissons, extras des plats déjà présents, puis plats.

## Agent relais : création de la boutique (migration 109)

Agent WhatsApp **à part** (`services/relay/`), même boucle que les autres agents
(`ai/agentLoop.js`), même journal (`wa_conversation_messages`, auteur `relay`).

1. **Création par le super-administrateur** : il donne à l'agent admin le numéro du
   marchand et le nom de la boutique ; zones, prix, créneaux et délai viennent de la grille.
   Action `relay_create` (boutons Confirmer / Annuler, `admin/relayAdmin.js`) :
   `checkRelayShop` avant de proposer, puis `createRelayShop` et `requestMenu`
   (sauf menu déjà reçu).
2. **Premier message** (`relayMenu.service.requestMenu`) : « Bonjour, quel est le menu du
   jour ? ». Hors fenêtre de 24 h (premier contact), Meta refuse le message libre :
   template `yam_relais_menu_jour` (même texte, aucun paramètre), à soumettre une fois par
   numéro WhatsApp : `node scripts/submit-relay-template.js` sur la machine Fly.
   `menu_state` -> `menu_requested`. Sur le test (23/12/2026), Meta a approuvé ce modèle
   mais l'a classé MARKETING (plus cher, peut ne pas être livré : limite par destinataire,
   désabonnement). Modèle refusé ou non livré : alerte aux super-administrateurs
   (`onTemplateFailed`), la boutique reste `menu_requested`.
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

## Commandes passées par l'agent relais (migration 110)

Table `relay_order_requests` : une ligne par commande et par boutique essayée (états
`waiting`, `sent`, `confirmed`, `ready`, `switched`, `cancelled` ; une seule ouverte par
commande). Code : `services/relay/relayOrders.service.js`, job `utils/relayOrdersJob.js`
(chaque minute, démarré par `server.js`).

1. **Commande payée** (`merchantOrders.notifyNewOrders`, boutique `relayShop`) : mise en
   attente jusqu'à l'**heure limite** = heure du créneau − délai de la boutique (sinon
   `relay_default_lead_minutes`). Express : envoyée tout de suite.
2. **Envoi** : un message par créneau au marchand, comme un client : « Bonjour, je voudrais
   commander : Commande n°… : 2X Poulet DG … Notre livreur passera récupérer à votre
   boutique avec ce numéro de commande. C'est disponible ? ». Hors fenêtre de 24 h :
   template `yam_relais_commande` (liste sur une ligne). Demandes prises en base avant
   l'envoi (une machine envoie).
3. **Sans réponse** (délais `relay_*_minutes`) : relance à +5 min ; à +10 min, si une autre
   boutique relais convient, annulation chez lui et bascule ; à +15 min depuis le premier
   envoi (+5 min après la bascule) : annulation et remboursement du client
   (`cancelByFastFood`). Jamais deux marchands en attente ; une réponse tardive reçoit
   « commande annulée » (l'agent voit les commandes closes).
4. **Boutique de remplacement** (`findAlternative`) : boutique relais au menu créé, même
   zone et même créneau (ou zone express), même plat (même taille), écart de prix brut ×
   quantité (emballage compris) ≤ marge de la commande, sans autres extras ni boissons. **Bascule** : reprise
   `merchant_debit` sur la première boutique et `merchant_credit` du même montant sur la
   seconde (même réseau, `reason: relay_switch`), commande rattachée à la nouvelle boutique
   et à son plat (`relaySwitchedFrom`), nouvelle demande (tentative suivante, `price_delta` = écart).
5. **Réponses du marchand** (outils de l'agent relais) :
   - `commande_disponible { commande, numeroPaiement }` : après la confirmation du numéro
     Mobile Money (un nouveau numéro est ajouté aux `payout_numbers` de la boutique), la
     commande passe « en cours » et le marchand est **payé tout de suite**
     (`relayPayout.service`, ci-dessous). Le premier qui confirme gagne.
   - `commande_prix { commande, prixUnitaire }` : écart dans la marge de la commande =
     accepté (`price_delta`, prix du plat mis à jour pour la suite) ; sinon bascule ou
     annulation.
   - `commande_indisponible` : bascule ou annulation.
   - `commande_prete` : « terminée » ; le livreur de la plateforme prend la suite et valide
     au QR du client (bouton « Scanner »).
6. **Suivi** : commande confirmée, « La commande n°… est prête ? » toutes les 10 min.

Les relances, annulations et suivis partent en message libre seulement si la fenêtre de
24 h est ouverte. ⚠️ Le job tourne tant que la machine tourne (auto-stop du serveur de
test : rien ne part pendant qu'elle dort).

## Plusieurs points de vente (décision du 31/12/2026, migration 125)

Une seule boutique dans l'app. Le point **principal** reste dans `relay_shops` (numéro) et `fastfoods`
(adresse, position) ; les autres sont dans `relay_outlets` (nom, adresse, position, numéro, quartiers
servis, actif), table privée saisie en base. Code : `services/relay/relayOutlets.service.js`.

- **Choix** : le point qui sert le quartier du client (`zones`, noms de `relay_delivery_grid`), sinon le
  principal. Un message par créneau **et par point**. Le point d'une commande est le numéro de sa
  demande (`relay_order_requests.merchant_phone`).
- **Sans réponse à +10 min, ou plat indisponible** : autre point de la même boutique d'abord (mêmes prix,
  crédit inchangé), +5 min, puis une autre boutique relais si une convient, +5 min, puis annulation et
  remboursement (20 min en tout). Une commande ne change de **boutique** qu'une fois. Prix hors
  marge : directement une autre boutique, les points ont les mêmes prix.
- **Réponses** : le numéro d'un point est reconnu par l'agent relais comme celui de la boutique
  (`relayOfPhone`). Il ne donne pas accès à son compte (`loginCodeTarget` : point principal seul).
- **Livreur** : `pickup` de `GET /driver/tracking/:orderId` = adresse et position du point choisi.
- **STOP** d'un point secondaire : ce point est désactivé, la boutique reste visible.

## Argent d'une boutique relais (money-rules.md §3)

- **Marchand payé à la confirmation** (`relayPayout.service.payRelayMerchant`), pas au
  scan : montant = crédit marchand de la commande (posé au paiement) + `price_delta`.
  Supplément > 0 : d'abord une transaction `platform_transfer` vers la boutique, plafonnée
  à la marge de CETTE commande (comptée dans « versé » de la part plateforme). Écart < 0
  (remplaçante moins chère) : versé en moins, la différence reste sur le portefeuille de
  la boutique relais. Retrait MobileWallet sur le numéro confirmé (même réseau 0 F,
  interréseau : frais pris sur le montant), un seul par commande (`withdrawals.order_id`).
  Échecs dans `app_errors` (scope `relay_payout`).
- **Livreur** : à la livraison (QR), `relay_driver_share_percent` % de la course (60),
  arrondi à l'unité inférieure (`creditDriver.service`) ; le reste (`extra_data.platformKept`
  de la transaction `driver_credit`) est compté dans la part plateforme (`keptCourses`).
- **Annulation** d'une commande relais : même chemin qu'un refus de boutique ; la reprise
  sur le portefeuille de la boutique relais est un coût de la plateforme (compte tenu par
  Yaammoo) : `merchantDebtGuard` ne bloque pas une boutique relais.

## Photos des plats par l'agent admin

Le super-administrateur envoie sur WhatsApp les photos d'un plat, une à une ou plusieurs
d'affilée (`adminAgent.onAdminImage` : rangées dans le storage, montrées au modèle). L'agent
demande la boutique et le plat si besoin (`find_shop`, `shop_menus`), puis
`set_menu_photos { fastFoodId, plat, images, mode }` : `ajouter` (à la suite des vraies
photos, la photo provisoire est remplacée) ou `remplacer`, 3 photos au plus. Seules les
photos reçues de cet administrateur ces 3 derniers jours sont acceptées. Vaut pour toute
boutique, relais ou non.

## Emballage (décision du 25/12/2026, migration 122)

`services/relay/packaging.js`. Chaque plat d'une boutique relais porte un **emballage** dans ses
extras, `auto: true` : l'app le coche d'avance (le client peut le décocher). Compté une fois par
commande, comme tout extra, quelle que soit la quantité.

| La boutique | Extra affiché | Pour le restaurant |
|---|---|---|
| propose un emballage (carte, liste donnée) | le sien, à son prix habillé des frais | son prix, avec ses plats |
| n'en propose pas | `relay_packaging_price` (200 F, 0 = aucun), ajouté **à la lecture**, `rawPrice: 0` | 0 F, et rien ne lui en est dit (`forShop`) : tout va à la plateforme (moins les frais de paiement) |

- **Réserve** : le restaurant annonce un prix d'emballage pendant une commande ->
  `commande_emballage` (`relayPackaging.service`) : pris sur la marge de cette commande (qui
  contient les 200 F), versé avec son paiement ; hors marge : autre boutique ou annulation, comme
  un prix plus cher. Son prix est ensuite posé sur ses plats : la prochaine commande le facture.
- Prix et emballage annoncés sont **cumulés** face à la marge, et figés en `rawPrice` sur la
  commande : répétés, ils ne comptent qu'une fois.
- Reconnu par son nom (`isPackaging` : emballage, gamelle, barquette, sac plastique).
- **Remplacement** : l'emballage ne bloque plus la bascule ; l'écart de prix en tient compte.

## Notes vocales du marchand relais (décision du 23/12/2026)

Mêmes notes vocales que les boutiques WhatsApp (`ai/voiceNotes.js`, whatsapp-ai.md) : le
numéro d'une boutique relais encore en alias (`relay_shops.status = 'alias'`) est connu.
Bien entendue, la transcription part à l'agent relais comme un message écrit
(disponibilité, prix, « c'est prêt », numéro de paiement). En cas de doute : **pas de
boutons Confirmer / Corriger** (le marchand croit parler à un client), l'agent répond
« Pardon, je n'ai pas bien entendu. Vous pouvez répéter ou l'écrire ? » ; journal
« [vocal non compris] … ».

## Annulation par le client (décision du 23/12/2026, `services/relay/relayCancel.js`)

Le marchand est payé dès qu'il confirme : aucune demande d'annulation possible.

- **Avant l'envoi au marchand** (demande `waiting`, heure limite pas encore atteinte) :
  annulation directe, règle client (order-cancel.md) ; la demande relais est close
  (`cancelled`) avant, pour qu'aucun envoi ne parte. Pas de demande au marchand.
- **Une fois passée au marchand** (demande `sent`, `confirmed`, `ready`, ou basculée) :
  refus 409 « Cette commande est déjà passée au restaurant : elle ne peut plus être
  annulée. », au devis (`GET /order/cancel-quote`, code `relay_order_sent`) comme au
  `PUT /order cancelByUser`.
- À l'envoi, la commande reçoit `relaySentAt` (extra_data) et part au client
  (`userOrderUpdated`) : l'app remplace « Annuler la commande » par ce message.
- Annulation par Yaammoo (silence, plat indisponible sans remplacement) : inchangée,
  `cancelByFastFood`, remboursement complet.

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
src/services/relay/relayCancel.js               annulation client (avant / après envoi)
src/services/whatsapp/ai/voiceNotes.js          notes vocales (marchand relais inclus)
src/services/relay/relayAgentTools.js           propose_menu, confirm_menu, alert_admin
src/services/relay/relayMenu.service.js         premier message, liste, création des plats
src/services/whatsapp/admin/relayAdmin.js  actions relay_create, relay_grid, relay_menu et relay_confirm
schema/migrations/125_relay_outlets.sql         autres points de vente
src/repositories/supabase/relayOutlets.repo.js
src/services/relay/relayOutlets.service.js      point d'une commande, d'un numéro
src/services/relay/relayOwner.js            agent relais ou démarchage ; masquage après refus
src/services/relay/receivedMenu.service.js  menu déjà reçu, lu photo par photo
src/services/relay/menuSorting.js           tri plat / boisson / extra, catégorie
src/services/whatsapp/admin/adminTools.js       relay_list, relay_conversation
scripts/submit-relay-template.js                templates yam_relais_menu_jour, yam_relais_commande
schema/migrations/110_relay_orders.sql          relay_order_requests, délais, part livreur
src/repositories/supabase/relayOrders.repo.js
src/services/relay/relayOrders.service.js       heure limite, relances, bascule, réponses
src/services/relay/relayPayout.service.js       versement à la confirmation
src/utils/relayOrdersJob.js                     job chaque minute
src/services/transaction/creditDriver.service.js  part du livreur relais
src/repositories/supabase/platformShare.repo.js  keptCourses
src/services/order/merchantDebtGuard.service.js  boutique relais jamais bloquée
src/services/whatsapp/admin/adminTools.js        shop_menus, set_menu_photos
```
