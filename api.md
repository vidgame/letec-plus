# API Belgian Mobility

Ce guide configure l’accès abonné aux positions et aux prévisions TEC pour une exécution locale de Letec+ dans Android Studio.

## 1. Créer le compte et récupérer une clé

1. Ouvre le portail développeur et choisis **Sign up**. Si tu as déjà un compte, choisis **Sign in**. [Portail Belgian Mobility](https://api-management-opendata-production.developer.azure-api.net/)
2. Dans **Profile**, crée un abonnement **Standard** ou ouvre ton abonnement actif. Copie sa clé primaire ou secondaire. [Instructions du portail](https://api-management-opendata-production.developer.azure-api.net/apis)

## 2. Coller la clé et lancer Letec+

Ouvre `%LOCALAPPDATA%\LetecPlus\api.local`. Colle ta clé seule sur une ligne ou après `BMC_API_KEY=` si le fichier contient déjà cette ligne. Enregistre le fichier et clique sur **Run ▶** dans Android Studio avec la variante `debug`.

Sur un nouveau PC Windows, cette commande ouvre l’emplacement de la clé. Enregistre le fichier sous le nom exact `api.local`.

```powershell
New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\LetecPlus" | Out-Null
notepad "$env:LOCALAPPDATA\LetecPlus\api.local"
```

Le fichier se trouve hors du dépôt. Git ignore aussi `api.local`, les APK et les AAB. La compilation `debug` locale embarque la clé, qui peut être extraite de l’APK. Réserve cet APK à ton usage personnel. Les builds `release` et GitHub Actions utilisent l’accès anonyme. [Sécurité des clés API Android](https://developer.android.com/privacy-and-security/security-tips#api-key-management)

Après compilation, **Bus et métro** utilise la clé pour les positions et les prévisions. Letec+ l’envoie dans l’en-tête `bmc-partner-key` demandé par Belgian Mobility. Consulte **Reports** dans ton portail pour vérifier le quota utilisé. Pour revenir au mode anonyme, vide le fichier et recompile. [Documentation du flux de positions TEC](https://api-management-opendata-production.developer.azure-api.net/api-details#api=_api_gtfs_feed_tec_rt_vehicle-position&operation=api-gtfs-feed-tec-rt-vehicle-position)

Lorsque Belgian Mobility signale que le quota abonné est épuisé et indique un délai de réinitialisation, Letec+ passe temporairement au flux public. Dans ce mode, chaque flux est interrogé au plus une fois par minute, avec un maximum partagé de 80 appels anonymes par installation sur 24 heures glissantes. L’accès abonné reprend automatiquement après le délai indiqué par Belgian Mobility.
