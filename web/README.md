# Halte, site web (version candidate 1.0)

*Horaires de bus en Wallonie, application non officielle.* Anciennement LETEC+, puis Interligne ; « Halte », compris en français comme en néerlandais, est un nom provisoire.

Version web et PWA de l’application : carte, recherche d’arrêts, de lignes et d’adresses, prochains départs avec retards en direct (et les jours suivants quand rien ne passe bientôt), détail d’une course, véhicules en direct, itinéraires jusqu’à 4 correspondances avec tris et retards en direct, suivi pas à pas, repère par appui long sur la carte, fiches horaires par date et tous sens, infos trafic, favoris (arrêts, lignes, trajets), et horaires disponibles hors ligne.

C’est la **version candidate 1.0** (`1.0.0-rc.1`) : tout ce qui est décrit ici est vérifié par des tests de bout en bout dans Chromium (téléphone et ordinateur) à chaque modification. L’étiquette « Bêta » à côté du logo ouvre une page qui le dit. Nouveautés et corrections : [notes de version](CHANGELOG.md).

## Aucun serveur à faire tourner

| Besoin | Solution | Coût |
| --- | --- | --- |
| Horaires | `tools/build_data.py` convertit le GTFS TEC en fichiers JSON statiques (≈ 23 Mo bruts, **≈ 2,3 Mo compressés** pour tout le réseau) | GitHub Actions |
| Site | Fichiers statiques (Vite + TypeScript, sans framework) | GitHub Pages ou Cloudflare Pages, gratuits |
| Temps réel | Le relais existant (`server/cloudflare`), qui partage déjà un cache entre tous les utilisateurs | Offre gratuite Cloudflare |
| Itinéraires, recherche | Calculés dans le navigateur | 0 |
| Carte | OpenFreeMap (tuiles vectorielles gratuites, sans clé), fond simple ou détaillé | 0 |
| Adresses | Photon (komoot, données OpenStreetMap) : seul le texte tapé est envoyé, jamais la position | 0 |

Le navigateur ne télécharge que les lignes qui passent par les arrêts consultés (fichier `r/<ligne>.json`, quelques Ko chacun). Le service worker les garde : un arrêt déjà consulté marche sans réseau, dès la première visite (la page lui passe les fichiers lus avant qu’il ne prenne la main). **Réglages → Télécharger tous les horaires** rend tout le réseau disponible hors ligne.

## Présentation et app

| Adresse | Contenu | Source |
| --- | --- | --- |
| `halte.norlide.com/` | Page de présentation, sans dépendance ni suivi | `site/` |
| `halte.norlide.com/app/` | L’app (PWA) | `index.html`, `src/`, `public/` |
| `interligne.norlide.com` | Ancienne adresse : mène à la nouvelle avec les favoris | `src/move.ts`, `site/index.html` |
| `vidgame.github.io/letec-plus/` | L’app seule, ancienne adresse | la même |

`npm run build` construit les deux et les assemble dans `dist-site/` (Cloudflare) ; `dist/` ne contient que l’app (GitHub Pages).

L’app était à la racine jusqu’en décembre 2026. À garder tant que des appareils l’ont encore installée à cette adresse : la redirection des liens `#…` et de l’app installée en tête de `site/index.html`, `site/public/_redirects`, et `site/public/sw.js`, qui transmet les horaires hors ligne à `/app/` puis se retire.

## Développer

Node 22 et Python 3.11 ou plus récent.

```sh
cd web
npm install
npm run data        # télécharge le GTFS TEC (≈ 90 Mo) et écrit public/data (≈ 20 s)
npm run dev         # http://localhost:5173
npm test            # tests TypeScript (node:test) et Python (unittest)
npm run build       # app dans dist/, présentation et app dans dist-site/
npm run test:e2e    # parcours complets dans Chromium, sur un réseau fictif (voir ci-dessous)
```

Sans accès au GTFS TEC, `npm run data:fixture` écrit dans `public/data` un petit réseau inventé autour de Charleroi (`tools/fixture_gtfs.py`), suffisant pour développer.

## Changer le nom de l’app

1. `src/app.ts` : `APP_NAME`, `APP_TAGLINE` et `APP_TITLE` (titre de l’onglet et de Google), et `SITE_URL` si l’adresse change, avec l’ancienne dans `MOVED_FROM` (balises `canonical`, `robots.txt`, `sitemap.xml`). Le titre, le manifest et tous les textes affichés suivent au build ; les tests lisent la même constante.
2. `public/icon.svg` : le logo, aussi affiché dans la page. `icon-192.png` et `icon-512.png` sont le même dessin sans coins arrondis.
3. `site/public/img/partage.png` : l’image de partage, où le nom est dessiné.
4. Ce README et le titre de `CHANGELOG.md`.

`ANDROID_APP_NAME`, dans le même fichier, est le nom de l’app Android réellement publiée. S’il diffère de `APP_NAME`, la carte « Installez l’application Android » le signale.

Ne pas renommer : les clés `letec.*` du stockage local et les caches `letec-*` (favoris et horaires hors ligne seraient perdus), l’adresse du relais, le Worker `letec`.

## Tests de bout en bout

`npm run test:e2e` construit le site à part (`dist-e2e/`), y place le réseau fictif de `tools/fixture_gtfs.py` (lignes 1, 52 et M1, semaine et week-end, décembre 2026 – janvier 2027), puis le pilote dans Chromium en format téléphone et ordinateur. L’horloge est fixée au lundi 14 décembre 2026 à 10 h. Rien ne sort de la machine : le relais (flux GTFS-RT encodés par `e2e/gtfsrt.ts`), les tuiles et Photon sont simulés par `e2e/helpers.ts`.

| Fichier | Ce qui est vérifié |
| --- | --- |
| `timetable.spec.ts` | recherche, départs avec retards en direct, filtre par ligne, course, relais en panne, lignes et métro, infos trafic, adresse |
| `journey.spec.ts` | itinéraire tapé dans la recherche, correspondance, métro direct, « Arriver à… » |
| `favourites.spec.ts` | arrêt, ligne et trajet favoris après rechargement, suivi pas à pas qui survit au rechargement |
| `offline.spec.ts` | un arrêt ouvert une seule fois marche hors ligne (service worker) |
| `nomap*.spec.ts` | le site marche sans WebGL2 et sans la bibliothèque de carte |
| `identity.spec.ts` | nom, sous-titre et logo de l’app dans la page et le manifest, carte de l’app Android, adresse pour les moteurs de recherche |
| `site.spec.ts` | page de présentation : textes, accessibilité, anciens liens menés à l’app, relève de l’ancien service worker |
| `move.spec.ts` | changement d’adresse : favoris et réglages transmis, app installée, suivi en cours, nouvelle adresse injoignable |
| `update.spec.ts` | nouveaux horaires ou nouvelle version publiés pendant que la page reste ouverte |
| `edge.spec.ts` | nuit sans bus, horaires arrivés à leur fin, adresses d’arrêt et de ligne gardées d’un ancien horaire, course supprimée, lien de trajet partagé, fiche horaire par jour, adresses inconnues |
| `a11y.spec.ts` | axe-core sur toutes les vues, en clair et en sombre |

`npm run data -- --archive tec.zip` réutilise une archive déjà téléchargée.

Le relais temps réel par défaut est `https://letec-relay.zanoni-louis.workers.dev`. Pour en utiliser un autre : `VITE_LETEC_API_BASE_URL=https://mon-relais.example npm run build`. Sans relais joignable, le site affiche les horaires théoriques.

## Mettre en ligne

### Relais : autoriser le site à lire le temps réel

Le site appelle le relais depuis le navigateur, ce qui demande des en-têtes CORS. Cette branche les ajoute aux flux publics (`/v1/tec/*`) du Worker et du serveur Python. `/admin` n’en reçoit pas. Redéploie le Worker une fois :

```sh
npx wrangler deploy --config server/cloudflare/wrangler.toml
```

### Site : Cloudflare (`https://halte.norlide.com/`)

Le même workflow publie le site sur le Worker `letec` (`web/wrangler.jsonc`, fichiers statiques seulement), à chaque push sur `main` qui touche `web/` et chaque nuit avec les nouveaux horaires. À régler une fois :

1. **Cloudflare → Workers et Pages** : créer le Worker `letec`, puis dans **Paramètres → Compilations → Jeton API pour CI/CD externe**, créer un jeton limité à ce Worker.
2. **GitHub → Settings → Secrets and variables → Actions** : deux secrets, `CLOUDFLARE_API_TOKEN` (ce jeton) et `CLOUDFLARE_ACCOUNT_ID` (l’identifiant du compte).
3. Lancer **Actions → Site web → Run workflow**, vérifier l’adresse `workers.dev`, puis ajouter le domaine personnalisé `halte.norlide.com` au Worker (**Paramètres → Domaines et routes → Ajouter → Domaine personnalisé**).

Les favoris sont enregistrés par adresse : ceux de `vidgame.github.io` ne suivent pas.

#### Ancienne adresse : `interligne.norlide.com`

Elle reste attachée au même Worker, **sans redirection Cloudflare** : le navigateur garde les favoris par adresse, et seule une page de l’ancienne adresse peut les lire pour les remettre à la nouvelle.

- L’ancienne adresse demande d’abord `data/version.json` à la nouvelle. Sans réponse (domaine pas encore créé, hors ligne), elle marche comme avant.
- Favoris, recherches récentes et réglages passent dans la partie `#…` du lien, jamais envoyée à un serveur, et s’ajoutent à ce que la nouvelle adresse a déjà. Ils restent aussi à l’ancienne adresse. Les horaires hors ligne, eux, se téléchargent de nouveau.
- Un trajet en cours de suivi n’est pas interrompu : le passage se fait à la visite suivante.

Quand presque plus personne n’ouvre l’ancienne adresse, une règle de redirection Cloudflare peut remplacer tout cela : retirer alors `src/move.ts`, `MOVED_FROM` et le script de `site/index.html`.

### Site : GitHub Pages

Le workflow `.github/workflows/web.yml` teste, génère les horaires, construit et publie le site à chaque push sur `main` qui touche `web/`.

1. **Settings → Pages → Source : GitHub Actions**.
2. Fusionne la branche dans `main` : le premier push sur `main` qui touche `web/` publie le site (ou lance **Actions → Site web → Run workflow** sur `main`).

Le site sera à `https://vidgame.github.io/letec-plus/`. Le build fonctionne aussi à la racine d’un domaine (Cloudflare Pages : dossier `web`, commande `npm ci && python3 tools/build_data.py --output public/data && npm run build`, sortie `dist-site` avec la présentation, ou `dist` pour l’app seule).

La mise à jour quotidienne des horaires (`schedule`) ne démarre qu’une fois le workflow sur la branche par défaut : c’est une limite de GitHub. D’ici là, relance le workflow à la main.

## Format des données

```
data/version.json              {"v": "<empreinte>", "published": "AAAA-MM-JJ"}   jamais mis en cache longtemps
data/<v>/meta.json             lignes, et jours de circulation de chaque service ("0110…" depuis day0)
data/<v>/stops.json            arrêts colonne par colonne, lieu (station parente) et lignes desservies
data/<v>/r/<ligne>.json        {"p": [{"s": [arrêts], "h": destination, "d": sens, "t": [[course, service, t0, Δ1, Δ2…]]}]}
```

Les heures sont en minutes depuis le début du jour de service (elles peuvent dépasser 24 h), codées en écarts pour bien se compresser. Tout ce qui est sous `<v>/` est immuable : un nouvel horaire crée un nouveau dossier, et le service worker supprime l’ancien.

## Limites connues

- Itinéraires : bus TEC seulement, jusqu’à 4 correspondances (dans un rayon de 300 m), calculés sur les horaires théoriques ; les retards en direct s’affichent à côté.
- Pas de tracé officiel des lignes (`shapes.txt`, trop lourd à envoyer au navigateur) : la carte relie les arrêts, une couleur par bus.
- Le suivi d’itinéraire et l’alerte avant l’arrêt ne marchent que page ouverte (l’écran reste allumé) ; pas de rappel de départ : sur le web, il faudrait un serveur Web Push.
- Le flux des infos trafic pèse environ 2 Mo : il n’est chargé qu’à l’ouverture de l’onglet.
