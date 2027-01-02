# Halte, site web (version candidate 1.2)

*TEC, STIB et De Lijn, application non officielle.* Anciennement LETEC+, puis Interligne ; « Halte », compris en français comme en néerlandais, est un nom provisoire.

Version web et PWA de l’application : carte, recherche d’arrêts, de lignes et d’adresses, prochains départs avec retards en direct (et les jours suivants quand rien ne passe bientôt), détail d’une course, véhicules en direct, itinéraires jusqu’à 6 correspondances avec tris et retards en direct, suivi pas à pas, repère par appui long sur la carte, fiches horaires par date et tous sens, infos trafic, favoris (arrêts, lignes, trajets), et horaires disponibles hors ligne.

C’est la **version 1.2.1 bêta 2** (`1.2.1-beta.2`) : tout ce qui est décrit ici est vérifié par des tests de bout en bout dans Chromium (téléphone et ordinateur) à chaque modification. La version, dans les réglages, ouvre une page qui le dit. Nouveautés et corrections : [notes de version](CHANGELOG.md).

## Aucun serveur à faire tourner

| Besoin | Solution | Coût |
| --- | --- | --- |
| Horaires | `tools/build_data.py` convertit le GTFS TEC en fichiers JSON statiques (**≈ 1 Mo compressé** pour tout le réseau, puis seulement ce qui change) | GitHub Actions |
| Site | Fichiers statiques (Vite + TypeScript, sans framework) | GitHub Pages ou Cloudflare Pages, gratuits |
| Temps réel | Le relais existant (`server/cloudflare`), qui partage déjà un cache entre tous les utilisateurs ; sur le site de test, `server/networks` en allège les réponses ([docs/temps-reel.md](../docs/temps-reel.md)) | Offre gratuite Cloudflare |
| Itinéraires, recherche | Calculés dans le navigateur | 0 |
| Carte | OpenFreeMap (tuiles vectorielles gratuites, sans clé), fond simple ou détaillé | 0 |
| Adresses | Photon (komoot, données OpenStreetMap) : seul le texte tapé est envoyé, jamais la position | 0 |

À la première visite, l’app télécharge d’abord les arrêts et les lignes consultées (quelques Ko chacune), puis, une fois la carte affichée, toutes les lignes en un fichier. Le service worker garde le tout : l’app marche sans réseau, et les véhicules sans GPS sont placés partout d’après les horaires. Avec l’économiseur de données, seul ce qui est consulté est téléchargé.

La carte est gardée à part (`public/sw.js`) : chaque morceau affiché est compressé, la nouvelle version (une par semaine chez OpenFreeMap) remplace l’ancienne quand celle-ci a plus de 30 jours, et les plus anciens partent au-delà de 100 Mo. Mesuré sur 10 vues de Wallonie et de Bruxelles : 4,0 Mo au lieu de 6,6, et toujours 4,0 au lieu de 11,6 après un changement de version, pour des images identiques.

## Présentation et app

| Adresse | Contenu | Source |
| --- | --- | --- |
| `halte.norlide.com/` | Page de présentation, sans dépendance ni suivi (`/en/`, `/nl/` : en anglais, en néerlandais) | `site/`, `site/en/`, `site/nl/` |
| `halte.norlide.com/confidentialite/`, `/en/privacy/`, `/nl/privacy/` | Confidentialité, en français (qui prévaut), en anglais et en néerlandais | `site/confidentialite/`, `site/en/privacy/`, `site/nl/privacy/` |
| `halte.norlide.com/app/` | L’app (PWA) | `index.html`, `src/`, `public/` |
| `vidgame.github.io/letec-plus/` | L’app seule, ancienne adresse | la même |
| `halte.norlide.com/tec/liege/8` | Adresse courte d’une ligne : une petite page qui la nomme (aperçu des messageries) et ouvre l’app | `src/lines.ts`, `tools/assemble_site.mjs` |
| `halte.norlide.com/lignes/stib/92`, `/en/lines/stib/92`, `/nl/lijnen/mivb/92` | Page d’une ligne pour les moteurs de recherche, et la liste des lignes (`/lignes/stib/`) | `tools/line_pages.ts` |

`npm run build` construit les deux et les assemble dans `dist-site/` (Cloudflare) ; `dist/` ne contient que l’app (GitHub Pages).

Les trois pages de confidentialité décrivent ce que l’app garde sur l’appareil, ce qu’elle fait de la position et les services qu’elle contacte. À relire, avec leur date, dès que l’un des trois change : nouvelle clé `letec.*`, nouvelle adresse dans la `connect-src` de `vite.config.ts`, nouveau journal dans le relais.

### Langues

Le site et l’app existent en français, en anglais et en néerlandais. Les noms des arrêts, des lignes et des destinations, et les infos trafic, restent ceux du TEC.

- **App** : le texte français est écrit dans le code, `tr("Retour")`, et sert de clé à ses deux traductions dans `src/words.ts`. Un texte sans traduction ne compile pas ; un test signale celles qui ne servent plus. `{0}`, `{1}`… reçoivent les valeurs, et `trn` choisit le singulier ou le pluriel. `index.html` reste en français et `translatePage` (`src/i18n.ts`) le traduit au démarrage. La langue est celle choisie dans les réglages (`letec.lang`), sinon celle du navigateur, sinon l’anglais. `?lang=nl` la choisit aussi : les pages de présentation ouvrent l’app ainsi.
- **Accueil et confidentialité** : une page par langue ; toute modification se fait dans les trois. Les captures de l’accueil (`site/public/img/<nom>-<langue>.webp`) aussi, prises sur le site de test avec les trois réseaux activés : `carte` et `pays` (le pays, ordinateur et téléphone), `pc`, `liste`, `reseaux`, `tec`, `stib`, `delijn`, `suivi`, `ville`. Leur date et l’heure de la carte sont écrites dans la page.
- Les petites pages des adresses courtes (`/tec/liege/8`), dont les messageries affichent le titre, sont en français ; l’app qu’elles ouvrent est dans la langue du visiteur.

`site/public/langue.js` ouvre la page dans la langue du navigateur (l’anglais s’il n’en a aucune des trois) et retient un choix fait par un clic (`data-lang`), dans le cookie `norlide_lang` commun à norlide.com. C’est le même fichier que sur norlide.com, Track et le portfolio : ne pas le modifier ici seulement.

L’app était à la racine jusqu’en décembre 2026. À garder tant que des appareils l’ont encore installée à cette adresse : la redirection des liens `#…` et de l’app installée en tête de `site/index.html`, `site/public/_redirects`, et `site/public/sw.js`, qui transmet les horaires hors ligne à `/app/` puis se retire.

### Adresses courtes des lignes

`/<réseau>/<zone>/<numéro>`. La zone vient du code TEC de la ligne (`L0008` → `liege`), car un même numéro sert à plusieurs lignes ; `/tec/25` propose le choix. `10/2` s’écrit `10-2`, et `8/`, qui n’est pas la 8, `8-barre`. Deux lignes de même numéro dans une même zone passent par leur code (`/tec/l0008`). Ne pas renommer une zone : les liens déjà partagés ne marcheraient plus.

Les pages sont écrites à chaque publication des horaires, sans code dans le Worker. `/tec/404.html` répond aux lignes disparues, et `/tec/sw.js` ouvre ces adresses sans réseau. L’app affiche l’adresse courte dans la barre (`src/address.ts`) ; toute adresse relative doit donc partir de `APP` (`src/base.ts`). Sur GitHub Pages et dans l’app installée, la ligne reste en `#tec/liege/8`, mais le bouton partage l’adresse courte.

Un nouveau réseau a ses adresses sans rien faire (`/stib/71`). Si ses numéros se répètent d’une région à l’autre (De Lijn), ajouter ses zones dans `ZONES`.

### Pages des lignes pour les moteurs de recherche

`/stib/92` ouvre l’app aussitôt : un moteur n’y lit presque rien. `/lignes/stib/92` est une vraie page, sans lien avec le fonctionnement de l’app : trajet, arrêts, correspondances, premiers et derniers départs, fréquence, et un bouton vers la ligne dans l’app. Elle existe dans les trois langues, avec les noms néerlandais de la STIB, et figure dans `sitemap.xml`. Pour l’instant, la STIB seulement ; un autre réseau s’ajoute dans `NETWORKS` (`tools/line_pages.ts`), et ses sources dans les textes.

Tout est réécrit à chaque publication des horaires. Les jours montrés sont le prochain samedi, le prochain dimanche et le prochain jour de semaine ordinaire (90 % des courses du plus chargé, pour éviter un férié). Les bus qui remplacent un métro ou un tram (`M1`, `T39`) n’ont pas de page.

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
| `maptiles.spec.ts` | la carte gardée sur l’appareil : compressée, une seule version de chaque morceau, renouvelée après un mois, limite de place, usage sans réseau |
| `badsignal.spec.ts` | vieux téléphone et mauvais signal : navigateur d’Android 5, recherche tapée avant l’arrivée du script, connexion muette (« Réessayer », copie gardée) |
| `rail.spec.ts` | métros et trams distingués des bus : plaque « M » ou tram, noms lus, contrastes, clair et sombre |
| `nomap*.spec.ts` | le site marche sans WebGL2 et sans la bibliothèque de carte |
| `identity.spec.ts` | nom, sous-titre et logo de l’app dans la page et le manifest, carte de l’app Android, adresse pour les moteurs de recherche |
| `languages.spec.ts` | l’app en anglais et en néerlandais : aucun texte français oublié, noms des arrêts et des lignes intacts, choix dans les réglages, manifest |
| `site.spec.ts` | page de présentation : textes, langue du visiteur, accessibilité, les trois réseaux et leurs captures, tableau sans réseau, confidentialité (trois langues, liens), anciens liens menés à l’app, relève de l’ancien service worker |
| `deploy.spec.ts` | l’app ouverte pendant une mise en ligne, un fichier manquant quelques secondes : elle se répare seule |
| `update.spec.ts` | nouveaux horaires ou nouvelle version publiés pendant que la page reste ouverte ; seule la ligne modifiée est téléchargée ; connexion perdue pendant une mise à jour |
| `edge.spec.ts` | nuit sans bus, horaires arrivés à leur fin, adresses d’arrêt et de ligne gardées d’un ancien horaire, course supprimée, lien de trajet partagé, fiche horaire par jour, adresses inconnues |
| `views.spec.ts` | une vue quittée avant l’arrivée de ses données ne remplace pas celle ouverte depuis |
| `line-pages.spec.ts` | pages des lignes pour les moteurs de recherche : contenu, langues, plan du site, ouverture de l’app |
| `addresses.spec.ts` | adresses courtes des lignes : ouverture, retour, partage, ligne disparue, hors ligne |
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
data/<réseau>/….bin               ces deux fichiers, déjà compressés : ce que télécharge un navigateur récent
```

Les arrêts où l’on ne peut que monter ou que descendre (`pickup_type`, `drop_off_type`) sont notés avec chaque trajet : ils n’apparaissent ni dans les départs ni dans les itinéraires là où c’est interdit.

Le détail des parties est en tête de `tools/build_data.py`. `<h>` est l’empreinte du contenu : un fichier ne change jamais, et un appareil ne télécharge que les parties dont il n’a pas l’empreinte (`src/files.ts`). Seul `version.json`, quelques centaines d’octets, est redemandé à chaque visite.

Pour qu’un jour sans changement ne coûte rien, le contenu ne doit pas bouger tout seul. `--previous` donne au script ce que le site publie déjà :

- les arrêts gardent leur numéro, les nouveaux prennent les suivants ;
- une ligne ou un calendrier identiques **pour les jours à venir** gardent leur fichier, même si des jours passés ont disparu de l’archive ;
- les arrêts citent leurs lignes sans le numéro d’édition (`H1006` pour `H1006-24316`), qui change à chaque nouvel horaire.

Mesuré sur les horaires réels de décembre 2026 : rien à télécharger du 27 au 28 ; après trois semaines d’absence et un changement de période, 580 Ko de lignes et 75 Ko d’arrêts. Sans publication précédente lisible, tout est reconstruit : c’est correct, mais chacun retélécharge tout une fois.

Cloudflare compresse moins bien à la volée que `gzip -9` à la construction : d’où les `.bin`, décompressés par l’app (`DecompressionStream`) ; les `.txt` restent pour les vieux navigateurs. Les courses de la STIB, que son direct ne nomme pas, sont numérotées d’après leur heure (`timed`). Mesuré le 1er janvier 2027, toutes les lignes : TEC 633 → 571 Ko, STIB 220 → 129 Ko, De Lijn 939 → 593 Ko.

### Plusieurs réseaux

Pour mettre les trois réseaux sur `halte.norlide.com` : publier d’abord le Worker `halte-live` (« Direct du site officiel »), vérifier que `https://halte.norlide.com/v2/stib/alert` répond, puis fusionner dans `main`. Dans l’ordre inverse, rien ne casse : la STIB et De Lijn n’ont que leurs horaires en attendant. Pour revenir en arrière : annuler la fusion ; les favoris sont gardés.

`version.json` liste les réseaux publiés. L’app n’affiche que ceux choisis (`localStorage`, `letec.networks`), et un réseau désactivé ne télécharge rien. Tant que rien n’est choisi : tous sur un téléphone, le TEC seul sur un ordinateur, aucun avec l’économiseur de données. L’app s’ouvre alors sur la page « Réseaux », et les véhicules sont cachés au départ. Avec un seul réseau publié, rien ne change à l’écran. Un arrêt hors du TEC porte son réseau dans les favoris et les adresses (`stib:1234`).

- `tools/build_data.py` : `NETWORKS` décrit chaque réseau (GTFS, préfixes, forme des identifiants). Sans `--network`, seul le TEC est construit ; GitHub construit les trois, pour `halte.norlide.com` comme pour le site de test.
- `src/networks.ts` : choix, régions et mentions légales. `src/tables.ts` et `src/live.ts` : lecture du direct.
- `server/networks/` : relais du direct des trois réseaux, qui n’envoie que ce qui a changé. Il lit celui du TEC (`server/cloudflare`) sans le modifier. Tout est décrit dans [docs/temps-reel.md](../docs/temps-reel.md), avec quoi faire si une API change.

### Direct du site officiel

Le Worker `halte-live` (`server/networks/wrangler.live.toml`) répond à `https://halte.norlide.com/v2/*`, et `https://halte.norlide.com/v1/status` dit comment il va. Il a le même code que le site de test, mais son propre cache, ses propres secrets et son propre compte d’appels : un essai sur le site de test ne peut pas le casser. Le workflow « Direct du site officiel » (`.github/workflows/direct.yml`) le publie depuis `main` seulement, quand `server/networks/` change et que ses tests passent.

À régler une fois, avant la première fusion dans `main` :

1. Le même jeton que pour le site de test (ci-dessous, étapes 1 et 2), dans `CLOUDFLARE_NETWORKS_API_TOKEN`, puis `npm run publish:live`, depuis un ordinateur connecté à Cloudflare.
2. **Cloudflare → Workers et Pages → `halte-live` → Paramètres → Variables et secrets** : les secrets `BMC_API_KEY` et `DELIJN_API_KEY`, les mêmes que pour `halte-test`. Sans le premier, le relais n’a droit qu’à 80 appels par jour.

### Site de test

`https://halte-test.norlide.com/` montre le TEC, la STIB et De Lijn. C’est un Worker Cloudflare à part (`halte-test`, `server/networks/wrangler.toml`), à part de ceux de `halte.norlide.com` : rien de ce qui y est publié ne touche le site officiel. Le workflow « Horaires du site de test » (`.github/workflows/horaires-test.yml`) télécharge chaque nuit les trois GTFS et remet en ligne la tête de la branche `test/stib-delijn`, ou de `main` quand cette branche n’existe plus.

- Un réseau injoignable (après trois essais), illisible ou sans service à venir garde ses horaires en ligne ; les autres sont mis à jour, puis le workflow échoue pour que GitHub prévienne. Si aucun n’est nouveau, ou si le site lui-même est illisible à ce moment-là, rien n’est publié.
- De Lijn numérote ses services autrement d’une archive à l’autre : `tools/build_data.py` les nomme d’après leurs jours (`renumbered`), pour que les lignes inchangées gardent leur fichier.

À régler une fois :

1. **Cloudflare → Mon profil → Jetons API** : un jeton du modèle « Modifier Cloudflare Workers », limité à ce compte et à la zone `norlide.com` (le Worker `halte-test` a un domaine personnalisé et un Durable Object).
2. **GitHub → Settings → Secrets and variables → Actions** : ce jeton dans `CLOUDFLARE_NETWORKS_API_TOKEN`. `CLOUDFLARE_ACCOUNT_ID` sert déjà au site officiel.
3. Le fichier du workflow doit être sur `main` : GitHub ne lance les horaires, et le bouton **Run workflow**, que depuis la branche par défaut. Ce fichier seul ne change rien à `halte.norlide.com`.

À la main, depuis un ordinateur :

```sh
npm run data:test     # télécharge les trois GTFS, écrit public/data (ignoré par Git)
npm run publish:test  # construit le site et le met en ligne
```

Sous Windows, remplacer `python3` par `python`.

Le direct y est toujours actif, comme sur le site officiel. Le relais de la STIB et de De Lijn est indépendant de celui du TEC. Il a sa propre copie de la clé Belgian Mobility, le secret `BMC_API_KEY` du Worker `halte-test` : 8 appels par minute et 200 par jour au plus, soit environ 50 minutes de direct de la STIB, car le site officiel utilise la même clé. Ensuite, la STIB suit l’horaire jusqu’à ce que des appels se libèrent ; le TEC et De Lijn restent en direct. Avec une clé à lui, augmenter `BMC_DAILY_CALLS` dans `server/networks/wrangler.toml`. Sans clé, 80 par jour.

Les trajets de De Lijn viennent de sa propre API (`data.delijn.be`, produit « De Lijn GTFS Realtime ») quand le secret `DELIJN_API_KEY` est là : ils ne comptent alors plus dans le quota de Belgian Mobility, qui prend le relais si cette API échoue ou nomme les trajets autrement que l’horaire. Elle donne aussi la position des véhicules. Cadences, format et limites : [docs/temps-reel.md](../docs/temps-reel.md). Les perturbations restent chez Belgian Mobility. `/v1/status` dit d’où vient la dernière réponse, avec le nombre de trajets et de positions de véhicules reçus.

## Limites connues

- Un véhicule de De Lijn sans position connue est placé entre deux arrêts avec son retard en direct (anneau vert), ou d’après l’horaire seul (horloge). La STIB ne donne que des temps d’attente, que l’app rapproche des horaires. Le retard d’un véhicule de la STIB est celui du passage annoncé à son prochain arrêt : le plus proche de l’arrêt est le premier annoncé.
- Itinéraires, en détail (calcul, réglages, expériences et mode opératoire) : [docs/algorithme-itineraires.md](../docs/algorithme-itineraires.md).
- Itinéraires : réseaux affichés seulement, jusqu’à 6 correspondances (500 m à pied au plus entre deux arrêts). Pour un départ dans les deux heures, le calcul part des bus tels qu’ils roulent (`src/ontime.ts`) : retards, suppressions, et position GPS des bus du TEC sans prévision ou dont l’annonce est vide (un bus suivi sur cinq le 30 décembre 2026). Au-delà du dernier arrêt annoncé, le même retard est supposé.
- Correspondances risquées (`src/risk.ts`) : la chance de rater une correspondance, et le trajet entier, est calculée bus après bus. Un bus parti en retard est plus facile à attraper, mais son retard, et celui pris en route, passent à la correspondance suivante. Avertissement à partir d’une fois sur quatre (pour une correspondance ou pour tout le trajet), ou d’une sur dix si le trajet suivant fait perdre 30 min ou n’existe pas ; jamais si la rater coûte moins de 5 min.
- Départ conseillé (`readyAt` dans `src/risk.ts`) : un bus annoncé en retard en rattrape souvent une partie. L’heure d’être au premier arrêt précède donc l’heure annoncée de 1 min (départ dans moins de 5 min), 2 (15), 4 (30) ou 6 (au-delà), jamais avant l’horaire. Pour la STIB, l’horaire est gardé : ses retards sont trop souvent ceux d’un autre véhicule de la ligne. Marges choisies sur le seul 10 décembre 2026, semblables sur deux moitiés des lignes, puis contrôlées sur trois autres jours (ci-dessous).
- Le premier véhicule compte dans le risque, le voyageur étant à l’arrêt 2 min avant l’heure conseillée. Rejeu du 10 décembre 2026 avec le direct archivé (1 168 recherches, avant → après) : premier véhicule raté 7,2 → 5,1 %, au moins un véhicule raté ou supprimé 25,2 → 22,9 %, arrivée 1 min plus tôt en moyenne (écarts plafonnés à 60 min). Contrôle sur trois jours tirés au hasard et jamais utilisés (15 octobre, 1er novembre et 1er décembre 2026, 859 recherches) : 4,7 → 3,8 %, 20,0 → 19,0 %, arrivée inchangée ; risque annoncé 19 %, réel 19 %. Le gain y est donc plus petit.
- Choix des itinéraires (`src/planner.ts`) : « Recommandé » classe selon l’heure d’arrivée moyenne, en comptant pour chaque correspondance ratée le meilleur trajet de rattrapage depuis l’arrêt, toutes lignes confondues. S’y ajoutent l’incertitude, le risque, 5 min par correspondance et 0,5 min par minute à pied. Ne sont pas montrés : un trajet plus souvent raté que réussi quand un bien plus sûr arrive presque aussi tôt, un trajet battu de loin par un autre, deux correspondances de plus sans rien y gagner. « Arriver à » compte les arrivées en retard.
- Réglage de ce choix : 4 382 recherches sur dix vraies journées de 2026, chaque trajet suivi avec les passages réels. Sur les 1 567 des cinq jours gardés pour le contrôle, face à l’ancien classement : arrivée 2,4 min plus tôt en moyenne, 21 % de correspondances ratées au lieu de 27 %, un trajet sur vingt en retard de plus de 56 min au lieu de 67. Dans ce contrôle, le direct est reconstitué (retard au dernier arrêt desservi, gardé jusqu’au bout).
- Retards mesurés (`src/delays.ts`) : statistiques seulement, par réseau, type de véhicule et moment (pointe, journée, soir), tirées d’environ 35 millions de passages d’août 2025 à décembre 2026 (un jour sur onze ; un sur vingt-deux pour le TEC avant octobre 2026 ; De Lijn depuis novembre 2025). Source : MobilityTwin.Brussels (ULB), dont aucune donnée brute n’est reprise. L’erreur du direct de la STIB vient d’une seule soirée enregistrée (30 décembre 2026), élargie pour la pointe. Contrôle sur 39 000 voyages reconstitués, des jours mis de côté : 17,2 % de ratés annoncés, 15,5 % réels.
- Pas de tracé officiel des lignes (`shapes.txt`, trop lourd à envoyer au navigateur) : la carte relie les arrêts, une couleur par bus.
- Le suivi d’itinéraire et l’alerte avant l’arrêt ne marchent que page ouverte (l’écran reste allumé) ; pas de rappel de départ : sur le web, il faudrait un serveur Web Push.
- Le flux des infos trafic pèse environ 2 Mo : il n’est chargé qu’à l’ouverture de l’onglet.
