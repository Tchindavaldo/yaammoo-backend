# Feature — Tarification (hub)

## Rôle

Composer le **prix affiché** au client à partir du prix réel du fastfood, de la
livraison et de la marge Yaammoo — sans jamais gonfler un prix en base.

> **Règle centrale : le prix affiché est CALCULÉ, le prix réel est STOCKÉ.**
> Même principe que `isMarchand` : la donnée métier est dérivée à la lecture.

---

## Où lire quoi

Ce fichier ne couvre que la **composition du prix** et les **réglages**. Pour le
reste, aller directement dans le module concerné — ne pas chercher ici :

| Sujet                                                                | Fichier                                                  |
| -------------------------------------------------------------------- | -------------------------------------------------------- |
| Qui livre (`fastfood` / `platform`), arrondi au pas, grille, cascade | [pricing-delivery-modes.md](./pricing-delivery-modes.md) |
| Régime PLATEFORME en détail : fondu, bandes de marge, gratuité, express | [pricing-platform-delivery.md](./pricing-platform-delivery.md) |
| Régime FASTFOOD : risque de marge, plafond de course, pertes acceptées | [pricing-margin-risk.md](./pricing-margin-risk.md)       |
| Commission agrégateur, frais de retrait, groupement par boutique     | [pricing-fees.md](./pricing-fees.md)                     |
| `order_settlements` / `order_deliveries`, à emporter, déclenchement  | [pricing-settlement.md](./pricing-settlement.md)         |
| Recalcul serveur du montant payé (`validatePaymentAmount`)           | [payment-amount-check.md](./payment-amount-check.md)     |
| Campagne / bonus livraison offerte                                   | [bonus.md](./bonus.md)                                   |
| **Ce que coûte une livraison offerte** — cas dépliés, quand on perd  | [pricing-free-delivery-cost.md](./pricing-free-delivery-cost.md) |
| Portefeuille marchand, retraits                                      | [wallet.md](./wallet.md)                                 |
| Champs commande, `deliveryGroupId` / `courseBilled`                  | [orders.md](./orders.md)                                 |

---

## Routes

| Méthode | Endpoint            | Contrôleur                   | Protégé         | Rôle                                            |
| ------- | ------------------- | ---------------------------- | --------------- | ----------------------------------------------- |
| GET     | `/settings/pricing` | `getPublicPricingController` | Non             | Réglages tarifaires publics (**sans la marge**) |
| GET     | `/settings`         | `getSettingsController`      | **Oui** — admin | Tous les réglages, avec descriptions            |
| PATCH   | `/settings/:key`    | `patchSettingController`     | **Oui** — admin | Bascule un réglage **à chaud**                  |

---

## Composition du prix affiché

Le supplément fondu dans le plat **dépend du régime de livraison** :

```
régime FASTFOOD   base = prix fastfood + marge (par palier)
régime PLATEFORME base = prix fastfood + zone PÉRIODIQUE + marge de base

plat affiché    = ceil( (base + frais de retrait) / (1 − commission) ) ↑ pas de 500
extra affiché   = ceil( (prix extra   + frais de retrait) / (1 − commission) )
boisson affiché = ceil( (prix boisson + frais de retrait) / (1 − commission) )
```

Extras et boissons ne portent **ni marge, ni livraison, ni arrondi** : le plat les
porte une fois, sinon chaque supplément ajouterait une marge de plus.

### ⚠️ La course n'est PAS dans le prix du plat

C'est le piège n°1 de cette feature. Le prix du plat ne contient **jamais** la
course réellement due :

```
total payé = plat affiché + delivery.prix        (livraison due et NON offerte)
total payé = plat affiché                        (livraison offerte, ou retrait)
```

Ce que le plat porte, selon le régime :

| Régime     | Fondu dans le plat                        | Ce qui couvre la course                |
| ---------- | ----------------------------------------- | -------------------------------------- |
| `fastfood` | la **marge** seule                        | le **surplus d'arrondi** au pas de 500 |
| `platform` | la zone **périodique** + la marge de base | la zone fondue                         |

En régime `fastfood`, la zone n'entre plus dans le prix : fondre la zone la plus
chère gonflait tout le catalogue pour couvrir un cas rare. C'est l'arrondi au pas
qui prend le relais — le surplus absorbe la commission prélevée sur la course
facturée à part. Voir [pricing-delivery-modes.md](./pricing-delivery-modes.md).

### Marge par palier (migration 038)

La marge n'est plus une constante : un plat cher la supporte plus élevée sans que
le client la ressente en proportion. Le palier 2 **remplace** la marge de base
(il ne s'y ajoute pas) dès que le prix **brut** l'atteint.

```
brut <  fastfood_margin_tier_2_min_brut (3500)  →  fastfood_margin              (200)
brut >= fastfood_margin_tier_2_min_brut         →  fastfood_margin_tier_2_margin (300)
```

Seuil ou marge du palier à `0` = aucun palier, `fastfood_margin` partout.

> ⚠️ `fastfood_margin` est **distincte** de `platform_margin` (qui reste à 100) :
> le régime `fastfood` ne fond plus aucune zone dans le prix, sa marge doit donc
> se suffire. Une clé unique aurait fait bouger les deux régimes ensemble.
> `fastfood_margin` absent ou à `0` → repli sur `platform_margin`.

> ⚠️ Le palier se décide sur le prix **brut** (`rawPrice`), jamais sur le prix
> payé — celui-ci porte déjà la marge qu'on cherche à retrouver.

### Un prix de menu doit financer sa livraison (migration 039)

`services/pricing/menuPriceGuard.js` — appliqué à `POST /menu` et `PUT /menu`.

Le surplus d'arrondi ne dépend **pas de la hauteur** du prix, mais de la position
du prix juste dans le pas de 500 :

```
brut 640 → juste  942 → affiché 1000 → surplus  58 → couvre 1160  ✅
brut 660 → juste  963 → affiché 1000 → surplus  37 → couvre  740  ❌
brut 700 → juste 1005 → affiché 1500 → surplus 495 → couvre 9900  ✅
```

`fastfood_min_covered_course` (2500 depuis la migration 120, avant 1400) fixe ce qu'un plat doit couvrir **seul**.
Environ **14 %** des prix bruts sont refusés — des bandes de ~70 F juste sous
chaque palier, **pas un plafond**. Le message suggère les deux prix voisins
valides :

> Le prix 1180 F n'est pas accepté. Prix acceptés : 1100 F ou 1300 F (multiples de 100 les plus proches).

> ⚠️ Un plafond fixe ne protégerait de rien : il laisserait passer 8990
> (surplus 98) et bloquerait 9100 (surplus 482).

**Plafond sur les ZONES** (même valeur, `fastfood_min_covered_course` = 2500) :
`validateDeliveryZones` (`menuPriceGuard.js`) refuse toute zone périodique ou
express au-delà, à la création (`createFastFood.js`) comme à la mise à jour
(`updateFastFood.js`) de la boutique. Un menu
valide couvre 2500 de course, une zone plafonnée à 2500 est donc toujours
couverte. Détail et pertes acceptées : [pricing-margin-risk.md](./pricing-margin-risk.md).

Contrôle **sauté** en régime `platform`, si le réglage vaut `0`, et sur une
édition qui ne touche pas aux prix. Les menus **déjà en base** ne sont pas
touchés : ils ne sont corrigés qu'à leur prochaine modification.

Détail du recalcul serveur (offert vs non offert, panier groupé, tous les cas
vérifiés) : **[payment-amount-check.md](./payment-amount-check.md)**.

> ⚠️ **On DIVISE par `(1 − commission)`, on ne multiplie pas par `(1 + commission)`.**
> L'agrégateur prélève son pourcentage sur le montant qu'il **encaisse**. Pour
> qu'il reste 2404 après sa part : `2404 / 0,95 = 2531`. En multipliant on
> aurait `2404 × 1,05 = 2524`, dont 5 % font 126 — il ne resterait que 2398.
>
> `feeIncludedIn` suit la **même** convention (`montant × 5 %`). Les deux bouts
> de la cascade doivent s'accorder : quand la composition divisait par 0,95 et la
> répartition par 1,05, on croyait qu'il restait 2404 alors qu'on en comptait
> 2410 — et les 6 F d'écart partaient en silence chez le marchand.

> ⚠️ **Aucun frais n'est jamais ajouté à la fin.** Les 5 % sont déjà dans chaque
> prix affiché : le user ne voit aucune ligne de frais ni de taxe. Ils sont
> appliqués **une fois par prix**, jamais multipliés par la quantité.

> **Montant encaissé** : `amount` est fourni par le front. En cas de gratuité
> (campagne / bonus livraison), **le front retire lui-même la livraison** du total
> avant d'envoyer le paiement — le backend ne recalcule ni ne déduit rien.

Les prix RÉELS des menus sont dans **`prices[]`** (`{price, description}`), pas
dans `prix1/prix2/prix3` — ces colonnes existent dans le mapper mais sont NULL
sur toute la base.

> ⚠️ **`pickupAllowed` n'entre pas dans le calcul.** Ce champ dit que le client
> _peut venir récupérer sur place_, pas que la boutique refuse de livrer. Une
> boutique qui ne livre pas ne déclare simplement aucune zone → supplément à 0.
> (Il s'appelait `pickupOnly`, ce qui laissait croire l'inverse et annulait à
> tort le supplément de boutiques qui livrent.)

### Exemple de référence — régime `fastfood`

Plat brut 2000, marge 200 (palier 1), commission 5 %, retrait MTN 54, pas 500.
Le user choisit une zone à **250**.

| Étape                             | Montant                       |
| --------------------------------- | ----------------------------- |
| base                              | 2000 + **200** (marge) = 2200 |
| + frais de retrait                | 2254                          |
| prix juste                        | `ceil(2254 / 0,95)` = 2373    |
| **Plat affiché**                  | `2373 ↑ 500` = **2500**       |
| + course réelle (`delivery.prix`) | **250**                       |
| **Le client paie**                | **2750**                      |

Répartition de ce qui est encaissé :

|                                            | Montant  |
| ------------------------------------------ | -------- |
| Commission agrégateur (5 % de 2750)        | 138      |
| Frais de retrait                           | 54       |
| **Le fastfood touche** (2000 + course 250) | **2250** |
| **Yaammoo garde**                          | **308**  |

Les 308 = marge 200 + surplus d'arrondi 127 − commission prise sur la course.
Le surplus est ce qui rend la course « gratuite » pour la marge : tant qu'il
dépasse `5 % × course`, la marge de base est intacte.

> Ancien calcul (avant migration 038) : la zone max était fondue dans le plat.
> Zones 500/800/1000 → base `2000 + 1000 + 100`, plat affiché **3320**, et le
> client payait 3570 pour la même commande.

### Express ou périodique — deux tarifs par lieu

Un même lieu a **deux prix** : `periodicZones` et `expressZones`. « Bonanjo »
peut valoir 500 en périodique et 900 en express.

| Liste | Où | Forme |
| ----- | -- | ----- |
| Périodique | `deliveryHours[].periodicZones` | un prix par lieu **et par créneau** |
| Express | `expressZones` (boutique) | un prix par lieu, **sans heure** (migration 073) |

| Usage                        | Liste consultée                                                  |
| ---------------------------- | ---------------------------------------------------------------- |
| Prix **affiché** (home)      | max des **deux** listes — le user n'a pas encore choisi son mode |
| `real_price` (à la commande) | la liste du **type réellement choisi** (`orders.delivery.type`)  |

Sans ce filtre, une course express était créditée au tarif périodique et l'écart
tombait dans la marge plateforme.

> ⚠️ **L'express n'a pas d'heure** (migration 073). Ses zones étaient rangées par
> créneau ; une commande express ne portant jamais d'heure, l'app et le backend
> prenaient « le premier lieu trouvé » sans le chercher au même endroit (l'app
> sautait les créneaux `express: false`) : deux prix possibles, paiement refusé
> (`delivery_price_mismatch`). La migration a gardé, pour chaque lieu, le prix qui
> s'appliquait déjà : aucun montant n'a changé.

### Ne jamais inverser le calcul

L'arrondi au supérieur rend l'opération **non réversible** : plat 25 → affiché
`ceil(1125 × 1.05)` = 1182 ; l'inverse donne `1182 ÷ 1.05 − 1100` = **25,71**.

Le prix réel n'est donc **jamais recalculé** : il est servi tel quel depuis la
base, et le réel comme le facturé sont stockés côte à côte
(`order_settlements`, `order_deliveries` — voir
[pricing-settlement.md](./pricing-settlement.md)).

---

## Réglages (`settings_<categorie>`)

Tables clé/valeur, lues via `services/settings/settings.service`.

Depuis la **migration 046**, l'ancienne table `settings` unique est éclatée en
**tables par catégorie** (cinq, puis huit avec les migrations 053 et 055) — elle mélangeait des réglages qui n'ont ni le même
public, ni la même criticité, ni le même rythme de changement :

| Table                 | Contenu                                            |
| --------------------- | -------------------------------------------------- |
| `settings_pricing`    | Marges, frais de paiement, arrondis, amortissement |
| `settings_delivery`   | Livraison offerte et ses seuils                    |
| `settings_withdrawal` | Barèmes de frais de retrait, par opérateur         |
| `settings_deployment` | Versions d'app, Apple Review, purge des boutiques  |
| `settings_auth`       | OTP Bird — voir [auth-phone.md](./auth-phone.md)   |
| `settings_notification` | Plans des notifications boutique (migration 053) — voir [notifications-broadcast.md](./notifications-broadcast.md) |
| `settings_client`     | Affichage de l'app : taille de page et préchargement du home (migration 055) — voir [fastfood-pagination.md](./fastfood-pagination.md#réglages-daffichage-clientsettings) |
| `settings_test`       | Build de test : `test_*`, sorties de `settings_deployment` (migration 055) — voir [fastfood-pagination.md](./fastfood-pagination.md#mode-volume-build-de-test) |

La catégorie d'une clé est **déclarée** dans `KEY_CATEGORY`
(`settings.service.js`), jamais déduite de son préfixe : `platform_margin` est un
réglage de prix tandis que `platform_min_app_version` relève du déploiement. Une
clé ajoutée à `KEYS` sans y être rangée fait échouer le chargement du service.

L'API ne change pas : `PATCH /settings/:key` déduit la table côté serveur.
`GET /settings` renvoie désormais les réglages **groupés par catégorie**.

⚠️ **Aucun secret dans ces tables.** La clé d'API Bird reste en variable
d'environnement (`.env` en local, secrets Fly en production).

| Clé                                                | Défaut              | Rôle                                                                                                                                                                   |
| -------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform_margin`                                  | 100                 | Marge du régime **`platform`** uniquement (FCFA)                                                                                                                       |
| `fastfood_margin`                                  | **200**             | Marge de base (palier 1) du régime **`fastfood`**. Clé distincte : les deux régimes ne composent pas le prix pareil. `0` = repli sur `platform_margin` (migration 038) |
| `fastfood_margin_tier_2_min_brut`                  | 3500                | Prix **brut** à partir duquel la marge du palier 2 remplace `platform_margin`. `0` = aucun palier (migration 038)                                                      |
| `fastfood_margin_tier_2_margin`                    | 300                 | Marge appliquée au palier 2. `0` = aucun palier (migration 038)                                                                                                        |
| `fastfood_min_covered_course`                    | **2500**            | Course qu'un plat doit couvrir **seul** via son surplus d'arrondi. Refuse les prix de menu trop justes. `0` = aucune exigence (migration 039)                          |
| `payment_fee_percent`                              | 5                   | Commission de l'**agrégateur de paiement** (MobileWallet), en % du montant payé, **arrondi à l'entier supérieur**                                                      |
| `delivery_free_mode`                               | false               | Campagne « livraison offerte » globale                                                                                                                                 |
| `apple_review_mode`                                | false               | Mode Apple Review exposé au frontend (migration 036) — voir [payment.md](./payment.md)                                                                                 |
| `apple_version_review_mode`                        | `""`                | Version d'app exacte en review ; déclenche le bypass paiement (migration 036) — voir [payment.md](./payment.md)                                                        |
| `withdrawal_fee_mtn_*` / `withdrawal_fee_orange_*` | 4200 / 54 / 1.2 / 4 | Barème de retrait par **opérateur mobile** : `threshold`, `flat`, `percent`, `addend` (migration 037) — voir [pricing-fees.md](./pricing-fees.md)                      |
| `price_rounding_step`                              | 500                 | Pas d'arrondi du prix affiché, dans les **deux** régimes (migration 037, étendu en 038)                                                                                |
| `driver_amortization_max`                          | 100                 | Ce que la course peut absorber pour arrondir vers le bas. **Régime `platform` seul** — en `fastfood` on ne descend jamais (migration 037)                              |
| `express_price_rounding_step`                      | 500                 | Pas d'arrondi des zones EXPRESS, régime plateforme. Toujours vers le haut (migration 040)                                                                              |
| `platform_free_delivery_min_items_bonus`           | 2                   | Plats minimum sur un DÉPART pour qu'un bonus livraison s'applique, régime plateforme. Protège le **livreur** (migration 041)                                           |
| `platform_free_delivery_min_items_campaign`        | 2                   | Idem pour la **campagne** globale. Clé distincte : les deux motifs se pilotent séparément (migration 041)                                                              |

> ⚠️ `payment_fee_percent` et `withdrawal_fee_*` sont **deux frais distincts** :
> le premier est prélevé par l'agrégateur sur ce qu'il encaisse, le second par
> l'opérateur mobile quand l'argent **sort** du portefeuille. Ne pas appeler le
> premier « commission MTN ».

**Pourquoi en base et pas dans `.env`** : ce sont des décisions **commerciales**,
prises et annulées en cours de journée. `flyctl secrets set` ne rebuild pas le
code mais redémarre la machine — inacceptable pour basculer une campagne.

> Les **seuils de version d'app** restent, eux, en `.env` : ils sont liés au
> déploiement (cf. CLAUDE.md › Versioning par version d'app).

**Cache** : ces valeurs sont lues à chaque affichage du home, donc gardées en
mémoire pendant `SETTINGS_CACHE_TTL_MS`. L'écriture purge le cache local ; les
autres machines suivent à l'expiration. En cas d'incident de lecture, on sert
des replis **sûrs** (marge 0, frais 0, aucune campagne) plutôt que d'échouer.

---

## Campagne vs bonus — qui prime

`services/pricing/deliveryOfferResolver.js`

| Situation                        | `deliveryOffer.reason` | Bonus consommé ? |
| -------------------------------- | ---------------------- | ---------------- |
| Campagne active                  | `campaign`             | **Non**          |
| Pas de campagne, bonus armé/code | `bonus`                | Oui              |
| Ni l'un ni l'autre               | `null`                 | —                |

**La campagne prime et laisse le bonus intact.** Brûler le bonus d'un user
pendant une période où la livraison est de toute façon offerte à tout le monde
serait une perte sèche pour lui.

> ⚠️ **Les prix de livraison ne sont JAMAIS forcés à 0**, campagne ou pas. Ce qui
> change, c'est que `delivery.prix` n'est plus **ajouté au total** (cf. la section
> « deux livraisons » plus haut) ; la course due est alors absorbée selon
> `covered_by` — voir [pricing-settlement.md](./pricing-settlement.md).

Forme de `deliveryOffer` : voir [bonus-delivery-offer.md](./bonus-delivery-offer.md#deliveryoffer--objet-unique-partagé).

---

## Architecture (fichiers)

```
src/
├── routes/settingsRoutes.js
├── controllers/settings/settings.controller.js      # public restreint + admin
├── services/
│   ├── settings/settings.service.js                 # cache + replis sûrs
│   ├── pricing/
│   │   ├── deliveryPricing.js                       # prix affiché, frais, répartition
│   │   ├── deliveryZones.js                         # lecture des zones (périodique / express), course min/max
│   │   ├── feePayer.js                              # qui paie les frais (client / marchand), règlement par ligne
│   │   ├── withdrawalFees.js                        # barème de retrait par opérateur
│   │   ├── deliveryGroupKey.js                      # clé « un départ »
│   │   └── deliveryOfferResolver.js                 # arbitrage campagne / bonus
│   ├── fastfood/getFastFoods.js                     # applique les prix affichés
│   └── order/settleDelivery.service.js              # règlement au passage en `pending`
└── repositories/supabase/
    ├── settings.repo.js
    ├── orderSettlements.repo.js                     # l'argent (toute commande)
    └── orderDeliveries.repo.js                      # la course (si livrée)
```

## Migrations

| Fichier                                    | Contenu                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `019_settings.sql`                         | table `settings` + valeurs initiales (`ON CONFLICT DO NOTHING`) — **éclatée par la 046**                                                   |
| `020_order_deliveries.sql`                 | table `order_deliveries` + contraintes + index                                                                                             |
| `021_order_deliveries_group.sql`           | `delivery_group_id`, `course_billed`, `items_real`, `items_charged`, `payment_fee`                                                         |
| `022_orders_group_id.sql`                  | `orders.group_id` — commandes d'un même panier (cf. [orders.md](./orders.md))                                                              |
| `023_order_settlements.sql`                | table `order_settlements` (l'argent) ; sort les montants globaux de `order_deliveries`, qui ne garde que la course                         |
| `024_platform_revenues.sql`                | grand livre des revenus — **socle, pas encore alimenté**                                                                                   |
| `025_fastfoods_pickup_allowed.sql`         | `pickup_only` → `pickup_allowed` : le champ disait l'inverse de son usage                                                                  |
| `026_order_deliveries_platform_margin.sql` | ajoute `platform_margin` à `order_deliveries` (manquait en prod : `CREATE TABLE IF NOT EXISTS` de la 020 n'altère pas une table existante) |
| `036_settings_apple_review.sql`            | `apple_review_mode` + `apple_version_review_mode` — sort le mode Apple Review de `.env`                                                    |
| `037_delivery_by_platform.sql`             | `fastfoods.delivery_by`, `platform_delivery_zones`, barèmes de retrait, pas d'arrondi                                                      |
| `038_margin_tiers_fastfood_pricing.sql`    | marge par palier + régime `fastfood` sans zone max, calé sur le pas                                                                        |
| `039_fastfood_min_covered_course.sql`    | garde-fou sur les prix de menu (surplus suffisant)                                                                                         |
| `040_express_zone_pricing.sql`             | zones EXPRESS tarifées (frais + arrondi) — le livreur n'absorbe plus leurs frais                                                          |
| `041_platform_free_delivery_min_items.sql` | plats minimum pour une gratuité en régime plateforme — deux clés (bonus / campagne)                                                       |
| `045_phone_auth_bird.sql`                  | tables `phone_otp` et `bird_costs` — auth par téléphone (cf. [auth-phone.md](./auth-phone.md))                                            |
| `046_settings_split_by_category.sql`       | éclate `settings` en cinq tables `settings_<categorie>`, reprend les valeurs de prod, puis `DROP TABLE settings`                          |
| `055_settings_client_and_test.sql`         | tables `settings_client` (affichage de l'app) et `settings_test` (clés `test_*` sorties de `settings_deployment`). À appliquer AVANT le déploiement du code |
| `056_test_app_versions_array.sql`          | `test_app_version` devient un tableau de versions ; ces versions ont aussi le paiement gratuit. Ordre de déploiement indifférent |
| `057_settings_test_user_ids.sql`           | `test_user_ids` (settings_test) : uid de test, mêmes comportements qu'une version de test quelle que soit la version. Ordre indifférent |
| `058_settings_test_no_auth_versions.sql`   | `test_no_auth_versions` (settings_test) : versions tolérées sans jeton sur les routes protégées, défaut `["1.1.0","1.1.1"]`. Ordre indifférent |
| `073_express_zones_without_hour.sql`       | `fastfoods.express_zones` / `platform_express_zones` : l'express sort des créneaux, un prix par lieu. Reprend le prix qui s'appliquait. À appliquer AU déploiement du code |

## Aperçu d'un prix de menu (saisie marchand)

`GET /menu/price-preview/:fastFoodId?price=<brut>` (auth) —
`src/services/pricing/menuPricePreview.js`. Renvoie
`{ price, displayedPrice, withdrawalFee, merchantReceives, accepted, message }` :

- `displayedPrice` : prix affiché au client, par la chaîne réelle du catalogue
  (`applyDisplayPricing`, régime et arrondi de la boutique) ;
- `withdrawalFee` : frais kiosque sur le prix réel, barème du réseau le plus cher ;
- `merchantReceives` = `price + withdrawalFee` (hors course) ;
- `accepted` / `message` : verdict de `validateMenuPrices` (même message que le refus
  à l'enregistrement). Prix refusé : `displayedPrice`, `withdrawalFee` et
  `merchantReceives` valent `null`.

Forme groupée : `?prices=2000,3500` → `{ items: [...] }` (même ordre), pour vérifier
tous les prix d'un menu en une requête.

**Qui paie les frais** : `?feePayer=merchant` (ou `?feePayers=client,merchant`,
même ordre que `prices`). Mode marchand : `displayedPrice` = brut,
`merchantReceives` = brut − frais − marge + course la moins chère − ses frais,
`withdrawalFee` = total retenu, `course` = course prise. Règles complètes :
[money-rules.md §2 bis](./money-rules.md).

Le front n'y recalcule rien : il appelle l'endpoint quand le marchand valide un prix
(bouton ✓), puis la forme groupée au bouton « Suivant ».
