# Vérification sur appareil

À réaliser sur un appareil Android ou un émulateur avant diffusion :

1. Premier lancement : carte de Namur visible, attributions accessibles, aucun dialogue de permission automatique.
2. « Ma position » : autoriser la position précise, injecter une position sur émulateur ; vérifier marqueur, précision et recentrage.
3. Refaire avec permission approximative uniquement ; le réseau doit pouvoir fournir une position.
4. Refuser la permission, puis la refuser durablement : la carte reste utilisable et le bouton permet d’accéder aux réglages de l’application.
5. Désactiver le GPS puis le réactiver dans les réglages : vérifier la reprise des mises à jour. Tester aussi à l’intérieur sans signal GPS.
6. Déplacer la carte manuellement : le GPS ne doit plus ramener la caméra ; « Ma position » réactive le suivi.
7. Appui long sur la carte pour afficher la destination. Vérifier que le repère est conservé après une rotation et que le bouton de fermeture retire le repère et sa fiche.
8. Toucher « Itinéraire vers ce repère » et vérifier que la destination est préremplie. Avec une position récente dans la zone TEC, vérifier que le départ est « Ma position ». Sans GPS, sélectionner un arrêt de départ. Calculer le trajet et afficher une option sur la carte.
9. Couper Internet avant chargement : message puis reprise via « Réessayer carte » après reconnexion.
10. Passer en arrière-plan et revenir, verrouiller/déverrouiller, retirer la permission via les réglages : aucune mise à jour en arrière-plan et reprise sans crash.
11. Vérifier petits écrans, taille de texte agrandie, TalkBack et appareils Android 15+ (barres système).

Ces vérifications matérielles ne sont pas déclarées comme exécutées par la seule compilation.

## Vérification de la version 0.2.0

Le 22 novembre 2026, les compilations Android de développement et de distribution ont abouti avec Gradle 8.9 et le SDK 35.

- Les 45 tests unitaires Android et les 11 tests Python du relais et de la publication des horaires ont réussi. Lint signale 26 avertissements et aucune erreur bloquante.
- Sur le Pixel 9 virtuel sous Android 16, la liste des arrêts de Namur a présenté les distances par rapport au centre de la carte. La fiche de NAMUR Rue Rogier a regroupé deux points d’arrêt et affiché un départ prévu de la ligne 2 vers Saint-Servais.
- Un arrêt ajouté aux favoris a été rouvert depuis **Favoris**. **Itinéraire depuis ici** a prérempli le départ du calculateur. Une recherche de la rue de la Gare Fleurie à Jambes a abouti à une proposition avec ses étapes et son tracé sur la carte.
- Depuis NAMUR Pont de France, toucher le départ de la ligne 4 vers MONT CHU a ouvert la fiche de la course correspondante, avec le passage à Pont de France à la même heure.
- Une installation de test vierge a téléchargé les horaires sur le Wi-Fi et terminé leur import. Depuis **Arrêts proches**, **Itinéraire vers ici** a renseigné NAMUR Rue Rogier comme destination. La sélection a été conservée en paysage avec la taille du texte à 130 %, puis au retour en portrait.
- La carte claire a été ouverte en plein écran. Le bouton Retour a rétabli l’accueil et sa barre de recherche. Le réglage **Fond de carte détaillé** a été activé puis désactivé depuis les paramètres.
- L’APK de distribution est signé en v2 et v3 avec le même certificat que l’ancien APK du projet. Son manifeste cible Android 15 et accepte Android 8 ou ultérieur.

## Vérification de la version 0.2.1

- Sur le Pixel 9 virtuel, les dimensions de la carte et les positions des commandes de zoom, de localisation et de navigation sont restées identiques après six changements de zoom autour de Namur.
- **Arrêts proches** a ouvert la fiche et les départs de NAMUR Rue Rogier après ces changements de zoom.
- Les 45 tests unitaires Android ont réussi. Lint a signalé 26 avertissements et aucune erreur. L’APK signé a été installé en mise à jour avec le lanceur Windows.

## Vérification de la version 0.2.2

- Sur le Pixel 9 virtuel, **Utiliser ma position** a renseigné le départ à partir d’une position simulée à Namur et conservé le repère cartographique en destination.
- Sur une copie sans autorisation préalable, toucher le bouton a ouvert la demande Android. Le refus a affiché le lien **Autorisations**. Une deuxième tentative accordée a rempli le départ sans quitter le formulaire.
- Les 45 tests unitaires Android et le contrôle Lint ont abouti.
