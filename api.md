# API Belgian Mobility

Ce guide configure l’accès abonné aux positions et aux prévisions TEC pour une exécution locale de Letec+ dans Android Studio.

## 1. Créer le compte et récupérer une clé

1. Ouvre le portail développeur et choisis **Sign up**. Si tu as déjà un compte, choisis **Sign in**. [Portail Belgian Mobility](https://api-management-opendata-production.developer.azure-api.net/)
2. Dans **Profile**, crée un abonnement **Standard** ou ouvre ton abonnement actif. Copie sa clé primaire ou secondaire. [Instructions du portail](https://api-management-opendata-production.developer.azure-api.net/apis)

## 2. Saisir la clé dans le fichier local

Depuis la racine de Letec+, lance ces commandes dans PowerShell avec Python 3.10 ou plus récent.

```powershell
python tools/tec_api.py --init
notepad "$env:LOCALAPPDATA\LetecPlus\api.local"
```

Colle ta clé après le signe `=` sur la ligne préremplie `BMC_API_KEY=`, puis enregistre le fichier. Ce fichier se trouve dans ton profil Windows, hors du dépôt. Garde-le à cet emplacement. Le nom `api.local` est aussi ignoré par Git.

## 3. Démarrer Letec+ avec le relais local

1. Lance le relais depuis la racine du projet et garde ce terminal ouvert pendant le test.

   ```powershell
   python tools/tec_api.py
   ```

2. Démarre l’émulateur ou branche ton appareil Android avec le débogage USB. Dans un second terminal, redirige le port local. Si plusieurs appareils sont connectés, ajoute `-s IDENTIFIANT` juste avant `reverse`.

   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" reverse tcp:8765 tcp:8765
   ```

3. Dans le fichier `local.properties` à la racine de Letec+, ajoute uniquement cette option. Synchronise Gradle, relance la variante `debug` dans Android Studio, puis touche **Bus TEC**.

   ```properties
   letec.localApi=true
   ```

Le relais écoute sur `127.0.0.1` et transmet la clé uniquement au point d’accès HTTPS de Belgian Mobility, dans l’en-tête `Ocp-Apim-Subscription-Key`. Gradle lit seulement l’option d’activation du relais. Les flux partagent un cache de 30 secondes par type de donnée et le relais respecte les réponses de limitation. [Authentification Azure](https://learn.microsoft.com/en-us/azure/api-management/api-management-subscriptions#use-a-subscription-key)

Pour vérifier que le trafic est bien comptabilisé sur ton abonnement, consulte son suivi d’usage dans le portail. Pour revenir au mode anonyme, mets `letec.localApi=false` et relance la variante `debug`. Les builds de publication utilisent l’accès anonyme.
