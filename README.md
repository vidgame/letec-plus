# LETEC+

Application Android pour le réseau TEC en Wallonie : carte, horaires hors ligne, véhicules en direct, calcul d’itinéraire et suivi de trajet.

## Fonctionnalités

- Carte MapLibre (OpenStreetMap / OpenFreeMap), position GPS et arrêts proches
- Horaires des bus et du métro de Charleroi, disponibles hors ligne
- Positions et retards en direct (GTFS-RT), perturbations
- Itinéraires avec alternatives, suivi étape par étape et alerte avant la descente
- Favoris (arrêts, lignes, trajets) et rappels de départ

## Compiler

JDK 17 ou 21, SDK Android 35, Android 8.0 (API 26) minimum.

```sh
./gradlew testDebugUnitTest assembleDebug
./gradlew installDebug
```

L’adresse du relais temps réel se règle avec `-PLETEC_API_BASE_URL=…` (vide = flux publics directs). Voir [api.md](api.md) pour le relais.

## Structure

- `app/` : application Android (Kotlin)
- `app/src/main/java/be/letecplus/tec/` : données TEC, GTFS en SQLite, temps réel, calcul de trajet
- `server/` : relais temps réel (Python ou Cloudflare Worker) et publication des horaires sur GitHub Pages

## Données

Horaires et positions : [LETEC – Open Data via Belgian Mobility](https://data.belgianmobility.io/fr/data.html?agency=tec) ([conditions](https://data.belgianmobility.io/en/terms.html)). Fond de carte : [OpenFreeMap](https://openfreemap.org/), © [contributeurs OpenStreetMap](https://www.openstreetmap.org/copyright). La recherche d’adresses utilise [Photon](https://github.com/komoot/photon).
