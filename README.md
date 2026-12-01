# LETEC+

Application Android pour le réseau TEC en Wallonie : carte, horaires hors ligne, véhicules en direct, calcul d’itinéraire et suivi de trajet.

## Fonctionnalités

- Carte MapLibre (OpenStreetMap / OpenFreeMap), position GPS et arrêts proches
- Horaires des bus et du métro de Charleroi, disponibles hors ligne
- Positions et retards en direct (GTFS-RT), perturbations
- Itinéraires avec alternatives, suivi étape par étape et alerte avant la descente
- Favoris (arrêts, lignes, trajets) et rappels de départ
- Mise à jour des horaires en arrière-plan, en Wi-Fi par défaut. Les données mobiles s’activent dans **Paramètres → Données et horaires**, avec une taille maximale. Si les horaires ont plus de 7 jours de retard, l’app propose de les mettre à jour.

## Compiler

JDK 17 ou 21, SDK Android 35, Android 8.0 (API 26) minimum.

```sh
./gradlew testDebugUnitTest assembleDebug
./gradlew installDebug
```

## Appels réseau

| Usage | Adresse | Réglage |
| --- | --- | --- |
| Temps réel (positions, retards, perturbations) | Relais Letec+ : `<relais>/v1/tec/vehicle-position`, `/trip-update`, `/alert` | `LETEC_API_BASE_URL` |
| Horaires (catalogue et blocs GTFS) | `https://vidgame.github.io/letec-horaires/schedule/v1` | `tecScheduleUpdateUrl` dans `tec/TecHttp.kt` |
| Horaires, premier import de secours | Archive GTFS officielle Belgian Mobility | `TEC_STATIC_URL` dans `tec/TecHttp.kt` |
| Fond de carte | `tiles.openfreemap.org` | `MainActivity.kt` |
| Recherche d’adresses | `photon.komoot.io` | `tec/TecPlaceSearch.kt` |

Les appels TEC n’envoient ni la position GPS ni le centre de la carte.

### Utiliser son propre relais

Par défaut, l’app appelle le relais défini dans `gradle.properties` (`LETEC_API_BASE_URL=https://letec-relay.zanoni-louis.workers.dev`). Ce relais garde la clé Belgian Mobility côté serveur et partage un cache entre les utilisateurs. Pour utiliser un autre serveur :

1. Déployer le relais de `server/` (Cloudflare Worker, Python ou Docker), voir [api.md](api.md).
2. Compiler avec son adresse en HTTPS. Les sources sont lues dans cet ordre de priorité :
   - `./gradlew assembleDebug -PLETEC_API_BASE_URL=https://mon-relais.example`
   - variable d’environnement `LETEC_API_BASE_URL` (et variable de dépôt du même nom pour GitHub Actions)
   - valeur de `gradle.properties`
3. Pour se passer de relais, compiler avec `-PLETEC_API_BASE_URL=` : l’app appelle alors directement les flux publics de Belgian Mobility, limités à 80 appels par installation sur 24 h.

Pour publier ses propres horaires, voir la section GitHub Pages d’[api.md](api.md), puis modifier `tecScheduleUpdateUrl`.

## Mises à jour de l’application

LETEC+ se met à jour depuis les [releases GitHub](https://github.com/vidgame/letec-plus/releases). L’app lit `update.json` de la dernière release, télécharge l’APK et vérifie sa taille, son empreinte SHA-256, son nom de paquet, sa version et son certificat (identique à celui de l’app installée) avant de l’installer. La recherche se fait au lancement, chaque jour sur Wi-Fi en arrière-plan, et depuis **Paramètres → Application**.

Pour publier une version, double-cliquer sur **`Publier-LETEC.cmd`** : glisser une APK de release (ou cliquer sur « Compiler depuis le projet », qui augmente la version tout seul), écrire les notes de version, puis « Signer et publier ». L’outil lit la dernière version publiée sur GitHub et refuse toute version inférieure ou égale. Il vérifie l’APK (paquet, pas de version de debug), la signe avec la clé de release, génère `update.json`, crée la release en brouillon, envoie les fichiers avec une barre de progression, la rend publique, vérifie ce que voient les apps, puis supprime les anciennes releases. Il fonctionne aussi en console : `tools\LetecPublisher.ps1 -Build -Notes "…" -Publish`.

La clé de signature reste sur le PC de publication (`%USERPROFILE%\.letec`) : la sauvegarder, sans elle les apps installées ne peuvent plus être mises à jour.

## Structure

- `app/` : application Android (Kotlin)
- `app/src/main/java/be/letecplus/tec/` : données TEC, GTFS en SQLite, temps réel, calcul de trajet
- `server/` : relais temps réel (Python ou Cloudflare Worker) et publication des horaires sur GitHub Pages

## Données

Horaires et positions : [LETEC – Open Data via Belgian Mobility](https://data.belgianmobility.io/fr/data.html?agency=tec) ([conditions](https://data.belgianmobility.io/en/terms.html)). Fond de carte : [OpenFreeMap](https://openfreemap.org/), © [contributeurs OpenStreetMap](https://www.openstreetmap.org/copyright). La recherche d’adresses utilise [Photon](https://github.com/komoot/photon).
