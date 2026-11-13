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

## Résultat de la vérification automatisée

Le 8 novembre 2026, avec Java 21, Gradle 8.9 et SDK Android 35 :

- `testDebugUnitTest lintDebug assembleDebug` : **BUILD SUCCESSFUL**.
- 2 tests unitaires réussis, aucune erreur Lint bloquante.
- Avertissements restants : textes français à extraire en ressources pour la traduction, configuration de transfert des données Android et mise à jour d’une dépendance. Les marqueurs MapLibre utilisent encore l’API d’annotations dépréciée.
- Fond OpenFreeMap : style JSON reçu et valide.
- Aucun test sur téléphone ni émulateur exécuté ; la liste ci-dessus reste à réaliser.
