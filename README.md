# LETEC+

Android app for the TEC public transport network in Wallonia, Belgium: map, offline timetables, live vehicles, journey planning and step-by-step journey tracking.

The app itself is in French.

## Features

- MapLibre map (OpenStreetMap / OpenFreeMap), GPS position and nearby stops
- Bus and Charleroi metro timetables, available offline
- Live positions and delays (GTFS-RT), service disruptions
- Journey planning with alternatives, step-by-step tracking and an alert before your stop
- Favourites (stops, lines, journeys) and departure reminders
- Background timetable updates, on Wi-Fi by default. Mobile data can be enabled in **Paramètres → Données et horaires** (Settings → Data and timetables), with a size limit. When the installed timetables are more than 7 days behind, the app offers to update them.

## Build

JDK 17 or 21, Android SDK 35, Android 8.0 (API 26) minimum.

```sh
./gradlew testDebugUnitTest assembleDebug
./gradlew installDebug
```

## Network calls

| Purpose | Address | Setting |
| --- | --- | --- |
| Live data (positions, delays, disruptions) | Letec+ relay: `<relay>/v1/tec/vehicle-position`, `/trip-update`, `/alert` | `LETEC_API_BASE_URL` |
| Timetables (catalogue and GTFS blocks) | `https://vidgame.github.io/letec-horaires/schedule/v2` | `tecScheduleUpdateUrl` in `tec/TecHttp.kt` |
| Timetables, fallback for the first import | Official Belgian Mobility GTFS archive | `TEC_STATIC_URL` in `tec/TecHttp.kt` |
| Base map | `tiles.openfreemap.org` | `MainActivity.kt` |
| Address search | `photon.komoot.io` | `tec/TecPlaceSearch.kt` |

TEC requests never send the GPS position or the map centre.

### Using your own relay

By default, the app calls the relay set in `gradle.properties` (`LETEC_API_BASE_URL=https://letec-relay.zanoni-louis.workers.dev`). The relay keeps the Belgian Mobility key on the server and shares one cache between all users. To use another server:

1. Deploy the relay from `server/` (Cloudflare Worker, Python or Docker), see [api.md](api.md).
2. Build with its HTTPS address. Sources are read in this order of priority:
   - `./gradlew assembleDebug -PLETEC_API_BASE_URL=https://my-relay.example`
   - the `LETEC_API_BASE_URL` environment variable (and the repository variable of the same name for GitHub Actions)
   - the value in `gradle.properties`
3. To run without a relay, build with `-PLETEC_API_BASE_URL=`: the app then calls the public Belgian Mobility feeds directly, limited to 80 calls per installation over 24 hours.

To publish your own timetables, see the GitHub Pages section of [api.md](api.md), then change `tecScheduleUpdateUrl`.

## App updates

LETEC+ updates itself from [GitHub releases](https://github.com/vidgame/letec-plus/releases). The app reads `update.json` from the latest release, downloads the APK and checks its size, SHA-256 hash, package name, version and certificate (which must match the installed app) before installing it. It checks for updates at launch, daily in the background on Wi-Fi, and from **Paramètres → Application** (Settings → App).

To publish a version, double-click **`Publier-LETEC.cmd`**: drop a release APK (or click « Compiler depuis le projet », which builds from the project and raises the version automatically), write the release notes, then click « Signer et publier » (sign and publish). The tool reads the latest version published on GitHub and refuses any version that is lower or equal. It checks the APK (package, not a debug build), signs it with the release key, generates `update.json`, creates a draft release, uploads the files with a progress bar, publishes the release, checks what the apps see, then deletes older releases. It also runs from the console: `tools\LetecPublisher.ps1 -Build -Notes "…" -Publish`.

The signing key stays on the publishing PC (`%USERPROFILE%\.letec`). Back it up: without it, installed apps can no longer be updated.

## Project layout

- `app/`: Android app (Kotlin)
- `app/src/main/java/be/letecplus/tec/`: TEC data, GTFS in SQLite, live data, journey planning
- `server/`: live data relay (Python or Cloudflare Worker) and timetable publication on GitHub Pages

## Data

Timetables and positions: [LETEC – Open Data via Belgian Mobility](https://data.belgianmobility.io/fr/data.html?agency=tec) ([terms](https://data.belgianmobility.io/en/terms.html)). Base map: [OpenFreeMap](https://openfreemap.org/), © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Address search uses [Photon](https://github.com/komoot/photon).
