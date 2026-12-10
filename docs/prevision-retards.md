# Prévision des retards — base de travail

> État : **collecte active, rien n'est visible dans l'app.** Le relais collecte les retards dès qu'il a une clé
> Belgian Mobility (case « Collecter les retards » à décocher dans `/admin` pour l'arrêter). Le workflow
> **Retards TEC** exporte l'historique
> chaque semaine, le résout avec le GTFS et évalue les prévisions. L'affichage dans l'app attend 4 semaines de
> données et une évaluation concluante.

## L'idée

Le temps réel (GTFS-RT) donne le retard d'un bus **déjà en route**. Pour un départ dans 40 minutes, ou pour
juger une correspondance, l'app n'a que l'horaire théorique. Un historique de quelques semaines permet de dire :

- **« 17:42 — d'habitude +6 min »** pour un départ qui n'a pas encore de temps réel ;
- **« correspondance ratée 1 fois sur 3 »** dans le planificateur (et préférer un trajet plus fiable) ;
- **« à l'heure 75 % du temps entre 7 h et 9 h »**, et la part de courses supprimées, par ligne.

Quand le temps réel existe, il reste prioritaire : l'historique ne le remplace jamais.

## Architecture

```
TEC trip-update ──(1/5 min)──▶ Worker Cloudflare (Durable Object)
                               ├─ en mémoire : dernière valeur par arrêt des courses en cours
                               ├─ SQLite : 1 ligne par course terminée (delay_trips) + compteurs par jour (delay_days)
                               └─ GET /history/status (public, compteurs seulement)
                                           │  GET /history/trips (jeton OIDC GitHub ou LETEC_HISTORY_TOKEN)
                                           ▼
                   workflow « Retards TEC » (chaque lundi) : server/delay_stats.py + GTFS statique
                   ├─ archive l'historique brut (artefact, 90 jours)
                   ├─ retrouve ligne, sens, heure prévue de chaque arrêt (ou, sans GTFS, depuis le flux)
                   ├─ cases : ligne × sens × arrêt × type de jour × demi-heure
                   ├─ évaluation de 4 prévisions sur les 7 derniers jours (rapport dans la page du workflow)
                   └─ fichier compact ──▶ (à faire) signé, publié sur GitHub Pages ──▶ app
```

Le Worker ne connaît pas les horaires : il stocke les valeurs **brutes** du flux. Le croisement avec le GTFS se
fait en Python, là où le GTFS est déjà chargé pour publier les horaires.

### Fichiers

| Fichier | Rôle |
| --- | --- |
| `server/cloudflare/gtfs-rt.mjs` | Décodeur protobuf minimal (TripUpdate seulement), sans dépendance, ~2 ms par instantané |
| `server/cloudflare/delay-history.mjs` | Collecteur : fusion des instantanés, gel des arrêts passés, écriture, compteurs, purge, pages |
| `server/cloudflare/github-oidc.mjs` | Vérification des jetons OIDC de GitHub Actions pour l'export |
| `server/cloudflare/worker.mjs` | Alarme, réglages `collect_delays` / `delay_collect_seconds` / `delay_history_days`, `/history/*` |
| `.github/workflows/retards.yml` | Export hebdomadaire, archive, résolution, évaluation |
| `server/cloudflare/dashboard.mjs` | Case à cocher et état de la collecte dans `/admin` |
| `server/cloudflare/inspect-trip-updates.mjs` | Analyse d'instantanés réels, pour valider les hypothèses |
| `server/delay_stats.py` | Résolution GTFS, cases, évaluation, export |
| `server/cloudflare/test/`, `server/test_delay_stats.py` | Tests (`.github/workflows/server.yml`) |

### Ce que stocke une ligne `delay_trips`

`service_date`, `trip_id`, `route_id`, `direction_id`, `start_time`, `cancelled`, `trip_delay`, `first_seen`,
`last_seen`, et `stops` : un tableau JSON de
`[clé, stop_id, "a"|"d", delay, time, supprimé, gelé]` où la clé est le `stop_sequence` (ou `"id:<stop_id>"`).

- Pour chaque arrêt, on garde **la valeur publiée au passage** : un arrêt est « gelé » quand son heure estimée
  (`time`) est passée de plus de 2 min. Les valeurs suivantes sont ignorées.
- Une course absente des instantanés depuis 15 min est écrite (une seule écriture SQL par course). Le délai se
  mesure sur l'heure du dernier instantané, pas sur l'horloge : une panne du flux n'écrit pas les courses en cours.
- Une course reprise par TEC après une annulation est enregistrée comme non annulée (le dernier état gagne).
- Cloudflare sort un Durable Object de la mémoire 10 s après la dernière requête, et le redémarre de toute façon
  toutes les 5 à 10 min (constaté en production le 10 décembre 2026). Les courses en cours sont donc **sauvegardées
  après chaque instantané** : un seul bloc JSON gzippé (`delay_live`, ~200 Ko pour ~2 500 courses, ~60 ms), soit une
  ligne écrite toutes les 5 min, relu au démarrage. `/history/status` donne `instance_since`, `restored` (courses
  rechargées au démarrage) et `saved_bytes`.
- Si une sauvegarde manque (erreur, bloc trop gros), les courses en cours repartent de zéro et sont fusionnées avec la ligne déjà
  écrite. On perd au pire quelques valeurs.

## Ce que fait le flux TEC (vérifié le 7 décembre 2026)

Neuf instantanés réels pris à 75 s d'intervalle (21 h 48 – 21 h 58 UTC), analysés avec
`node server/cloudflare/inspect-trip-updates.mjs snap-*.pb` :

1. **`time` est l'heure estimée, à la seconde** ; `delay` est la même estimation arrondie à la minute
   (`time` 19:54:05 avec `delay` 300 pour un passage prévu à 19:49). Le gel utilise donc `time` seul, et
   `delay_stats.py` calcule le retard depuis `time` (à la seconde) quand il est cohérent avec `delay` (écart
   ≤ 90 s), sinon garde `delay`.
2. **Les arrêts passés restent dans le flux et ne changent presque plus** : 39 changements sur 63 008 paires
   d'instantanés consécutifs ; 29 arrêts sur 378 suivis avant et après leur passage ont été corrigés juste après
   (de −65 à +6 s). **Une course reste environ 60 min dans le flux après son dernier arrêt.** Un instantané toutes
   les 5 min voit donc la valeur finale de chaque arrêt : la collecte passe de 1 à 5 min.
3. **`stop_sequence`, `route_id` et `direction_id` sont toujours remplis**, `delay` et `time` aussi. Les courses
   annulées n'ont aucun arrêt, et certaines apparaissent deux ou trois fois dans le même instantané (une heure à
   12 h d'écart) : une course n'est annulée que si toutes ses entrées le disent.
4. **Volume** : ~1 750 courses par instantané le soir, dont ~1 340 annulées (y compris pour le lendemain) et
   ~410 en circulation ; 1,4 Ko par course en circulation, ~100 octets par course annulée. Instantané de
   0,8 Mo, décodé en ~2 ms (contre ~9 ms pour le premier décodeur).

Le nombre de courses par jour se lit dans `/history/status` après une journée complète.

## Mise en service

1. Déployer le Worker (`npx wrangler deploy --config server/cloudflare/wrangler.toml`). Pas de nouvelle
   migration : les tables sont créées au démarrage.
2. La collecte est **active par défaut** et démarre au déploiement. Elle ne tourne que si le relais a une clé
   Belgian Mobility (l'accès public n'autorise qu'environ 80 appels par jour). Pour l'arrêter : `/admin` →
   **Historique des retards** → décocher « Collecter les retards » (la recocher pour la reprendre).
3. Elle passe par le même cache et le même budget que les utilisateurs : si une app a demandé `trip-update` il y a
   moins de 30 s, aucun appel supplémentaire n'est fait.
4. Vérifier qu'elle tourne : `https://<relais>/history/status` (public : compteurs par jour, dernier instantané,
   aucune donnée de course ; en cas d'échec, `last_attempt.error` vaut `true` et le détail est dans les journaux du Worker). `last_snapshot` doit avancer toutes les 5 min.
5. Export : le workflow **Retards TEC** (chaque lundi, ou « Run workflow » à la main) lit `/history/trips` avec
   un jeton OIDC de GitHub Actions. Le relais n'accepte que les jetons de la branche `main` du dépôt nommé par
   `LETEC_HISTORY_REPOSITORY` (`wrangler.toml`) : **aucun secret à créer**. Pour un export à la main, définir
   en plus `wrangler secret put LETEC_HISTORY_TOKEN` (au moins 32 caractères aléatoires) puis (sous Windows,
`pip install tzdata` d'abord : Python n'y trouve pas le fuseau Europe/Brussels) :

```sh
LETEC_HISTORY_TOKEN=… python -m server.delay_stats --relay https://<relais> --gtfs gtfs.zip \
    --save-history history.ndjson.xz --evaluate-days 7
```

Le rapport `resolution` dit combien de courses et d'arrêts ont été retrouvés dans le GTFS. Les courses absentes
du GTFS (horaire remplacé depuis) sont résolues depuis le flux seul (`resolved_from_feed`) : ligne et sens du
temps réel, heure prévue = heure estimée − retard. Si `unknown_trips` ou `unmatched_stops` sont élevés, corriger
avant d'aller plus loin. Plusieurs archives GTFS peuvent être données (`--gtfs` répété, la plus récente d'abord),
et plusieurs historiques (`--history` répété, par exemple les artefacts des semaines précédentes).

## Coûts

Estimés le 10 décembre 2026 avec le GTFS (~20 900 courses un jour de semaine, 30 arrêts en moyenne), à comparer aux
quotas gratuits des Durable Objects SQLite (par jour : 100 000 lignes écrites, 5 millions lues ; 5 Go stockés) :

| Poste | Par jour | Quota gratuit |
| --- | --- | --- |
| Lignes écrites | ~21 000 courses + ~21 000 effacées par la purge (après 42 jours) + 288 sauvegardes + quelques compteurs ≈ **43 000** | 100 000 |
| Lignes lues | ~21 000 (une par course écrite) + l'export du lundi (~150 000 une fois par semaine) | 5 000 000 |
| Stockage | ~1,3 Ko par course ≈ 27 Mo par jour, **~1,2 Go** au bout de 42 jours, plus le bloc `delay_live` (~200 Ko) | 5 Go |
| Requêtes | 288 alarmes | 100 000 |
| CPU | ~120 ms par collecte (décodage + sauvegarde) | — |

- Les compteurs par jour (`delay_days`) sont mis à jour **une fois par lot**, pas une fois par course.
- `/admin` et `/history/status` ne lisent que `delay_days`, jamais `delay_trips`.
- Attention : chaque requête des apps écrit aussi une ligne de statistiques (`usage_daily`), en plus de ce tableau.
  Les deux partagent les 100 000 lignes écrites par jour.
- Pour réduire : baisser `delay_history_days` dans `/admin` (stockage), ou décocher la collecte.

## Calcul et validation

- **Types de jour** : semaine, vacances scolaires, samedi, dimanche/férié. Les dates viennent d'un fichier
  `--calendar` (`{"public_holidays": [...], "school_holidays": [[début, fin], ...]}`) **à remplir avec le
  calendrier officiel** (Fédération Wallonie-Bruxelles) : aucune date n'est codée en dur.
- **Cases** de 30 min, deux niveaux : par arrêt, et par ligne/sens en repli quand un arrêt a trop peu de données.
- **Minimum 8 observations** par case, sinon rien n'est publié.
- **Valeurs** : médiane, 80ᵉ centile, % en retard (≥ 3 min, seuil arbitraire), arrêts supprimés, % de courses
  supprimées par ligne.
- **Prévisions comparées**, toutes sur les mêmes passages (ceux qui ont une case par arrêt ou par ligne) :
  - `horaire` : retard 0, la référence ;
  - `ligne` : médiane de la case ligne × sens × type de jour × demi-heure ;
  - `arret` : médiane de la case de l'arrêt, sinon celle de la ligne ;
  - `mixte` (celle prévue pour l'app) : la médiane de l'arrêt tirée vers celle de la ligne, d'autant plus que
    l'arrêt a peu d'observations (poids n / (n + 20)).
- **Évaluation** (`--evaluate-days 7`) : apprend sur les jours précédents, teste sur les 7 derniers, donne pour
  chaque prévision l'erreur moyenne et la part à ±1 et ±2 min. **Ne rien afficher dans l'app si la prévision ne
  fait pas nettement mieux que `horaire`** ; regarder aussi la couverture (part des passages pour lesquels on a
  une prévision).

## Limites connues

- **Un mois, c'est court** : assez pour les heures de pointe en semaine, pas pour les dimanches, les lignes peu
  fréquentes ni les changements de saison. Décembre ne prédit pas février.
- **Les retards GTFS-RT sont souvent des estimations** propagées, pas des passages mesurés. Les positions GPS
  (`vehicle-position`) mesureraient mieux : piste à garder pour une v2.
- **GTFS qui change** : les courses que l'archive GTFS ne connaît plus sont résolues depuis le flux, avec une
  heure prévue à la minute près (le retard du flux est arrondi). Garder les anciennes archives et les passer avec
  `--gtfs` donne une résolution exacte.
- **L'historique du relais est effacé après 42 jours** ; les artefacts du workflow sont gardés 90 jours. Pour un
  historique plus long, archiver les artefacts ailleurs (release, stockage) : à faire si l'évaluation le justifie.
- Seuls les arrêts présents dans le flux sont comptés ; les retards propagés par l'app aux arrêts suivants ne le
  sont pas.

## Reste à faire

- [x] Lancer `inspect-trip-updates.mjs` sur des instantanés réels et trancher les 4 questions ci-dessus
- [x] Activer la collecte (par défaut avec une clé, case dans `/admin`), export automatique sans secret (OIDC)
- [ ] Vérifier le volume et les quotas au bout de 2–3 jours (`/history/status`)
- [ ] Première résolution GTFS (workflow **Retards TEC**) : taux de courses et d'arrêts retrouvés
- [ ] Remplir le calendrier (fériés, vacances scolaires)
- [ ] Après 4 semaines : évaluation, choix du minimum d'observations et du seuil de retard
- [ ] Publication : fichier xz signé (`schedule_v2.signed_manifest`) à côté des horaires, dans `schedule.yml`
- [ ] App : téléchargement et vérification de signature comme les horaires, puis affichage
      — commencer par une tendance discrète (« souvent en retard ») plutôt qu'une heure précise
- [ ] Planificateur : probabilité de rater une correspondance
- [ ] Épingler `actions/setup-node` par SHA dans `server.yml`
