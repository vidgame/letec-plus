# LETEC+

<!-- Status shown automatically (shields.io badges, refreshed by GitHub on every view) -->
<div align="center">

| | Latest version | Updated | |
| --- | :---: | :---: | --- |
| 📱 **Phone** (Android) | ![Android version](https://img.shields.io/github/v/release/vidgame/letec-plus?label=&color=2ea44f) | ![Release date](https://img.shields.io/github/release-date/vidgame/letec-plus?label=) | [Download the APK](https://github.com/vidgame/letec-plus/releases/latest) |
| 🌐 **Website** (1.0 RC) | ![Website deploy](https://img.shields.io/github/actions/workflow/status/vidgame/letec-plus/web.yml?branch=main&label=) | ![Last website change](https://img.shields.io/github/last-commit/vidgame/letec-plus/main?path=web&label=) | [Open the site](https://halte.norlide.com/) |

[![Last update](https://img.shields.io/github/last-commit/vidgame/letec-plus/main?label=last%20update)](https://github.com/vidgame/letec-plus/commits/main)
[![Android build](https://img.shields.io/github/actions/workflow/status/vidgame/letec-plus/android.yml?branch=main&label=Android%20build)](https://github.com/vidgame/letec-plus/actions/workflows/android.yml)
[![Server](https://img.shields.io/github/actions/workflow/status/vidgame/letec-plus/server.yml?branch=main&label=server)](https://github.com/vidgame/letec-plus/actions/workflows/server.yml)
[![License](https://img.shields.io/github/license/vidgame/letec-plus)](LICENSE)

</div>

Android app and website for the TEC public transport network in Wallonia, Belgium: map, offline timetables, live vehicles, journey planning and step-by-step journey tracking.

Both are in French.

**Website, now called Halte (1.0 release candidate): [halte.norlide.com](https://halte.norlide.com/)** ([open the app](https://halte.norlide.com/app/)). It works in any recent browser, on a phone or a computer, and can be installed as an app (PWA). See [LETEC+ web](#letec-web).

Made by [Norlide](https://norlide.com/). LETEC+ is an independent, unofficial app. It is not published, endorsed or supported by LETEC (TEC), the OTW or Belgian Mobility.

## Features

- MapLibre map (OpenStreetMap / OpenFreeMap), GPS position and nearby stops
- Bus and Charleroi metro timetables, available offline
- Live positions and delays (GTFS-RT), service disruptions
- Journey planning with alternatives, step-by-step tracking and an alert before your stop
- Favourites (stops, lines, journeys) and departure reminders
- Background timetable updates, on Wi-Fi by default. Mobile data can be enabled in **Paramètres → Données et horaires** (Settings → Data and timetables), with a size limit. When the installed timetables are more than 7 days behind, the app offers to update them.

## LETEC+ web

The website is the 1.0 release candidate of LETEC+ for browsers, in [`web/`](web/README.md). It runs with no server of its own: static files on GitHub Pages, and the same relay as the app for live data.

What it does:

- map with nearby stops, live vehicles and a pin on long press or right click
- search for stops, lines and addresses, or a journey typed as « départ vers arrivée »
- next departures with live delays, trip details, timetables by date and direction
- journey planning in the browser (up to 4 transfers, sorts, « Arriver à », live delays and GPS estimates, share link), and step-by-step tracking
- service disruptions, including those on your favourites
- favourites (stops, lines, journeys) kept in the browser
- offline: stops already opened keep working; once the site is installed, the whole network downloads (about 2 MB)

The Android app stays more complete: alerts before departure, tracking with the screen off, timetables always available offline.

How it is built and published:

- `web/tools/build_data.py` turns the TEC GTFS into static JSON files, one per line, so the browser only downloads the lines it needs.
- The site is Vite + TypeScript, without a framework. Journey search runs in a Web Worker.
- The « Site web » workflow (`.github/workflows/web.yml`) tests, builds and publishes the site on every push to `main` that touches `web/`, and every night with fresh timetables.

```sh
cd web
npm install
npm run data    # download the TEC GTFS and write public/data
npm run dev     # http://localhost:5173
npm test
npm run test:e2e   # browser tests on a made-up network, nothing leaves the machine
```

Details (data format, offline cache, using another relay): [web/README.md](web/README.md).

## Build the Android app

JDK 17 or 21, Android SDK 36, Android 8.0 (API 26) minimum.

```sh
./gradlew testDebugUnitTest assembleDebug
./gradlew installDebug
```

The release build goes through R8, which removes unused code and resources but keeps class names; the rules are in [`app/proguard-rules.pro`](app/proguard-rules.pro). After changing a dependency, check a release build on a phone: map, timetable import, live data, journey tracking and app update.

## Permissions

Why the app declares each sensitive permission:

| Permission | Why |
| --- | --- |
| `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` | Nearby stops, the map position and step-by-step journey tracking. The position never leaves the phone (see [Network calls](#network-calls)). |
| `ACCESS_BACKGROUND_LOCATION` | Only for a departure reminder set to « depuis ma position » (from my position): when the reminder fires, the app is closed, and the journey is planned again from where you are. Without it, the reminder uses the saved departure. |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION` | Journey tracking keeps following the position with the screen off, with a visible notification, until the journey ends or is stopped. |
| `POST_NOTIFICATIONS` | Departure reminders, the alert before your stop and the tracking notification. |
| `SCHEDULE_EXACT_ALARM` | Departure reminders on time: without it, Android may move them by a few minutes. The app shows a warning and works without it. |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | Battery optimisation can delay or block reminders. The app only opens Android's request from the reminder screen, when you touch the warning. |
| `RECEIVE_BOOT_COMPLETED` | Schedules reminders again after a restart, an app update or a time zone change. |
| `REQUEST_INSTALL_PACKAGES`, `UPDATE_PACKAGES_WITHOUT_USER_ACTION` | Self-update from GitHub releases (see [App updates](#app-updates)). The APK is checked (hash, package, version, certificate) before it is installed. A store version would drop both and leave updates to the store. |
| `INTERNET`, `ACCESS_NETWORK_STATE` | Live data, timetables, map and address search; the network state keeps timetable downloads on Wi-Fi by default. |

## Network calls

| Purpose | Address | Setting |
| --- | --- | --- |
| Live data (positions, delays, disruptions) | Letec+ relay: `<relay>/v1/tec/vehicle-position`, `/trip-update`, `/alert` | `LETEC_API_BASE_URL` |
| Live data of the test website, for the three networks | `<site>/v2/<network>/…`, only what changed: [docs/temps-reel.md](docs/temps-reel.md) (in French) | |
| Timetables (catalogue and GTFS blocks) | `https://vidgame.github.io/letec-horaires/schedule/v2` | `tecScheduleUpdateUrl` in `tec/TecHttp.kt` |
| Timetables, fallback for the first import | Official Belgian Mobility GTFS archive | `TEC_STATIC_URL` in `tec/TecHttp.kt` |
| Base map | `tiles.openfreemap.org` | `MainActivity.kt` |
| Address search | `photon.komoot.io` | `tec/TecPlaceSearch.kt` |

TEC requests never send the GPS position or the map centre. The website makes the same calls, from the browser: the relay, `tiles.openfreemap.org`, `photon.komoot.io` (only the typed text) and its own timetable files.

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

To publish a version, double-click **`Publier-LETEC.cmd`**: drop a release APK (or click « Compiler depuis le projet », which builds from the project and raises the version automatically), write the release notes, then click « Signer et publier » (sign and publish). The tool reads the latest version published on GitHub and refuses any version that is lower or equal. It checks the APK (package, not a debug build), signs it with the release key, generates `update.json`, creates a draft release, uploads the files with a progress bar, publishes the release and checks what the apps see. Older releases stay on GitHub. It also runs from the console: `tools\LetecPublisher.ps1 -Build -Notes "…" -Publish`.

The signing key stays on the publishing PC (`%USERPROFILE%\.letec`). Back it up: without it, installed apps can no longer be updated.

## Publishing your own self-updating build

A fork can ship its own signed APKs and have its installed apps update themselves from its own GitHub releases. This section covers the whole chain: signing key, build settings, the `update.json` file, the release, and the checks the app makes.

### How the app updates itself

1. The app downloads `UPDATE_URL`, by default `https://github.com/vidgame/letec-plus/releases/latest/download/update.json`. GitHub redirects `releases/latest/download/<file>` to that file in the most recent published release; drafts and pre-releases are ignored.
2. It parses `update.json` and keeps the release only if its `versionCode` is higher than the installed one.
3. It downloads the APK from the `url` field. That URL, and every redirect it follows, must be HTTPS on `github.com`, `objects.githubusercontent.com` or `release-assets.githubusercontent.com` (`TRUSTED_HOSTS` in `AppUpdates.kt`). Updates are therefore hosted on GitHub releases; another host requires changing that list.
4. Before installing, it checks the downloaded APK: exact `size`, SHA-256 equal to `sha256`, package name equal to the installed app's, `versionCode` equal to the one announced and higher than the installed one, and **a signing certificate identical to the installed app's** (a rotated key is accepted when its signing history contains the installed certificate).
5. It installs through Android's `PackageInstaller`. The first time, Android asks the user to allow LETEC+ to install apps and to confirm the installation. On Android 12 and later, once LETEC+ has installed an update itself, the following ones can install without a prompt.

The check runs at launch (at most every 6 hours), once a day in the background on an unmetered network with battery not low, and from **Paramètres → Application**. Automatic installation can be turned off there.

Consequence of the certificate check: an app installed from the official releases only accepts APKs signed with the official key. Users switching to a fork signed with another key must uninstall the app once, then install the fork's APK.

### 1. Create a signing key

Create the key once and keep it outside the repository (`*.jks` and `*.keystore` are ignored by git). The JDK's `keytool` is enough (Android Studio ships one in its `jbr` folder):

```sh
mkdir -p ~/.letec
keytool -genkeypair -v -keystore ~/.letec/release.jks -alias letec \
  -keyalg RSA -keysize 4096 -validity 10000 -storetype PKCS12
```

Then create `~/.letec/release.properties` (`%USERPROFILE%\.letec\release.properties` on Windows):

```properties
storeFile=C:/Users/me/.letec/release.jks
storePassword=…
keyAlias=letec
keyPassword=…
```

Write `storeFile` with forward slashes, even on Windows: Gradle reads this file as Java properties, where `\` is an escape character. With a PKCS12 keystore, `keyPassword` is the same as `storePassword`.

Gradle looks for this file at `~/.letec/release.properties`, or at the path in the `LETEC_RELEASE_PROPERTIES` environment variable. When it is found, `assembleRelease` signs the APK with it (v2 and v3 signature schemes).

**Back up the keystore and its passwords.** A lost key means installed apps can never accept another update.

### 2. Point the app to your repository

In `app/build.gradle.kts`:

- `UPDATE_URL`: replace `vidgame/letec-plus` with your `owner/repo`. The URL must stay `https://github.com/<owner>/<repo>/releases/latest/download/update.json`.
- `applicationId` (optional): give your fork its own package name, for example `org.example.letec`, so it can be installed next to the official app. Then also change `$Package` at the top of `tools/LetecPublisher.ps1`, which refuses any other package.
- `versionCode` / `versionName`: defaults used when the build gets no `-PletecVersionCode` / `-PletecVersionName`. Every release needs a strictly higher `versionCode` than the previous one, or installed apps ignore it.

### 3. Publish with the Windows tool

Requirements: Windows with PowerShell 5.1, a JDK (Android Studio's is detected automatically), the Android SDK build-tools (`aapt2`, `zipalign`, `apksigner`, found through `ANDROID_HOME` or `%LOCALAPPDATA%\Android\Sdk`), and the [GitHub CLI](https://cli.github.com/) logged in (`gh auth login`) with push rights on the destination repository.

1. Double-click `Publier-LETEC.cmd`.
2. In the « Destination et clé de signature » card, enter your `owner/repo` in « Dépôt GitHub » and choose your `release.properties` in « Clé (release.properties) ». Both are remembered in `%USERPROFILE%\.letec\publisher.json`. If the key is not at the default location, also set the `LETEC_RELEASE_PROPERTIES` environment variable to that path so Gradle uses the same key.
3. Click « Compiler depuis le projet » (or drop a release APK), write the notes, then « Signer et publier ».

The tool then:

- reads the latest release of the repository and computes the next version (`versionCode` + 1 and the next patch `versionName`), unless the project already declares a higher one;
- builds with `gradlew testDebugUnitTest assembleRelease -PletecVersionCode=… -PletecVersionName=…`, so failing unit tests block the release;
- refuses debug APKs, another package name, or a version that is not higher than the published one (both `versionCode` and `versionName`);
- aligns the APK with `zipalign` and signs it with `apksigner` and your key, then checks the result;
- writes `dist/update.json`;
- creates a draft release tagged `v<versionName>` on `main`, uploads the APK and `update.json`, publishes it as the latest release, and waits until `releases/latest/download/update.json` returns the new version;
- leaves the older releases and their tags on GitHub (`-KeepOld` is still accepted but has no effect).

Console equivalents:

```powershell
tools\LetecPublisher.ps1 -Build -Notes "Fixes" -Repo owner/repo                 # build, check and sign, publish nothing
tools\LetecPublisher.ps1 -Build -Notes "Fixes" -Repo owner/repo -Publish        # … and publish
tools\LetecPublisher.ps1 -Apk app-release.apk -Notes "Fixes" -Repo owner/repo -Publish
```

`-SigningProperties <path>` selects another `release.properties`.

### 4. Publish by hand (any OS)

Without the Windows tool, the same steps with the command line. Gradle only writes `app-release.apk` when it finds your `release.properties`; otherwise it writes an unsigned `app-release-unsigned.apk`, which must be signed with `apksigner sign` first.

```sh
# Build and sign (Gradle signs with ~/.letec/release.properties or $LETEC_RELEASE_PROPERTIES)
./gradlew testDebugUnitTest assembleRelease -PletecVersionCode=7 -PletecVersionName=0.3.1
mkdir -p dist
cp app/build/outputs/apk/release/app-release.apk dist/LETEC-plus-0.3.1.apk

# Check the signature and note the certificate digest
apksigner verify --print-certs dist/LETEC-plus-0.3.1.apk

# Size and SHA-256 for update.json
wc -c < dist/LETEC-plus-0.3.1.apk
shasum -a 256 dist/LETEC-plus-0.3.1.apk
```

Write `dist/update.json`:

```json
{
  "versionCode": 7,
  "versionName": "0.3.1",
  "url": "https://github.com/owner/repo/releases/download/v0.3.1/LETEC-plus-0.3.1.apk",
  "sha256": "<64 lowercase hexadecimal characters>",
  "size": 12345678,
  "notes": "What changed in this version."
}
```

| Field | Rules checked by the app |
| --- | --- |
| `versionCode` | integer above 0, higher than the installed version, equal to the APK's |
| `versionName` | non-empty, 40 characters at most |
| `url` | HTTPS on one of the trusted GitHub hosts, no user info, port 443 |
| `sha256` | SHA-256 of the APK, 64 hexadecimal characters |
| `size` | exact APK size in bytes, 1 byte to 150 MB |
| `notes` | optional, shown in the update prompt (first 2,000 characters) |

The whole file must stay under 64 KB. Then publish both files in one release marked as latest:

```sh
gh release create v0.3.1 dist/LETEC-plus-0.3.1.apk dist/update.json \
  --repo owner/repo --title "LETEC+ 0.3.1" --notes "What changed in this version." --latest
curl -sL https://github.com/owner/repo/releases/latest/download/update.json
```

The last command must return the new `update.json`. Do not mark the release as a pre-release: `releases/latest` ignores pre-releases.

### Checklist when an update does not arrive

- `versionCode` is higher than the installed one, in both the APK and `update.json`.
- The installed app was signed with the same key as the new APK (`apksigner verify --print-certs` on both).
- `UPDATE_URL` in the installed build points to the repository where the release was published.
- The release is published (not a draft or pre-release) and is the latest one.
- `size` and `sha256` were computed on the exact file uploaded, after signing.
- On the phone, LETEC+ is allowed to install apps (Android settings → Apps → Special access → Install unknown apps).

## Project layout

- `app/`: Android app (Kotlin)
- `web/`: website / PWA (Vite + TypeScript) and the script that builds its timetable files
- `app/src/main/java/be/letecplus/tec/`: TEC data, GTFS in SQLite, live data, journey planning
- `app/src/main/java/be/letecplus/`: the Android screens. Their state and rules go into plain Kotlin classes, tested without Android (for example `tec/JourneyFollowState.kt` for journey tracking and `PanelMotion.kt` for the sliding panels), and the screens only build the views. Keep new files under about 800 lines.
- `server/`: live data relay (Python or Cloudflare Worker) and timetable publication on GitHub Pages
- `docs/algorithme-itineraires.md`: how the website searches, rates and picks journeys, the experiments behind its settings and how to repeat them (in French)
- `docs/prevision-retards.md`: delay prediction (history collected by the Cloudflare relay, weekly export and evaluation by the « Retards TEC » workflow; in French)

## Data

Timetables and positions: [LETEC – Open Data via Belgian Mobility](https://data.belgianmobility.io/fr/data.html?agency=tec) ([terms](https://data.belgianmobility.io/en/terms.html)). Base map: [OpenFreeMap](https://openfreemap.org/), © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Address search uses [Photon](https://github.com/komoot/photon).

## License

LETEC+ is licensed under the **GNU General Public License v3.0** ([GPL-3.0](LICENSE)).

The LETEC+ source code (Android app, website, relay servers and tools) is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License, version 3, as published by the Free Software Foundation. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

Copyright (C) 2026 vidgame.

The app shows these credits, the licences of the bundled third-party libraries (MapLibre Native under BSD-2-Clause, Protocol Buffers under BSD-3-Clause, AndroidX, Kotlin, kotlinx.coroutines and GTFS Realtime Bindings under Apache 2.0, XZ for Java under 0BSD) and the full Apache 2.0 text in **Paramètres → À propos → Mentions légales et licences** (`app/src/main/res/raw/legal_notices.txt`). Update that file when a dependency is added.

This license covers the code only. TEC timetables and live data are published by LETEC under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) through Belgian Mobility (LETEC+ converts them into compressed blocks, search indexes and estimates), and map data is © OpenStreetMap contributors; see [Data](#data).
