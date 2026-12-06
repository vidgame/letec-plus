# Prévision des retards — base de travail

> État : **prototype, rien n'est visible dans l'app.** La collecte est écrite et testée, mais désactivée par
> défaut. Le calcul des statistiques fonctionne sur des données de test, pas encore sur des données réelles.

## L'idée

Le temps réel (GTFS-RT) donne le retard d'un bus **déjà en route**. Pour un départ dans 40 minutes, ou pour
juger une correspondance, l'app n'a que l'horaire théorique. Un historique de quelques semaines permet de dire :

- **« 17:42 — d'habitude +6 min »** pour un départ qui n'a pas encore de temps réel ;
- **« correspondance ratée 1 fois sur 3 »** dans le planificateur (et préférer un trajet plus fiable) ;
- **« à l'heure 75 % du temps entre 7 h et 9 h »**, et la part de courses supprimées, par ligne.

Quand le temps réel existe, il reste prioritaire : l'historique ne le remplace jamais.

## Architecture

```
TEC trip-update ──(1/min)──▶ Worker Cloudflare (Durable Object)
                              ├─ en mémoire : dernière valeur par arrêt des courses en cours
                              └─ SQLite : 1 ligne par course terminée (table delay_trips)
                                          │  GET /history/trips (jeton)
                                          ▼
                  server/delay_stats.py + GTFS statique
                  ├─ retrouve ligne, sens, heure prévue de chaque arrêt
                  ├─ cases : ligne × sens × arrêt × type de jour × demi-heure
                  ├─ évaluation sur les derniers jours
                  └─ fichier compact ──▶ (à faire) signé, publié sur GitHub Pages ──▶ app
```

Le Worker ne connaît pas les horaires : il stocke les valeurs **brutes** du flux. Le croisement avec le GTFS se
fait en Python, là où le GTFS est déjà chargé pour publier les horaires.

### Fichiers

| Fichier | Rôle |
| --- | --- |
| `server/cloudflare/gtfs-rt.mjs` | Décodeur protobuf minimal (TripUpdate seulement), sans dépendance |
| `server/cloudflare/delay-history.mjs` | Collecteur : fusion des instantanés, gel des arrêts passés, écriture, purge, pages |
| `server/cloudflare/worker.mjs` | Alarme chaque minute, réglages `collect_delays` / `delay_history_days`, `GET /history/trips` |
| `server/cloudflare/dashboard.mjs` | Case à cocher et état de la collecte dans `/admin` |
| `server/cloudflare/inspect-trip-updates.mjs` | Analyse d'instantanés réels, pour valider les hypothèses |
| `server/delay_stats.py` | Résolution GTFS, cases, évaluation, export |
| `server/cloudflare/test/`, `server/test_delay_stats.py` | Tests (`.github/workflows/server.yml`) |

### Ce que stocke une ligne `delay_trips`

`service_date`, `trip_id`, `route_id`, `direction_id`, `start_time`, `cancelled`, `trip_delay`, `first_seen`,
`last_seen`, et `stops` : un tableau JSON de
`[clé, stop_id, "a"|"d", delay, time, supprimé, gelé]` où la clé est le `stop_sequence` (ou `"id:<stop_id>"`).

- Pour chaque arrêt, on garde **la dernière valeur publiée avant le passage** : un arrêt est « gelé » quand son
  heure prévue est passée de plus de 2 min. Les valeurs suivantes (souvent propagées) sont ignorées.
- Une course absente du flux depuis 15 min est écrite (une seule écriture SQL par course).
- Si le Durable Object est évincé, les courses en cours repartent de zéro et sont fusionnées avec la ligne déjà
  écrite. On perd au pire quelques valeurs.

## À vérifier en premier (avant d'activer quoi que ce soit)

Le format exact du flux TEC décide de plusieurs règles. Avec quelques instantanés réels :

```sh
curl -o snap-1.pb https://<relais>/v1/tec/trip-update   # puis snap-2.pb 2 min plus tard, etc.
node server/cloudflare/inspect-trip-updates.mjs snap-*.pb
```

1. **`time` est-il l'heure prévue ou l'heure estimée** quand `delay` est aussi donné ? Un commentaire de
   `TecTrip.kt` dit que TEC laisse parfois l'heure prévue. Le gel des arrêts (`passedAt` dans
   `delay-history.mjs`) prend la plus tardive des deux par prudence. À simplifier une fois tranché.
2. **Les arrêts passés restent-ils dans le flux, et changent-ils encore ?** S'ils disparaissent, la dernière
   valeur vue est la bonne et le gel ne sert presque à rien. S'ils restent et changent, le gel est essentiel.
3. **`stop_sequence`, `route_id`, `direction_id` sont-ils remplis ?** Sinon la résolution passe par `stop_id`
   (ambigu sur les boucles) et le GTFS.
4. **Volume** : nombre de courses par jour, donc de lignes écrites (voir Coûts).

## Mise en service

1. Déployer le Worker (`wrangler deploy`). Pas de nouvelle migration : la table est créée au démarrage.
2. `wrangler secret put LETEC_HISTORY_TOKEN` : au moins 32 caractères aléatoires, pour l'export.
3. Dans `/admin` → **Historique des retards** → cocher la collecte. Il faut une clé Belgian Mobility : l'accès
   public n'autorise qu'environ 80 appels par jour, pas un par minute.
4. La collecte passe par le même cache et le même budget que les utilisateurs : si une app a demandé
   `trip-update` il y a moins de 30 s, aucun appel supplémentaire n'est fait.
5. Après quelques jours, vérifier l'état dans `/admin`, puis lancer une première résolution :

```sh
LETEC_HISTORY_TOKEN=… python -m server.delay_stats --relay https://<relais> --gtfs gtfs.zip \
    --save-history history.ndjson
```

Le rapport `resolution` dit combien de courses et d'arrêts ont été retrouvés dans le GTFS. Si `unknown_trips` ou
`unmatched_stops` sont élevés, corriger avant d'aller plus loin.

## Coûts (à mesurer)

- **Écritures** : une ligne par course et par jour, plus la purge. TEC fait quelques milliers de courses par jour,
  donc quelques milliers d'écritures. Les instantanés eux-mêmes ne sont **jamais** écrits ligne par ligne :
  écrire chaque minute toutes les prévisions coûterait des millions d'écritures par jour.
- **Stockage** : ~1 Ko par course → de l'ordre de 5 Mo par jour, ~200 Mo pour 42 jours.
- **CPU** : un décodage de `trip-update` (jusqu'à 8 Mo) par minute.
- Vérifier les quotas du plan Cloudflare utilisé (lignes écrites par jour, stockage SQLite des Durable Objects).
  L'affichage de `/admin` compte toutes les lignes (`COUNT(*)`) : à remplacer par un compteur si la table grossit.

## Calcul et validation

- **Types de jour** : semaine, vacances scolaires, samedi, dimanche/férié. Les dates viennent d'un fichier
  `--calendar` (`{"public_holidays": [...], "school_holidays": [[début, fin], ...]}`) **à remplir avec le
  calendrier officiel** (Fédération Wallonie-Bruxelles) : aucune date n'est codée en dur.
- **Cases** de 30 min, deux niveaux : par arrêt, et par ligne/sens en repli quand un arrêt a trop peu de données.
- **Minimum 8 observations** par case, sinon rien n'est publié.
- **Valeurs** : médiane, 80ᵉ centile, % en retard (≥ 3 min, seuil arbitraire), arrêts supprimés, % de courses
  supprimées par ligne.
- **Évaluation** (`--evaluate-days 7`) : apprend sur les jours précédents, teste sur les 7 derniers, compare
  l'erreur moyenne de la prévision à celle de l'horaire seul. **Ne rien afficher dans l'app si la prévision ne
  fait pas nettement mieux** ; regarder aussi la couverture (part des passages pour lesquels on a une prévision).

## Limites connues

- **Un mois, c'est court** : assez pour les heures de pointe en semaine, pas pour les dimanches, les lignes peu
  fréquentes ni les changements de saison. Décembre ne prédit pas février.
- **Les retards GTFS-RT sont souvent des estimations** propagées, pas des passages mesurés. Les positions GPS
  (`vehicle-position`) mesureraient mieux : piste à garder pour une v2.
- **GTFS qui change** : `delay_stats.py` résout tout l'historique avec une seule archive GTFS. Si les `trip_id`
  changent d'une publication à l'autre, les vieilles courses deviennent `unknown_trips`. Solution prévue :
  résoudre chaque jour avec le GTFS du jour et garder le résultat.
- Seuls les arrêts présents dans le flux sont comptés ; les retards propagés par l'app aux arrêts suivants ne le
  sont pas.

## Reste à faire

- [ ] Lancer `inspect-trip-updates.mjs` sur des instantanés réels et trancher les 4 questions ci-dessus
- [ ] Activer la collecte, vérifier le volume et les quotas au bout de 2–3 jours
- [ ] Première résolution GTFS : taux de courses et d'arrêts retrouvés
- [ ] Remplir le calendrier (fériés, vacances scolaires)
- [ ] Après 4 semaines : évaluation, choix du minimum d'observations et du seuil de retard
- [ ] Publication : fichier xz signé (`schedule_v2.signed_manifest`) à côté des horaires, dans `schedule.yml`
- [ ] App : téléchargement et vérification de signature comme les horaires, puis affichage
      — commencer par une tendance discrète (« souvent en retard ») plutôt qu'une heure précise
- [ ] Planificateur : probabilité de rater une correspondance
- [ ] Épingler `actions/setup-node` par SHA dans `server.yml`
