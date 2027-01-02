# Les données en direct du site

D'où viennent les positions, les retards et les perturbations du TEC, de la STIB et de De Lijn, comment ils arrivent dans l'app, et **quoi faire quand une API change**. L'app Android n'est pas concernée : elle lit directement le relais du TEC ([api.md](../api.md)).

État au 31 décembre 2026, pour le [site de test](https://halte-test.norlide.com). `halte.norlide.com` a le même relais, dans un Worker à part, `halte-live` (route Cloudflare `halte.norlide.com/v2/*`, dans `server/networks/wrangler.live.toml`), publié depuis `main` seulement. Sans cette route, l'app y lit le TEC à l'ancienne, voir « Secours ». Le direct est toujours allumé sur les deux sites.

## En bref

1. Un **relais** interroge chaque réseau, une seule fois pour tout le monde.
2. Il **réduit** la réponse à ce que l'app montre, et la range en **tableaux**.
3. La première fois, l'app reçoit les tableaux entiers. Ensuite, **seulement les cases qui ont changé**.
4. L'app remet le tout dans une forme commune : le reste du code ne sait pas de quel réseau il s'agit.

L'app demande toujours un réseau entier. Le relais ne sait donc jamais quel arrêt ou quelle ligne quelqu'un regarde.

```
 De Lijn (sa propre API) ──┐
 Belgian Mobility ─────────┤                       /v2/…            navigateur
   (STIB, secours De Lijn) ├─► server/networks ──────────────► tables.ts ─► realtime.ts ─► pages
 relais du TEC ────────────┘   feeds.mjs puis                       live.ts
   (server/cloudflare)         tables.mjs
        ▲                                                              │
        └────────────────── /v1/tec/… (secours) ───────────────────────┘
```

## Où est le code

| Fichier | Rôle |
|---|---|
| `server/networks/feeds.mjs` | lit la réponse de chaque réseau et garde l'utile. **C'est ici qu'un changement d'API se corrige** |
| `server/networks/tables.mjs` | range en tableaux, calcule ce qui a changé |
| `server/networks/worker.mjs` | adresses, cache, clés, quotas, secours, `/v1/status` |
| `server/cloudflare/gtfs-rt.mjs` | lecture des trajets GTFS-RT, partagée avec le relais du TEC |
| `web/src/tables.ts` | relit les tableaux dans l'app |
| `web/src/realtime.ts` | quand demander, secours, erreurs, âge des données |
| `web/src/live.ts` | rapproche la STIB et De Lijn des horaires |
| `web/tools/check_live.ts` | vérifie les vrais flux en une commande |

## Les sources

| Réseau | Source | Format | Clé (secret Cloudflare de `halte-live` et de `halte-test`) | Lue au plus |
|---|---|---|---|---|
| TEC | relais `letec-relay`, `/v1/tec/vehicle-position`, `trip-update`, `alert` | GTFS-RT | aucune | 10 s, 15 s, 5 min. Ce relais a son propre cache : 30 s, et 10 min pour les alertes |
| STIB | Belgian Mobility, `datasets/stibmivb/rt/VehiclePositions`, `WaitingTimes`, `TravellersInformation` | JSON | `BMC_API_KEY` | 30 s, 15 min pour les perturbations |
| STIB, tracés | Belgian Mobility, `datasets/stibmivb/static/stopsByLine`, `StopDetails` | JSON | `BMC_API_KEY` | une fois par jour |
| De Lijn | `api.delijn.be/gtfs/v3/realtime` (produit « De Lijn GTFS Realtime ») | GTFS-RT | `DELIJN_API_KEY` | 8 s |
| De Lijn, secours | Belgian Mobility, `gtfs/feed/delijn/rt/trip-update` | GTFS-RT, sans position | `BMC_API_KEY` | 30 s |
| De Lijn, perturbations | Belgian Mobility, `gtfs/feed/delijn/rt/alert` | GTFS-RT | `BMC_API_KEY` | 15 min |

**Limites.** Belgian Mobility : 12 000 appels par jour avec la clé, partagés avec le relais du TEC ; celui du site officiel s'arrête à 8 par minute et 6 000 par jour (`BUDGET`), assez pour lire la STIB toutes les 30 s jour et nuit ; celui du site de test à 200 par jour (`BMC_DAILY_CALLS` dans `wrangler.toml`). Avec les 5 760 du relais du TEC, le total reste sous la limite. De Lijn : 6 000 par minute et 864 000 par jour ; une lecture toutes les 8 s en fait 10 800. Cloudflare, offre gratuite : 100 000 requêtes par jour pour tout le compte.

**Toujours prêt.** Cloudflare endort un relais que personne n'appelle pendant 10 s et oublie sa mémoire : le premier visiteur attendait alors le TEC 4 à 6 s. Avec `WARM_SECONDS` (30 s, dans `wrangler.toml` et `wrangler.live.toml`), le relais se réveille seul, relit ce qui vieillit (`READY` dans `worker.mjs`) et garde la dernière réponse dans son stockage.

- **Qui est gardé prêt** : le TEC et De Lijn (par sa propre API) partout ; la STIB seulement où les appels à Belgian Mobility suffisent (`READY_CALLS`, 4 500 par jour), donc pas sur le site de test.
- **Âge** : environ 1 min au plus pour les positions et les retards, 10 à 15 min pour les perturbations. Dès qu'un visiteur demande, les cadences du tableau ci-dessus s'appliquent.
- **Attente** : si la source met plus de 1 s, la réponse gardée est donnée tant qu'elle a moins de 90 s ; la nouvelle sert à la demande suivante.
- **Relais du TEC** : 4 appels par minute pour tout le monde, app Android comprise. Un seul de ses flux est lu à chaque réveil, soit 2 par minute. **Deux relais gardés prêts (test et officiel) prendraient les 4** : retirer `WARM_SECONDS` du site de test quand `halte-live` est en ligne.
- **Cloudflare, offre gratuite, par jour** : 2 880 réveils sur 100 000 requêtes ; moins de 15 000 écritures sur 100 000 ; la durée en mémoire compte aussi (13 000 Go-s), surtout le temps passé à attendre les sources.
- Un relais tout neuf s'endort tant que personne ne l'a appelé une fois : ouvrir `/v1/status` après la première mise en ligne. `ages` y donne l'âge de chaque réponse gardée, en secondes.

Le relais du TEC sert aussi l'app Android et `halte.norlide.com`. `server/networks` le lit par une liaison interne (`TEC` dans `wrangler.toml`) et ne peut pas le modifier.

## Ce qui est gardé

Mesuré sur de vraies réponses du 31 décembre 2026, une fois compressées. « Ensuite » : ce qui a changé en 50 s environ.

| Adresse | Reçu avant | Première fois | Ensuite |
|---|---|---|---|
| `/v2/tec/vehicle-position` | 45 ko | 21 ko | 4 ko |
| `/v2/tec/trip-update` | 742 ko | 130 ko | 6 ko |
| `/v2/tec/alert` | 130 ko | 82 ko | presque rien |
| `/v2/stib/vehicle-position` | 7 ko | 6 ko | 4 ko |
| `/v2/stib/trip-update` | 25 ko | 21 ko | 5 ko |
| `/v2/stib/alert` | 27 ko | 23 ko | presque rien |

De Lijn sur la carte (`/v2/delijn/vehicle-position`) : 12 à 20 ko puis 2 à 5 ko. C'est une estimation, faite avant d'avoir vu ses vraies positions.

Ce qui est retiré :

- **TEC, trajets** : l'heure à chaque arrêt (l'app l'a dans l'horaire, elle n'utilise que le retard) et la ligne. Les arrêts voisins au même retard sont regroupés.
- **TEC, véhicules** : l'orientation et l'étiquette, que l'app n'affiche pas.
- **TEC, alertes** : celles qui sont finies ou commencent dans plus de 2 h, et les traductions identiques au français.
- **STIB** : les passages « théoriques », qui répètent l'horaire, et « ne pas embarquer ».
- **De Lijn** : les arrêts sans donnée, et les trajets qui attendent à l'heure leur départ à plus de 10 min.

> **Piège.** Les listes d'arrêts du TEC ont l'air inutiles, puisque l'app a l'horaire. Elles ne le sont pas : pour 32 trajets sur 2 466, le direct et l'horaire n'avaient pas les mêmes arrêts, avec un décalage d'un cran. Compter les arrêts aurait affiché le retard au mauvais endroit. C'est pourquoi elles sont envoyées, une fois.

## Le format `/v2`

`GET /v2/<réseau>/<flux>` donne tout. `GET /v2/<réseau>/<flux>?since=<id>` donne ce qui a changé depuis la réponse `<id>`.

Un **tableau** est une liste de lignes `[clé, valeur, valeur…]`, **rangées par clé** (ordre des chaînes de JavaScript). Les deux côtés ont donc le même ordre, et une ligne se désigne par son rang. Une valeur est un nombre entier, un texte ou `null`.

Réponse entière, avec les clés dans `k` et les valeurs **par colonne** dans `c` :

```json
{ "id": 1798735077000, "t": 1798735077, "all": { "v": { "k": ["bus1", "bus2", "bus3"], "c": [[100, 200, 300], ["A", "B", "C"]] } } }
```

`id` : numéro de cet état. `t` : heure des données, en secondes depuis 1970. Réponse suivante, avec `?since=1798735077000` :

```json
{ "id": 1798735097000, "t": 1798735097, "since": 1798735077000, "new": { "v": { "g": [1], "d": [[5], [0, "D"]], "k": ["bus4"], "c": [[400], ["E"]] } } }
```

1. `g` : rangs des lignes disparues, dans l'ancien tableau. Ici, `bus2` s'en va.
2. `d` : par colonne, ce qui change pour les lignes **restantes**, dans l'ordre. Un nombre s'ajoute à l'ancien (`100 + 5`), `0` veut dire « pareil », un texte remplace. `[x]` remplace par `x` quand le type change (de ou vers `null`). Les zéros de la fin sont omis.
3. `k`, `c` : lignes nouvelles, à insérer à leur place.

Résultat : `bus1` 105 A, `bus3` 300 D, `bus4` 400 E. Une partie vide est absente. Sans `new`, rien n'a changé, sauf peut-être `t`.

Le relais garde les 15 derniers états de chaque flux. S'il ne connaît plus celui de l'app (longue pause, redémarrage), il renvoie tout : l'app n'a rien à faire de spécial.

### Les tableaux

| Flux | Tableau | Clé | Valeurs |
|---|---|---|---|
| `tec/vehicle-position` | `v` | véhicule | `trajet\|jour`, ligne, latitude, longitude (× 100 000), heure de la position, prochain arrêt (rang) |
| `tec/trip-update` | `u` | `trajet\|jour` | arrêts en séries, nom de la liste d'arrêts |
| | `s` | arrêts, dans l'ordre | nom de cette liste |
| `stib/vehicle-position` | `v` | `ligne\|dernier arrêt\|terminus\|n` | latitude, longitude (× 100 000) |
| `stib/trip-update` | `p` | `arrêt\|ligne\|destination` | prochain passage (secondes depuis 1970), les suivants (secondes après lui) |
| `delijn/vehicle-position` | `v` | `trajet\|jour` | latitude, longitude (× 10 000), minutes de retard ou `null` |
| | `u` | `trajet\|jour` | trajets en route sans position : arrêts proches |
| | `c` | `trajet\|jour` | trajets supprimés (aucune valeur) |
| `delijn/trip-update` | `u` | `trajet\|jour` | tous les arrêts, ou `c` si supprimé |
| `*/alert` | `a` | identifiant (TEC) ou texte JSON | rang, texte JSON (TEC) |

Les préfixes `gt:tec:`, `gs:tec:`, `gr:tec:`, `rv:tec:` sont retirés, puis remis par l'app. Le jour s'écrit `AAAAMMJJ`.

**Séries du TEC** : `3n 5:4 1s 2:-1` veut dire 3 arrêts sans donnée, 5 avec 4 min de retard, 1 non desservi, 2 avec 1 min d'avance. `?` : rien à dire, le retard d'avant continue. `@7` : aller au 7ᵉ arrêt. `d2` : 2 min de retard avant le premier arrêt. `c` : trajet supprimé.

**Arrêts de De Lijn** : `4 103251 120 1798735200;5 103252` veut dire 4ᵉ arrêt, numéro 103251, 120 s de retard, à cette heure ; puis 5ᵉ arrêt, non desservi.

**Alertes** : `h` titre, `d` texte, `u` adresse, chacun par langue (`fr`, `nl`, `en`) ; `l` lignes, `s` arrêts, `p` périodes (TEC), `from` début (De Lijn).

`/v1/stib/*` et `/v1/delijn/*` donnent encore l'ancien format, entier, pour les pages ouvertes avant ce changement. On pourra les retirer quelques semaines après la mise en ligne. `/v1/status` reste.

## Quand l'app demande

| Données | TEC | STIB | De Lijn |
|---|---|---|---|
| Positions | 30 s | 40 s | 20 s (30 s avec l'économiseur de données) |
| Retards | 30 s | 45 s | 45 s, sur les pages qui montrent des heures seulement |
| Perturbations | 10 min | 10 min | 10 min |

Les positions sont redemandées au dessin suivant de la carte, toutes les 10 s : d’où 30 s et 40 s pour des réglages de 20 s et 30 s.

Les retards ne sont demandés par la carte qu'à partir du zoom 13 (`NEAR_ZOOM` dans `crowd.ts`), où les minutes s'affichent, et jamais avec l'économiseur de données. Le direct est toujours actif ; le bouton « Véhicules » ne fait que montrer ou cacher les véhicules sur la carte. **Direct d'un réseau absent, ou positions de plus de 3 min** (`POSITION_SECONDS` dans `realtime.ts`) : ses véhicules sont placés d'après son horaire, déjà sur l'appareil : toutes les lignes des réseaux affichés sont téléchargées à la première visite (`syncOffline` dans `main.ts` ; 0,1 Mo pour la STIB, 0,7 Mo pour De Lijn, une fois), sauf avec l'économiseur de données.

Réglages : `FRESH`, `FRESH_STIB` et `FRESH_LIJN` dans `realtime.ts` ; `LIVE`, `NEWS`, `same(…)` et `DIRECT_TTL` dans `worker.mjs`. Une position de plus de 3 min n'est plus montrée, un retard de plus de 10 min non plus.

## Secours

| Ce qui tombe | Ce qui se passe |
|---|---|
| L'API de De Lijn | Belgian Mobility donne les trajets, sans position : véhicules placés d'après leur retard (anneau vert). Nouvel essai après 1 min, 15 min si la clé est refusée ou le contenu inutilisable |
| La lecture du TEC par `server/networks`, ou un site sans ce relais | L'app lit elle-même le relais du TEC (`/v1/tec/…`) pendant 10 min, puis réessaie. **Même affichage, mais jusqu'à 90 Mo par heure** au lieu de 2 |
| La route vers ce relais, pour la STIB et De Lijn | Leurs horaires restent, sans direct. Nouvel essai après 10 min |
| Belgian Mobility | Dernière réponse pendant 10 min, puis « Relais indisponible » |
| Un état inconnu, une réponse illisible | L'app redemande tout la fois suivante |

## Si une API change

**1. Trouver quel flux.** Depuis `web/` :

```sh
node --experimental-strip-types tools/check_live.ts
```

L'outil lit chaque flux, compare le TEC avant et après réduction, donne le nombre d'entrées, l'âge et le poids, puis affiche `/v1/status`. Il ne demande aucune clé et ne modifie rien.

**2. Lire `/v1/status`** (`https://halte.norlide.com/v1/status`, ou `https://halte-test.norlide.com/v1/status` pour le site de test). Dans `feeds`, pour chaque flux déjà demandé : `ok`, `error`, `entries` (nombre d'entrées), `data_from` (heure des données), `bytes`. Dans `delijn` : `trips`, `positions` (reçues), `vehicles` (gardées), `median_age` (en secondes).

| Ce qu'on voit | Cause probable | Où corriger |
|---|---|---|
| `error: 401` ou `403` | clé expirée, retirée ou produit changé | secret dans Cloudflare, Worker `halte-live` ou `halte-test` ; aucun code |
| `error: 404` | adresse déplacée | `FEEDS`, `HOSTS` ou `DE_LIJN_API` dans `worker.mjs` |
| `error: 429` | quota atteint | `BUDGET` et cadences dans `worker.mjs` ; sur le site de test, `BMC_DAILY_CALLS` |
| `unreachable or unreadable` | panne, ou format tout autre (JSON au lieu de GTFS-RT…) | attendre, puis `feeds.mjs` |
| `unusable: 0 of 900 trips` ou proche | identifiants écrits autrement que dans l'horaire, champ disparu | `feeds.mjs` : `shortTrip`, préfixes `TEC`, `tecTrips`, `tecVehicles`, `direct` |
| `unusable: … stops with a delay` | le TEC ne donne plus le retard mais seulement l'heure | `tecRuns` : il faudra envoyer l'heure, et la lire dans `tecUpdate` |
| `ok` mais carte vide ou fausse | identifiants changés des deux côtés, ou horaires plus anciens que le direct | comparer un trajet du flux avec `web/tools/build_data.py`, reconstruire les horaires |
| `positions` élevé, `vehicles` faible (De Lijn) | positions trop vieilles, hors de Flandre ou sans trajet | `direct` dans `feeds.mjs`, limite `OLD` |
| Perturbations sans texte | langues ou champs renommés | `stibAlerts`, `compactAlerts`, `tecAlerts` |

**3. Corriger `feeds.mjs`, en gardant ce que la fonction renvoie.** Si sa sortie reste la même, rien d'autre ne change : ni les tableaux, ni l'app.

**4. Tester.** Ajouter un exemple de la nouvelle réponse dans les tests, puis, depuis la racine :

```sh
node --test server/networks/test/*.test.mjs
cd web && npm test && npm run test:e2e
```

**5. Déployer** sur le site de test, puis fusionner dans `main` pour le site officiel (`web/README.md`, « Site de test » et « Direct du site officiel ») et relancer l'outil de contrôle.

### Changer un tableau

Une page déjà ouverte garde l'ancienne app pendant des heures.

- **Ajouter une colonne à la fin** ou un nouveau tableau est sans danger : l'ancienne app l'ignore.
- **Changer le sens, l'ordre ou l'unité** d'une colonne casse les pages ouvertes : utiliser un nouveau nom de tableau, ou une adresse `/v3/`, et garder l'ancienne quelque temps.
- Changer ensemble `tables.mjs` et `tables.ts`. `web/src/tables.test.ts` relit avec l'app ce que le relais écrit, et échoue si l'un des deux est oublié.
- Préférer des valeurs qui bougent peu : une heure fixe (« à 10 h 04 ») plutôt qu'un délai (« dans 4 min »), qui change à chaque envoi et annule le gain.

### Ajouter un réseau

1. `feeds.mjs` : une fonction `(octets reçus, maintenant) => { t, … }` par flux, qui lève `unusable: …` si l'app ne peut rien en faire.
2. `tables.mjs` : son rangement en tableaux.
3. `worker.mjs` : une ligne dans `FEEDS`, une dans `TABLES`.
4. `tables.ts` et `realtime.ts` : la lecture, dans `READ` et `Answers`.
5. Les tests, l'outil de contrôle et ce document.
