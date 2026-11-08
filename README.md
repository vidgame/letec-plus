# letec+

Première base d’une application Android de mobilité, en Kotlin. Nom provisoire : **letec+** ; nom technique prévu pour GitHub : **letec-plus**.

## Fonctionnalités

- Carte vectorielle MapLibre, données OpenStreetMap et fond OpenFreeMap sans clé API.
- Carte centrée initialement sur Namur (ce point est une vue de départ, pas une position GPS).
- Zoom, déplacement, boussole, attributions du fond cartographique.
- Localisation Android au premier plan, GPS ou réseau suivant les autorisations disponibles ; position approximative acceptée.
- Bouton « Ma position », suivi de la caméra jusqu’au déplacement manuel de la carte.
- Destination choisie par appui long, conservée lors d’une rotation, effaçable.
- « Ouvrir le guidage » transmet la destination à une application compatible via une URI `geo:`. Le calcul de trajet et le guidage sont effectués par cette application.
- Messages en cas de permission refusée, localisation désactivée, problème de carte ou absence d’application de navigation.

## Démarrer

Ouvrir ce dossier dans Android Studio, utiliser JDK 17 ou 21 et installer le SDK Android 35. Android **8.0/API 26** minimum.

```sh
./gradlew testDebugUnitTest lintDebug assembleDebug
./gradlew installDebug
```

L’APK se trouve dans `app/build/outputs/apk/debug/app-debug.apk`. Le workflow GitHub Actions prépare le même APK sur chaque push vers `main` et chaque pull request.

Sur émulateur : choisir une image avec prise en charge OpenGL ES et injecter une position dans **Extended controls → Location**. Sur téléphone : activer la localisation, toucher « Ma position » puis autoriser l’accès pendant l’utilisation. Une connexion Internet est nécessaire au chargement de la carte.

## Architecture

- `MainActivity.kt` : écran natif, cycle de vie de la carte, autorisations et abonnement à la localisation Android.
- `Destination.kt` : validation des coordonnées et URI de navigation indépendante de la langue du téléphone.
- `DestinationTest.kt` : coordonnées invalides et format de navigation sous locale française.

## Données et confidentialité

Pas de compte, de backend, de télémétrie ni de stockage de l’historique des positions. Les mises à jour GPS s’arrêtent quand l’écran quitte le premier plan. La carte peut être utilisée sans permission de localisation. Les coordonnées GPS restent dans l’application ; les requêtes de carte révèlent au fournisseur les zones consultées et l’adresse IP. Le bouton de guidage transmet la destination choisie à l’application sélectionnée.

Fond : [OpenFreeMap](https://openfreemap.org/), données © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Respecter les conditions des fournisseurs ; évaluer l’hébergement et les exigences hors ligne avant une mise en production.

## Prochaines étapes

Recherche d’adresses, moteur d’itinéraires intégré, modes marche/vélo/transports, favoris et données d’arrêts/horaires sous réserve d’une source autorisée. Aucun horaire TEC ni trafic en temps réel n’est intégré à ce stade.

Le nom affiché se change dans `app/src/main/res/values/strings.xml`. L’identifiant provisoire est `be.letecplus` ; le fixer avant une première publication Play Store.
