# Relais API Halte

Le serveur relaie les positions et les prévisions TEC de Belgian Mobility. Il partage le cache et le quota entre tous les téléphones. La carte et la recherche d’adresses restent directes. Les horaires fixes sont publiés par blocs sur GitHub Pages.

## Activer les mises à jour partielles des horaires

Le dépôt public [vidgame/letec-horaires](https://github.com/vidgame/letec-horaires) publie le catalogue, les blocs et un instantané complet sur [GitHub Pages](https://vidgame.github.io/letec-horaires/). L’instantané XZ contient les mêmes données que les blocs et permet à l’app de préparer le prochain téléchargement différentiel. Le workflow **Horaires TEC** télécharge l’archive publique trois fois par jour (01 h 17, 09 h 23 et 17 h 41 UTC, GitHub les lance souvent avec plusieurs heures de retard) et publie la nouvelle version du site. Il peut aussi être lancé manuellement. Un déploiement Pages refusé est retenté une fois, et chaque exécution programmée réactive le workflow pour que GitHub ne le désactive pas après 60 jours sans commit. Il utilise les permissions GitHub Actions de Pages et ne requiert aucune clé Belgian Mobility.

Le catalogue est publié sous `schedule/v2` : blocs xz identifiés par l’empreinte de leurs lignes, et correctifs par lignes entre publications successives, conservés 30 jours. Une app en retard de plusieurs versions enchaîne les correctifs à partir d’un bloc qu’elle possède déjà. Sans chaîne utilisable, ou si un correctif échoue, elle télécharge le bloc complet. Quand il manque la majeure partie du catalogue (première installation, longue absence), elle télécharge en une requête le paquet `packs/<empreinte>.xz`, qui met tous les blocs bout à bout. L’instantané v2 reste publié pour les versions de l’app qui le lisaient encore.

Chaque publication est signée. `manifest.signed.json` contient le catalogue et sa signature ECDSA P-256 (SHA-256), dans un seul fichier pour qu’un cache ne mélange jamais un catalogue et la signature d’un autre. L’app ne lit que ce fichier et refuse un catalogue non signé ou signé par une autre clé ; elle se rabat alors sur l’archive officielle. Les blocs, correctifs et paquets sont couverts par leurs empreintes, listées dans le catalogue signé. La clé privée est le secret `LETEC_SCHEDULE_SIGNING_KEY` du dépôt `letec-horaires`, avec une copie de sauvegarde dans `%USERPROFILE%\.letec\schedule-signing.pem`. Sa clé publique est dans `ScheduleSigning` (`tec/TecScheduleUpdates.kt`). Sans clé, le workflow échoue au lieu de publier un catalogue que les apps refuseraient. La signature est faite automatiquement par le workflow : elle protège contre une modification du site Pages ou des fichiers hors du workflow, pas contre quelqu’un qui contrôlerait le dépôt `letec-horaires`, puisqu’il pourrait faire signer le workflow. Ce compromis garde la publication automatique. Les anciennes versions de l’app lisent toujours `manifest.json`, publié sans signature.

Pour changer de clé : publie d’abord avec l’ancienne, sors une version de l’app qui accepte la nouvelle clé, puis remplace le secret. Une app ne connaît qu’une clé : la remplacer avant que les téléphones aient la nouvelle version les renvoie vers l’archive officielle.

Les blocs des trajets sont regroupés par service, pour qu’un service terminé retire des blocs entiers. Chaque publication relit la précédente sur GitHub Pages (`--previous`) pour produire les correctifs.

Les fichiers de publication sont dans `server/github-pages/`. Le dépôt public utilise aussi `server/publish_schedule.py`, `server/schedule_v2.py` et leurs tests. Pour générer les fichiers du site localement, utilise `python -m server.publish_schedule --output publication --previous https://vidgame.github.io/letec-horaires --signing-key %USERPROFILE%\.letec\schedule-signing.pem` (ou `--unsigned` pour un essai), puis `python server/github-pages/attribution.py`.

Source des horaires traités par Halte : LETEC – Open Data – date indiquée dans le catalogue, sous [CC BY 4.0](https://data.belgianmobility.io/en/terms.html).

## Démarrer en local

Depuis la racine du projet, avec Python 3.11 ou plus récent, lance cette commande PowerShell.

```powershell
$relayPassword = Read-Host "Mot de passe admin (16 caractères minimum)" -AsSecureString
$env:LETEC_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new("", $relayPassword).Password
python -m server.main
```

Ouvre [le tableau de bord local](http://127.0.0.1:8080/admin) et connecte-toi avec l’utilisateur `admin` et le mot de passe choisi. Tu peux y saisir une clé primaire ou secondaire d’abonnement Belgian Mobility. Sans clé, le relais utilise le flux public. [Portail développeur Belgian Mobility](https://api-management-opendata-production.developer.azure-api.net/)

Tu peux aussi fournir la première clé dans la variable d’environnement `BMC_API_KEY`. Dès qu’un réglage est enregistré, le fichier de configuration devient la source de la clé, y compris si tu la supprimes dans le tableau de bord.

## Gérer les appels et la clé

Sur `/admin`, règle l’intervalle minimal entre deux appels, le plafond par minute, la durée du cache du direct (positions et prévisions) et celle des alertes. L’intervalle et le plafond sont communs aux trois flux. Le cache est propre à chaque flux. Tu peux couper les appels, remplacer la clé ou repasser en accès public depuis la même page. Les compteurs indiquent les appels fournisseur, les réponses du cache, les appels limités et les erreurs fournisseur.

Par défaut, le cache du direct dure 30 secondes, celui des alertes 600 secondes, l’intervalle minimal est de 5 secondes et le plafond est de 4 appels par minute glissante. L’accès public est limité à 80 appels par instance sur 24 heures glissantes. Si le fournisseur signale un quota abonné épuisé, le relais utilise temporairement l’accès public. Le cache, les compteurs et les fenêtres de quota repartent à zéro au redémarrage. Les réglages et la clé sont conservés sur disque.

La durée du cache agit sur les appels du serveur vers Belgian Mobility. Le téléphone garde sa cadence de consultation et respecte les délais de reprise annoncés par le relais. Un cache long économise des appels et retarde les nouvelles positions. L’application ignore les positions de plus de 90 secondes.

## Déployer sur l’hébergeur de ton choix

Le relais Cloudflare utilise le fichier `server/cloudflare/wrangler.toml` et un Durable Object SQLite pour conserver les réglages et les quotas. Depuis la racine du projet, lance `npx wrangler deploy --config server/cloudflare/wrangler.toml` avec un compte Cloudflare authentifié. Configure le mot de passe via `npx wrangler secret put LETEC_ADMIN_PASSWORD --config server/cloudflare/wrangler.toml`, puis ajoute la clé Belgian Mobility avec `npx wrangler secret put BMC_API_KEY --config server/cloudflare/wrangler.toml`. **Mets toujours la clé en secret**, même si `/admin` permet aussi de la saisir : quand le stockage du Durable Object est saturé, une clé saisie seulement dans `/admin` devient illisible et le temps réel répond 503 (voir [Coûts](docs/prevision-retards.md#coûts)). Une clé saisie dans `/admin` (ou retirée) remplace le secret jusqu’à ce que le secret change : un nouveau secret `BMC_API_KEY` reprend alors la main. Enregistrer d’autres réglages ne touche pas à la clé. Le cache des flux et les compteurs d’affichage repartent à zéro quand Cloudflare redémarre le Durable Object.

Avec une clé Belgian Mobility, le relais Cloudflare collecte aussi l’historique des retards toutes les 5 minutes, pour la prévision des retards. L’état de la collecte est public sur `/history/status`, sans aucune donnée de course. L’export `/history/trips` n’accepte que le workflow **Retards TEC** de la branche `main` (jeton OIDC GitHub) ou le secret `LETEC_HISTORY_TOKEN`. Pour arrêter la collecte, décoche la case dans `/admin`. Voir [docs/prevision-retards.md](docs/prevision-retards.md).

Le relais se lance comme service Python ou comme conteneur. Pour utiliser Docker, prends la racine du dépôt comme contexte et indique `server/Dockerfile` comme fichier de construction.

```sh
docker build -f server/Dockerfile -t letec-relay .
```

- Configure `LETEC_ADMIN_PASSWORD` comme secret de l’hébergeur, avec un mot de passe long et unique. Sers l’API et l’administration en HTTPS via le proxy de l’hébergeur. Le serveur Python écoute en HTTP derrière ce proxy : n’expose jamais son port (8080) directement sur Internet, car `/admin` utilise l’authentification Basic, qui transmet le mot de passe en clair sans HTTPS.
- En mode Python, définis `HOST=0.0.0.0` et utilise le `PORT` de l’hébergeur, ou 8080. La commande de démarrage est `python -m server.main`. La route `/healthz` sert de contrôle de disponibilité.
- Garde une seule instance pour partager les quotas et le cache. Monte un volume persistant accessible en écriture. En Docker, monte-le sous `/app/data` et donne l’accès à l’UID 10001. En mode Python, pointe `LETEC_CONFIG_PATH` vers un fichier sur le volume. Ce fichier privé contient la clé. Sans volume persistant, les modifications depuis `/admin` peuvent disparaître lors d’un redéploiement.
- Vérifie que l’offre gratuite retenue fournit le stockage persistant et autorise les requêtes HTTPS sortantes. Une offre qui met le service en veille peut retarder le premier accès.

## Connecter Android

Ajoute l’URL HTTPS publique à `gradle.properties`, ou fournis la propriété Gradle `-PLETEC_API_BASE_URL=https://ton-relais.example`. La variable d’environnement `LETEC_API_BASE_URL` est aussi acceptée. Reconstruis puis installe le nouvel APK.

```properties
LETEC_API_BASE_URL=https://ton-relais.example
```

Pour les APK de GitHub Actions, renseigne la variable de dépôt `LETEC_API_BASE_URL` avec la même URL publique.

Sans URL configurée, Android utilise directement le flux anonyme. Une rotation de clé sur le serveur prend effet sans reconstruire l’application. Si une clé a déjà été embarquée dans un ancien APK, révoque-la dans le portail Belgian Mobility et installe sa remplaçante sur le serveur.

## Vérifier le relais

```sh
python -m unittest server.test_server
```

Les routes publiques sont `GET /v1/tec/vehicle-position`, `GET /v1/tec/trip-update` et `GET /v1/tec/alert`. Elles répondent en Protobuf et acceptent `If-None-Match`. Les limites renvoient un en-tête `Retry-After`.
