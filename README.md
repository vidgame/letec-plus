# LETEC+

Application Android de mobilité pour consulter le réseau TEC en Wallonie, préparer un trajet et suivre ses étapes.

## Installer sur un téléphone

Ouvrez `LETEC-plus-0.2.3.apk` sur un téléphone sous Android 8 ou ultérieur, puis touchez **Installer**. Si Android le demande, autorisez l’installation depuis l’application qui a ouvert le fichier. Cet APK est signé avec la clé de développement du projet. Une version précédente portant la même signature peut être mise à jour en conservant ses favoris.

Au premier lancement, connectez le téléphone au Wi-Fi pour télécharger les horaires. La carte s’ouvre sur Namur. Vous pouvez explorer une autre ville ou toucher **Ma position** pour la recentrer.

Sur ce PC, double-cliquez sur **Lancer-Pixel-9.cmd**. Le lanceur utilise le Pixel virtuel LETEC+, installe l’APK si nécessaire et ouvre l’application.

## Depuis l’accueil

- **Rechercher un itinéraire** ouvre le calculateur avec le départ, la destination et l’heure souhaitée. Touchez **Utiliser ma position** sous **Départ** pour y renseigner votre position. Accordez l’autorisation Android si elle est demandée.
- **Arrêts proches** classe jusqu’à douze arrêts dans un rayon de deux kilomètres autour du centre de la carte. La distance est mesurée à vol d’oiseau. Les points d’arrêt voisins de même nom sont regroupés. Touchez un arrêt dans la liste ou un cercle sur la carte pour ouvrir ses départs.
- La fiche d’un arrêt présente jusqu’à douze départs prévus dans les trois prochaines heures. Touchez un départ pour ouvrir la course correspondante dans les horaires de sa ligne. **Partir d’ici** et **Y aller** reportent l’arrêt dans le calculateur. L’étoile enregistre l’arrêt sur l’appareil.
- **Horaires** donne un accès direct à la recherche de lignes. **Favoris** rassemble les arrêts, les lignes et les trajets enregistrés. Le bouton en haut à droite de la carte permet de l’agrandir puis de revenir à l’accueil.
- Le fond clair met les arrêts en évidence. Dans **Paramètres → Carte**, activez **Fond de carte détaillé** pour afficher les routes en couleur et davantage de points d’intérêt.

## Fonctionnalités

- Carte vectorielle MapLibre, données OpenStreetMap et fond OpenFreeMap sans clé API.
- Carte centrée initialement sur Namur (ce point est une vue de départ, pas une position GPS).
- Zoom, déplacement, boussole, attributions du fond cartographique.
- Localisation sur la carte au premier plan, par GPS ou par le réseau selon les autorisations accordées. La carte accepte une position approximative.
- Bouton « Ma position », suivi de la caméra jusqu’au déplacement manuel de la carte.
- « Horaires » permet de retrouver une ligne par numéro ou par destination. Les horaires des bus et du métro léger TEC de Charleroi restent disponibles hors ligne après leur téléchargement.
- Les lignes de métro s’affichent en tête de « Rechercher ». Sélectionne une ligne puis un arrêt sur la carte pour voir ses prochains passages. Les rames dont la position est estimée à partir des horaires portent un pictogramme bleu avec une horloge.
- « Itinéraire » recherche un lieu ou un arrêt pour le départ et l’arrivée. Il recommande un trajet selon l’heure d’arrivée, la marche, le nombre de correspondances et leur marge. Jusqu’à trois alternatives peuvent montrer une arrivée plus tôt, un trajet plus simple, moins de marche ou une autre combinaison de lignes. Les fiches détaillent les horaires prévus ou en direct.
- « Lancer le suivi » affiche l’étape en cours. Tu peux valider les étapes manuellement ou laisser l’application avancer quand le GPS confirme ta progression. Les paramètres permettent de régler la validation automatique et les notifications à l’approche de l’arrêt de descente.
- « Véhicules » active les positions du direct sur la carte. Un appui sur un pictogramme ouvre la fiche de la course avec le tracé officiel, les arrêts, les heures prévues et les écarts en direct lorsqu’ils sont publiés.
- Les horaires d’une ligne indiquent la destination de chaque course et permettent de filtrer par sens. L’écran « Favoris » de la carte permet de retrouver ses lignes et de recalculer ses trajets enregistrés à partir du départ et de la destination. Les favoris sont enregistrés sur l’appareil.
- **Rappel de départ** : dans **Favoris → Trajets favoris**, la cloche d’un trajet règle une heure et des jours. À cette heure, Letec+ calcule le trajet avec le direct et affiche une notification avec l’arrêt à rejoindre, le numéro de la ligne, le passage en direct, le retard estimé et l’heure d’arrivée à destination (heure prévue + retard ou avance). La notification se met à jour jusqu’au départ du bus. Si le téléphone est hors ligne à l’heure prévue, le rappel part dès le retour de la connexion (jusqu’à deux heures de retard). Sans l’autorisation « Alarmes et rappels », Android peut décaler le rappel de quelques minutes.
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
- `JourneyLocationService.kt` : localisation pendant le suivi d’un itinéraire, y compris lorsque l’écran de l’application est masqué.
- `tec/` : accès aux données Belgian Mobility, calendrier GTFS indexé en SQLite et cache du temps réel.
- `server/` : relais des flux temps réel, cache partagé, quotas et tableau de bord d’administration.
- `Destination.kt` : validation des coordonnées du repère.
- `DestinationTest.kt` : rejet des coordonnées invalides.

## Données et confidentialité

La carte peut être utilisée sans autorisation de localisation. Hors suivi d’itinéraire, les mises à jour de position s’arrêtent quand l’application quitte le premier plan. Pendant un suivi actif, Android peut continuer à fournir la position via un service au premier plan, même lorsque l’écran est verrouillé. Le service s’arrête à la fin du suivi. Les alertes de descente dépendent des autorisations et des réglages de notification Android.

L’application utilise la position sur l’appareil pour la carte, le calcul d’itinéraire et le suivi. Les requêtes de carte révèlent au fournisseur les zones consultées et l’adresse IP.

À partir de trois caractères, le texte saisi dans les champs de départ et de destination est envoyé à [Photon](https://github.com/komoot/photon) après une courte pause de saisie. Photon utilise les données OpenStreetMap. Les recherches d’arrêts TEC et le calcul des trajets utilisent l’index local. Les distances et durées de marche sont estimées à partir des coordonnées.

Fond : [OpenFreeMap](https://openfreemap.org/), données © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). Respecter les conditions des fournisseurs ; évaluer l’hébergement et les exigences hors ligne avant une mise en production.

### Données TEC

Par défaut, l’application passe par le relais Letec+ pour les flux temps réel. L’APK contient l’adresse publique du relais et la clé d’abonnement Belgian Mobility est gérée côté serveur. Pour choisir un relais, utilise `-PLETEC_API_BASE_URL=https://ton-relais.example` ou définis la variable d’environnement `LETEC_API_BASE_URL`. Une valeur fournie avec `-P` est prioritaire. GitHub Actions utilise la variable de dépôt du même nom lorsqu’elle est renseignée, puis revient à la valeur de `gradle.properties` si elle est vide. Une compilation avec `-PLETEC_API_BASE_URL=` appelle directement les flux publics. [Guide du relais](api.md)

- **Horaires GTFS** : l’application vérifie chaque jour le catalogue publié sur GitHub Pages. Elle télécharge les blocs manquants ou, si l’instantané complet est plus petit, récupère les horaires en une requête et prépare le cache de blocs. Les mises à jour de moins de 10 Mo, catalogue compris, sont autorisées par défaut sur données mobiles. Ce choix est modifiable dans **Paramètres → Données et horaires**. Une mise à jour plus grosse attend un réseau Wi-Fi ou Ethernet non facturé. Sur ce réseau, l’archive officielle permet aussi un premier import si le catalogue ne propose pas d’instantané. L’application conserve les anciens horaires hors ligne jusqu’à la réussite de l’import.
- **Positions GTFS-RT** : requête au maximum toutes les 30 secondes au premier plan, quand « Véhicules » est activé et que la carte est suffisamment zoomée dans la zone TEC ou qu’une fiche de course est agrandie. L’application garde les véhicules visibles à moins de 30 km du centre et ignore les positions de plus de 90 secondes. Une position récente et cohérente avec le tracé permet de compléter certaines arrivées manquantes, signalées par « Estim. GPS ».
- **Prévisions GTFS-RT** : le flux des mises à jour de course est chargé au premier plan à l’ouverture d’une fiche de véhicule ou lors du calcul d’un trajet proche du départ, au plus toutes les 30 secondes.
- **Perturbations GTFS-RT** : les avis de service disponibles s’affichent pour les courses ou itinéraires concernés. Le relais partage un cache et des limites d’appel entre les utilisateurs. En accès direct, les flux temps réel partagent un plafond de 80 appels anonymes par installation sur 24 heures glissantes.
- Les appels TEC ne transmettent ni la position GPS ni le centre de la carte. La fiche de course distingue les heures prévues et les prévisions publiées.

Source des horaires et positions : [LETEC – Open Data via Belgian Mobility](https://data.belgianmobility.io/fr/data.html?agency=tec). La date de mise à jour figure dans l’application. Voir les [conditions d’accès et d’attribution](https://data.belgianmobility.io/en/terms.html).

## Prochaines étapes

Tracés piétons sur la voirie et vélo.

Le nom affiché se change dans `app/src/main/res/values/strings.xml`. L’identifiant provisoire est `be.letecplus` ; le fixer avant une première publication Play Store.
