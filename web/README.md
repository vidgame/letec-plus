# Halte, site web (version candidate 1.2)

*Horaires de bus en Wallonie, application non officielle.* Anciennement LETEC+, puis Interligne ; « Halte », compris en français comme en néerlandais, est un nom provisoire.

Version web et PWA de l’application : carte, recherche d’arrêts, de lignes et d’adresses, prochains départs avec retards en direct (et les jours suivants quand rien ne passe bientôt), détail d’une course, véhicules en direct, itinéraires jusqu’à 4 correspondances avec tris et retards en direct, suivi pas à pas, repère par appui long sur la carte, fiches horaires par date et tous sens, infos trafic, favoris (arrêts, lignes, trajets), et horaires disponibles hors ligne.

C’est la **version 1.2.1 bêta 2** (`1.2.1-beta.2`) : tout ce qui est décrit ici est vérifié par des tests de bout en bout dans Chromium (téléphone et ordinateur) à chaque modification. La version, dans les réglages, ouvre une page qui le dit. Nouveautés et corrections : [notes de version](CHANGELOG.md).

## Aucun serveur à faire tourner

| Besoin | Solution | Coût |
| --- | --- | --- |
| Horaires | `tools/build_data.py` convertit le GTFS TEC en fichiers JSON statiques (**≈ 1 Mo compressé** pour tout le réseau, puis seulement ce qui change) | GitHub Actions |
| Site | Fichiers statiques (Vite + TypeScript, sans framework) | GitHub Pages ou Cloudflare Pages, gratuits |
| Temps réel | Le relais existant (`server/cloudflare`), qui partage déjà un cache entre tous les utilisateurs | Offre gratuite Cloudflare |
| Itinéraires, recherche | Calculés dans le navigateur | 0 |
| Carte | OpenFreeMap (tuiles vectorielles gratuites, sans clé), fond simple ou détaillé | 0 |
| Adresses | Photon (komoot, données OpenStreetMap) : seul le texte tapé est envoyé, jamais la position | 0 |

À la première visite, l’app télécharge d’abord les arrêts et les lignes consultées (quelques Ko chacune), puis, une fois la carte affichée, toutes les lignes en un fichier. Le service worker garde le tout : l’app marche sans réseau, et les véhicules sans GPS sont placés partout d’après les horaires. Avec l’économiseur de données, seul ce qui est consulté est téléchargé.

## Présentation et app

| Adresse | Contenu | Source |
| --- | --- | --- |
| `halte.norlide.com/` | Page de présentation, sans dépendance ni suivi (`/en/`, `/nl/` : en anglais, en néerlandais) | `site/`, `site/en/`, `site/nl/` |
| `halte.norlide.com/confidentialite/`, `/en/privacy/`, `/nl/privacy/` | Confidentialité, en français (qui prévaut), en anglais et en néerlandais | `site/confidentialite/`, `site/en/privacy/`, `site/nl/privacy/` |
| `halte.norlide.com/app/` | L’app (PWA) | `index.html`, `src/`, `public/` |
| `vidgame.github.io/letec-plus/` | L’app seule, ancienne adresse | la même |
| `halte.norlide.com/tec/liege/8` | Adresse courte d’une ligne : une petite page qui la nomme (aperçu des messageries) et ouvre l’app | `src/lines.ts`, `tools/assemble_site.mjs` |

`npm run build` construit les deux et les assemble dans `dist-site/` (Cloudflare) ; `dist/` ne contient que l’app (GitHub Pages).

Les trois pages de confidentialité décrivent ce que l’app garde sur l’appareil, ce qu’elle fait de la position et les services qu’elle contacte. À relire, avec leur date, dès que l’un des trois change : nouvelle clé `letec.*`, nouvelle adresse dans la `connect-src` de `vite.config.ts`, nouveau journal dans le relais.

### Langues

Le site et l’app existent en français, en anglais et en néerlandais. Les noms des arrêts, des lignes et des destinations, et les infos trafic, restent ceux du TEC.

- **App** : le texte français est écrit dans le code, `tr("Retour")`, et sert de clé à ses deux traductions dans `src/words.ts`. Un texte sans traduction ne compile pas ; un test signale celles qui ne servent plus. `{0}`, `{1}`… reçoivent les valeurs, et `trn` choisit le singulier ou le pluriel. `index.html` reste en français et `translatePage` (`src/i18n.ts`) le traduit au démarrage. La langue est celle choisie dans les réglages (`letec.lang`), sinon celle du navigateur, sinon l’anglais. `?lang=nl` la choisit aussi : les pages de présentation ouvrent l’app ainsi.
- **Accueil et confidentialité** : une page par langue ; toute modification se fait dans les trois.
- Les petites pages des adresses courtes (`/tec/liege/8`), dont les messageries affichent le titre, sont en français ; l’app qu’elles ouvrent est dans la langue du visiteur.

`site/public/langue.js` ouvre la page dans la langue du navigateur (l’anglais s’il n’en a aucune des trois) et retient un choix fait par un clic (`data-lang`), dans le cookie `norlide_lang` commun à norlide.com. C’est le même fichier que sur norlide.com, Track et le portfolio : ne pas le modifier ici seulement.

L’app était à la racine jusqu’en décembre 2026. À garder tant que des appareils l’ont encore installée à cette adresse : la redirection des liens `#…` et de l’app installée en tête de `site/index.html`, `site/public/_redirects`, et `site/public/sw.js`, qui transmet les horaires hors ligne à `/app/` puis se retire.

### Adresses courtes des lignes

`/<réseau>/<zone>/<numéro>`. La zone vient du code TEC de la ligne (`L0008` → `liege`), car un même numéro sert à plusieurs lignes ; `/tec/25` propose le choix. `10/2` s’écrit `10-2`, et `8/`, qui n’est pas la 8, `8-barre`. Deux lignes de même numéro dans une même zone passent par leur code (`/tec/l0008`). Ne pas renommer une zone : les liens déjà partagés ne marcheraient plus.

Les pages sont écrites à chaque publication des horaires, sans code dans le Worker. `/tec/404.html` répond aux lignes disparues, et `/tec/sw.js` ouvre ces adresses sans réseau. L’app affiche l’adresse courte dans la barre (`src/address.ts`) ; toute adresse relative doit donc partir de `APP` (`src/base.ts`). Sur GitHub Pages et dans l’app installée, la ligne reste en `#tec/liege/8`, mais le bouton partage l’adresse courte.

La STIB n’a pas de zones (`/stib/71`) ; celles de De Lijn sont les provinces (`/delijn/antwerpen/10`), d’après le premier chiffre du code de la ligne. Si le réseau n’est pas sur l’appareil, l’app propose de l’ajouter.

## Développer

Node 22 et Python 3.11 ou plus récent.

```sh
cd web
npm install
npm run data        # télécharge les GTFS (TEC, STIB, De Lijn : ≈ 250 Mo) et écrit public/data (≈ 2 min)
npm run dev         # http://localhost:5173
npm test            # tests TypeScript (node:test) et Python (unittest)
npm run build       # app dans dist/, présentation et app dans dist-site/
npm run test:e2e    # parcours complets dans Chromium, sur un réseau fictif (voir ci-dessous)
```

Sans accès au GTFS TEC, `npm run data:fixture` écrit dans `public/data` un petit réseau inventé autour de Charleroi, et une ligne de la STIB (`tools/fixture_gtfs.py`), suffisant pour développer.

## Changer le nom de l’app

1. `src/app.ts` : `APP_NAME`, `APP_TAGLINE` et `APP_TITLE` (titre de l’onglet et de Google), leurs traductions, et `SITE_URL` si l’adresse change (balises `canonical`, `robots.txt`, `sitemap.xml`). Le titre, le manifest et tous les textes affichés suivent au build ; les tests lisent la même constante.
2. `public/icon.svg` : le logo, aussi affiché dans la page. `icon-192.png` et `icon-512.png` sont le même dessin sans coins arrondis.
3. `site/public/img/partage.png`, `partage-en.png` et `partage-nl.png` : les images de partage, où le nom est dessiné.
4. Ce README et le titre de `CHANGELOG.md`.

`ANDROID_APP_NAME`, dans le même fichier, est le nom de l’app Android réellement publiée. S’il diffère de `APP_NAME`, la carte « Installez l’application Android » le signale.

Ne pas renommer : les clés `letec.*` du stockage local et les caches `letec-*` (favoris et horaires hors ligne seraient perdus), l’adresse du relais, le Worker `letec`.

## Tests de bout en bout

`npm run test:e2e` construit le site à part (`dist-e2e/`), y place le réseau fictif de `tools/fixture_gtfs.py` (lignes 1, 52 et M1, semaine et week-end, décembre 2026 – janvier 2027), puis le pilote dans Chromium en format téléphone et ordinateur. L’horloge est fixée au lundi 14 décembre 2026 à 10 h. Rien ne sort de la machine : le relais (flux GTFS-RT encodés par `e2e/gtfsrt.ts`), les tuiles et Photon sont simulés par `e2e/helpers.ts`.

| Fichier | Ce qui est vérifié |
| --- | --- |
| `timetable.spec.ts` | recherche, départs avec retards en direct, filtre par ligne, course, relais en panne, lignes et métro, infos trafic, adresse |
| `estimates.spec.ts` | véhicules sans GPS placés d’après les horaires sur tout le réseau, remplacés par leur position GPS, course supprimée, relais lent ou en panne, économiseur de données |
| `journey.spec.ts` | itinéraire tapé dans la recherche, correspondance, métro direct, « Arriver à… » |
| `favourites.spec.ts` | arrêt, ligne et trajet favoris après rechargement, suivi pas à pas qui survit au rechargement |
| `android.spec.ts` | présentation reprise de l’app Android : raccourcis, pages et panneau sur téléphone, carte agrandie, fiche horaire (sens, fermeture, courses supprimées), étoiles des listes |
| `gestures.spec.ts` | la carte au doigt sur téléphone : elle s’arrête où on la laisse après un pincement ou un glissement rapide |
| `offline.spec.ts` | un arrêt ouvert une seule fois marche hors ligne (service worker) |
| `nomap*.spec.ts` | le site marche sans WebGL2 et sans la bibliothèque de carte |
| `identity.spec.ts` | nom, sous-titre et logo de l’app dans la page et le manifest, carte de l’app Android, adresse pour les moteurs de recherche |
| `languages.spec.ts` | l’app en anglais et en néerlandais : aucun texte français oublié, noms des arrêts et des lignes intacts, choix dans les réglages, manifest |
| `site.spec.ts` | page de présentation : textes, langue du visiteur, accessibilité, bus animés (arrêt, animations réduites), tableau sans réseau, confidentialité (trois langues, liens), anciens liens menés à l’app, relève de l’ancien service worker |
| `deploy.spec.ts` | l’app ouverte pendant une mise en ligne, un fichier manquant quelques secondes : elle se répare seule |
| `update.spec.ts` | nouveaux horaires ou nouvelle version publiés pendant que la page reste ouverte ; seule la ligne modifiée est téléchargée ; connexion perdue pendant une mise à jour |
| `edge.spec.ts` | nuit sans bus, horaires arrivés à leur fin, adresses d’arrêt et de ligne gardées d’un ancien horaire, course supprimée, lien de trajet partagé, fiche horaire par jour, adresses inconnues |
| `views.spec.ts` | une vue quittée avant l’arrivée de ses données ne remplace pas celle ouverte depuis |
| `addresses.spec.ts` | adresses courtes des lignes : ouverture, retour, partage, ligne disparue, hors ligne |
| `networks.spec.ts` | un autre réseau : absent par défaut, ajouté puis retiré dans les réglages, proposé par un lien, itinéraire |
| `a11y.spec.ts` | axe-core sur toutes les vues, en clair et en sombre |

`npm run data -- --archive tec=tec.zip` réutilise une archive déjà téléchargée.

Le relais temps réel par défaut est `https://letec-relay.zanoni-louis.workers.dev`. Pour en utiliser un autre : `VITE_LETEC_API_BASE_URL=https://mon-relais.example npm run build`. Sans relais joignable, le site affiche les horaires théoriques.

## Post du matin : Instagram et Facebook

`npm run social` prépare le post des perturbations du jour dans `social-out/` : `image.jpg` (1080 × 1350), `legende.txt`, leurs variantes `image-facebook.jpg` et `legende-facebook.txt` (adresse cliquable, sans « lien dans la bio ») et `selection.json`. Cette commande ne publie rien. Le workflow « Instagram » la lance chaque matin, garde le résultat 14 jours en artefact, puis publie **seulement là où la variable GitHub `INSTAGRAM_PUBLISH` ou `FACEBOOK_PUBLISH` vaut `true`**.

- `social/select.ts` choisit : ce qui commence (hier ou aujourd’hui), les événements de 7 jours au plus et, pendant deux semaines, les grèves, intempéries et lignes à l’arrêt. Les chantiers ouverts depuis longtemps et les marchés hebdomadaires sont écartés, les chantiers annoncés ligne par ligne sont réunis. Un seul post pour toute la Wallonie : fin décembre 2026, chaque région n’avait que 0 à 3 nouveautés par jour. Les voyages annulés sont comptés par ligne.
- Matin calme (moins de 20 voyages annulés et aucune perturbation sérieuse ou d’au moins 3 lignes) : l’image est faite, mais le résultat dit que rien ne serait publié.
- Relais en panne, données de plus de 30 minutes ou flux incomplet : échec, sans image.
- `npm run social -- --feed alert.pb --at 2026-12-30T05:00:00Z` rejoue un flux enregistré.
- `social/check.ts` contrôle le secret GitHub `INSTAGRAM_TOKEN` en lecture seule : compte ouvert, droit de publier, posts restants.
- `social/publish.ts` publie, une fois par jour au plus : il cherche d’abord le post du jour sur le compte. Sans réponse claire d’Instagram, il ne renvoie jamais le post et demande de vérifier.
- `social/check-facebook.ts` et `social/publish-facebook.ts` font de même pour la Page Facebook, avec le secret `FACEBOOK_TOKEN`. L’image y est envoyée directement, sans passer par le Worker. Les deux réseaux sont indépendants : l’échec de l’un n’arrête pas l’autre.
- `server/social/` est un Worker à part, `halte-post` : il lance le workflow à 6h en Belgique, été comme hiver, et garde l’image à une adresse publique pour qu’Instagram vienne la chercher. Le planning de GitHub (6h30 l’hiver, 7h30 l’été) sert de secours.

### Activer la publication

1. Mettre le Worker en ligne : `npx wrangler deploy --config server/social/wrangler.toml`.
2. Sur GitHub, créer un jeton à accès limité (« fine-grained ») pour ce seul dépôt, avec la permission **Actions : Read and write**. Le donner au Worker : `npx wrangler secret put GITHUB_DISPATCH_TOKEN --config server/social/wrangler.toml`. Sans lui, pas de signal à 6h ; noter sa date d’expiration.
3. Quand le post convient, **Settings → Secrets and variables → Actions → Variables** : `INSTAGRAM_PUBLISH` = `true`.

Pour Facebook :

1. Avoir une **Page** (l’API ne publie pas sur un profil) et, dans Meta Business, donner à l’utilisateur système l’accès à cette seule Page, avec la création de contenu.
2. Générer son jeton avec `pages_show_list`, `pages_read_engagement` et `pages_manage_posts`, et l’enregistrer dans les secrets GitHub sous le nom `FACEBOOK_TOKEN`.
3. Lancer le workflow sans cocher « Publier » : la tâche `facebook-token` contrôle le jeton et l’artefact montre le post.
4. Créer la variable `FACEBOOK_PUBLISH` = `true`. Vérifier le premier post sans être connecté à Facebook : si l’application Meta n’est pas en mode « Live », il risque de n’être visible que de ses administrateurs.

Pour tout arrêter : supprimer ces variables. Un lancement à la main ne publie que si la case « Publier » est cochée.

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
3. Lancer **Actions → Site web → Run workflow**, puis ajouter le domaine personnalisé `halte.norlide.com` au Worker (**Paramètres → Domaines et routes → Ajouter → Domaine personnalisé**). L’adresse `workers.dev` de ce Worker est coupée (`web/wrangler.jsonc`) ; celles de `letec-relay` et `halte-post` servent et restent.

Les favoris sont enregistrés par adresse : ceux de `vidgame.github.io` ne suivent pas.

### Site : GitHub Pages

Le workflow `.github/workflows/web.yml` teste, génère les horaires, construit et publie le site à chaque push sur `main` qui touche `web/`.

1. **Settings → Pages → Source : GitHub Actions**.
2. Fusionne la branche dans `main` : le premier push sur `main` qui touche `web/` publie le site (ou lance **Actions → Site web → Run workflow** sur `main`).

Le site sera à `https://vidgame.github.io/letec-plus/`. Le build fonctionne aussi à la racine d’un domaine (Cloudflare Pages : dossier `web`, commande `npm ci && python3 tools/build_data.py --output public/data && npm run build`, sortie `dist-site` avec la présentation, ou `dist` pour l’app seule).

La mise à jour quotidienne des horaires (`schedule`) ne démarre qu’une fois le workflow sur la branche par défaut : c’est une limite de GitHub. D’ici là, relance le workflow à la main.

## Format des données

```
data/version.json                 {"format": 2, "v", "published", "networks": [{"id", "name", "published", "index"}]}
data/<réseau>/index-<h>.json      préfixes des identifiants, calendrier, lignes, et empreinte de chaque partie (≈ 30 Ko)
data/<réseau>/<h>.json            une partie : l’horaire d’une ligne, ou jusqu’à 128 arrêts
data/<réseau>/routes-<h>.txt      toutes les lignes en un téléchargement (≈ 550 Ko)
data/<réseau>/stops-<h>.txt       tous les arrêts, de même (≈ 400 Ko)
```

Les arrêts où l’on ne peut que monter ou que descendre (`pickup_type`, `drop_off_type`) sont notés avec chaque trajet : ils n’apparaissent ni dans les départs ni dans les itinéraires là où c’est interdit.

Le détail des parties est en tête de `tools/build_data.py`. `<h>` est l’empreinte du contenu : un fichier ne change jamais, et un appareil ne télécharge que les parties dont il n’a pas l’empreinte (`src/files.ts`). Seul `version.json`, quelques centaines d’octets, est redemandé à chaque visite.

Pour qu’un jour sans changement ne coûte rien, le contenu ne doit pas bouger tout seul. `--previous` donne au script ce que le site publie déjà :

- les arrêts gardent leur numéro, les nouveaux prennent les suivants ;
- une ligne ou un calendrier identiques **pour les jours à venir** gardent leur fichier, même si des jours passés ont disparu de l’archive ;
- les arrêts citent leurs lignes sans le numéro d’édition (`H1006` pour `H1006-24316`), qui change à chaque nouvel horaire.

Mesuré sur les horaires réels de décembre 2026 : rien à télécharger du 27 au 28 ; après trois semaines d’absence et un changement de période, 580 Ko de lignes et 75 Ko d’arrêts. Sans publication précédente lisible, tout est reconstruit : c’est correct, mais chacun retélécharge tout une fois.

### Les réseaux : TEC, STIB et De Lijn

Chaque nuit, le workflow « Site web » télécharge les archives officielles des trois réseaux chez Belgian Mobility (sans clé) et publie ce qui a changé. `NETWORKS`, dans `tools/build_data.py`, en donne la liste et les particularités :

| | TEC | STIB | De Lijn |
| --- | --- | --- | --- |
| Première fois, compressé (1er janvier 2027) | 1 Mo | 0,2 Mo | 1,1 Mo |
| Services | nom stable | numérotés : nommés ici d’après leurs jours (`renumbered`) | de même |
| Lignes | un numéro d’édition (`edition`) | | une « route » par sens, réunies (`way`) |
| Courses | identifiant du TEC | identifiant de la STIB | code de la ligne et numéro de course (`short_trips`) : l’identifiant d’origine finit par une empreinte de 64 caractères |
| Lieux | stations du GTFS | arrêts de même nom (`same_name`) | stations du GTFS |

- **Un réseau en panne n’arrête pas les autres.** Archive injoignable (après trois essais), illisible ou sans service à venir : ses fichiers déjà en ligne sont repris tels quels, les autres réseaux sont mis à jour, puis la tâche `timetables` du workflow échoue pour que GitHub prévienne. Si le site lui-même est illisible à ce moment-là, rien n’est publié.
- **Dans l’app, le TEC est seul par défaut.** Les réseaux se choisissent dans **Réglages → Réseaux** (`letec.networks`), un au moins ; le TEC peut être retiré, et le relais n’est alors plus interrogé. Un réseau non choisi n’est jamais téléchargé, et ses nouveaux horaires n’affichent pas « Nouveaux horaires disponibles ».
- Pas de temps réel pour la STIB et De Lijn : `src/realtime.ts` ne demande que `/v1/tec/…` au relais. Il faudrait un flux par réseau et, pour De Lijn, retrouver la course par sa ligne et son numéro.
- L’app Android et le dépôt `letec-horaires` ne connaissent que le TEC.

### Ajouter un réseau

1. `tools/build_data.py` : une entrée `Network` dans `NETWORKS` (identifiant en minuscules, adresse du GTFS, préfixes des identifiants, particularités ci-dessus). Ses fichiers sont publiés à côté des autres, et l’app réunit les réseaux en une seule liste d’arrêts et de lignes (`src/data.ts`). Les arrêts d’un autre réseau que le TEC portent son nom dans les favoris et les adresses (`stib:1234`).
2. Son nom pour la mention de la source (`src/sources.ts`) et, si ses numéros se répètent d’une région à l’autre, ses zones (`ZONES`, `src/lines.ts`).

## Limites connues

- Itinéraires : TEC et réseaux ajoutés (pas les trains), jusqu’à 4 correspondances (dans un rayon de 300 m), calculés sur les horaires théoriques ; les retards en direct s’affichent à côté.
- Pas de tracé officiel des lignes (`shapes.txt`, trop lourd à envoyer au navigateur) : la carte relie les arrêts, une couleur par bus.
- Le suivi d’itinéraire et l’alerte avant l’arrêt ne marchent que page ouverte (l’écran reste allumé) ; pas de rappel de départ : sur le web, il faudrait un serveur Web Push.
- Le flux des infos trafic pèse environ 2 Mo : il n’est chargé qu’à l’ouverture de l’onglet.
