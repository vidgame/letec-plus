# Notes de version — Halte, site web

## Version 1.0 RC 1 (version candidate)

Le site sort de la phase alpha : toutes les fonctions sont là, il reste la dernière série de vérifications avant la version 1.0. La pastille « Bêta » le rappelle à côté de la recherche.

**Nouveautés**

- LETEC+ devient **Halte**, après un court passage par « Interligne » : nouveau nom (provisoire), compris en français comme en néerlandais, et nouveau logo, pour ne pas être confondu avec le TEC. Favoris, réglages et horaires hors ligne sont conservés. L’application Android garde son ancien nom pour l’instant.
- Nouvelle adresse : halte.norlide.com. L’ancienne, interligne.norlide.com, y mène toute seule avec les favoris et les réglages. L’app installée depuis l’ancienne adresse est à réinstaller depuis la nouvelle : un bandeau le propose.
- Une page de présentation accueille les visiteurs, et l’app s’ouvre sur halte.norlide.com/app/. Les anciens liens et l’app déjà installée y mènent tout seuls ; favoris, réglages et horaires hors ligne sont conservés.
- Appui long sur l’icône de l’app installée : raccourcis vers l’itinéraire, les favoris et les infos trafic.
- Quand de nouveaux horaires ou une nouvelle version du site sont publiés pendant que la page reste ouverte, un bandeau propose de recharger.
- Si les horaires chargés arrivent à leur fin (mise à jour du TEC pas encore publiée), l’arrêt et la ligne le disent au lieu de sembler sans service.

**Corrections**

- Un arrêt ou une ligne gardé en favori du navigateur ou sur l’écran d’accueil ouvre toujours le bon arrêt, la bonne ligne, le bon horaire de ligne ou le bon itinéraire (« Aller ici », « Partir d’ici ») après une mise à jour des horaires (l’adresse contient désormais l’identifiant de l’arrêt ou de la ligne). Un arrêt supprimé du réseau le dit ; une adresse d’itinéraire vers un arrêt inexistant ouvrait « Impossible de charger les horaires ».
- Un arrêt ou une ligne favori absent des horaires actuels (travaux, suppression) disparaissait de « Favoris » sans un mot. Il y est maintenant signalé, reste gardé pour revenir s’il reparaît, et peut être retiré.
- Sans WebGL (anciens appareils, accélération graphique coupée) ou quand la carte ne se télécharge pas, le site reste utilisable : départs, recherche, itinéraires et arrêts proches marchent sans carte.
- Une page ouverte pendant la mise à jour nocturne des horaires se recharge d’elle-même au lieu d’afficher « Impossible de charger les horaires ».
- Hors ligne dès la première visite : un arrêt consulté une fois s’affiche sans réseau.
- Thème sombre : champs de date, menus, barres de défilement, boutons de la carte et barre d’état suivent le thème.
- Accessibilité : nom du logo et état du filtre « Toutes » annoncés correctement ; heures déjà passées de l’horaire d’une ligne lisibles en mode clair ; le panneau, les raccourcis, les réglages et le bouton Itinéraire sont des repères de page (navigation par repères des lecteurs d’écran). Au clavier, un lien suivi dans le panneau place le focus sur la nouvelle vue au lieu de le renvoyer en haut de la page. Les résultats de la recherche et les suggestions d’itinéraire se parcourent aux flèches (Échap ou flèche haut pour revenir au champ), et ne se présentent plus aux lecteurs d’écran comme une liste de choix sans choix. Le réglage « Réduire les animations » du système est respecté partout. Les boutons de la carte (zoom, « Ma position », crédits) et la carte elle-même sont annoncés en français, et la carte est un repère de page (ses crédits étaient hors de tout repère). En thème à contraste élevé de Windows, le filtre ou le tri choisi est surligné, les boutons sont bordés et les boutons de zoom de la carte gardent leurs icônes (le filtre du thème sombre les rendait invisibles).
- Mémoire : le planificateur d’itinéraire et « À proximité », quittés au clavier ou avec le bouton Retour du navigateur, restaient en mémoire à chaque visite. Une longue session ne ralentit plus la page.
