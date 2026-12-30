# Publie une version signée de l'app sur GitHub ; les apps installées se mettent à jour depuis la dernière release.
#
#   Publier-LETEC.cmd                                              fenêtre
#   tools\LetecPublisher.ps1 -Build -Notes "…"                     compile, vérifie, signe, sans publier
#   tools\LetecPublisher.ps1 -Build -Notes "…" -Publish            … et publie
#   tools\LetecPublisher.ps1 -Apk chemin.apk -Notes "…" -Publish   publie une APK de release existante
#   … -Legacy                                                      l'ancienne application (be.letecplus)
#
# Deux applications, deux fichiers de mise à jour (AppIdentity.ps1), mais une seule « dernière release » sur GitHub :
# chaque release reprend donc aussi le fichier de l'autre application, sinon ses installations ne trouveraient plus rien.
# L'ancienne application doit être publiée avant la nouvelle : c'est elle qui l'annonce.
#
# Chaque publication : lit la dernière version sur GitHub, refuse une version inférieure ou égale, signe avec la clé
# de release (%USERPROFILE%\.letec), crée la release en brouillon, envoie l'APK et les fichiers de mise à jour, la rend publique,
# vérifie ce que voient les apps. Les anciennes releases restent sur GitHub.
param(
    [string]$Apk,
    [switch]$Build,
    [string]$Notes = '',
    [switch]$Publish,
    [switch]$Legacy, # publie l'ancienne application au lieu de la nouvelle
    [switch]$KeepOld, # sans effet : les anciennes releases ne sont plus supprimées
    # Dépôt GitHub de destination (propriétaire/nom) et fichier release.properties de la clé ; mémorisés pour la suite.
    [string]$Repo,
    [string]$SigningProperties
)

$ErrorActionPreference = 'Stop'
# Gradle 8.9 ne tourne pas sur Java 25 (celui des Android Studio récents) : un Java 21 complet est pris en priorité,
# celui qu'Android Studio télécharge dans %USERPROFILE%\.jdks, sinon celui d'un ancien Android Studio.
if (!$env:JAVA_HOME) {
    $candidates = @(Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.jdks') -Directory -Filter 'jbr-21*' -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | ForEach-Object FullName) + 'C:\Program Files\Android\Android Studio\jbr'
    $jdk = $candidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'lib\jvm.cfg') } | Select-Object -First 1
    if ($jdk) { $env:JAVA_HOME = $jdk }
}
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
# Réglages mémorisés (dépôt de destination, emplacement de la clé), modifiables dans la fenêtre.
$SettingsFile = Join-Path $env:USERPROFILE '.letec\publisher.json'
$DefaultRepo = 'vidgame/letec-plus'
$DefaultSigning = if ($env:LETEC_RELEASE_PROPERTIES) { $env:LETEC_RELEASE_PROPERTIES } else { Join-Path $env:USERPROFILE '.letec\release.properties' }
$saved = if (Test-Path -LiteralPath $SettingsFile) { try { Get-Content -LiteralPath $SettingsFile -Raw | ConvertFrom-Json } catch { $null } }
if (!$Repo) { $Repo = if ($saved -and $saved.repo) { [string]$saved.repo } else { $DefaultRepo } }
if (!$SigningProperties) { $SigningProperties = if ($saved -and $saved.signing) { [string]$saved.signing } else { $DefaultSigning } }
. (Join-Path $PSScriptRoot 'AppIdentity.ps1')
$App = Get-AppIdentity $Legacy.IsPresent
$Root = Split-Path -Parent $PSScriptRoot
$Dist = Join-Path $Root 'dist'
$Gui = -not ($Apk -or $Build)

# Erreur expliquée : ce qui a échoué et quoi faire.
class PublishError : System.Exception {
    [string]$Hint
    PublishError([string]$Message, [string]$Hint) : base($Message) { $this.Hint = $Hint }
}
function Stop-Publish([string]$Message, [string]$Hint = '') { throw [PublishError]::new($Message, $Hint) }

# ---------- Affichage (fenêtre ou console) ----------
$script:Ui = $null

function Write-Log([string]$Text) {
    if ($script:Ui) {
        $script:Ui.Log.AppendText($Text + [Environment]::NewLine)
        [System.Windows.Forms.Application]::DoEvents()
    } else { Write-Host $Text }
}

$script:LastConsolePercent = -1
# Étape en cours ; $Percent entre 0 et 100, ou -1 quand l'avancement est inconnu.
function Set-Progress([string]$Step, [double]$Percent = -1, [string]$Detail = '') {
    if ($script:Ui) {
        $script:Ui.Step.Text = $Step
        $script:Ui.Detail.Text = $Detail
        if ($Percent -lt 0) {
            $script:Ui.Bar.Style = 'Marquee'
        } else {
            $script:Ui.Bar.Style = 'Continuous'
            $script:Ui.Bar.Value = [int][math]::Min(1000, [math]::Max(0, $Percent * 10))
        }
        [System.Windows.Forms.Application]::DoEvents()
    } elseif ($Percent -ge 0) {
        $tenth = [int][math]::Floor($Percent / 10)
        if ($tenth -ne $script:LastConsolePercent) {
            $script:LastConsolePercent = $tenth
            Write-Host ("  {0} : {1:0} %{2}" -f $Step, $Percent, $(if ($Detail) { " ($Detail)" } else { '' }))
        }
    }
}

# ---------- Réglages ----------
function Save-Settings {
    New-Item -ItemType Directory -Force (Split-Path $SettingsFile) | Out-Null
    $json = [ordered]@{ repo = $script:Repo; signing = $script:SigningProperties } | ConvertTo-Json
    [IO.File]::WriteAllText($SettingsFile, $json, (New-Object Text.UTF8Encoding $false))
}

function Assert-RepoName([string]$Name) {
    if ($Name -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
        Stop-Publish "« $Name » n'est pas un dépôt GitHub valide." 'Écris-le sous la forme propriétaire/nom, par exemple vidgame/letec-plus.'
    }
}

# Dépôt où l'app installée cherche ses mises à jour (UPDATE_URL dans app\build.gradle.kts).
function Get-AppUpdateRepo {
    $gradle = Get-Content (Join-Path $Root 'app\build.gradle.kts') -Raw -ErrorAction SilentlyContinue
    [regex]::Match([string]$gradle, 'github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/releases/latest/download').Groups[1].Value
}

function Assert-Repo {
    Assert-RepoName $Repo
    $check = Invoke-Tool 'gh' @('api', "repos/$Repo", '--jq', '.permissions.push')
    if ($check.Code -ne 0) {
        Stop-Publish "Le dépôt GitHub $Repo est introuvable ou inaccessible." 'Vérifie son nom dans « Destination » et que ton compte gh y a accès.'
    }
    if (($check.Output -join '').Trim() -ne 'true') {
        Stop-Publish "Ton compte GitHub n'a pas le droit de publier dans $Repo." 'Choisis un dépôt dont tu es propriétaire ou collaborateur.'
    }
}

# ---------- Outils ----------
function Get-SigningConfig {
    $path = $SigningProperties
    if (!(Test-Path -LiteralPath $path)) {
        Stop-Publish "La clé de signature de l'app est introuvable ($path)." `
            'Choisis le bon fichier release.properties dans « Clé de signature », ou restaure le dossier .letec depuis ta sauvegarde. Sans cette clé, les apps installées refuseront la mise à jour.'
    }
    $config = @{}
    $raw = @{}
    foreach ($line in Get-Content -LiteralPath $path) {
        if ($line -match '^\s*([A-Za-z]+)\s*=\s*(.*)$') {
            $raw[$Matches[1]] = $Matches[2].Trim()
            # Gradle lit ce fichier comme des propriétés Java : « \ » y échappe le caractère suivant.
            $config[$Matches[1]] = $raw[$Matches[1]] -replace '\\(.)', '$1'
        }
    }
    foreach ($key in 'storeFile', 'storePassword', 'keyAlias', 'keyPassword') {
        if (!$config[$key]) { Stop-Publish "release.properties est incomplet : « $key » manque." 'Restaure ce fichier depuis ta sauvegarde.' }
    }
    if (!(Test-Path -LiteralPath $config.storeFile)) {
        if (Test-Path -LiteralPath $raw.storeFile) {
            Stop-Publish "Gradle ne peut pas lire le chemin de la clé ($($raw.storeFile)) : dans release.properties, « \ » sert d'échappement." `
                'Dans storeFile, double chaque barre oblique inverse (C:\\Users\\…) ou utilise des « / » (C:/Users/…).'
        }
        Stop-Publish "Le fichier de clé est introuvable : $($config.storeFile)." 'Restaure le dossier %USERPROFILE%\.letec depuis ta sauvegarde.'
    }
    $config
}

function Get-BuildTools {
    $sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
    $folder = Join-Path $sdk 'build-tools'
    $dir = if (Test-Path $folder) {
        Get-ChildItem $folder -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'apksigner.bat') } |
            Sort-Object { [version]($_.Name -replace '[^0-9.].*$', '') } | Select-Object -Last 1
    }
    if (!$dir) { Stop-Publish "Les outils Android (build-tools) sont introuvables dans $sdk." 'Installe-les depuis Android Studio : SDK Manager > SDK Tools > Android SDK Build-Tools.' }
    @{
        Aapt2 = Join-Path $dir.FullName 'aapt2.exe'
        Apksigner = Join-Path $dir.FullName 'apksigner.bat'
        Zipalign = Join-Path $dir.FullName 'zipalign.exe'
    }
}

# Lance un programme sans figer la fenêtre ; $OnLine reçoit chaque nouvelle ligne de sortie.
function Invoke-Tool([string]$File, [string[]]$Arguments, [scriptblock]$OnLine = $null, [hashtable]$Environment = @{}) {
    $out = [IO.Path]::GetTempFileName()
    $err = [IO.Path]::GetTempFileName()
    $quoted = ($Arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $saved = @{}
    foreach ($name in $Environment.Keys) { $saved[$name] = [Environment]::GetEnvironmentVariable($name); [Environment]::SetEnvironmentVariable($name, $Environment[$name]) }
    try {
        $process = Start-Process -FilePath $File -ArgumentList $quoted -NoNewWindow -PassThru -WorkingDirectory $Root `
            -RedirectStandardOutput $out -RedirectStandardError $err
        $null = $process.Handle  # garde le code de sortie lisible après la fin du processus
        $shown = 0
        $read = {
            if ($OnLine) {
                $lines = @(Get-Content $out -ErrorAction SilentlyContinue)
                for (; $shown -lt $lines.Count; $shown++) { & $OnLine $lines[$shown] }
            }
        }
        while (!$process.HasExited) {
            if ($script:Ui) { [System.Windows.Forms.Application]::DoEvents() }
            Start-Sleep -Milliseconds 120
            . $read
        }
        $process.WaitForExit()
        . $read
        @{
            Code = $process.ExitCode
            Output = @(Get-Content $out -ErrorAction SilentlyContinue)
            Errors = @(Get-Content $err -ErrorAction SilentlyContinue)
        }
    } finally {
        foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
        Remove-Item $out, $err -ErrorAction SilentlyContinue
    }
}

function Get-ApkInfo([string]$Path, $Tools) {
    if (!(Test-Path -LiteralPath $Path)) { Stop-Publish "Le fichier n'existe pas : $Path." }
    # aapt2 peut renvoyer un code d'erreur sous Windows tout en affichant la ligne du paquet : on se fie à sa sortie.
    $badging = Invoke-Tool $Tools.Aapt2 @('dump', 'badging', $Path)
    $text = ($badging.Output + $badging.Errors) -join "`n"
    if ($text -notmatch "package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'") {
        Stop-Publish "$(Split-Path $Path -Leaf) n'est pas une APK Android lisible." "Choisis le fichier .apk produit par la compilation (app\build\outputs\apk\$($App.Flavor)\release)."
    }
    $info = @{ Package = $Matches[1]; Code = [int]$Matches[2]; Name = $Matches[3]; Debuggable = $text -match 'application-debuggable' }
    $certs = Invoke-Tool $Tools.Apksigner @('verify', '--print-certs', $Path)
    $info.Signer = ($certs.Output | Select-String 'certificate SHA-256 digest: ([0-9a-f]+)' | Select-Object -First 1 |
        ForEach-Object { $_.Matches[0].Groups[1].Value })
    $info
}

# Télécharge un petit fichier JSON (les fichiers de release sont servis en binaire).
function Get-UrlJson([string]$Url) {
    $client = New-Object Net.WebClient
    $client.Headers.Add('User-Agent', 'LETEC-Publisher')
    $client.Encoding = [Text.Encoding]::UTF8
    try { $client.DownloadString($Url) | ConvertFrom-Json } finally { $client.Dispose() }
}

# ---------- Versions ----------
# Compare deux versionName (« 0.3.10 » > « 0.3.9 ») : -1, 0 ou 1.
function Compare-VersionName([string]$A, [string]$B) {
    $left = @($A.Split('.') | ForEach-Object { [int]('0' + ($_ -replace '\D', '')) })
    $right = @($B.Split('.') | ForEach-Object { [int]('0' + ($_ -replace '\D', '')) })
    for ($i = 0; $i -lt [math]::Max($left.Count, $right.Count); $i++) {
        $l = if ($i -lt $left.Count) { $left[$i] } else { 0 }
        $r = if ($i -lt $right.Count) { $right[$i] } else { 0 }
        if ($l -ne $r) { return [math]::Sign($l - $r) }
    }
    0
}

function Assert-GitHub {
    $auth = Invoke-Tool 'gh' @('auth', 'status', '--hostname', 'github.com')
    if ($auth.Code -ne 0) {
        Stop-Publish "GitHub CLI n'est pas connecté à ton compte." 'Ouvre un terminal et lance : gh auth login'
    }
}

# Release publiée la plus récente qui contient le fichier de mise à jour $UpdateFile, ou $null s'il n'y en a pas encore.
function Get-PublishedVersion([string]$UpdateFile = $App.UpdateFile) {
    $result = Invoke-Tool 'gh' @('api', "repos/$Repo/releases?per_page=100")
    if ($result.Code -ne 0) {
        Stop-Publish 'Impossible de lire la dernière version sur GitHub.' "Vérifie ta connexion Internet et que « gh auth status » fonctionne. Détail : $(($result.Errors | Select-Object -First 2) -join ' ')"
    }
    # PowerShell 5.1 renvoie le tableau JSON d'un bloc : l'affecter d'abord permet de le parcourir.
    $releases = ($result.Output -join "`n") | ConvertFrom-Json
    $release = $releases | Where-Object { !$_.draft -and !$_.prerelease -and ($_.assets | Where-Object { $_.name -eq $UpdateFile }) } |
        Sort-Object { [datetime]$_.published_at } | Select-Object -Last 1
    if (!$release) { return $null }
    $url = ($release.assets | Where-Object { $_.name -eq $UpdateFile } | Select-Object -First 1).browser_download_url
    $json = Get-UrlJson $url
    @{ Tag = $release.tag_name; Date = [datetime]$release.published_at; Id = $release.id; Url = $url
       Code = [int]$json.versionCode; Name = [string]$json.versionName }
}

# Fichier de mise à jour de l'autre application, à reprendre dans cette release ; $null si elle n'a jamais été publiée.
function Get-OtherUpdate {
    $other = Get-PublishedVersion $App.OtherUpdateFile
    if (!$Legacy) {
        # Les anciennes installations doivent d'abord pouvoir recevoir la version qui annonce la nouvelle application.
        $needed = Get-ProjectVersion 'legacy'
        if ($other -and $other.Code -lt $needed.Code) {
            Stop-Publish "La dernière version de l'ancienne application ($($needed.Name)) n'est pas encore publiée : sur GitHub, c'est $($other.Name)." `
                "Publie-la d'abord (case « Ancienne application », ou -Legacy) : sans elle, les apps déjà installées n'annonceraient pas la nouvelle."
        }
    }
    if (!$other) { return $null }
    New-Item -ItemType Directory -Force $Dist | Out-Null
    $file = Join-Path $Dist $App.OtherUpdateFile
    $client = New-Object Net.WebClient
    $client.Headers.Add('User-Agent', 'LETEC-Publisher')
    try { $client.DownloadFile($other.Url, $file) } finally { $client.Dispose() }
    Write-Log "Reprise de $($App.OtherUpdateFile) : l'autre application reste en $($other.Name) (versionCode $($other.Code))."
    @{ Path = $file; Code = $other.Code }
}

function Get-ProjectVersion([string]$Flavor = $App.Flavor) {
    $gradle = Get-Content (Join-Path $Root 'app\build.gradle.kts') -Raw
    $block = [regex]::Match($gradle, "(?s)create\(""$Flavor""\)\s*\{(.*?)\n        \}").Groups[1].Value
    $code = [regex]::Match($block, 'letecVersionCode"\)\.orNull\?\.toInt\(\)\s*\?:\s*(\d+)').Groups[1].Value
    $name = [regex]::Match($block, 'letecVersionName"\)\.orNull\s*\?:\s*"([^"]+)"').Groups[1].Value
    if (!$code -or !$name) { Stop-Publish 'Version introuvable dans app\build.gradle.kts.' }
    @{ Code = [int]$code; Name = $name }
}

# Version d'une compilation depuis le projet : celle du projet, ou la suivante de la version publiée.
function Get-NextVersion($Published, $Project) {
    if (!$Published -or !$Published.Code -or ($Project.Code -gt $Published.Code -and (Compare-VersionName $Project.Name $Published.Name) -gt 0)) {
        return $Project
    }
    $parts = @(([string]$Published.Name).Split('.') | ForEach-Object { [int]('0' + ($_ -replace '\D', '')) })
    while ($parts.Count -lt 3) { $parts += 0 }
    $parts[2]++
    @{ Code = [int]$Published.Code + 1; Name = ($parts[0..2] -join '.') }
}

# Refuse une version qui ne remplace pas strictement la version publiée.
function Assert-Newer($Info, $Published) {
    if (!$Published -or !$Published.Code) { return }
    if ($Info.Code -le $Published.Code) {
        Stop-Publish "Cette APK est la version $($Info.Name) (versionCode $($Info.Code)), qui n'est pas plus récente que celle publiée : $($Published.Name) (versionCode $($Published.Code))." `
            "Les apps n'installent qu'un versionCode supérieur. Utilise « Compiler depuis le projet » (la version augmente toute seule) ou compile une APK avec versionCode $($Published.Code + 1) ou plus."
    }
    if ((Compare-VersionName $Info.Name $Published.Name) -le 0) {
        Stop-Publish "Le nom de version $($Info.Name) n'est pas plus récent que $($Published.Name)." 'Augmente versionName (par exemple 0.3.1) en même temps que versionCode.'
    }
}

# ---------- Compilation ----------
function Invoke-BuildFromSource($Version) {
    $gradle = Join-Path $Root 'gradlew.bat'
    $properties = @("-PletecVersionCode=$($Version.Code)", "-PletecVersionName=$($Version.Name)")
    $tasks = @("test$($App.Task)DebugUnitTest", "assemble$($App.Task)Release")
    # Gradle signe avec la clé choisie dans la fenêtre, pas seulement avec celle de l'emplacement par défaut.
    $environment = @{ LETEC_RELEASE_PROPERTIES = (Resolve-Path -LiteralPath $SigningProperties).Path }
    # Une APK laissée par une compilation précédente ne doit jamais être prise pour la nouvelle.
    $outputs = Join-Path $Root "app\build\outputs\apk\$($App.Flavor)\release"
    Remove-Item (Join-Path $outputs '*.apk') -ErrorAction SilentlyContinue
    Set-Progress "Compilation : $($App.Name) $($Version.Name)" -1 'Préparation (calcul des étapes)…'
    # Un essai à blanc donne le nombre de tâches : il sert de base à la barre de progression.
    $plan = Invoke-Tool 'cmd.exe' (@('/c', $gradle) + $tasks + $properties + @('--dry-run', '--console=plain')) -Environment $environment
    $total = @($plan.Output | Where-Object { $_ -match '^:\S+ SKIPPED$' }).Count
    if ($plan.Code -ne 0 -or $total -eq 0) { $total = 400 }
    $script:BuildDone = 0
    $script:BuildFailure = @()
    $onLine = {
        param($line)
        if ($line -match '^> Task (\S+)') {
            $script:BuildDone++
            Set-Progress "Compilation : $($App.Name) $($Version.Name)" ([math]::Min(99, 100 * $script:BuildDone / $total)) $Matches[1]
        }
    }
    $result = Invoke-Tool 'cmd.exe' (@('/c', $gradle) + $tasks + $properties + @('--console=plain')) $onLine $environment
    if ($result.Code -ne 0) {
        $reasons = @($result.Errors + $result.Output | Where-Object { $_ -match '^e: |FAILED|What went wrong|error:|tests completed' } | Select-Object -First 8)
        $reasons | ForEach-Object { Write-Log "  $_" }
        $failedTests = ($result.Output + $result.Errors) -match 'tests completed'
        $hint = if ($failedTests) { 'Des tests unitaires échouent : corrige-les avant de publier (rapport : app\build\reports\tests).' }
            else { 'Ouvre le projet dans Android Studio pour voir l''erreur de compilation, corrige-la puis relance.' }
        Stop-Publish "La compilation a échoué. $(($reasons | Select-Object -First 2) -join ' ')" $hint
    }
    Set-Progress "Compilation : $($App.Name) $($Version.Name)" 100 'Terminée'
    # Sans configuration de signature lisible par Gradle, l'APK s'appelle app-transit-release-unsigned.apk ; elle est re-signée ensuite.
    $apk = @("app-$($App.Flavor)-release.apk", "app-$($App.Flavor)-release-unsigned.apk") | ForEach-Object { Join-Path $outputs $_ } |
        Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$apk) { Stop-Publish 'La compilation n''a pas produit d''APK de release.' 'Vérifie que la variante release est configurée dans app\build.gradle.kts.' }
    $apk
}

# ---------- Vérification et signature ----------
function Test-Candidate([string]$Path, $Published, $Tools) {
    $info = Get-ApkInfo $Path $Tools
    Write-Log "APK : $($info.Package) $($info.Name) (versionCode $($info.Code))"
    if ($info.Package -ne $App.Package) { Stop-Publish "Cette APK n'est pas $($App.Name) (paquet $($info.Package))." "Choisis une APK de $($App.Name) (paquet $($App.Package)), ou change d'application avec « Ancienne application »." }
    if ($info.Debuggable) {
        Stop-Publish "C'est une APK de debug : elle ne peut pas être publiée." 'Utilise « Compiler depuis le projet », ou compile la variante release dans Android Studio.'
    }
    Assert-Newer $info $Published
    $exists = Invoke-Tool 'gh' @('release', 'view', "v$($info.Name)", '--repo', $Repo)
    if ($exists.Code -eq 0) { Stop-Publish "La release v$($info.Name) existe déjà sur GitHub." 'Augmente versionName et versionCode.' }
    $info
}

# Aligne et signe avec la clé de release (remplace toute signature précédente), puis vérifie.
function Invoke-Sign([string]$Path, $Info, $Tools) {
    $config = Get-SigningConfig
    New-Item -ItemType Directory -Force $Dist | Out-Null
    $aligned = Join-Path $Dist 'aligned.apk'
    $signed = Join-Path $Dist "$($App.FilePrefix)-$($Info.Name).apk"
    Set-Progress 'Signature avec la clé de release' -1
    $align = Invoke-Tool $Tools.Zipalign @('-f', '-p', '4', $Path, $aligned)
    if ($align.Code -ne 0) { Stop-Publish "L'alignement de l'APK a échoué : $(($align.Errors + $align.Output) -join ' ')" }
    $sign = Invoke-Tool $Tools.Apksigner @('sign', '--ks', $config.storeFile, '--ks-key-alias', $config.keyAlias,
        '--ks-pass', 'env:LETEC_KS_PASS', '--key-pass', 'env:LETEC_KEY_PASS', '--out', $signed, $aligned) `
        -Environment @{ LETEC_KS_PASS = $config.storePassword; LETEC_KEY_PASS = $config.keyPassword }
    Remove-Item $aligned -ErrorAction SilentlyContinue
    if ($sign.Code -ne 0) {
        Stop-Publish "La signature a échoué : $(($sign.Errors | Select-Object -First 2) -join ' ')" 'Vérifie le mot de passe dans %USERPROFILE%\.letec\release.properties.'
    }
    $check = Get-ApkInfo $signed $Tools
    if (!$check.Signer -or $check.Package -ne $Info.Package -or $check.Code -ne $Info.Code) { Stop-Publish "L'APK signée ne passe pas la vérification." }
    Write-Log "Signée : certificat SHA-256 $($check.Signer)"
    @{ Path = $signed; Signer = $check.Signer }
}

function Write-UpdateJson($Signed, $Info, [string]$ReleaseNotes) {
    $hash = (Get-FileHash $Signed.Path -Algorithm SHA256).Hash.ToLowerInvariant()
    $size = (Get-Item $Signed.Path).Length
    $update = [ordered]@{
        versionCode = $Info.Code
        versionName = $Info.Name
        appName = $App.Name
        url = "https://github.com/$Repo/releases/download/v$($Info.Name)/$(Split-Path $Signed.Path -Leaf)"
        sha256 = $hash
        size = $size
        notes = $ReleaseNotes
    }
    $json = Join-Path $Dist $App.UpdateFile
    [IO.File]::WriteAllText($json, ($update | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    Write-Log "Prêt : $(Split-Path $Signed.Path -Leaf) ($([math]::Round($size / 1MB, 1)) Mo), SHA-256 $hash"
    $json
}

# ---------- GitHub ----------
function Invoke-GhApi([string[]]$Arguments, [string]$What) {
    $result = Invoke-Tool 'gh' (@('api') + $Arguments)
    if ($result.Code -ne 0) {
        Stop-Publish "$What a échoué : $(($result.Errors | Select-Object -First 2) -join ' ')" 'Vérifie ta connexion et tes droits sur le dépôt (gh auth status).'
    }
    if ($result.Output) { ($result.Output -join "`n") | ConvertFrom-Json }
}

# Envoie un fichier comme pièce jointe d'une release, avec la progression.
function Send-Asset($Release, [string]$Path, [string]$ContentType, [string]$Token, [string]$Label) {
    $name = Split-Path $Path -Leaf
    $uri = ($Release.upload_url -replace '\{.*\}$', '') + '?name=' + [uri]::EscapeDataString($name)
    $size = (Get-Item $Path).Length
    $request = [System.Net.HttpWebRequest]::Create($uri)
    $request.Method = 'POST'
    $request.Headers.Add('Authorization', "Bearer $Token")
    $request.Accept = 'application/vnd.github+json'
    $request.UserAgent = 'LETEC-Publisher'
    $request.ContentType = $ContentType
    $request.ContentLength = $size
    $request.AllowWriteStreamBuffering = $false
    $request.Timeout = 600000
    $request.ReadWriteTimeout = 600000
    $buffer = New-Object byte[] (256KB)
    $sent = 0L
    $watch = [Diagnostics.Stopwatch]::StartNew()
    try {
        $file = [IO.File]::OpenRead($Path)
        $upload = $request.GetRequestStream()
        try {
            while (($count = $file.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $upload.Write($buffer, 0, $count)
                $sent += $count
                $speed = if ($watch.Elapsed.TotalSeconds -gt 0.5) { ' — {0:0.0} Mo/s' -f ($sent / 1MB / $watch.Elapsed.TotalSeconds) } else { '' }
                Set-Progress $Label (100 * $sent / $size) ('{0:0.0} / {1:0.0} Mo{2}' -f ($sent / 1MB), ($size / 1MB), $speed)
            }
        } finally { $upload.Close(); $file.Close() }
        $response = $request.GetResponse()
        $response.Close()
    } catch {
        # PowerShell wraps .NET errors: find the network error to report GitHub's answer.
        $exception = $_.Exception
        while ($exception.InnerException -and $exception -isnot [System.Net.WebException]) { $exception = $exception.InnerException }
        $detail = $exception.Message
        if ($exception -is [System.Net.WebException] -and $exception.Response) {
            $reader = New-Object IO.StreamReader($exception.Response.GetResponseStream())
            $detail = "$detail $($reader.ReadToEnd())"
        }
        Stop-Publish "L'envoi de $name sur GitHub a échoué : $detail" 'Vérifie ta connexion Internet puis relance : la release en brouillon a été supprimée.'
    }
}

# Crée la release en brouillon, envoie les fichiers, la rend publique et vérifie ce que voient les apps.
function Publish-Release($Signed, [string]$UpdateJson, $Info, [string]$ReleaseNotes, $Other) {
    $tag = "v$($Info.Name)"
    $token = ((Invoke-Tool 'gh' @('auth', 'token')).Output -join '').Trim()
    if (!$token) { Stop-Publish 'Impossible d''obtenir le jeton GitHub.' 'Lance « gh auth login » dans un terminal.' }
    $body = Join-Path $Dist 'notes.md'
    [IO.File]::WriteAllText($body, $ReleaseNotes, (New-Object Text.UTF8Encoding $false))
    Set-Progress 'Création de la release (brouillon)' -1
    $release = Invoke-GhApi @('-X', 'POST', "repos/$Repo/releases", '-f', "tag_name=$tag", '-f', 'target_commitish=main',
        '-f', "name=$($App.Name) $($Info.Name)", '-F', "body=@$body", '-F', 'draft=true') 'La création de la release'
    try {
        Send-Asset $release $Signed.Path 'application/vnd.android.package-archive' $token "Envoi de l'APK sur GitHub"
        Send-Asset $release $UpdateJson 'application/json' $token "Envoi de $($App.UpdateFile)"
        if ($Other) { Send-Asset $release $Other.Path 'application/json' $token "Envoi de $($App.OtherUpdateFile)" }
        Set-Progress 'Publication de la release' -1
        Invoke-GhApi @('-X', 'PATCH', "repos/$Repo/releases/$($release.id)", '-F', 'draft=false', '-f', 'make_latest=true') 'La publication de la release' | Out-Null
    } catch {
        Write-Log 'Suppression du brouillon inachevé…'
        Invoke-Tool 'gh' @('api', '-X', 'DELETE', "repos/$Repo/releases/$($release.id)") | Out-Null
        throw
    }
    Set-Progress 'Vérification de ce que voient les apps' -1
    $seen = $null
    for ($try = 0; $try -lt 12 -and (!$seen -or $seen.versionCode -ne $Info.Code); $try++) {
        if ($try) { Start-Sleep -Seconds 5 }
        try { $seen = Get-UrlJson "https://github.com/$Repo/releases/latest/download/$($App.UpdateFile)" } catch { $seen = $null }
    }
    if (!$seen -or $seen.versionCode -ne $Info.Code) {
        Stop-Publish 'La release est publiée, mais GitHub ne la montre pas encore comme la dernière version.' 'Attends quelques minutes puis vérifie la page des releases.'
    }
    if ($Other) {
        try { $kept = Get-UrlJson "https://github.com/$Repo/releases/latest/download/$($App.OtherUpdateFile)" } catch { $kept = $null }
        if (!$kept -or $kept.versionCode -ne $Other.Code) {
            Stop-Publish "La release est publiée, mais $($App.OtherUpdateFile) n'y est pas lisible : l'autre application ne trouve plus ses mises à jour." `
                "Ajoute à la main dist\$($App.OtherUpdateFile) aux fichiers de la release $tag."
        }
    }
    Write-Log "Publiée : https://github.com/$Repo/releases/tag/$tag"
    $release
}

# ---------- Enchaînement ----------
function Invoke-Pipeline([string]$ApkPath, [bool]$FromSource, [string]$ReleaseNotes, [bool]$Send) {
    $script:LastConsolePercent = -1
    Set-Progress 'Vérifications préalables' -1
    $tools = Get-BuildTools
    Get-SigningConfig | Out-Null
    Assert-GitHub
    Assert-Repo
    Write-Log "Application : $($App.Name) ($($App.Package)), destination : $Repo"
    $appRepo = Get-AppUpdateRepo
    if ($appRepo -and $appRepo -ne $Repo) {
        Write-Log "Attention : l'app cherche ses mises à jour dans $appRepo, pas dans $Repo."
    }
    $published = Get-PublishedVersion
    Write-Log $(if ($published -and $published.Code) { "Sur GitHub : $($published.Name) (versionCode $($published.Code))" } else { 'Aucune version publiée sur GitHub pour le moment.' })
    $other = Get-OtherUpdate
    if ($FromSource) {
        $version = Get-NextVersion $published (Get-ProjectVersion)
        Assert-Newer $version $published
        $ApkPath = Invoke-BuildFromSource $version
    } elseif (!$ApkPath) { Stop-Publish 'Aucune APK choisie.' 'Glisse une APK dans la fenêtre ou clique sur « Compiler depuis le projet ».' }
    Set-Progress 'Vérification de l''APK' -1
    $info = Test-Candidate $ApkPath $published $tools
    $signed = Invoke-Sign $ApkPath $info $tools
    $notesText = if ($ReleaseNotes.Trim()) { $ReleaseNotes.Trim() } else { 'Améliorations et corrections.' }
    $json = Write-UpdateJson $signed $info $notesText
    if (!$Send) {
        Set-Progress 'Test terminé : rien n''a été publié' 100 $Dist
        return @{ Info = $info; Url = $null }
    }
    $release = Publish-Release $signed $json $info $notesText $other
    Set-Progress "$($App.Name) $($info.Name) est publiée" 100
    @{ Info = $info; Url = "https://github.com/$Repo/releases/tag/v$($info.Name)" }
}

function Format-Error($ErrorRecord) {
    $exception = $ErrorRecord.Exception
    $hint = if ($exception -is [PublishError]) { $exception.Hint } else { '' }
    @{ Message = $exception.Message; Hint = $hint }
}

if (!$Gui) {
    try {
        $result = Invoke-Pipeline $Apk $Build.IsPresent $Notes $Publish.IsPresent
        if ($result.Url) { Write-Host "Publiée : $($result.Url)" }
    } catch {
        $failure = Format-Error $_
        Write-Host "ERREUR : $($failure.Message)" -ForegroundColor Red
        if ($failure.Hint) { Write-Host "Que faire : $($failure.Hint)" -ForegroundColor Yellow }
        exit 1
    }
    return
}

# ---------- Fenêtre ----------
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$blue = [System.Drawing.Color]::FromArgb(47, 85, 200)
$ink = [System.Drawing.Color]::FromArgb(24, 28, 38)
$muted = [System.Drawing.Color]::FromArgb(96, 104, 120)
$paper = [System.Drawing.Color]::FromArgb(243, 245, 249)
$red = [System.Drawing.Color]::FromArgb(180, 35, 35)
$green = [System.Drawing.Color]::FromArgb(25, 125, 70)
function New-Font([float]$Size, [System.Drawing.FontStyle]$Style = 'Regular') { New-Object System.Drawing.Font('Segoe UI', $Size, $Style) }

$form = New-Object System.Windows.Forms.Form -Property @{
    Text = "Publier $($App.Name)"; ClientSize = '760,880'; StartPosition = 'CenterScreen'; Font = (New-Font 10)
    MinimumSize = '700,720'; AllowDrop = $true; BackColor = $paper; AutoScaleMode = 'Dpi'
}
$layout = New-Object System.Windows.Forms.TableLayoutPanel -Property @{ Dock = 'Fill'; ColumnCount = 1; Padding = '16,12,16,12'; AutoScroll = $true }
[void]$layout.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle('Percent', 100)))
$form.Controls.Add($layout)

function New-Card([string]$Title) {
    $card = New-Object System.Windows.Forms.TableLayoutPanel -Property @{
        Dock = 'Top'; AutoSize = $true; ColumnCount = 1; BackColor = [System.Drawing.Color]::White; Padding = '14,10,14,12'; Margin = '0,0,0,12'
    }
    [void]$card.ColumnStyles.Add((New-Object System.Windows.Forms.ColumnStyle('Percent', 100)))
    $card.Controls.Add((New-Object System.Windows.Forms.Label -Property @{ Text = $Title; AutoSize = $true; Font = (New-Font 11 'Bold'); ForeColor = $blue; Margin = '0,0,0,6' }))
    $layout.Controls.Add($card)
    $card
}
function New-Text([string]$Text, [float]$Size = 10, [System.Drawing.Color]$Color = $ink, [System.Drawing.FontStyle]$Style = 'Regular') {
    New-Object System.Windows.Forms.Label -Property @{ Text = $Text; AutoSize = $true; Font = (New-Font $Size $Style); ForeColor = $Color; MaximumSize = '680,0'; Margin = '0,2,0,2' }
}
function New-Button([string]$Text, [bool]$Primary = $false) {
    $button = New-Object System.Windows.Forms.Button -Property @{ Text = $Text; AutoSize = $true; Padding = '12,6,12,6'; Margin = '0,4,10,4'; FlatStyle = 'Flat' }
    if ($Primary) { $button.BackColor = $blue; $button.ForeColor = [System.Drawing.Color]::White; $button.Font = (New-Font 10 'Bold'); $button.FlatAppearance.BorderSize = 0 }
    else { $button.BackColor = [System.Drawing.Color]::White; $button.ForeColor = $blue; $button.FlatAppearance.BorderColor = $blue }
    $button
}

$header = New-Object System.Windows.Forms.Panel -Property @{ Height = 64; Dock = 'Top'; BackColor = $blue; Margin = '0,0,0,12' }
$title = New-Object System.Windows.Forms.Label -Property @{ Text = "Publier $($App.Name)"; AutoSize = $true; Location = '16,8'; Font = (New-Font 16 'Bold'); ForeColor = [System.Drawing.Color]::White }
$header.Controls.Add($title)
$header.Controls.Add((New-Object System.Windows.Forms.Label -Property @{ Text = 'Signe une version et l''envoie sur GitHub : les apps installées se mettent à jour toutes seules.'; AutoSize = $true; Location = '18,40'; ForeColor = [System.Drawing.Color]::FromArgb(220, 228, 255) }))
$form.Controls.Add($header)

$settings = New-Card 'Destination et clé de signature'
$repoRow = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; WrapContents = $false; Margin = '0,0,0,0' }
$repoRow.Controls.Add((New-Text 'Dépôt GitHub :'))
$repoBox = New-Object System.Windows.Forms.TextBox -Property @{ Text = $Repo; Width = 260; Margin = '6,0,6,0' }
$repoSave = New-Button 'Appliquer'
$repoRow.Controls.AddRange(@($repoBox, $repoSave))
$repoWarning = New-Text '' 9 $red
$keyRow = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; WrapContents = $false; Margin = '0,4,0,0' }
$keyRow.Controls.Add((New-Text 'Clé (release.properties) :'))
$keyBox = New-Object System.Windows.Forms.TextBox -Property @{ Text = $SigningProperties; Width = 330; ReadOnly = $true; Margin = '6,0,6,0' }
$keyBrowse = New-Button 'Choisir…'
$keyRow.Controls.AddRange(@($keyBox, $keyBrowse))
$keyStatus = New-Text '' 9 $muted
$settings.Controls.AddRange(@($repoRow, $repoWarning, $keyRow, $keyStatus))

$versions = New-Card 'Versions'
$legacyBox = New-Object System.Windows.Forms.CheckBox -Property @{
    Text = "Ancienne application : $((Get-AppIdentity $true).Name) (be.letecplus)"; AutoSize = $true; Checked = $Legacy.IsPresent; Margin = '0,0,0,4'
}
$githubLabel = New-Text 'Sur GitHub : lecture…'
$projectLabel = New-Text 'Projet : lecture…'
$targetLabel = New-Text 'À publier : choisis une source ci-dessous.' 10 $ink 'Bold'
$refresh = New-Button 'Actualiser'
$versions.Controls.AddRange(@($legacyBox, $githubLabel, $projectLabel, $targetLabel, $refresh))

$source = New-Card 'Source'
$sourceButtons = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; WrapContents = $true; Margin = '0,0,0,0' }
$buildButton = New-Button 'Compiler depuis le projet'
$choose = New-Button 'Choisir une APK…'
$sourceButtons.Controls.AddRange(@($buildButton, $choose))
$selected = New-Text 'Ou glisse une APK de release dans cette fenêtre.' 9.5 $muted
$source.Controls.AddRange(@($sourceButtons, $selected))

$notesCard = New-Card 'Notes de version (affichées dans l''app)'
$notesBox = New-Object System.Windows.Forms.TextBox -Property @{ Multiline = $true; ScrollBars = 'Vertical'; Height = 64; Dock = 'Top'; Text = $Notes; Margin = '0,0,0,0' }
$testOnly = New-Object System.Windows.Forms.CheckBox -Property @{ Text = 'Test : tout préparer (compilation, signature) sans publier'; AutoSize = $true; Margin = '0,8,0,0' }
$notesCard.Controls.AddRange(@($notesBox, $testOnly))

$run = New-Card 'Publication'
$go = New-Button 'Signer et publier' $true
$go.Enabled = $false
$step = New-Text 'En attente.' 10.5 $ink 'Bold'
$bar = New-Object System.Windows.Forms.ProgressBar -Property @{ Height = 18; Dock = 'Top'; Maximum = 1000; Margin = '0,6,0,2'; MarqueeAnimationSpeed = 25 }
$detail = New-Text '' 9 $muted
$status = New-Text '' 10 $ink 'Bold'
$link = New-Object System.Windows.Forms.LinkLabel -Property @{ AutoSize = $true; Visible = $false; Margin = '0,4,0,0' }
$run.Controls.AddRange(@($go, $step, $bar, $detail, $status, $link))

$logCard = New-Card 'Journal'
$log = New-Object System.Windows.Forms.TextBox -Property @{
    Multiline = $true; ReadOnly = $true; ScrollBars = 'Vertical'; Height = 120; Dock = 'Top'
    Font = (New-Object System.Drawing.Font('Consolas', 9)); BackColor = [System.Drawing.Color]::White; BorderStyle = 'None'
}
$logCard.Controls.Add($log)
$header.SendToBack()

$script:Ui = @{ Log = $log; Step = $step; Bar = $bar; Detail = $detail }
$script:ChosenApk = $null
$script:FromSource = $false
$script:Published = $null
$script:Project = $null

function Show-Status([string]$Text, [System.Drawing.Color]$Color) { $status.Text = $Text; $status.ForeColor = $Color }

function Set-Busy([bool]$Busy) {
    foreach ($control in $choose, $buildButton, $go, $notesBox, $testOnly, $refresh, $repoBox, $repoSave, $keyBrowse, $legacyBox) { $control.Enabled = -not $Busy }
    if (-not $Busy) {
        $go.Enabled = [bool]($script:ChosenApk -or $script:FromSource)
        if ($bar.Style -eq 'Marquee') { $bar.Style = 'Continuous'; $bar.Value = 0 }
    }
    $form.Cursor = if ($Busy) { 'WaitCursor' } else { 'Default' }
    [System.Windows.Forms.Application]::DoEvents()
}

function Show-Error($ErrorRecord, [string]$Title) {
    $failure = Format-Error $ErrorRecord
    Write-Log "ERREUR : $($failure.Message)"
    if ($failure.Hint) { Write-Log "Que faire : $($failure.Hint)" }
    Show-Status "Échec : $($failure.Message)" $red
    $text = $failure.Message + $(if ($failure.Hint) { "`n`nQue faire : $($failure.Hint)" } else { '' })
    [System.Windows.Forms.MessageBox]::Show($form, $text, $Title, 'OK', 'Error') | Out-Null
}

function Update-Target {
    if ($script:FromSource -and $script:Project) {
        $next = Get-NextVersion $script:Published $script:Project
        $targetLabel.Text = "À publier : $($next.Name) (versionCode $($next.Code)), compilée depuis le projet"
        $targetLabel.ForeColor = $ink
    }
}

function Update-Versions {
    Set-Busy $true
    try {
        Set-Progress 'Lecture des versions…' -1
        $script:Project = Get-ProjectVersion
        $projectLabel.Text = "Projet (app\build.gradle.kts) : $($script:Project.Name) (versionCode $($script:Project.Code))"
        Assert-GitHub
        $appRepo = Get-AppUpdateRepo
        $repoWarning.Text = if ($appRepo -and $appRepo -ne $Repo) {
            "Attention : l'app installée cherche ses mises à jour dans $appRepo. Les versions publiées dans $Repo ne lui seront pas proposées."
        } else { '' }
        try {
            $config = Get-SigningConfig
            $keyStatus.Text = "Clé : $(Split-Path $config.storeFile -Leaf), alias « $($config.keyAlias) »."
            $keyStatus.ForeColor = $muted
        } catch {
            $keyStatus.Text = "Clé inutilisable : $($_.Exception.Message)"
            $keyStatus.ForeColor = $red
        }
        Assert-Repo
        $script:Published = Get-PublishedVersion
        $githubLabel.Text = if ($script:Published -and $script:Published.Code) {
            "Sur GitHub : $($script:Published.Name) (versionCode $($script:Published.Code)), publiée le $($script:Published.Date.ToLocalTime().ToString('d MMMM yyyy à HH:mm'))"
        } else { 'Sur GitHub : aucune version publiée pour le moment.' }
        Update-Target
        Set-Progress 'En attente.' 0
    } catch {
        $githubLabel.Text = 'Sur GitHub : lecture impossible.'
        Show-Error $_ 'Lecture des versions impossible'
    } finally { Set-Busy $false }
}

function Select-Apk([string]$Path) {
    $script:ChosenApk = $null
    $script:FromSource = $false
    Set-Busy $true
    try {
        $info = Get-ApkInfo $Path (Get-BuildTools)
        $selected.Text = "$(Split-Path $Path -Leaf) : $($info.Package), version $($info.Name) (versionCode $($info.Code))"
        $problem = if ($info.Package -ne $App.Package) { "ce n'est pas $($App.Name)" }
            elseif ($info.Debuggable) { "c'est une APK de debug" }
            elseif ($script:Published -and $script:Published.Code -and $info.Code -le $script:Published.Code) {
                "versionCode $($info.Code) n'est pas supérieur à celui publié ($($script:Published.Code))"
            } else { '' }
        if ($problem) {
            $targetLabel.Text = "À publier : impossible, $problem."
            $targetLabel.ForeColor = $red
        } else {
            $script:ChosenApk = $Path
            $targetLabel.Text = "À publier : $($info.Name) (versionCode $($info.Code)), depuis l'APK choisie"
            $targetLabel.ForeColor = $ink
        }
    } catch {
        $selected.Text = "$(Split-Path $Path -Leaf) : illisible"
        Show-Error $_ 'APK illisible'
    } finally { Set-Busy $false }
}

$refresh.Add_Click({ Update-Versions })
$legacyBox.Add_CheckedChanged({
    $script:Legacy = $legacyBox.Checked
    $script:App = Get-AppIdentity $legacyBox.Checked
    $title.Text = $form.Text = "Publier $($App.Name)"
    # Une APK choisie pour l'autre application n'est plus valable.
    $script:ChosenApk = $null
    $selected.Text = 'Ou glisse une APK de release dans cette fenêtre.'
    if (!$script:FromSource) { $targetLabel.Text = 'À publier : choisis une source ci-dessous.'; $targetLabel.ForeColor = $ink }
    Update-Versions
})
$repoSave.Add_Click({
    $name = $repoBox.Text.Trim()
    try { Assert-RepoName $name } catch { Show-Error $_ 'Dépôt invalide'; return }
    $script:Repo = $name
    Save-Settings
    Update-Versions
})
$keyBrowse.Add_Click({
    $dialog = New-Object System.Windows.Forms.OpenFileDialog -Property @{
        Filter = 'Réglages de signature (release.properties)|*.properties|Tous les fichiers|*.*'
        Title = 'Choisir le fichier release.properties de la clé de signature'
    }
    $folder = Split-Path $SigningProperties
    if (Test-Path $folder) { $dialog.InitialDirectory = $folder }
    if ($dialog.ShowDialog($form) -ne 'OK') { return }
    $previous = $script:SigningProperties
    $script:SigningProperties = $dialog.FileName
    try {
        $config = Get-SigningConfig
        $keyBox.Text = $dialog.FileName
        $keyStatus.Text = "Clé : $(Split-Path $config.storeFile -Leaf), alias « $($config.keyAlias) »."
        $keyStatus.ForeColor = $muted
        Save-Settings
    } catch {
        $script:SigningProperties = $previous
        Show-Error $_ 'Clé de signature inutilisable'
    }
})
$choose.Add_Click({
    $dialog = New-Object System.Windows.Forms.OpenFileDialog -Property @{ Filter = 'APK Android (*.apk)|*.apk'; Title = "Choisir une APK de release : $($App.Name)" }
    $release = Join-Path $Root "app\build\outputs\apk\$($App.Flavor)\release"
    if (Test-Path $release) { $dialog.InitialDirectory = $release }
    if ($dialog.ShowDialog($form) -eq 'OK') { Select-Apk $dialog.FileName }
})
$form.Add_DragEnter({ if ($_.Data.GetDataPresent([Windows.Forms.DataFormats]::FileDrop)) { $_.Effect = 'Copy' } })
$form.Add_DragDrop({
    $apkFile = $_.Data.GetData([Windows.Forms.DataFormats]::FileDrop) | Where-Object { $_ -like '*.apk' } | Select-Object -First 1
    if ($apkFile) { Select-Apk $apkFile } else { Show-Status 'Dépose un fichier .apk.' $red }
})
$buildButton.Add_Click({
    $script:ChosenApk = $null
    $script:FromSource = $true
    $selected.Text = 'Compilation depuis le projet : tests unitaires, puis APK de release.'
    Update-Target
    $go.Enabled = $true
})
$go.Add_Click({
    $send = -not $testOnly.Checked
    if ($send) {
        $answer = [System.Windows.Forms.MessageBox]::Show($form,
            "Publier cette version de $($App.Name) sur GitHub ? Elle sera proposée à toutes ses installations.",
            "Publier $($App.Name)", 'YesNo', 'Question')
        if ($answer -ne 'Yes') { return }
    }
    $link.Visible = $false
    Show-Status '' $ink
    $log.Clear()
    Set-Busy $true
    try {
        $result = Invoke-Pipeline $script:ChosenApk $script:FromSource $notesBox.Text $send
        if ($result.Url) {
            $link.Text = $result.Url
            $link.Visible = $true
            Show-Status "$($App.Name) $($result.Info.Name) est publiée." $green
        } else {
            Show-Status "Test réussi : $($App.Name) $($result.Info.Name) est prête dans dist\, rien n'a été publié." $green
        }
    } catch {
        Show-Error $_ 'Publication impossible'
    } finally {
        Set-Busy $false
        if ($send) { Update-Versions }
    }
})
$link.Add_LinkClicked({ Start-Process $link.Text })
$form.Add_Shown({
    # Start at the top: otherwise the window scrolls to the focused notes box.
    $form.ActiveControl = $buildButton
    $layout.AutoScrollPosition = New-Object System.Drawing.Point(0, 0)
    Update-Versions
    $layout.AutoScrollPosition = New-Object System.Drawing.Point(0, 0)
    if ($env:LETEC_PUBLISHER_SNAPSHOT) {
        $image = New-Object System.Drawing.Bitmap($form.Width, $form.Height)
        $form.DrawToBitmap($image, (New-Object System.Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
        $image.Save($env:LETEC_PUBLISHER_SNAPSHOT)
        $form.Close()
    }
})
[void]$form.ShowDialog()
