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

Après compilation, **Bus TEC** utilise la clé pour les positions et les prévisions. Consulte le suivi d’usage dans ton portail pour vérifier le quota utilisé. Pour revenir au mode anonyme, vide le fichier et recompile. [Authentification Azure](https://learn.microsoft.com/en-us/azure/api-management/api-management-subscriptions#use-a-subscription-key)
