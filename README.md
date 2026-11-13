# letec+

Première base d’une application Android de mobilité, en Kotlin. Nom provisoire : **letec+** ; nom technique prévu pour GitHub : **letec-plus**.

## Fonctionnalités

- Carte vectorielle MapLibre, données OpenStreetMap et fond OpenFreeMap sans clé API.
- Carte centrée initialement sur Namur (ce point est une vue de départ, pas une position GPS).
- Zoom, déplacement, boussole, attributions du fond cartographique.
- Localisation Android au premier plan, GPS ou réseau suivant les autorisations disponibles ; position approximative acceptée.
- Bouton « Ma position », suivi de la caméra jusqu’au déplacement manuel de la carte.
- « Rechercher » permet de filtrer les véhicules par numéro de ligne ou par destination. Les horaires des bus et du métro léger TEC de Charleroi restent disponibles hors ligne après leur téléchargement.
- Les lignes de métro s’affichent en tête de « Rechercher ». Sélectionne une ligne puis un arrêt sur la carte pour voir ses prochains passages. Les rames dont la position est estimée à partir des horaires portent un pictogramme bleu avec une horloge.
- « Itinéraire » recherche un lieu ou un arrêt pour le départ et l’arrivée. Il recommande un trajet selon l’heure d’arrivée, la marche, le nombre de correspondances et leur marge. Jusqu’à trois alternatives peuvent montrer une arrivée plus tôt, un trajet plus simple, moins de marche ou une autre combinaison de lignes. Les fiches détaillent les horaires prévus ou en direct.
- « Bus et métro » active les positions du direct sur la carte. Un appui sur un pictogramme ouvre la fiche de la course avec le tracé officiel, les arrêts, les heures prévues et les écarts en direct lorsqu’ils sont publiés.
- Destination choisie par appui long, conservée lors d’une rotation, effaçable.
- « Itinéraire vers ce repère » ouvre le calculateur avec le point sélectionné en destination et, si elle est disponible, la position actuelle en départ.
- Messages en cas de permission refusée, de localisation désactivée ou de problème de carte.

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
- `TecMap.kt` : affichage des véhicules et consultation des départs TEC.
- `tec/` : accès aux deux flux Belgian Mobility, calendrier GTFS indexé en SQLite et cache du direct.
- `server/` : relais des flux temps réel, cache partagé, quotas et tableau de bord d’administration.
- `Destination.kt` : validation des coordonnées du repère.
- `DestinationTest.kt` : rejet des coordonnées invalides.

## Données et confidentialité

Par défaut, l’application appelle directement les flux publics. Le mode abonné est disponible dans une compilation `debug` locale. Les mises à jour GPS s’arrêtent quand l’écran quitte le premier plan. La carte peut être utilisée sans permission de localisation. Les coordonnées GPS restent dans l’application. Les requêtes de carte révèlent au fournisseur les zones consultées et l’adresse IP.

À partir de trois caractères, le texte saisi dans les champs de départ et de destination est envoyé à [Photon](https://github.com/komoot/photon) après une courte pause de saisie. Photon utilise les données OpenStreetMap. Les recherches d’arrêts TEC et le calcul des trajets utilisent l’index local. Les distances et durées de marche sont estimées à partir des coordonnées.

Fond : [OpenFreeMap](https://openfreemap.org/), données © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Respecter les conditions des fournisseurs ; évaluer l’hébergement et les exigences hors ligne avant une mise en production.

### Données TEC

Pour héberger le relais et configurer l’abonnement Belgian Mobility côté serveur, suis le [guide API](api.md).

- **Horaires GTFS** : téléchargement automatique au premier démarrage avec Internet. L’archive officielle faisait environ 76 Mo lors de la vérification. L’application conserve un index hors ligne des horaires, des courses et de leurs tracés. La mise à niveau d’un ancien index télécharge l’archive une fois et conserve les horaires existants pendant l’import. Les vérifications suivantes ont lieu au maximum tous les 14 jours, ou tous les jours dans les sept jours précédant l’expiration. L’application utilise les validateurs HTTP disponibles et remplace l’index uniquement après un import réussi.
- **Positions GTFS-RT** : requête au maximum toutes les 30 secondes au premier plan, quand « Bus et métro » est activé et que la carte est suffisamment zoomée dans la zone TEC ou qu’une fiche de course est agrandie. L’application garde les véhicules visibles à moins de 30 km du centre et ignore les positions de plus de 90 secondes. Une position récente et cohérente avec le tracé permet de compléter certaines arrivées manquantes, signalées par « Estim. GPS ».
- **Prévisions GTFS-RT** : le flux des mises à jour de course est chargé au premier plan à l’ouverture d’une fiche de véhicule ou lors du calcul d’un trajet proche du départ, au plus toutes les 30 secondes. Le relais applique le cache et les limites communes configurés dans `/admin`. Sans relais, les deux flux partagent un plafond de 80 appels anonymes par installation sur 24 heures glissantes.
- Les appels TEC ne transmettent ni la position GPS ni le centre de la carte. La fiche de course distingue les heures prévues et les prévisions publiées.

Source des horaires et positions : [LETEC – Open Data via Belgian Mobility](https://data.belgianmobility.io/fr/data.html?agency=tec). La date de mise à jour figure dans l’application. Voir les [conditions d’accès et d’attribution](https://data.belgianmobility.io/en/terms.html).

## Prochaines étapes

Tracés piétons sur la voirie, vélo et favoris.

Le nom affiché se change dans `app/src/main/res/values/strings.xml`. L’identifiant provisoire est `be.letecplus` ; le fixer avant une première publication Play Store.
