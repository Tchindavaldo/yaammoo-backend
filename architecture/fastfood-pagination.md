# `GET /fastfood/all` — pagination par curseur

## Pourquoi

La route renvoyait **tout** le catalogue : toutes les boutiques, tous leurs
menus, plus les bannières. À 5 boutiques c'est invisible ; le catalogue vise
**500 boutiques**, soit plusieurs Mo de JSON avant le premier pixel du home et
501 requêtes SQL (1 pour les boutiques + 1 par boutique pour ses menus).

## Contrat

Pagination **opt-in** — c'est la présence de `limit` qui l'active.

| Paramètre | Défaut | Effet |
|---|---|---|
| *(aucun)* | — | Catalogue complet, `data: []`. **Contrat historique inchangé.** |
| `limit` | — | Active la pagination. Plafonné à `MAX_LIMIT = 50`. |
| `cursor` | — | Page suivante. Sa **présence** = « pas la première page ». |
| `q` | — | Recherche (`ilike`, résolue en base) : nom de la boutique OU nom d'un de ses plats (`menus.name` / `titre`, 500 boutiques max). |

Réponse en mode paginé :

```json
{
  "success": true,
  "data": [ /* boutiques */ ],
  "banners": [],           // vides dès qu'un `cursor` est fourni
  "appleReviewMode": false,
  "nextCursor": "MjAyNi0w…",  // null = fin de liste
  "clientSettings": {         // absent dès qu'un `cursor` est fourni
    "homePageSize": 10,
    "homePrefetchDistance": 1200
  }
}
```

Chaque boutique porte `stats: { rating, count }` — note synthétisée depuis ses
plats, plancher à 3. Voir `architecture/ratings.md`.

Chaque boutique porte aussi `distanceKm` (utilisateur → boutique, `null` si
une position manque) ; `?lat=&lng=` (facultatifs) priment sur la dernière
position connue du user. Paginé ou non. Voir [geolocation.md](./geolocation.md).

> ⚠️ **La rétrocompatibilité n'est pas optionnelle.** Les versions de l'app déjà
> installées appellent cette route sans paramètre et attendent un **tableau**.
> Sans `limit`, le service renvoie donc exactement l'ancienne forme — pas un
> objet `{items}`, et pas de champ `nextCursor`.

## Curseur, pas offset

Avec `?page=2`, créer une boutique décale toutes les suivantes : la page 2
renvoie alors un élément déjà affiché — ou en **saute** un définitivement. Le
curseur dit « ce qui suit CET élément-là », donc une insertion ailleurs dans la
liste ne le perturbe pas.

Le curseur encode `(created_at, id)` en base64url, opaque pour le client. `id`
est **indispensable** : deux boutiques créées à la même seconde rendraient
sinon le curseur ambigu, et l'une serait sautée.

Un curseur illisible est ignoré (retour au début) plutôt que de faire échouer
la requête.

## Tri

`created_at DESC, id DESC`.

> ⚠️ `getAll()` n'avait **aucun `ORDER BY`** : l'ordre venait de Postgres, sans
> garantie de stabilité entre deux appels. Un curseur l'exige — d'où le tri
> explicite dans `getPage()`. `getAll()` reste inchangé (d'autres appelants).

Conséquence voulue côté client : une nouvelle boutique arrive **toujours en
tête**, jamais au milieu — rien ne se décale sous les yeux de l'utilisateur.

## Boutiques sans plat

`getFastFoodsService` écarte les boutiques sans menu **après** la requête
(`.filter(f => f.menus.length > 0)`). Une page de 10 pouvait donc n'en rendre
que 2 — et, constaté en test, **0 sur une page de 2**, le home paraissant vide
alors qu'il restait des boutiques.

`getPage()` filtre donc en amont, par jointure **interne** :

```js
.select('*, menus!inner(id)')
```

Seul `id` du menu est sélectionné : il ne sert qu'à prouver l'existence.

Cette jointure rend **une ligne par menu** — une boutique de 5 plats apparaît 5
fois. Le repo lit par lots et déduplique par id **avant** de découper la page,
sinon `limit` compterait des menus au lieu de boutiques. Borne dure de 8 tours
pour ne jamais balayer la table entière.

Le curseur porte alors sur la dernière boutique **rendue**, ce qui est exact :
la jointure garantit qu'aucune ne sera écartée ensuite par le service.

## Boutiques et plats indisponibles

Exclus du home. `getPage()` filtre en base (`is_available`, `open_days <> '{}'`,
et sur la jointure `menus` : `status <> 'unavailable'`, `disponibilite <> false`)
pour garder des pages pleines ; le service refiltre (mode complet `getAll()`).
Voir [merchants.md](./merchants.md#jours-douverture--disponibilité-migration-049).

## Boutiques masquées (migration 069)

`hidden_fastfood_ids` (`settings_app`, migration 072, tableau d'ids, défaut `[]`) :
ces boutiques sont retirées du home et de la recherche pour tout le monde
**sauf leur propriétaire** (`fastfoods.user_id` = uid du token). Usage : la
boutique de review Apple en prod — le reviewer, connecté avec le compte review,
la voit ; les vrais clients jamais. Filtre dans `getFastFoodsService` (une page
peut donc rendre une boutique de moins que `limit`).

```sql
UPDATE settings_app SET value = '["8KqUta86xe9fvihWnkzd"]'::jsonb WHERE key = 'hidden_fastfood_ids';
```

## Minimum de plats disponibles (migration 105)

`home_min_available_menus` (`settings_app`, **0** depuis la migration 108 — décision du
22/12/2026, avant 3 —, `0` = aucun minimum ; une boutique sans plat reste absente du home) :
une boutique qui a moins de N plats **disponibles** (tous, hors filtre de
catégorie) est absente du home, de la recherche et du rechargement ciblé
(`ids`), sauf pour son **propriétaire**. Comptage :
`repos.menus.availableCountByFastFood()` (une lecture par appel du home).
Mode paginé : la boutique est écartée DANS la lecture (`getPage({ skip })`),
la page reste pleine. Appels internes (precheck, panier) : `allowFewMenus: true`,
la boutique reste visible pour contrôler les prix. Toute création, modification
ou suppression de plat renvoie la vue de la boutique (`broadcastFastfoodViews`,
`fastfoodUpdated` ou `fastfoodsHidden`). Modifier le réglage diffuse
`fastfoodsChanged { ids: null }`.

## Bannières

Servies **uniquement** quand `cursor` est absent. Les renvoyer à chaque
`loadMore` serait du poids pur : le carrousel ne se recharge pas au scroll.

## Réglages d'affichage (`clientSettings`)

Table `settings_client` (migration 055), servie comme les bannières : première
page seulement (`cursor` absent), mode paginé ou non. Champ ajouté, ignoré par
les anciennes apps.

| Clé | Champ | Rôle |
|---|---|---|
| `home_page_size` | `homePageSize` | Boutiques par page (`limit`). Plafonné à 50 par le serveur. |
| `home_prefetch_distance` | `homePrefetchDistance` | Distance (points) du bas de la liste native du home (iOS) à laquelle la page suivante est demandée. |

- **Côté app** : la première page part avec la valeur gardée au lancement
  précédent ; la réponse fixe celle des pages suivantes et est gardée pour le
  lancement d'après. La valeur écrite dans le code de l'app reste la valeur de
  secours.
- **Clé absente ou mal typée** : envoyée à `null`, l'app garde sa valeur de
  secours. Aucun repli côté serveur (`getClientSettings()`), pour ne pas tenir
  deux valeurs de secours alignées.

```sql
UPDATE settings_client SET value = '15'::jsonb   WHERE key = 'home_page_size';
UPDATE settings_client SET value = '1600'::jsonb WHERE key = 'home_prefetch_distance';
```

## Mode volume (build de test)

Pour éprouver la fluidité du home sur un vrai volume, la **build de test**
reçoit un catalogue de `test_fastfood_volume` boutiques (500 par défaut) au lieu
des données réelles. Même route, même contrat de réponse.

- **Déclencheur** : `test_app_version` (`settings_test` : migration 051, sortie
  de `settings_deployment` par la 055, **tableau** depuis la 056) contenant le
  header `x-app-version` du client. Égalité stricte sur le header seulement :
  un client sans header n'est jamais une build de test. `[]` = mode coupé pour
  tout le monde. Ces versions ont aussi le **paiement gratuit** (voir
  [payment.md](./payment.md)). Un user **connecté** listé dans `test_user_ids`
  (migration 057) est traité pareil, quelle que soit sa version. Réglage générique, réutilisable par tout futur
  comportement réservé à la build de test (`isTestClient(req)`).
- **Données** : clones des boutiques réelles telles que les renvoie
  `getFastFoodsService` (prix, vignettes, notes déjà calculés), servis en
  boucle. Rien n'est écrit en base.
- **Identifiants** : `vt<rang>-<id réel>`, stables d'un appel à l'autre. Les
  plats clonés portent l'id de leur boutique clonée : une commande passée sur un
  clone échoue au lieu d'atterrir chez le vrai marchand.
- **Images** : `test_volume_image_url` (migration 052), gabarit d'URL contenant
  `{seed}`, remplacé par l'id cloné de la boutique (`image`) et de chaque plat
  (`image`, `coverImage`, `images[]`). Chaque clone a donc sa propre image,
  vraiment téléchargée : sinon les clones réutilisent les URLs réelles, déjà en
  cache, et le test ne mesure aucun chargement. Défaut : Picsum
  (`https://picsum.photos/seed/{seed}/600/400`). Vide = images réelles.
- **Curseur** : le rang de la boutique suivante, en base64url (opaque aussi).
- **Limites** : mode paginé uniquement (`limit` présent) et jamais sur une
  recherche `q`, servie par les données réelles.

Activer / couper, sans redéployer (cache `SETTINGS_CACHE_TTL_MS`) :

```sql
UPDATE settings_test SET value = '["1.1.0","1.1.1"]'::jsonb WHERE key = 'test_app_version';
UPDATE settings_test SET value = '[]'::jsonb                WHERE key = 'test_app_version';
UPDATE settings_test SET value = '["<uid>"]'::jsonb         WHERE key = 'test_user_ids';
-- Images : Picsum, ou vide pour garder les images réelles
UPDATE settings_test SET value = '"https://picsum.photos/seed/{seed}/600/400"'::jsonb WHERE key = 'test_volume_image_url';
UPDATE settings_test SET value = '""'::jsonb WHERE key = 'test_volume_image_url';
```

> ⚠️ Couper le mode (valeur vide) avant qu'une version publiée sur les stores
> porte ce numéro : ses utilisateurs verraient sinon les boutiques clonées.

## Fichiers

| Fichier | Rôle |
|---|---|
| `repositories/supabase/fastfoods.repo.js` | `getPage()` — tri, curseur, jointure, dédup. `getAll()` intact. |
| `services/fastfood/volumeTestFastFoods.js` | Mode volume : clones paginés des boutiques réelles. |
| `services/settings/settings.service.js` | `isTestClient(req)`, `getTestFastfoodVolume()`, `getTestVolumeImageUrl()`, `getClientSettings()`. |
| `services/fastfood/getFastFoods.js` | 2e argument optionnel ; renvoie `{items, nextCursor}` en paginé, un tableau sinon. |
| `controllers/fastfood/getFastFoods.js` | Query params, plafond `MAX_LIMIT`, bannières et `clientSettings` page 1. |

## Dette assumée

**N+1 sur les menus** : `getMenuService(id)` est appelé une fois par boutique.
La pagination le ramène de 501 à 11 requêtes par chargement, ce qui suffit. Le
corriger (`WHERE fastfood_id IN (…)`) donnerait 2 requêtes — à faire sur
mesures, pas par principe.

## Vérification

```bash
B=http://localhost:5000/fastFood/all

# 1. Rétrocompatibilité : tableau complet, bannières présentes, pas de nextCursor
curl -s "$B" | jq '{type:(.data|type), n:(.data|length), banners:(.banners|length)}'

# 2. Page pleine (une page de N doit rendre N boutiques affichables)
curl -s "$B?limit=3" | jq '{n:(.data|length), cursor:(.nextCursor!=null)}'

# 3. Bannières absentes dès la page 2
C=$(curl -s "$B?limit=2" | jq -r .nextCursor)
curl -s "$B?limit=2&cursor=$C" | jq '{banners:(.banners|length)}'

# 4. Ni trou ni doublon : l'ensemble paginé == l'ensemble complet
#    (trier avec LC_ALL=C, sinon la locale fausse la comparaison)

# 5. Tri stable : deux appels identiques rendent le même ordre
curl -s "$B?limit=3" | jq -r '[.data[].id]|join(",")'

# 6. Recherche
curl -s "$B?limit=10&q=Fried" | jq '[.data[].name]'

# 7. Plafond
curl -s "$B?limit=9999" | jq '.data|length'   # <= 50
```


## Rechargement ciblé `?ids=a,b`

`GET /fastfood/all?ids=a,b` (50 max) renvoie ces seules boutiques, même forme que le home (prix affichés, `deliveryOffer` du user, `distanceKm`), en TABLEAU, sans bannières ni `clientSettings`, jamais en mode volume. Utilisé par l'app sur un refus de paiement (`fastFoodIds` de la réponse 422), pour récupérer l'offre de livraison du user. Les changements faits par l'API arrivent, eux, avec leurs données dans le socket (`fastfoodUpdated`).

## Ville choisie au home (`?city=`, `GET /fastfood/cities`)

- `GET /fastfood/all?limit=&city=<ville>` : seules les boutiques dont `cities`
  (villes desservies, formulaire boutique) contient la ville
  (`fastfoods.repo.getPage`, filtre JSONB `cs`). Sans `city` : toutes les villes.
  Une boutique sans ville renseignée n'apparaît qu'avec « Toutes les villes ».
  Le mode volume de test est ignoré quand `city` est présent.
- `GET /fastfood/cities?userCity=&lat=&lng=` (`homeCities.service`) :
  `{ cities: [{ name, count }], defaultCity, total }`. `count` = boutiques
  visibles au home desservant la ville. `defaultCity` = ville du client si une
  boutique la dessert, sinon première ville de la boutique la plus proche,
  QUELLE QUE SOIT la distance (autre pays compris ; position de la requête ou
  dernière connue), sinon (pas de position) la ville qui a le plus de boutiques.
  `null` seulement si aucune boutique n'a de ville renseignée.
  Marchand (en mode client) : `defaultCity` = `merchantCity` = première ville de
  SA boutique ; l'app ne lui propose pas de choix.

## Catégorie de plat (`?category=`, migration 088)

- `GET /fastfood/all?limit=&category=<catégorie>` : seules les boutiques ayant au
  moins un plat vivant de cette catégorie (`menus.category`, égalité `ilike` dans
  la jointure interne de `fastfoods.repo.getPage`), et dans chaque boutique
  **seuls ces plats** (`inCategory`, `services/fastfood/getFastFoods.js`).
- Comparaison insensible à la casse ; jokers `%` `_` et réservés PostgREST retirés
  par le contrôleur. Sans `category` : tous les plats.
- `?categoryNot=a,b` (tab « Autre ») : plats sans catégorie OU hors de la liste
  (`or(category.is.null, and(category.not.ilike...))` sur la jointure, puis
  `inCategory` côté service).
- Le mode volume de test est ignoré quand `category` ou `categoryNot` est présent.
