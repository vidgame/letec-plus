# LETEC+ web (alpha)

Version web et PWA de LETEC+ : carte, recherche d’arrêts, prochains départs avec retards en direct, détail d’une course, véhicules en direct, itinéraires (direct ou une correspondance), infos trafic, favoris, et horaires disponibles hors ligne.

C’est une preuve de concept, sur la branche `website`.

## Aucun serveur à faire tourner

| Besoin | Solution | Coût |
| --- | --- | --- |
| Horaires | `tools/build_data.py` convertit le GTFS TEC en fichiers JSON statiques (≈ 23 Mo bruts, **≈ 2,3 Mo compressés** pour tout le réseau) | GitHub Actions |
| Site | Fichiers statiques (Vite + TypeScript, sans framework) | GitHub Pages ou Cloudflare Pages, gratuits |
| Temps réel | Le relais existant (`server/cloudflare`), qui partage déjà un cache entre tous les utilisateurs | Offre gratuite Cloudflare |
| Itinéraires, recherche | Calculés dans le navigateur | 0 |
| Carte | OpenFreeMap (tuiles vectorielles gratuites, sans clé) | 0 |

Le navigateur ne télécharge que les lignes qui passent par les arrêts consultés (fichier `r/<ligne>.json`, quelques Ko chacun). Le service worker les garde : un arrêt déjà consulté marche sans réseau. **Réglages → Télécharger tous les horaires** rend tout le réseau disponible hors ligne.

## Développer

Node 22 et Python 3.11 ou plus récent.

```sh
cd web
npm install
npm run data        # télécharge le GTFS TEC (≈ 90 Mo) et écrit public/data (≈ 20 s)
npm run dev         # http://localhost:5173
npm test            # tests TypeScript (node:test) et Python (unittest)
npm run build       # site statique dans dist/
```

`npm run data -- --archive tec.zip` réutilise une archive déjà téléchargée.

Le relais temps réel par défaut est `https://letec-relay.zanoni-louis.workers.dev`. Pour en utiliser un autre : `VITE_LETEC_API_BASE_URL=https://mon-relais.example npm run build`. Sans relais joignable, le site affiche les horaires théoriques.

## Mettre en ligne

### Relais : autoriser le site à lire le temps réel

Le site appelle le relais depuis le navigateur, ce qui demande des en-têtes CORS. Cette branche les ajoute aux flux publics (`/v1/tec/*`) du Worker et du serveur Python. `/admin` n’en reçoit pas. Redéploie le Worker une fois :

```sh
npx wrangler deploy --config server/cloudflare/wrangler.toml
```

### Site : GitHub Pages

Le workflow `.github/workflows/web.yml` teste, génère les horaires, construit et publie le site à chaque push sur `website` qui touche `web/`.

1. **Settings → Pages → Source : GitHub Actions**.
2. **Settings → Environments → github-pages → Deployment branches** : ajoute `website`. Par défaut, seule la branche principale peut déployer.
3. Lance **Actions → Site web → Run workflow** sur `website`.

Le site sera à `https://vidgame.github.io/letec-plus/`. Le build fonctionne aussi à la racine d’un domaine (Cloudflare Pages : dossier `web`, commande `npm ci && python3 tools/build_data.py --output public/data && npm run build`, sortie `dist`).

La mise à jour quotidienne des horaires (`schedule`) ne démarre qu’une fois le workflow sur la branche par défaut : c’est une limite de GitHub. D’ici là, relance le workflow à la main.

## Format des données

```
data/version.json              {"v": "<empreinte>", "published": "AAAA-MM-JJ"}   jamais mis en cache longtemps
data/<v>/meta.json             lignes, et jours de circulation de chaque service ("0110…" depuis day0)
data/<v>/stops.json            arrêts colonne par colonne, lieu (station parente) et lignes desservies
data/<v>/r/<ligne>.json        {"p": [{"s": [arrêts], "h": destination, "d": sens, "t": [[course, service, t0, Δ1, Δ2…]]}]}
```

Les heures sont en minutes depuis le début du jour de service (elles peuvent dépasser 24 h), codées en écarts pour bien se compresser. Tout ce qui est sous `<v>/` est immuable : un nouvel horaire crée un nouveau dossier, et le service worker supprime l’ancien.

## Limites de l’alpha

- Itinéraires : bus TEC seulement, au plus une correspondance (dans un rayon de 300 m), horaires théoriques.
- Pas de tracé officiel des lignes (`shapes.txt`) : la carte relie les arrêts.
- Pas d’alerte avant l’arrêt ni de rappel de départ : sur le web, il faudrait un serveur Web Push.
- Le flux des infos trafic pèse environ 2 Mo : il n’est chargé qu’à l’ouverture de l’onglet.
